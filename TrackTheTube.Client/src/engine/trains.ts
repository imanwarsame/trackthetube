import type { LonLat, Network, Route } from '../data/network';
import { distance } from './geo';
import type { Prediction } from '../data/tfl';
import type { RoutePath, RoutePathCache } from './routePath';

/*
 * Turning TfL arrival predictions into train movements.
 *
 * TfL publishes, for each train, its predicted arrival time at every station
 * ahead of it plus a free-text "currentLocation". We:
 *  1. group predictions into physical trains (vehicleId alone is not unique),
 *  2. match each train to the TfL route (ordered station list) it is running,
 *  3. build a timeline of (time -> metres along route) knots: depart previous
 *     station, arrive/dwell/depart each predicted station, anchored to the
 *     reported currentLocation at the moment the prediction was made,
 *  4. evaluate that timeline every frame, with a realistic accelerate /
 *     cruise / brake profile between stations.
 */

const DWELL_S = 25;
/** Typical run time between stations, in seconds, for d metres. */
const runTime = (d: number) => 22 + d / 16;
/** Fastest plausible run time for d metres (keeps the peak speed near 25 m/s, ~90 km/h). */
const minRunTime = (d: number) => 12 + d / 20;

export interface Stop {
	station: string;
	name: string;
	/** Route index */
	idx: number;
	arrive: number;
	depart: number;
	/** true if TfL predicted it, false if we inferred a call between predicted stops */
	predicted: boolean;
	platform?: string;
}

interface Segment {
	t0: number;
	t1: number;
	d0: number;
	d1: number;
	moving: boolean;
}

export interface Timeline {
	path: RoutePath;
	route: Route;
	/** Route index of the station the train is coming from (null if it starts at the origin) */
	prevIdx: number | null;
	prevDepart: number;
	stops: Stop[];
	segments: Segment[];
}

export interface TrainInfo {
	/** Grouping key; the tracker turns it into a stable id */
	baseKey: string;
	lineId: string;
	vehicleId: string;
	destination: string;
	currentLocation: string;
	timeline: Timeline;
	observedAt: number;
}

/** Trapezoidal velocity profile: accelerate, cruise, brake. u in [0,1] -> distance fraction. */
function travelProfile(u: number): number {
	const r = 0.22;
	const v = 1 / (1 - r);
	if (u <= 0) return 0;
	if (u >= 1) return 1;
	if (u < r) return (v * u * u) / (2 * r);
	if (u > 1 - r) return 1 - (v * (1 - u) * (1 - u)) / (2 * r);
	return v * (u - r / 2);
}

export function distanceAt(tl: Timeline, t: number): number {
	const segs = tl.segments;
	if (t <= segs[0].t0) return segs[0].d0;
	for (const s of segs) {
		if (t <= s.t1) {
			if (!s.moving || s.t1 <= s.t0) return s.d0;
			return s.d0 + (s.d1 - s.d0) * travelProfile((t - s.t0) / (s.t1 - s.t0));
		}
	}
	return segs[segs.length - 1].d1;
}

/**
 * Inverse of distanceAt: the time at which the timeline reaches `dist`, choosing the moment
 * closest to `near` where the train is stationary there. If `dist` lies outside the timeline,
 * returns the nearest end and the leftover distance as `residual`.
 */
export function timeAtDistance(tl: Timeline, dist: number, near: number): { t: number; residual: number } {
	const segs = tl.segments;
	const first = segs[0];
	const last = segs[segs.length - 1];
	if (dist < first.d0) return { t: Math.min(near, first.t0), residual: dist - first.d0 };
	if (dist > last.d1) return { t: Math.max(near, last.t1), residual: dist - last.d1 };
	const TOL = 0.5;
	let best = NaN;
	let bestGap = Infinity;
	const consider = (a: number, b: number) => {
		const t = Math.min(b, Math.max(a, near));
		const gap = Math.abs(t - near);
		if (gap < bestGap) {
			bestGap = gap;
			best = t;
		}
	};
	let prevT1 = -Infinity;
	for (const sg of segs) {
		if (Math.abs(sg.d0 - dist) < TOL) consider(prevT1, sg.moving ? sg.t0 : sg.t1);
		if (sg.moving && sg.d1 > sg.d0 && dist > sg.d0 && dist < sg.d1) {
			const f = (dist - sg.d0) / (sg.d1 - sg.d0);
			let lo = 0;
			let hi = 1;
			for (let i = 0; i < 30; i++) {
				const mid = (lo + hi) / 2;
				if (travelProfile(mid) < f) lo = mid;
				else hi = mid;
			}
			const t = sg.t0 + ((lo + hi) / 2) * (sg.t1 - sg.t0);
			consider(t, t);
		}
		prevT1 = sg.t1;
	}
	if (Math.abs(last.d1 - dist) < TOL) consider(last.t1, Infinity);
	if (Number.isNaN(best)) return { t: near, residual: dist - distanceAt(tl, near) };
	return { t: best, residual: 0 };
}

