/** Minimal TfL Unified API client. Works without a key; set VITE_TFL_APP_KEY for higher rate limits. */

const BASE = 'https://api.tfl.gov.uk';
const APP_KEY = import.meta.env.VITE_TFL_APP_KEY as string | undefined;

export interface Prediction {
	id: string;
	vehicleId: string;
	naptanId: string;
	stationName: string;
	lineId: string;
	platformName: string;
	direction?: string;
	destinationNaptanId?: string;
	destinationName?: string;
	towards?: string;
	currentLocation: string;
	timestamp: string;
	timeToStation: number;
	expectedArrival: string;
}

export interface LineStatus {
	id: string;
	severity: number;
	description: string;
	reason?: string;
}

function url(path: string): string {
	return `${BASE}${path}${APP_KEY ? `${path.includes('?') ? '&' : '?'}app_key=${APP_KEY}` : ''}`;
}

async function get<T>(path: string, signal?: AbortSignal): Promise<T> {
	const res = await fetch(url(path), { signal, cache: 'no-store' });
	if (!res.ok) throw new Error(`TfL API ${res.status}`);
	return res.json() as Promise<T>;
}

export function fetchArrivals(lineIds: string[], signal?: AbortSignal): Promise<Prediction[]> {
	return get<Prediction[]>(`/Line/${lineIds.join(',')}/Arrivals`, signal);
}

interface RawLineStatus {
	id: string;
	lineStatuses: { statusSeverity: number; statusSeverityDescription: string; reason?: string }[];
}

export async function fetchLineStatus(lineIds: string[], signal?: AbortSignal): Promise<LineStatus[]> {
	const raw = await get<RawLineStatus[]>(`/Line/${lineIds.join(',')}/Status`, signal);
	return raw.map((l) => {
		// The worst (lowest severity number) status is the headline one.
		const worst = [...l.lineStatuses].sort((a, b) => a.statusSeverity - b.statusSeverity)[0];
		return {
			id: l.id,
			severity: worst?.statusSeverity ?? 10,
			description: worst?.statusSeverityDescription ?? 'Unknown',
			reason: l.lineStatuses.find((s) => s.reason)?.reason,
		};
	});
}
