import type { LonLat } from '../data/network';

/**
 * Local equirectangular projection centred on London. Over the extent of the
 * Underground (~60 km) the error is well under 0.1%, which is plenty for
 * distances along track.
 */
const ORIGIN_LAT = 51.5;
const R = 6371008.8;
const RAD = Math.PI / 180;
const KX = R * RAD * Math.cos(ORIGIN_LAT * RAD);
const KY = R * RAD;

export function toXY(c: LonLat): [number, number] {
	return [c[0] * KX, c[1] * KY];
}

export function toLonLat(x: number, y: number): LonLat {
	return [x / KX, y / KY];
}

export function distance(a: LonLat, b: LonLat): number {
	return Math.hypot((b[0] - a[0]) * KX, (b[1] - a[1]) * KY);
}

/** Initial bearing in degrees clockwise from north, from planar coordinates. */
export function bearingXY(dx: number, dy: number): number {
	return (Math.atan2(dx, dy) / RAD + 360) % 360;
}
