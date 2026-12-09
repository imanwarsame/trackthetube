export type ThemeName = 'dark' | 'light';

export interface MapTheme {
	style: string;
	/** Casing drawn under every line, to separate parallel lines from each other and the map */
	casing: string;
	/** Northern line is black: give it a lighter casing on dark maps so it stays visible */
	northernCasing: string;
	stationFill: string;
	stationStroke: string;
	label: string;
	labelHalo: string;
	/** Some official colours are too dark to read on a dark map */
	lineColourOverrides: Record<string, string>;
}

export const THEMES: Record<ThemeName, MapTheme> = {
	dark: {
		style: 'https://basemaps.cartocdn.com/gl/dark-matter-gl-style/style.json',
		casing: '#0e0e0e',
		northernCasing: '#8a8f98',
		stationFill: '#ffffff',
		stationStroke: '#121417',
		label: '#e8eaed',
		labelHalo: 'rgba(10,11,13,0.9)',
		lineColourOverrides: { piccadilly: '#1c4fd6', northern: '#1a1a1a' },
	},
	light: {
		style: 'https://basemaps.cartocdn.com/gl/positron-gl-style/style.json',
		casing: '#fafaf8',
		northernCasing: '#fafaf8',
		stationFill: '#ffffff',
		stationStroke: '#1b1d21',
		label: '#1b1d21',
		labelHalo: 'rgba(255,255,255,0.95)',
		lineColourOverrides: {},
	},
};

/** Line width in pixels by zoom; lanes of parallel lines are spaced by the same amount. */
export const LINE_WIDTH_STOPS: [number, number][] = [
	[9, 1.4],
	[11, 2.2],
	[13, 3.2],
	[15, 5],
	[17, 8],
];

/** Train marker size in pixels by zoom. */
export const TRAIN_SIZE_STOPS: [number, number][] = [
	[9, 13],
	[11, 17],
	[13, 22],
	[15, 28],
	[17, 34],
];

export function interpolateStops(stops: [number, number][], z: number): number {
	if (z <= stops[0][0]) return stops[0][1];
	for (let i = 1; i < stops.length; i++) {
		if (z <= stops[i][0]) {
			const [z0, v0] = stops[i - 1];
			const [z1, v1] = stops[i];
			return v0 + ((v1 - v0) * (z - z0)) / (z1 - z0);
		}
	}
	return stops[stops.length - 1][1];
}
