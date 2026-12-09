import type { LonLat, Network } from '../data/network';
import { fetchArrivals, fetchLineStatus, type LineStatus, type Prediction } from '../data/tfl';
import { distance } from './geo';
import { RoutePathCache, type RoutePath } from './routePath';
import { buildTrains, distanceAt, timeAtDistance, type TrainInfo } from './trains';

const POLL_MS = 20_000;
const STATUS_POLL_MS = 120_000;
/** Keep a train that vanished from the feed for this long (the feed is occasionally patchy). */
const GRACE_MS = 50_000;
const FADE_MS = 800;
/** A train ahead of its corrected position by more than this fades across instead of waiting. */
const BACKTRACK_TOLERANCE_M = 1200;
/** Behind by more than this, it's quicker and clearer to fade it across than chase. */
const CATCHUP_LIMIT_M = 2500;
/** Schedule corrections bigger than this (ms) are shown as a fade rather than absorbed. */
const MAX_CLOCK_LAG_MS = 120_000;
/** Time constant (ms) over which a train's clock converges back to real time. */
const CLOCK_TAU_MS = 12_000;
/** Allowed clock rates while moving (a visible speed change) and while stopped (invisible). */
const RATE_MOVING: [number, number] = [0.6, 1.7];
const RATE_STOPPED: [number, number] = [0, 4];
/** Catching up never pushes a train beyond this speed (m/s), about 80 km/h. */
const CATCHUP_MAX_SPEED = 22;
const RELOCATE_MS = 600;

export interface LiveTrain {
	id: string;
	info: TrainInfo;
	path: RoutePath;
	/** Displayed metres along `path` */
	dist: number;
	/**
	 * The train's own schedule clock (epoch ms). Its position is the timeline at this time, so
	 * corrections from new predictions are absorbed by running the clock a little slower or
	 * faster (mostly while stopped at stations) instead of sliding the marker around.
	 */
	clock: number;
	/** Current clock rate, smoothed so speed never changes abruptly */
	rate: number;
	/** Distance left over when the displayed position lies outside the timeline; decays to 0 */
	residual: number;
	lonLat: LonLat;
	bearing: number;
	edge: number;
	reversed: boolean;
	opacity: number;
	born: number;
	lastSeen: number;
	removing: number | null;
	fadeFrom: { lonLat: LonLat; start: number } | null;
	/** Large corrections fade out and back in at the right place instead of sliding */
	relocating: number | null;
}

export interface Arrival {
	trainId?: string;
	lineId: string;
	destination: string;
	platform: string;
	arrive: number;
}

export interface TrackerSnapshot {
	status: 'loading' | 'live' | 'error';
	lastUpdate: number | null;
	error: string | null;
	nextRetry: number | null;
	trainCount: number;
	countsByLine: Record<string, number>;
	lineStatus: Record<string, LineStatus>;
	/** Bumps on every data update, so UI can refresh derived data */
	version: number;
}

export class Tracker {
	readonly network: Network;
	readonly lineIds: string[];
	private paths: RoutePathCache;
	private trains = new Map<string, LiveTrain>();
	private predictions: Prediction[] = [];
	private groupToId = new Map<string, string>();
	private toClient = 0;
	private lastFrame = 0;
	private listeners = new Set<() => void>();
	private timers: ReturnType<typeof setTimeout>[] = [];
	private abort: AbortController | null = null;
	private failures = 0;
	private running = false;
	private idCounter = 0;
	private snapshot: TrackerSnapshot = {
		status: 'loading',
		lastUpdate: null,
		error: null,
		nextRetry: null,
		trainCount: 0,
		countsByLine: {},
		lineStatus: {},
		version: 0,
	};

	constructor(network: Network) {
		this.network = network;
		this.lineIds = network.lines.map((l) => l.id);
		this.paths = new RoutePathCache(network);
	}

	// --- Subscription (for React's useSyncExternalStore) ----------------------

	subscribe = (fn: () => void) => {
		this.listeners.add(fn);
		return () => this.listeners.delete(fn);
	};

	getSnapshot = () => this.snapshot;

