import { useEffect, useState, useSyncExternalStore } from 'react';
import type { Tracker } from '../engine/tracker';

/** Re-renders every `ms` milliseconds; returns the current time. */
export function useNow(ms = 1000): number {
	const [now, setNow] = useState(() => Date.now());
	useEffect(() => {
		const id = setInterval(() => setNow(Date.now()), ms);
		return () => clearInterval(id);
	}, [ms]);
	return now;
}

export function useTracker(tracker: Tracker) {
	return useSyncExternalStore(tracker.subscribe, tracker.getSnapshot);
}

export function useMediaQuery(query: string): boolean {
	const [matches, setMatches] = useState(() => window.matchMedia(query).matches);
	useEffect(() => {
		const mq = window.matchMedia(query);
		const on = () => setMatches(mq.matches);
		mq.addEventListener('change', on);
		return () => mq.removeEventListener('change', on);
	}, [query]);
	return matches;
}

/** useState persisted to localStorage. */
export function useStoredState<T>(key: string, initial: () => T, encode = JSON.stringify, decode = JSON.parse) {
	const [value, setValue] = useState<T>(() => {
		try {
			const raw = localStorage.getItem(key);
			return raw !== null ? (decode(raw) as T) : initial();
		} catch {
			return initial();
		}
	});
	useEffect(() => {
		try {
			localStorage.setItem(key, encode(value));
		} catch {
			// Private mode etc.: not persisting is fine.
		}
	}, [key, value, encode]);
	return [value, setValue] as const;
}