/** What the train is doing at time t, in terms of stations. */
export function describeAt(tl: Timeline, t: number): { state: 'at' | 'between'; from: number; to?: number; progress: number } {
	const prev = tl.prevIdx;
	if (prev !== null && t < tl.prevDepart) return { state: 'at', from: prev, progress: 0 };
	let fromIdx = prev ?? tl.stops[0].idx;
	let fromDep = prev !== null ? tl.prevDepart : tl.stops[0].depart;
	for (const s of tl.stops) {
		if (t < s.arrive) {
			if (prev === null && s === tl.stops[0]) return { state: 'at', from: s.idx, progress: 0 };
			const p = Math.max(0, Math.min(1, (t - fromDep) / Math.max(1, s.arrive - fromDep)));
			return { state: 'between', from: fromIdx, to: s.idx, progress: travelProfile(p) };
		}
		if (t < s.depart) return { state: 'at', from: s.idx, progress: 0 };
		fromIdx = s.idx;
		fromDep = s.depart;
	}
	return { state: 'at', from: tl.stops[tl.stops.length - 1].idx, progress: 0 };
}

// --- Location text ---------------------------------------------------------

const normalised = new Map<string, string>();

/** Compact comparable form of a station name: "King's Cross St. Pancras" -> "kingscrossstpancras". */
export function normaliseName(s: string): string {
	let n = normalised.get(s);
	if (n === undefined) {
		n = normaliseUncached(s);
		normalised.set(s, n);
	}
	return n;
}

function normaliseUncached(s: string): string {
	return s
		.toLowerCase()
		.replace(/underground station|rail station|station/g, '')
		.replace(/\(.*?\)/g, '')
		.replace(/\bterminals\b/g, 'terminal')
		.replace(/&|\band\b/g, '')
		.replace(/[^a-z0-9]/g, '');
}

export function sameStation(a: string, b: string): boolean {
	const x = normaliseName(a);
	const y = normaliseName(b);
	if (x.length < 3 || y.length < 3) return false;
	return x === y || x.startsWith(y) || y.startsWith(x);
}

type Location =
	| { kind: 'at'; a: string }
	| { kind: 'moving'; a: string; b?: string }
	| { kind: 'approaching'; b: string }
	| { kind: 'unknown' };

export function parseLocation(text: string): Location {
	const t = text.replace(/\s+(platform\s*\w*|p\d+\w*)$/i, '').trim();
	let m = t.match(/^between (.+?) and (.+)$/i);
	if (m) return { kind: 'moving', a: m[1], b: m[2] };
	m = t.match(/^(?:left|departed|leaving) (.+?)(?: on the .*)?$/i);
	if (m) return { kind: 'moving', a: m[1] };
	m = t.match(/^approaching (.+)$/i);
	if (m) return { kind: 'approaching', b: m[1] };
	m = t.match(/^at (.+)$/i);
	if (m && !/^platform/i.test(m[1])) return { kind: 'at', a: m[1] };
	return { kind: 'unknown' };
}

function matchStation(name: string, route: Route, network: Network, lo: number, hi: number): number {
	const target = normaliseName(name);
	if (target.length < 3) return -1;
	let loose = -1;
	for (let i = Math.max(0, lo); i <= Math.min(route.s.length - 1, hi); i++) {
		const n = normaliseName(network.stations[route.s[i]].n);
		if (n === target) return i;
		if (loose < 0 && sameStation(n, target)) loose = i;
	}
	return loose;
}

const namedCache = new WeakMap<Network, Map<string, string[]>>();