	private emit(patch: Partial<TrackerSnapshot>) {
		this.snapshot = { ...this.snapshot, ...patch, version: this.snapshot.version + 1 };
		this.listeners.forEach((fn) => fn());
	}

	// --- Polling ---------------------------------------------------------------

	start() {
		if (this.running) return;
		this.running = true;
		document.addEventListener('visibilitychange', this.onVisibility);
		void this.poll();
		void this.pollStatus();
	}

	stop() {
		this.running = false;
		document.removeEventListener('visibilitychange', this.onVisibility);
		this.timers.forEach(clearTimeout);
		this.timers = [];
		this.abort?.abort();
	}

	/** Pause network traffic in background tabs; refresh immediately on return. */
	private onVisibility = () => {
		if (document.hidden) {
			this.timers.forEach(clearTimeout);
			this.timers = [];
		} else if (this.running) {
			void this.poll();
			void this.pollStatus();
		}
	};

	retryNow = () => {
		this.timers.forEach(clearTimeout);
		this.timers = [];
		void this.poll();
		void this.pollStatus();
	};

	private schedule(fn: () => void, ms: number) {
		this.timers.push(setTimeout(fn, ms));
	}

	private async poll() {
		this.abort?.abort();
		const abort = (this.abort = new AbortController());
		try {
			const predictions = await fetchArrivals(this.lineIds, abort.signal);
			this.ingest(predictions, Date.now());
			this.failures = 0;
			this.emit({ status: 'live', error: null, nextRetry: null, lastUpdate: Date.now() });
			if (!document.hidden) this.schedule(() => this.poll(), POLL_MS);
		} catch (err) {
			if (abort.signal.aborted) return;
			this.failures++;
			const wait = Math.min(30_000, 2500 * 2 ** (this.failures - 1));
			this.emit({
				status: this.snapshot.lastUpdate ? 'live' : 'error',
				error: err instanceof Error ? err.message : 'Network error',
				nextRetry: Date.now() + wait,
			});
			this.schedule(() => this.poll(), wait);
		}
	}

	private async pollStatus() {
		try {
			const statuses = await fetchLineStatus(this.lineIds);
			this.emit({ lineStatus: Object.fromEntries(statuses.map((s) => [s.id, s])) });
		} catch {
			// Status is nice-to-have; try again on the next cycle.
		}
		if (!document.hidden && this.running) this.schedule(() => this.pollStatus(), STATUS_POLL_MS);
	}

	// --- Ingest ------------------------------------------------------------------

	/** Exposed for testing: feed a batch of predictions received at `receivedAt`. */
	ingest(predictions: Prediction[], receivedAt: number) {
		// Trust the device clock unless it is clearly wrong relative to TfL's.
		const newest = Math.max(...predictions.map((p) => Date.parse(p.timestamp)).filter(Number.isFinite));
		const gap = receivedAt - newest;
		this.toClient = Number.isFinite(gap) && (gap > 90_000 || gap < -5_000) ? gap - 10_000 : 0;
		this.predictions = predictions;

		const infos = buildTrains(predictions, this.network, this.paths, this.toClient);
		const now = Date.now();
		const byBase = new Map<string, TrainInfo[]>();
		for (const info of infos) {
			const list = byBase.get(info.baseKey) ?? [];
			list.push(info);
			byBase.set(info.baseKey, list);
		}

		const existingByBase = new Map<string, LiveTrain[]>();
		for (const t of this.trains.values()) {
			if (t.removing !== null) continue;
			const list = existingByBase.get(t.info.baseKey) ?? [];
			list.push(t);
			existingByBase.set(t.info.baseKey, list);
		}

		this.groupToId.clear();
		const seen = new Set<string>();
		for (const [base, list] of byBase) {
			const olds = [...(existingByBase.get(base) ?? [])];
			// Pair new observations with existing trains of the same vehicle id by proximity.
			const pairs: { info: TrainInfo; old?: LiveTrain }[] = list.map((info) => ({ info }));
			if (olds.length) {
				const candidates: { i: number; t: LiveTrain; d: number }[] = [];
				list.forEach((info, i) => {
					const p = info.timeline.path.lonLatAt(distanceAt(info.timeline, now));
					for (const t of olds) candidates.push({ i, t, d: distance(p, t.lonLat) });
				});
				candidates.sort((a, b) => a.d - b.d);
				const used = new Set<LiveTrain>();
				for (const c of candidates) {
					if (pairs[c.i].old || used.has(c.t) || c.d > 4000) continue;
					pairs[c.i].old = c.t;
					used.add(c.t);
				}
			}
			for (const { info, old } of pairs) {
				const id = old?.id ?? (list.length === 1 && !this.trains.has(base) ? base : `${base}#${++this.idCounter}`);
				if (old) this.update(old, info, now);
				else this.add(id, info, now);
				seen.add(id);
				this.groupToId.set(`${info.lineId}|${info.vehicleId}|${info.currentLocation}`, id);
			}
		}

		for (const t of this.trains.values()) {
			if (!seen.has(t.id) && t.removing === null && now - t.lastSeen > GRACE_MS) t.removing = now;
		}

		const countsByLine: Record<string, number> = {};
		let trainCount = 0;
		for (const t of this.trains.values()) {
			if (t.removing !== null) continue;
			countsByLine[t.info.lineId] = (countsByLine[t.info.lineId] ?? 0) + 1;
			trainCount++;
		}
		this.snapshot = { ...this.snapshot, trainCount, countsByLine };
	}

