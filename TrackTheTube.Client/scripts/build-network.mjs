/**
 * Builds public/data/network.json: the static Underground network used by the app.
 *
 *  - Route order and station IDs come from TfL's official Route/Sequence API.
 *  - Real track geometry comes from Oliver O'Brien's open TfL network dataset
 *    (github.com/oobrien/vis), which is keyed by the same NaPTAN station IDs,
 *    so the two join exactly (no fuzzy name matching).
 *
 * Run with:  npm run build:network   (optionally set TFL_APP_KEY)
 */
import { writeFile, mkdir } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const OUT = resolve(dirname(fileURLToPath(import.meta.url)), '../public/data/network.json');
const GEO_LINES = 'https://raw.githubusercontent.com/oobrien/vis/master/tubecreature/data/tfl_lines.json';
const GEO_STATIONS = 'https://raw.githubusercontent.com/oobrien/vis/master/tubecreature/data/tfl_stations.json';
const KEY = process.env.TFL_APP_KEY ? `&app_key=${process.env.TFL_APP_KEY}` : '';

const LINES = [
	{ id: 'bakerloo', name: 'Bakerloo', geo: 'Bakerloo', color: '#B36305' },
	{ id: 'central', name: 'Central', geo: 'Central', color: '#E32017' },
	{ id: 'circle', name: 'Circle', geo: 'Circle', color: '#FFD300' },
	{ id: 'district', name: 'District', geo: 'District', color: '#00782A' },
	{ id: 'hammersmith-city', name: 'Hammersmith & City', geo: 'Hammersmith & City', color: '#F3A9BB' },
	{ id: 'jubilee', name: 'Jubilee', geo: 'Jubilee', color: '#A0A5A9' },
	{ id: 'metropolitan', name: 'Metropolitan', geo: 'Metropolitan', color: '#9B0056' },
	{ id: 'northern', name: 'Northern', geo: 'Northern', color: '#000000' },
	{ id: 'piccadilly', name: 'Piccadilly', geo: 'Piccadilly', color: '#003688' },
	{ id: 'victoria', name: 'Victoria', geo: 'Victoria', color: '#0098D4' },
	{ id: 'waterloo-city', name: 'Waterloo & City', geo: 'Waterloo & City', color: '#95CDBA' },
];

async function getJson(url, tries = 4) {
	for (let i = 0; ; i++) {
		try {
			const res = await fetch(url);
			if (!res.ok) throw new Error(`${res.status} ${res.statusText}`);
			return await res.json();
		} catch (err) {
			if (i >= tries - 1) throw new Error(`GET ${url} failed: ${err.message}`);
			await new Promise((r) => setTimeout(r, 1000 * 2 ** i));
		}
	}
}

const R = 6371008.8;
const rad = Math.PI / 180;
function metres(a, b) {
	const x = (b[0] - a[0]) * rad * Math.cos(((a[1] + b[1]) / 2) * rad);
	const y = (b[1] - a[1]) * rad;
	return Math.hypot(x, y) * R;
}
const lengthOf = (coords) => coords.reduce((s, c, i) => (i ? s + metres(coords[i - 1], c) : 0), 0);
const round = (c) => [Math.round(c[0] * 1e5) / 1e5, Math.round(c[1] * 1e5) / 1e5];

function cleanName(name) {
	return name
		.replace(/ Underground Station$/i, '')
		.replace(/ \(.*?Line\)$/i, '')
		.replace(/ Station$/i, '')
		.trim();
}

console.log('Fetching geometry…');
const [geoLines, geoStations] = await Promise.all([getJson(GEO_LINES), getJson(GEO_STATIONS)]);
const geoStationById = new Map(geoStations.features.map((f) => [f.properties.id, f]));

console.log('Fetching TfL route sequences…');
const sequences = {};
for (const line of LINES) {
	sequences[line.id] = await Promise.all(
		['outbound', 'inbound'].map((dir) =>
			getJson(`https://api.tfl.gov.uk/Line/${line.id}/Route/Sequence/${dir}?serviceTypes=Regular${KEY}`),
		),
	);
}