/** Network stations a location name could refer to. */
function stationsNamed(name: string, network: Network): string[] {
	let cache = namedCache.get(network);
	if (!cache) namedCache.set(network, (cache = new Map()));
	let ids = cache.get(name);
	if (!ids) {
		ids = Object.values(network.stations)
			.filter((st) => sameStation(st.n, name))
			.map((st) => st.id);
		cache.set(name, ids);
	}
	return ids;
}

/**
 * Where the reported location says the train is at observation time:
 * dwelling at route station `idx`, or between route stations `idx` and `idx + 1`
 * within a band of the distance between them ("Left A" is early in the run,
 * "Approaching B" late). Returns "conflict" if the location names a station that
 * isn't on this route near the train, and null if there is nothing usable.
 */
export type Constraint = { kind: 'at'; idx: number } | { kind: 'moving'; idx: number; band: [number, number] };

function resolveLocation(
	loc: Location,
	route: Route,
	path: RoutePath,
	network: Network,
	firstIdx: number,
): Constraint | 'conflict' | null {
	if (loc.kind === 'unknown') return null;
	const D = path.stationDist;
	const lo = Math.max(0, firstIdx - 8);
	const hi = Math.min(route.s.length - 1, firstIdx + 2);

	// Distance along the route of a named station: a station the route calls at, or one it
	// passes through without stopping (found by projecting the station onto the track).
	const where = (name: string): { d: number; idx: number | null } | 'conflict' | null => {
		const i = matchStation(name, route, network, lo, hi);
		if (i >= 0) return { d: D[i], idx: i };
		const ids = stationsNamed(name, network);
		if (!ids.length) return null; // a siding, depot or junction: no constraint
		for (const id of ids) {
			const pr = path.project(network.stations[id].c);
			if (pr.offset < 150 && pr.dist >= D[lo] - 50 && pr.dist <= D[hi] + 50) return { d: pr.dist, idx: null };
		}
		return 'conflict';
	};
	const segmentOf = (d0: number, d1: number): Constraint => {
		const mid = (d0 + d1) / 2;
		let i = 0;
		while (i < route.s.length - 2 && D[i + 1] <= mid) i++;
		const len = Math.max(1, D[i + 1] - D[i]);
		const f0 = Math.max(0, Math.min(0.98, (d0 - D[i]) / len));
		const f1 = Math.max(f0, Math.min(0.99, (d1 - D[i]) / len));
		return { kind: 'moving', idx: i, band: [f0, f1] };
	};
	const nextStationDist = (d: number) => D.find((x) => x > d + 1) ?? d;
	const prevStationDist = (d: number) => [...D].reverse().find((x) => x < d - 1) ?? d;

	if (loc.kind === 'at') {
		const a = where(loc.a);
		if (a === null || a === 'conflict') return a;
		return a.idx !== null ? { kind: 'at', idx: a.idx } : segmentOf(a.d - 20, a.d + 20);
	}
	if (loc.kind === 'moving') {
		const a = where(loc.a);
		if (a === 'conflict') return a;
		const b = loc.b ? where(loc.b) : null;
		if (b === 'conflict') return b;
		if (a && b && b.d > a.d) return segmentOf(a.d + 0.08 * (b.d - a.d), b.d - 0.1 * (b.d - a.d));
		if (a) return segmentOf(a.d, a.d + 0.35 * (nextStationDist(a.d) - a.d));
		if (b) return segmentOf(prevStationDist(b.d), b.d - 0.1 * (b.d - prevStationDist(b.d)));
		return null;
	}
	const b = where(loc.b);
	if (b === null || b === 'conflict') return b;
	const p = prevStationDist(b.d);
	return segmentOf(b.d - 0.4 * (b.d - p), b.d - 0.02 * (b.d - p));
}

// --- Grouping --------------------------------------------------------------

interface Group {
	lineId: string;
	vehicleId: string;
	currentLocation: string;
	destinationId?: string;
	destinationName?: string;
	direction?: string;
	observedAt: number;
	stops: { station: string; t: number; platform: string }[];
}

/**
 * Groups predictions into physical trains. vehicleId alone is not enough (ids
 * collide, and the Metropolitan reports "000" for most trains), and the location
 * text alone over-splits (a train's predictions are generated at different
 * moments, so one says "Left Victoria" and another "Between Victoria and Sloane
 * Square"). So: group by vehicle, then split only clusters whose locations are
 * incompatible — far apart, or predicting the same station at different times.
 */