	private add(id: string, info: TrainInfo, now: number) {
		const dist = distanceAt(info.timeline, now);
		const p = info.timeline.path.pointAt(dist);
		this.trains.set(id, {
			id,
			info,
			path: info.timeline.path,
			dist,
			clock: now,
			rate: 1,
			residual: 0,
			lonLat: p.lonLat,
			bearing: p.bearing,
			edge: p.edge,
			reversed: p.reversed,
			opacity: 0,
			born: now,
			lastSeen: now,
			removing: null,
			fadeFrom: null,
			relocating: null,
		});
	}

	private update(t: LiveTrain, info: TrainInfo, now: number) {
		const newPath = info.timeline.path;
		if (newPath !== t.path) {
			// Different route (e.g. a branch became known): continue seamlessly if
			// the train is already on the new route's track, otherwise glide across.
			const proj = newPath.project(t.lonLat);
			if (proj.offset < 60) {
				t.dist = proj.dist;
			} else {
				t.fadeFrom = { lonLat: t.lonLat, start: now };
				t.dist = distanceAt(info.timeline, now);
			}
			t.path = newPath;
		}
		// Re-anchor the train's clock so the new timeline passes exactly through where the
		// marker is now: no jump, and the schedule difference is absorbed gradually.
		const target = distanceAt(info.timeline, now);
		const diff = target - t.dist;
		const anchor = timeAtDistance(info.timeline, t.dist, now);
		if (diff > CATCHUP_LIMIT_M || diff < -BACKTRACK_TOLERANCE_M || Math.abs(anchor.t - now) > MAX_CLOCK_LAG_MS) {
			if (t.relocating === null) t.relocating = now;
		} else if (t.relocating === null) {
			t.clock = anchor.t;
			t.residual = anchor.residual;
		}
		t.info = info;
		t.lastSeen = now;
	}

	// --- Per-frame -----------------------------------------------------------------

