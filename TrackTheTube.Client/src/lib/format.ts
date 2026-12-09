/** "Due", "1 min", "12 min" — the convention used on TfL platform displays. */
export function countdown(ms: number): string {
	const s = Math.round(ms / 1000);
	if (s < 30) return 'Due';
	const m = Math.round(s / 60);
	return `${Math.max(1, m)} min`;
}

export function clock(t: number): string {
	return new Date(t).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
}

export function ago(ms: number): string {
	const s = Math.max(0, Math.round(ms / 1000));
	if (s < 5) return 'just now';
	if (s < 60) return `${s}s ago`;
	const m = Math.floor(s / 60);
	return `${m} min ago`;
}

/** Severity class for TfL line status codes (10 = Good Service). */
export function severityClass(severity: number | undefined): 'good' | 'minor' | 'severe' | 'closed' | 'unknown' {
	if (severity === undefined) return 'unknown';
	if ([10, 18, 19].includes(severity)) return 'good';
	if ([1, 2, 3, 4, 5, 11, 16, 20].includes(severity)) return 'closed';
	if ([6, 7, 15].includes(severity)) return 'severe';
	return 'minor';
}