function groupPredictions(predictions: Prediction[], toClient: number, network: Network): Group[] {
	const byVehicle = new Map<string, Prediction[]>();
	for (const p of predictions) {
		if (!p.vehicleId) continue;
		const key = `${p.lineId}|${p.vehicleId}`;
		let list = byVehicle.get(key);
		if (!list) byVehicle.set(key, (list = []));
		list.push(p);
	}

	const out: Group[] = [];
	for (const preds of byVehicle.values()) {
		const placeholder = /^0+$/.test(preds[0].vehicleId);
		for (const cluster of clusterByLocation(preds, network, placeholder)) {
			const g = toGroup(cluster, toClient);
			if (g) out.push(g);
		}
	}
	return out;
}

interface Cluster {
	preds: Prediction[];
	fresh: number;
	names: Set<string>;
	coords: LonLat[];
	firstTime: Map<string, number>;
}

function clusterByLocation(preds: Prediction[], network: Network, placeholder: boolean): Prediction[][] {
	const byText = new Map<string, Prediction[]>();
	for (const p of preds) {
		let list = byText.get(p.currentLocation);
		if (!list) byText.set(p.currentLocation, (list = []));
		list.push(p);
	}
	if (byText.size === 1) return [preds];

	const lineId = preds[0].lineId;
	const coordOf = (name: string) => {
		const id = stationsNamed(name, network).find((i) => network.stations[i].l.includes(lineId));
		return id ? network.stations[id].c : undefined;
	};
	const clusters: Cluster[] = [...byText.values()].map((list) => {
		const loc = parseLocation(list[0].currentLocation);
		const named =
			loc.kind === 'at' ? [loc.a] : loc.kind === 'moving' ? [loc.a, loc.b ?? ''] : loc.kind === 'approaching' ? [loc.b] : [];
		const names = new Set(named.filter(Boolean).map(normaliseName));
		const coords = named
			.filter(Boolean)
			.map(coordOf)
			.filter((c): c is LonLat => !!c);
		const firstTime = new Map<string, number>();
		for (const p of list) {
			const t = Date.parse(p.expectedArrival);
			firstTime.set(p.naptanId, Math.min(firstTime.get(p.naptanId) ?? Infinity, t));
		}
		return { preds: list, fresh: Math.max(...list.map((p) => Date.parse(p.timestamp))), names, coords, firstTime };
	});

	const compatible = (a: Cluster, b: Cluster) => {
		for (const [st, t] of a.firstTime) {
			const u = b.firstTime.get(st);
			if (u !== undefined && Math.abs(u - t) > 120_000) return false;
		}
		const shareName = [...a.names].some((n) => b.names.has(n));
		if (shareName) return true;
		if (placeholder) return false;
		if (!a.coords.length || !b.coords.length) return a.names.size === 0 || b.names.size === 0;
		return a.coords.some((x) => b.coords.some((y) => distance(x, y) < 2500));
	};

	clusters.sort((a, b) => b.fresh - a.fresh);
	const merged: Cluster[] = [];
	for (const c of clusters) {
		const into = merged.find((m) => compatible(m, c));
		if (!into) {
			merged.push(c);
			continue;
		}
		into.preds.push(...c.preds);
		c.names.forEach((n) => into.names.add(n));
		into.coords.push(...c.coords);
		for (const [st, t] of c.firstTime) into.firstTime.set(st, Math.min(into.firstTime.get(st) ?? Infinity, t));
	}
	return merged.map((m) => m.preds);
}