// --- Stations --------------------------------------------------------------
const stations = {};
for (const line of LINES) {
	for (const seq of sequences[line.id]) {
		for (const branch of seq.stopPointSequences) {
			for (const sp of branch.stopPoint) {
				const geo = geoStationById.get(sp.id);
				const st = (stations[sp.id] ??= {
					id: sp.id,
					n: geo ? geo.properties.name : cleanName(sp.name),
					c: round(geo ? geo.geometry.coordinates : [sp.lon, sp.lat]),
					l: [],
					z: sp.zone || undefined,
				});
				if (!st.l.includes(line.id)) st.l.push(line.id);
			}
		}
	}
}

// --- Geometry graph ---------------------------------------------------------
// Feature metadata names the logical segment a feature belongs to, not its
// physical endpoints, and stations often sit part-way along a feature. So every
// vertex becomes a graph node (snapped to its neighbours) and we route on that.
const SNAP_M = 12;
const BRIDGE_M = 70;
const nodes = []; // [lon, lat]
const grid = new Map();
const cellOf = (c) => [Math.floor(c[0] / 0.0002), Math.floor(c[1] / 0.0001)];
function nodeAt(c) {
	const [cx, cy] = cellOf(c);
	for (let dx = -1; dx <= 1; dx++)
		for (let dy = -1; dy <= 1; dy++)
			for (const n of grid.get(`${cx + dx},${cy + dy}`) ?? []) if (metres(nodes[n], c) < SNAP_M) return n;
	nodes.push(c);
	const k = `${cx},${cy}`;
	if (!grid.has(k)) grid.set(k, []);
	grid.get(k).push(nodes.length - 1);
	return nodes.length - 1;
}

const TUBE_NAMES = new Map(LINES.map((l) => [l.geo, l.id]));
const adj = new Map(); // node -> Map(neighbour -> { len, lines:Set })
function link(u, v, lineIds, cost = 1) {
	if (u === v) return;
	for (const [x, y] of [
		[u, v],
		[v, u],
	]) {
		if (!adj.has(x)) adj.set(x, new Map());
		const m = adj.get(x);
		const l = m.get(y) ?? { len: metres(nodes[x], nodes[y]) * cost, lines: new Set() };
		for (const id of lineIds) l.lines.add(id);
		m.set(y, l);
	}
}
const endpoints = [];
for (const f of geoLines.features) {
	const ids = f.properties.lines.map((l) => TUBE_NAMES.get(l.name)).filter(Boolean);
	if (!ids.length) continue;
	const seq = f.geometry.coordinates.map(nodeAt);
	for (let i = 1; i < seq.length; i++) link(seq[i - 1], seq[i], ids);
	endpoints.push({ n: seq[0], ids, seq }, { n: seq[seq.length - 1], ids, seq });
}
// Bridge ends that dangle *for their own lines* (small gaps between features,
// T-junctions part-way along another feature).
const hasLine = (n, ids, exclude) =>
	[...(adj.get(n) ?? new Map())].some(([m, l]) => !exclude.has(m) && ids.some((id) => l.lines.has(id)));
for (const { n, ids, seq } of endpoints) {
	const own = new Set(seq);
	if (hasLine(n, ids, own)) continue;
	let best = null;
	let bestD = BRIDGE_M;
	for (const m of adj.keys()) {
		if (own.has(m) || !hasLine(m, ids, own)) continue;
		const d = metres(nodes[n], nodes[m]);
		if (d < bestD) {
			bestD = d;
			best = m;
		}
	}
	if (best !== null) link(n, best, ids, 1.5);
}

function stationNode(lineId, id) {
	const c = stations[id].c;
	let best = null;
	let bestD = 150;
	for (const [n, m] of adj) {
		if (lineId && ![...m.values()].some((l) => l.lines.has(lineId))) continue;
		const d = metres(nodes[n], c);
		if (d < bestD) {
			bestD = d;
			best = n;
		}
	}
	return best;
}

