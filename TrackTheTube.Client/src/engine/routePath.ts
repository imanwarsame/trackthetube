import type { LonLat, Network } from '../data/network';
import { bearingXY, toLonLat, toXY } from './geo';

export interface PathPoint {
	lonLat: LonLat;
	/** Bearing of travel, degrees clockwise from north */
	bearing: number;
	/** Edge the point is on, and whether travel runs against the edge's stored direction */
	edge: number;
	reversed: boolean;
}

/**
 * The real track geometry of one route (an ordered list of stations on a line),
 * flattened into a single polyline with cumulative distances, so that a train
 * can be placed by "metres travelled along the route".
 */
export class RoutePath {
	readonly key: string;
	readonly stations: string[];
	/** Distance along the path of each station, aligned with `stations` */
	readonly stationDist: number[];
	readonly length: number;

	private xs: Float64Array;
	private ys: Float64Array;
	private cum: Float64Array;
	/** For each segment i (point i -> i+1): edge index and reversed flag */
	private segEdge: Int32Array;
	private segRev: Uint8Array;

	constructor(network: Network, lineId: string, stations: string[]) {
		this.key = `${lineId}:${stations.join(',')}`;
		this.stations = stations;
		const xs: number[] = [];
		const ys: number[] = [];
		const segEdge: number[] = [];
		const segRev: number[] = [];
		const stationPoint: number[] = [];
		const legs = network.legs[lineId];

		const push = (c: LonLat, edge: number, rev: boolean) => {
			const [x, y] = toXY(c);
			const n = xs.length;
			if (n && Math.abs(xs[n - 1] - x) < 0.01 && Math.abs(ys[n - 1] - y) < 0.01) return;
			if (n) {
				segEdge.push(edge);
				segRev.push(rev ? 1 : 0);
			}
			xs.push(x);
			ys.push(y);
		};

		for (let i = 0; i < stations.length; i++) {
			if (i === 0) {
				const first = legs[`${stations[0]}|${stations[1]}`]?.[0];
				const e = first ? network.edges[first[0]].c : [network.stations[stations[0]].c];
				push(first?.[1] ? e[e.length - 1] : e[0], first?.[0] ?? -1, !!first?.[1]);
				stationPoint.push(0);
				continue;
			}
			const chain = legs[`${stations[i - 1]}|${stations[i]}`];
			if (chain) {
				for (const [edgeIdx, rev] of chain) {
					const c = network.edges[edgeIdx].c;
					if (rev) for (let k = c.length - 1; k >= 0; k--) push(c[k], edgeIdx, true);
					else for (let k = 0; k < c.length; k++) push(c[k], edgeIdx, false);
				}
			} else {
				push(network.stations[stations[i]].c, -1, false);
			}
			stationPoint.push(xs.length - 1);
		}

		this.xs = Float64Array.from(xs);
		this.ys = Float64Array.from(ys);
		this.segEdge = Int32Array.from(segEdge);
		this.segRev = Uint8Array.from(segRev);
		this.cum = new Float64Array(xs.length);
		for (let i = 1; i < xs.length; i++) {
			this.cum[i] = this.cum[i - 1] + Math.hypot(xs[i] - xs[i - 1], ys[i] - ys[i - 1]);
		}
		this.length = this.cum[xs.length - 1] ?? 0;
		this.stationDist = stationPoint.map((p) => this.cum[p]);
	}

	/** Index of the segment containing distance d (binary search). */
	private segmentAt(d: number): number {
		const cum = this.cum;
		let lo = 0;
		let hi = cum.length - 1;
		while (hi - lo > 1) {
			const mid = (lo + hi) >> 1;
			if (cum[mid] <= d) lo = mid;
			else hi = mid;
		}
		return lo;
	}

	private xyAt(d: number): [number, number, number] {
		const n = this.xs.length;
		if (n === 1) return [this.xs[0], this.ys[0], 0];
		const clamped = Math.max(0, Math.min(this.length, d));
		const i = Math.min(this.segmentAt(clamped), n - 2);
		const segLen = this.cum[i + 1] - this.cum[i];
		const t = segLen > 0 ? (clamped - this.cum[i]) / segLen : 0;
		return [this.xs[i] + (this.xs[i + 1] - this.xs[i]) * t, this.ys[i] + (this.ys[i + 1] - this.ys[i]) * t, i];
	}

	pointAt(d: number): PathPoint {
		const [x, y, i] = this.xyAt(d);
		// Bearing from a short look-behind/look-ahead window smooths kinks in the geometry.
		const [ax, ay] = this.xyAt(d - 25);
		const [bx, by] = this.xyAt(d + 25);
		const seg = Math.min(i, this.segEdge.length - 1);
		return {
			lonLat: toLonLat(x, y),
			bearing: bearingXY(bx - ax, by - ay),
			edge: seg >= 0 ? this.segEdge[seg] : -1,
			reversed: seg >= 0 ? this.segRev[seg] === 1 : false,
		};
	}

	lonLatAt(d: number): LonLat {
		const [x, y] = this.xyAt(d);
		return toLonLat(x, y);
	}

	/** Distance along the path of the point nearest to `c`, and how far away it is. */
	project(c: LonLat): { dist: number; offset: number } {
		const [px, py] = toXY(c);
		let best = { dist: 0, offset: Infinity };
		for (let i = 0; i < this.xs.length - 1; i++) {
			const ax = this.xs[i];
			const ay = this.ys[i];
			const dx = this.xs[i + 1] - ax;
			const dy = this.ys[i + 1] - ay;
			const len2 = dx * dx + dy * dy;
			const t = len2 > 0 ? Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / len2)) : 0;
			const off = Math.hypot(ax + dx * t - px, ay + dy * t - py);
			if (off < best.offset) best = { dist: this.cum[i] + Math.sqrt(len2) * t, offset: off };
		}
		return best;
	}
}

/** Caches RoutePath objects, which are built lazily the first time a train uses a route. */
export class RoutePathCache {
	private cache = new Map<string, RoutePath>();
	private network: Network;

	constructor(network: Network) {
		this.network = network;
	}

	get(lineId: string, stations: string[]): RoutePath {
		const key = `${lineId}:${stations.join(',')}`;
		let p = this.cache.get(key);
		if (!p) {
			p = new RoutePath(this.network, lineId, stations);
			this.cache.set(key, p);
		}
		return p;
	}
}