function toGroup(preds: Prediction[], toClient: number): Group | null {
	// The freshest prediction carries the most recent location.
	const freshest = preds.reduce((a, b) => (Date.parse(b.timestamp) > Date.parse(a.timestamp) ? b : a));
	const withTime = preds
		.map((p) => ({ p, t: Date.parse(p.expectedArrival) + toClient, ts: Date.parse(p.timestamp) }))
		.sort((a, b) => a.t - b.t);
	const dest = mostCommon(preds.map((p) => p.destinationNaptanId).filter(Boolean) as string[]);
	const visit = new Map<string, { t: number; ts: number; stop: Group['stops'][number] }>();
	const stops: Group['stops'] = [];
	for (const { p, t, ts } of withTime) {
		const prior = visit.get(p.naptanId);
		if (prior) {
			// The same station again: the same visit seen on another platform board or in an
			// older prediction (keep the freshest), or the return journey after reversing (stop).
			if (t - prior.t > 120_000) break;
			if (ts > prior.ts) {
				prior.stop.t = t;
				prior.ts = ts;
			}
			continue;
		}
		const stop = { station: p.naptanId, t, platform: p.platformName };
		visit.set(p.naptanId, { t, ts, stop });
		stops.push(stop);
		if (dest && p.naptanId === dest) break;
	}
	if (!stops.length) return null;
	stops.sort((a, b) => a.t - b.t);
	return {
		lineId: freshest.lineId,
		vehicleId: freshest.vehicleId,
		currentLocation: freshest.currentLocation,
		destinationId: dest,
		destinationName: preds.find((p) => p.destinationName)?.destinationName ?? freshest.towards,
		direction: mostCommon(preds.map((p) => p.direction).filter(Boolean) as string[]),
		observedAt: Date.parse(freshest.timestamp) + toClient,
		stops,
	};
}

function mostCommon<T>(xs: T[]): T | undefined {
	const counts = new Map<T, number>();
	let best: T | undefined;
	let bestN = 0;
	for (const x of xs) {
		const n = (counts.get(x) ?? 0) + 1;
		counts.set(x, n);
		if (n > bestN) {
			bestN = n;
			best = x;
		}
	}
	return best;
}

// --- Route matching ----------------------------------------------------------

/** Longest subsequence of stops whose route indices strictly increase (stops are in time order). */
function longestOrdered(indices: number[]): number[] {
	const n = indices.length;
	const len = new Array<number>(n).fill(0);
	const prev = new Array<number>(n).fill(-1);
	let bestEnd = -1;
	for (let i = 0; i < n; i++) {
		if (indices[i] < 0) continue;
		len[i] = 1;
		for (let j = 0; j < i; j++) {
			if (indices[j] >= 0 && indices[j] < indices[i] && len[j] + 1 > len[i]) {
				len[i] = len[j] + 1;
				prev[i] = j;
			}
		}
		if (bestEnd < 0 || len[i] > len[bestEnd]) bestEnd = i;
	}
	const seq: number[] = [];
	for (let i = bestEnd; i >= 0; i = prev[i]) seq.unshift(i);
	return seq;
}

/** Lines that share track and rolling stock, whose trains TfL sometimes files under one another. */
const SUB_SURFACE = ['circle', 'district', 'hammersmith-city', 'metropolitan'];

function chooseRoute(
	g: Group,
	network: Network,
	paths: RoutePathCache,
): { lineId: string; route: Route; keep: number[]; constraint: Constraint | null } | null {
	const loc = parseLocation(g.currentLocation);
	const named =
		loc.kind === 'at' ? [loc.a] : loc.kind === 'moving' ? [loc.a, loc.b].filter((x): x is string => !!x) : loc.kind === 'approaching' ? [loc.b] : [];
	const lineIds = SUB_SURFACE.includes(g.lineId) ? [g.lineId, ...SUB_SURFACE.filter((l) => l !== g.lineId)] : [g.lineId];

	type Choice = { lineId: string; route: Route; keep: number[]; constraint: Constraint | null; score: number };
	let best: Choice | null = null;
	for (const lineId of lineIds) {
		for (const route of network.routes[lineId] ?? []) {
			const indices = g.stops.map((s) => route.s.indexOf(s.station));
			const keep = longestOrdered(indices);
			if (!keep.length) continue;
			let score = keep.length * 10;
			if (lineId === g.lineId) score += 25;
			if (g.destinationId && route.s[route.s.length - 1] === g.destinationId) score += 4;
			else if (g.destinationId && !route.s.includes(g.destinationId)) score -= 6;
			if (g.direction && route.d === g.direction) score += 2;
			score -= route.s.length * 0.01; // prefer the most specific route
			// A location naming stations this route calls at beats one that only fits geometrically.
			if (named.length && named.every((n) => matchStation(n, route, network, indices[keep[0]] - 8, indices[keep[0]] + 2) >= 0))
				score += 8;
			if (best && score <= best.score) continue;
			// The reported location is ground truth: it must fit this route.
			const constraint = resolveLocation(loc, route, paths.get(lineId, route.s), network, indices[keep[0]]);
			if (constraint === 'conflict') continue;
			best = { lineId, route, keep, constraint, score };
		}
	}
	return best;
}

