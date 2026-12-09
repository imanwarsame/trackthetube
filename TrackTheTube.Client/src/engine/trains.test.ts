import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { Network } from '../data/network';
import type { Prediction } from '../data/tfl';
import { RoutePathCache } from './routePath';
import { buildTrains, describeAt, distanceAt, parseLocation, sameStation } from './trains';

const network: Network = JSON.parse(readFileSync(new URL('../../public/data/network.json', import.meta.url), 'utf8'));
const predictions: Prediction[] = JSON.parse(readFileSync(new URL('./__fixtures__/arrivals.json', import.meta.url), 'utf8'));

describe('parseLocation', () => {
	it('understands the forms TfL uses', () => {
		expect(parseLocation('At Euston Platform 4')).toEqual({ kind: 'at', a: 'Euston' });
		expect(parseLocation('At Kings Cross P7')).toEqual({ kind: 'at', a: 'Kings Cross' });
		expect(parseLocation('Between Finsbury Park and Highbury')).toEqual({ kind: 'moving', a: 'Finsbury Park', b: 'Highbury' });
		expect(parseLocation('Left Bond Street')).toEqual({ kind: 'moving', a: 'Bond Street' });
		expect(parseLocation('Leaving Finchley Central on the Southbound road')).toEqual({ kind: 'moving', a: 'Finchley Central' });
		expect(parseLocation('Approaching Parsons Green Platform 2o')).toEqual({ kind: 'approaching', b: 'Parsons Green' });
		expect(parseLocation('At Platform').kind).toBe('unknown');
		expect(parseLocation('Harrow & Wealdstone Siding').kind).toBe('unknown');
	});
});

describe('sameStation', () => {
	it('matches the abbreviated names TfL uses in location text', () => {
		expect(sameStation("King's Cross St. Pancras", 'Kings Cross')).toBe(true);
		expect(sameStation('Highbury & Islington', 'Highbury')).toBe(true);
		expect(sameStation('Heathrow Terminals 2 & 3', 'Heathrow Terminal 2,3')).toBe(true);
		expect(sameStation("Earl's Court", 'Earls Court')).toBe(true);
		expect(sameStation('Bank', 'Barking')).toBe(false);
	});
});

describe('buildTrains on recorded TfL data', () => {
	const trains = buildTrains(predictions, network, new RoutePathCache(network), 0);
	const vehicles = new Set(predictions.map((p) => `${p.lineId}|${p.vehicleId}`));

	it('places nearly every train', () => {
		expect(trains.length).toBeGreaterThanOrEqual(vehicles.size * 0.95);
	});

	it('never moves a train backwards along its route', () => {
		for (const t of trains) {
			let prev = -Infinity;
			for (let s = -60; s <= 1800; s += 2) {
				const d = distanceAt(t.timeline, t.observedAt + s * 1000);
				expect(d).toBeGreaterThanOrEqual(prev - 1e-6);
				prev = d;
			}
		}
	});

	it('never moves faster than a tube train can', () => {
		for (const t of trains) {
			for (let s = 0; s <= 1800; s += 1) {
				const a = distanceAt(t.timeline, t.observedAt + s * 1000);
				const b = distanceAt(t.timeline, t.observedAt + (s + 1) * 1000);
				expect(b - a).toBeLessThan(40); // m/s; tube top speed is ~28 m/s
			}
		}
	});

	it('agrees with the location TfL reported when it names a stop on the route', () => {
		let checked = 0;
		for (const t of trains) {
			const loc = parseLocation(t.currentLocation);
			if (loc.kind === 'unknown') continue;
			const d = describeAt(t.timeline, t.observedAt);
			const near = [d.from, d.to ?? d.from].map((i) => network.stations[t.timeline.route.s[i]].n);
			const named = loc.kind === 'approaching' ? [loc.b] : loc.kind === 'moving' ? [loc.a, loc.b ?? ''] : [loc.a];
			const onRoute = named.filter((n) => n && t.timeline.route.s.some((id) => sameStation(network.stations[id].n, n)));
			if (!onRoute.length) continue; // passing through a station it doesn't call at
			checked++;
			expect(onRoute.some((n) => near.some((s) => sameStation(s, n)))).toBe(true);
		}
		expect(checked).toBeGreaterThan(40);
	});

	it('keeps each train on real track (every leg has geometry)', () => {
		for (const t of trains) {
			const s = t.timeline.route.s;
			for (let i = 1; i < s.length; i++) expect(network.legs[t.lineId][`${s[i - 1]}|${s[i]}`]).toBeTruthy();
		}
	});
});