function shortestPath(lineId, fromId, toId) {
	const from = stationNode(lineId, fromId);
	const to = stationNode(lineId, toId);
	if (from === null || to === null || from === to) return null;
	const dist = new Map([[from, 0]]);
	const prev = new Map();
	const heap = [[0, from]];
	const push = (item) => {
		heap.push(item);
		for (let i = heap.length - 1; i > 0; ) {
			const p = (i - 1) >> 1;
			if (heap[p][0] <= heap[i][0]) break;
			[heap[p], heap[i]] = [heap[i], heap[p]];
			i = p;
		}
	};
	const pop = () => {
		const top = heap[0];
		const last = heap.pop();
		if (heap.length) {
			heap[0] = last;
			for (let i = 0; ; ) {
				const l = 2 * i + 1;
				const r = l + 1;
				let m = i;
				if (l < heap.length && heap[l][0] < heap[m][0]) m = l;
				if (r < heap.length && heap[r][0] < heap[m][0]) m = r;
				if (m === i) break;
				[heap[m], heap[i]] = [heap[i], heap[m]];
				i = m;
			}
		}
		return top;
	};
	while (heap.length) {
		const [d0, u] = pop();
		if (u === to) break;
		if (d0 > dist.get(u)) continue;
		for (const [v, l] of adj.get(u)) {
			if (lineId && !l.lines.has(lineId)) continue;
			const d = d0 + l.len;
			if (d < (dist.get(v) ?? Infinity)) {
				dist.set(v, d);
				prev.set(v, u);
				push([d, v]);
			}
		}
	}
	if (!prev.has(to)) return null;
	const path = [to];
	while (path[0] !== from) path.unshift(prev.get(path[0]));
	return { path, len: dist.get(to) };
}

// --- Legs between consecutive stations -------------------------------------
const legPaths = {}; // lineId -> { "A|B": node[] }
const routes = {};
const usage = new Map(); // "u-v" (u<v) -> Set(lineId)
const breakNodes = new Set();
let fallbacks = 0;
const synthetic = []; // straight-line legs: { line, a, b }
const linkKey = (u, v) => (u < v ? `${u}-${v}` : `${v}-${u}`);

for (const line of LINES) {
	const seen = new Set();
	const lineRoutes = (routes[line.id] = []);
	const lp = (legPaths[line.id] = {});
	for (const seq of sequences[line.id]) {
		for (const r of seq.orderedLineRoutes) {
			const ids = r.naptanIds.filter((id) => stations[id]);
			const sig = ids.join(',');
			if (ids.length < 2 || seen.has(sig)) continue;
			seen.add(sig);
			lineRoutes.push({ n: r.name.replace(/&harr;/g, '↔').replace(/\s+/g, ' ').trim(), d: seq.direction, s: ids });
			for (let i = 0; i < ids.length - 1; i++) {
				const a = ids[i];
				const b = ids[i + 1];
				const key = `${a}|${b}`;
				if (lp[key] !== undefined) continue;
				const direct = metres(stations[a].c, stations[b].c);
				const res = shortestPath(line.id, a, b) ?? shortestPath(null, a, b);
				if (res && res.len < direct * 2.5 + 300) {
					lp[key] = res.path;
					breakNodes.add(res.path[0]).add(res.path[res.path.length - 1]);
					for (let j = 1; j < res.path.length; j++) {
						const k = linkKey(res.path[j - 1], res.path[j]);
						if (!usage.has(k)) usage.set(k, new Set());
						usage.get(k).add(line.id);
					}
				} else {
					fallbacks++;
					console.warn(`  straight-line fallback: ${line.id} ${stations[a].n} → ${stations[b].n}`);
					lp[key] = null;
					synthetic.push({ line: line.id, a, b });
				}
			}
		}
	}
}