// --- Timeline ------------------------------------------------------------------

/** Inverse of travelProfile (it is monotonic), by bisection. */
function inverseProfile(f: number): number {
	let lo = 0;
	let hi = 1;
	for (let i = 0; i < 30; i++) {
		const mid = (lo + hi) / 2;
		if (travelProfile(mid) < f) lo = mid;
		else hi = mid;
	}
	return (lo + hi) / 2;
}

function buildTimeline(
	g: Group,
	route: Route,
	keep: number[],
	c: Constraint | null,
	path: RoutePath,
	network: Network,
): Timeline | null {
	const D = path.stationDist;
	const run = (a: number, b: number) => runTime(D[b] - D[a]) * 1000;
	const minRun = (a: number, b: number) => minRunTime(D[b] - D[a]) * 1000;
	const obs = g.observedAt;

	// Predicted calls in route order with non-decreasing times.
	let known: { idx: number; t: number; platform?: string }[] = [];
	for (const k of keep) {
		const s = g.stops[k];
		const idx = route.s.indexOf(s.station);
		if (!known.length || s.t >= known[known.length - 1].t) known.push({ idx, t: s.t, platform: s.platform });
	}
	if (!known.length) return null;


	// Starting point: either the constrained location or, failing that, the station
	// before the first predicted call.
	let prevIdx: number | null;
	if (c?.kind === 'at') {
		known = known.filter((k) => k.idx >= c.idx);
		if (known[0]?.idx === c.idx) known[0].t = Math.min(known[0].t, obs);
		else known.unshift({ idx: c.idx, t: obs - 1000 });
		prevIdx = null;
	} else if (c?.kind === 'moving') {
		known = known.filter((k) => k.idx > c.idx);
		if (!known.length) return null;
		prevIdx = c.idx;
	} else {
		prevIdx = known[0].idx > 0 ? known[0].idx - 1 : null;
		// A first prediction far in the future, with no location to pin it, is not placeable.
		if (prevIdx !== null && known[0].t - obs > run(prevIdx, known[0].idx) + 600_000) return null;
	}

	// Every station from the start to the last prediction; unpredicted ones get inferred times.
	type Call = { idx: number; t: number; platform?: string; predicted: boolean };
	const calls: (Call | { idx: number; t: null; platform?: string; predicted: false })[] = [];
	let k = 0;
	for (let i = prevIdx !== null ? prevIdx + 1 : known[0].idx; i <= known[known.length - 1].idx; i++) {
		if (known[k]?.idx === i) {
			calls.push({ ...known[k], predicted: k > 0 || c?.kind !== 'at' || g.stops.some((s) => s.station === route.s[i]) });
			k++;
		} else calls.push({ idx: i, t: null, predicted: false });
	}

	// Typical departure from the previous station, working back from the first predicted call.
	let prevDepart = -Infinity;
	if (prevIdx !== null) {
		const firstKnown = calls.findIndex((x) => x.t !== null);
		let typical = 0;
		for (let j = 0, from = prevIdx; j <= firstKnown; from = calls[j].idx, j++) typical += run(from, calls[j].idx);
		prevDepart = calls[firstKnown].t! - typical - DWELL_S * 1000 * firstKnown;
	}

	// Fill inferred times between known ones, proportional to typical run times.
	let lastIdx = prevIdx ?? calls[0].idx;
	let lastT = prevIdx !== null ? prevDepart : calls[0].t!;
	for (let j = 0; j < calls.length; j++) {
		if (calls[j].t !== null) {
			lastIdx = calls[j].idx;
			lastT = calls[j].t!;
			continue;
		}
		let n = j;
		while (calls[n].t === null) n++;
		const span = calls.slice(j, n + 1);
		let from = lastIdx;
		const weights = span.map((x) => {
			const w = run(from, x.idx);
			from = x.idx;
			return w;
		});
		const total = weights.reduce((a, b) => a + b, 0);
		const avail = calls[n].t! - lastT;
		// Only assume calls (with dwell) if there is time for them; otherwise the train runs through.
		const dwell = avail > total + DWELL_S * 1000 * (span.length - 1) ? DWELL_S * 1000 : 0;
		const moving = avail - dwell * (span.length - 1);
		let acc = lastT;
		for (let x = 0; x < span.length - 1; x++) {
			acc += (moving * weights[x]) / total;
			calls[j + x].t = acc;
			acc += dwell;
		}
		j = n - 1;
	}
	const filled = calls as Call[];

	// Pin the train to its reported position at observation time.
	if (c?.kind === 'moving') {
		const next = filled[0];
		if (next.t <= obs) {
			// Predicted to have arrived already, but still reported en route: it's running late.
			const shift = obs + run(c.idx, next.idx) * (1 - c.band[0]) - next.t;
			for (const x of filled) x.t += shift;
		}
		const u0 = Math.max(0, Math.min(1, (obs - prevDepart) / Math.max(1, next.t - prevDepart)));
		const f = Math.max(c.band[0], Math.min(c.band[1], travelProfile(u0)));
		const u = inverseProfile(f);
		if (Math.abs(f - travelProfile(u0)) > 1e-6) prevDepart = u < 0.999 ? (obs - u * next.t) / (1 - u) : obs - minRun(c.idx, next.idx);
	}

	// Departures, then a feasibility pass so no run is impossibly fast (delays propagate).
	const stops: Stop[] = [];
	let prevDep = prevIdx !== null ? prevDepart : -Infinity;
	let prevStationIdx = prevIdx;
	for (let j = 0; j < filled.length; j++) {
		const call = filled[j];
		let arrive = call.t;
		if (prevStationIdx !== null && Number.isFinite(prevDep)) arrive = Math.max(arrive, prevDep + minRun(prevStationIdx, call.idx));
		const next = filled[j + 1];
		let depart = arrive + DWELL_S * 1000;
		if (next) depart = Math.max(arrive, Math.min(depart, next.t - minRun(call.idx, next.idx)));
		if (j === 0 && c?.kind === 'at') depart = Math.max(depart, obs + 3000);
		stops.push({
			station: route.s[call.idx],
			name: network.stations[route.s[call.idx]].n,
			idx: call.idx,
			arrive,
			depart: next ? depart : Infinity,
			predicted: call.predicted,
			platform: call.platform,
		});
		prevDep = depart;
		prevStationIdx = call.idx;
	}

	const segments: Segment[] = [];
	let d = prevIdx !== null ? D[prevIdx] : D[stops[0].idx];
	let t = prevIdx !== null ? prevDepart : stops[0].arrive;
	for (const s of stops) {
		if (s.arrive > t || segments.length === 0) {
			segments.push({ t0: t, t1: Math.max(t, s.arrive), d0: d, d1: D[s.idx], moving: true });
		}
		d = D[s.idx];
		t = Math.max(t, s.arrive);
		const dep = Math.min(s.depart, t + 3600_000);
		segments.push({ t0: t, t1: dep, d0: d, d1: d, moving: false });
		t = dep;
	}

	return { path, route, prevIdx, prevDepart, stops, segments };
}

/** Converts a batch of predictions into placed trains. */
export function buildTrains(
	predictions: Prediction[],
	network: Network,
	paths: RoutePathCache,
	toClient: number,
): TrainInfo[] {
	const trains: TrainInfo[] = [];
	for (const g of groupPredictions(predictions, toClient, network)) {
		if (!g.stops.length) continue;
		const choice = chooseRoute(g, network, paths);
		if (!choice) continue;
		const path = paths.get(choice.lineId, choice.route.s);
		const timeline = buildTimeline(g, choice.route, choice.keep, choice.constraint, path, network);
		if (!timeline) continue;
		trains.push({
			baseKey: `${g.lineId}|${g.vehicleId}`,
			lineId: choice.lineId,
			vehicleId: g.vehicleId,
			destination: cleanDestination(g.destinationName),
			currentLocation: g.currentLocation,
			timeline,
			observedAt: g.observedAt,
		});
	}
	return trains;
}

function cleanDestination(name?: string): string {
	if (!name || /check front of train/i.test(name)) return '';
	return name.replace(/ Underground Station$/i, '').replace(/ \(.*?\)$/, '').trim();
}