	/** Advance every train to time `now`. Cheap enough to call every animation frame. */
	frame(now: number): Iterable<LiveTrain> {
		const dt = this.lastFrame ? (now - this.lastFrame) / 1000 : 0;
		this.lastFrame = now;
		const snap = dt > 1.5 || dt <= 0; // first frame, or tab was in the background
		// Displayed positions chase the timeline smoothly and never jump: a train that is
		// behind catches up over a second or two; one that is ahead crawls forward until the
		// timeline catches up, rather than visibly reversing.
		const ease = 1 - Math.exp(-dt / 0.8);

		for (const t of this.trains.values()) {
			const tl = t.info.timeline;
			let relocateFade = 1;
			if (t.relocating !== null) {
				const u = (now - Math.abs(t.relocating)) / RELOCATE_MS;
				if (u >= 0.5 && t.relocating > 0) {
					// Out of sight: move to the right place and time.
					t.clock = now;
					t.rate = 1;
					t.residual = 0;
					t.dist = distanceAt(tl, now);
					t.relocating = -t.relocating; // marks it as moved; the magnitude keeps the start time
				}
				relocateFade = Math.abs(1 - 2 * Math.min(1, u));
				if (u >= 1) t.relocating = null;
			}
			if (snap) {
				t.clock = now;
				t.rate = 1;
				t.residual = 0;
				t.dist = distanceAt(tl, now);
			} else if (dt > 0) {
				// Steer the clock back towards real time. While the train is stopped the rate can
				// change a lot without anyone noticing (a dwell runs a little long or short);
				// while moving it stays within a modest band.
				const lag = t.clock - now;
				const v = distanceAt(tl, t.clock + 1000) - distanceAt(tl, t.clock);
				const moving = v > 0.5;
				const lo = moving ? RATE_MOVING[0] : RATE_STOPPED[0];
				const hi = moving ? Math.min(RATE_MOVING[1], Math.max(1, CATCHUP_MAX_SPEED / v)) : RATE_STOPPED[1];
				const want = Math.min(hi, Math.max(lo, 1 - lag / CLOCK_TAU_MS));
				t.rate += (want - t.rate) * ease;
				t.clock += dt * 1000 * t.rate;
				// Leftover distance (only when the marker was outside the timeline) closes gently.
				if (t.residual < 0) t.residual = Math.min(0, t.residual + Math.max(-t.residual * (1 - Math.exp(-dt / 3)), 4 * dt));
				else if (t.residual > 0) t.residual = Math.max(0, t.residual - t.residual * (1 - Math.exp(-dt / 3)));
				// Forward only: a train never visibly reverses.
				t.dist = Math.max(t.dist, distanceAt(tl, t.clock) + t.residual);
			}

			const p = t.path.pointAt(t.dist);
			t.bearing = p.bearing;
			t.edge = p.edge;
			t.reversed = p.reversed;
			if (t.fadeFrom) {
				const u = Math.min(1, (now - t.fadeFrom.start) / 1200);
				const e = u * u * (3 - 2 * u);
				t.lonLat = [
					t.fadeFrom.lonLat[0] + (p.lonLat[0] - t.fadeFrom.lonLat[0]) * e,
					t.fadeFrom.lonLat[1] + (p.lonLat[1] - t.fadeFrom.lonLat[1]) * e,
				];
				if (u >= 1) t.fadeFrom = null;
			} else {
				t.lonLat = p.lonLat;
			}

			if (t.removing !== null) {
				t.opacity = Math.max(0, 1 - (now - t.removing) / FADE_MS) * relocateFade;
				if (t.opacity === 0) this.trains.delete(t.id);
			} else {
				t.opacity = Math.min(1, (now - t.born) / FADE_MS) * relocateFade;
			}
		}
		return this.trains.values();
	}

	getTrain(id: string): LiveTrain | undefined {
		return this.trains.get(id);
	}

	/** Upcoming arrivals at a station, from the latest predictions. */
	arrivalsAt(stationId: string): Arrival[] {
		const now = Date.now();
		const out: Arrival[] = [];
		const seen = new Set<string>();
		for (const p of this.predictions) {
			if (p.naptanId !== stationId) continue;
			const arrive = Date.parse(p.expectedArrival) + this.toClient;
			if (arrive < now - 30_000) continue;
			const key = `${p.lineId}|${p.vehicleId}|${p.platformName}`;
			if (seen.has(key)) continue;
			seen.add(key);
			out.push({
				trainId: this.groupToId.get(`${p.lineId}|${p.vehicleId}|${p.currentLocation}`),
				lineId: p.lineId,
				destination: (p.destinationName ?? p.towards ?? 'Check front of train')
					.replace(/ Underground Station$/i, '')
					.replace(/ \(.*?\)$/, ''),
				platform: p.platformName,
				arrive,
			});
		}
		return out.sort((a, b) => a.arrive - b.arrive);
	}
}