// --- Merge used links into shared polylines ("edges") ----------------------
const order = LINES.map((l) => l.id);
const sig = (set) => [...set].sort((a, b) => order.indexOf(a) - order.indexOf(b)).join(',');
const usedAdj = new Map();
for (const k of usage.keys()) {
	const [u, v] = k.split('-').map(Number);
	for (const [x, y] of [
		[u, v],
		[v, u],
	]) {
		if (!usedAdj.has(x)) usedAdj.set(x, []);
		usedAdj.get(x).push(y);
	}
}
const isBreak = (n) => {
	const nb = usedAdj.get(n);
	if (breakNodes.has(n) || nb.length !== 2) return true;
	return sig(usage.get(linkKey(n, nb[0]))) !== sig(usage.get(linkKey(n, nb[1])));
};
const edges = [];
const linkEdge = new Map(); // "u>v" directed -> [edgeIdx, reversed]
for (const [k] of usage) {
	if (linkEdge.has(k.replace('-', '>'))) continue;
	const [u0, v0] = k.split('-').map(Number);
	// Walk backwards from u0 to the chain start, then forwards to the end.
	let chain = [u0, v0];
	for (let prev = v0, cur = u0; !isBreak(cur); ) {
		const nxt = usedAdj.get(cur).find((n) => n !== prev);
		if (nxt === undefined || nxt === chain[chain.length - 1]) break;
		chain.unshift(nxt);
		[prev, cur] = [cur, nxt];
	}
	for (let prev = chain[chain.length - 2], cur = chain[chain.length - 1]; !isBreak(cur); ) {
		const nxt = usedAdj.get(cur).find((n) => n !== prev);
		if (nxt === undefined || nxt === chain[0]) break;
		chain.push(nxt);
		[prev, cur] = [cur, nxt];
	}
	const idx = edges.length;
	edges.push({ c: chain.map((n) => round(nodes[n])), l: sig(usage.get(k)).split(','), _n: chain });
	for (let j = 1; j < chain.length; j++) {
		linkEdge.set(`${chain[j - 1]}>${chain[j]}`, [idx, 0]);
		linkEdge.set(`${chain[j]}>${chain[j - 1]}`, [idx, 1]);
		linkEdge.set(linkKey(chain[j - 1], chain[j]).replace('-', '>'), linkEdge.get(`${chain[j - 1]}>${chain[j]}`));
	}
}
// Recompute the directed lookup cleanly (the line above is only a visited marker).
linkEdge.clear();
edges.forEach((e, idx) => {
	for (let j = 1; j < e._n.length; j++) {
		linkEdge.set(`${e._n[j - 1]}>${e._n[j]}`, [idx, 0]);
		linkEdge.set(`${e._n[j]}>${e._n[j - 1]}`, [idx, 1]);
	}
});

const legs = {};
for (const line of LINES) {
	const out = (legs[line.id] = {});
	for (const [key, path] of Object.entries(legPaths[line.id])) {
		if (!path) continue;
		const chainRefs = [];
		for (let j = 1; j < path.length; j++) {
			const ref = linkEdge.get(`${path[j - 1]}>${path[j]}`);
			const last = chainRefs[chainRefs.length - 1];
			if (!last || last[0] !== ref[0]) chainRefs.push(ref);
		}
		out[key] = chainRefs;
	}
}
for (const { line, a, b } of synthetic) {
	const k = [a, b].sort();
	let idx = edges.findIndex((e) => e._syn === k.join('~'));
	if (idx < 0) {
		idx = edges.length;
		edges.push({ c: [stations[k[0]].c, stations[k[1]].c], l: [], _syn: k.join('~') });
	}
	if (!edges[idx].l.includes(line)) edges[idx].l.push(line);
	legs[line][`${a}|${b}`] = [[idx, k[0] === a ? 0 : 1]];
}
for (const e of edges) {
	delete e._n;
	delete e._syn;
}

// Consistent line order on shared track so parallel lines don't swap lanes.
for (const e of edges) e.l.sort((a, b) => order.indexOf(a) - order.indexOf(b));
for (const s of Object.values(stations)) s.l.sort((a, b) => order.indexOf(a) - order.indexOf(b));

const network = {
	generated: new Date().toISOString(),
	lines: LINES.map(({ id, name, color }) => ({ id, name, color })),
	stations,
	edges,
	legs,
	routes,
};

await mkdir(dirname(OUT), { recursive: true });
await writeFile(OUT, JSON.stringify(network));
const kb = (JSON.stringify(network).length / 1024).toFixed(0);
console.log(
	`Wrote ${OUT}: ${Object.keys(stations).length} stations, ${edges.length} edges, ` +
		`${Object.values(routes).flat().length} routes, ${fallbacks} straight-line fallbacks, ${kb} KB`,
);
