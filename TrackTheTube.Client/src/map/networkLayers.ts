import type { ExpressionSpecification, Map as MlMap } from 'maplibre-gl';
import type { Network } from '../data/network';
import { LINE_WIDTH_STOPS, type MapTheme } from './theme';

export const LINE_LAYER = 'tube-lines';
const CASING_LAYER = 'tube-lines-casing';
export const STATION_LAYER = 'tube-stations';
const STATION_SELECTED_LAYER = 'tube-station-selected';
const LABEL_LAYER = 'tube-station-labels';

const byZoom = (scale: (v: number) => ExpressionSpecification | number): ExpressionSpecification =>
	['interpolate', ['linear'], ['zoom'], ...LINE_WIDTH_STOPS.flatMap(([z, w]) => [z, scale(w)])] as ExpressionSpecification;

export function lineColour(network: Network, theme: MapTheme, lineId: string): string {
	return theme.lineColourOverrides[lineId] ?? network.lines.find((l) => l.id === lineId)?.color ?? '#888';
}

function edgeFeatures(network: Network, theme: MapTheme): GeoJSON.FeatureCollection {
	const features: GeoJSON.Feature[] = [];
	network.edges.forEach((e) => {
		e.l.forEach((line, i) => {
			features.push({
				type: 'Feature',
				properties: { line, color: lineColour(network, theme, line), lane: i - (e.l.length - 1) / 2 },
				geometry: { type: 'LineString', coordinates: e.c },
			});
		});
	});
	return { type: 'FeatureCollection', features };
}

function stationFeatures(network: Network): GeoJSON.FeatureCollection {
	return {
		type: 'FeatureCollection',
		features: Object.values(network.stations).map((s) => ({
			type: 'Feature',
			properties: { id: s.id, name: s.n, lines: s.l.join(','), interchange: s.l.length > 1 },
			geometry: { type: 'Point', coordinates: s.c },
		})),
	};
}

/** Adds the Underground network to the base map. Safe to call again after a style change. */
export function addNetworkLayers(map: MlMap, network: Network, theme: MapTheme) {
	if (map.getSource('tube-edges')) return;
	// Draw above every basemap layer that isn't a label (base styles interleave labels
	// with roads and buildings, which would otherwise chop the lines up).
	const layers = map.getStyle().layers;
	let lastShape = -1;
	layers.forEach((l, i) => {
		if (l.type !== 'symbol') lastShape = i;
	});
	const firstSymbol = layers[lastShape + 1]?.id;

	map.addSource('tube-edges', { type: 'geojson', data: edgeFeatures(network, theme) });
	map.addSource('tube-stations', { type: 'geojson', data: stationFeatures(network) });

	const offset = byZoom((w) => ['*', ['get', 'lane'], w] as ExpressionSpecification);
	map.addLayer(
		{
			id: CASING_LAYER,
			type: 'line',
			source: 'tube-edges',
			layout: { 'line-join': 'round', 'line-cap': 'round' },
			paint: {
				'line-color': ['case', ['==', ['get', 'line'], 'northern'], theme.northernCasing, theme.casing],
				'line-width': byZoom((w) => w + 1.6),
				'line-offset': offset,
			},
		},
		firstSymbol,
	);
	map.addLayer(
		{
			id: LINE_LAYER,
			type: 'line',
			source: 'tube-edges',
			layout: { 'line-join': 'round', 'line-cap': 'round' },
			paint: {
				'line-color': ['get', 'color'],
				'line-width': byZoom((w) => w),
				'line-offset': offset,
			},
		},
		firstSymbol,
	);

	const radius = (base: number, inter: number): ExpressionSpecification => [
		'interpolate',
		['linear'],
		['zoom'],
		9,
		['case', ['get', 'interchange'], inter * 0.45, base * 0.4],
		13,
		['case', ['get', 'interchange'], inter, base],
		17,
		['case', ['get', 'interchange'], inter * 1.9, base * 1.8],
	];
	map.addLayer({
		id: STATION_SELECTED_LAYER,
		type: 'circle',
		source: 'tube-stations',
		filter: ['==', ['get', 'id'], ''],
		paint: {
			'circle-radius': radius(11, 13),
			'circle-color': 'rgba(127,127,127,0.18)',
			'circle-stroke-color': theme.label,
			'circle-stroke-width': 2,
		},
	});
	map.addLayer({
		id: STATION_LAYER,
		type: 'circle',
		source: 'tube-stations',
		paint: {
			'circle-radius': radius(3.2, 4.6),
			'circle-color': theme.stationFill,
			'circle-stroke-color': theme.stationStroke,
			'circle-stroke-width': ['interpolate', ['linear'], ['zoom'], 9, 0.8, 13, 1.6, 17, 2.6],
		},
	});
	map.addLayer({
		id: LABEL_LAYER,
		type: 'symbol',
		source: 'tube-stations',
		minzoom: 11,
		filter: ['any', ['get', 'interchange'], ['>=', ['zoom'], 12.5]],
		layout: {
			'text-field': ['get', 'name'],
			'text-font': ['Montserrat SemiBold'],
			'text-size': ['interpolate', ['linear'], ['zoom'], 11, 10.5, 14, 12.5, 17, 15],
			'text-variable-anchor': ['left', 'right', 'top', 'bottom'],
			'text-radial-offset': ['interpolate', ['linear'], ['zoom'], 11, 0.6, 15, 0.9],
			'text-justify': 'auto',
			'text-max-width': 9,
			'text-padding': 3,
		},
		paint: {
			'text-color': theme.label,
			'text-halo-color': theme.labelHalo,
			'text-halo-width': 1.6,
			'text-halo-blur': 0.4,
		},
	});
}

/** Show only the selected lines; emphasise one line (e.g. the selected train's) if given. */
export function applyLineFilter(map: MlMap, visible: Set<string>, focusLine: string | null) {
	if (!map.getLayer(LINE_LAYER)) return;
	const list = ['literal', [...visible]] as ExpressionSpecification;
	const filter = ['in', ['get', 'line'], list] as ExpressionSpecification;
	map.setFilter(LINE_LAYER, filter);
	map.setFilter(CASING_LAYER, filter);
	map.setPaintProperty(
		LINE_LAYER,
		'line-opacity',
		focusLine ? ['case', ['==', ['get', 'line'], focusLine], 1, 0.22] : 1,
	);
	// Stations: dim ones not served by any visible line.
	const served = ['any', ...[...visible].map((l) => ['in', l, ['get', 'lines']])] as ExpressionSpecification;
	const opacity = visible.size ? (['case', served, 1, 0.25] as ExpressionSpecification) : 0.25;
	map.setPaintProperty(STATION_LAYER, 'circle-opacity', opacity);
	map.setPaintProperty(STATION_LAYER, 'circle-stroke-opacity', opacity);
}

export function highlightStation(map: MlMap, stationId: string | null) {
	if (!map.getLayer(STATION_SELECTED_LAYER)) return;
	map.setFilter(STATION_SELECTED_LAYER, ['==', ['get', 'id'], stationId ?? '']);
}
