import { useEffect, useRef, useState } from 'react';
import maplibregl, { type Map as MlMap } from 'maplibre-gl';
import { MapboxOverlay } from '@deck.gl/mapbox';
import { IconLayer } from '@deck.gl/layers';
import 'maplibre-gl/dist/maplibre-gl.css';
import type { Network } from '../data/network';
import type { LiveTrain, Tracker } from '../engine/tracker';
import type { Selection } from '../types';
import { addNetworkLayers, applyLineFilter, highlightStation, lineColour, STATION_LAYER } from './networkLayers';
import { interpolateStops, LINE_WIDTH_STOPS, THEMES, TRAIN_SIZE_STOPS, type ThemeName } from './theme';
import { haloIcon, trainIcon } from './trainIcons';

export interface MapApi {
	flyTo(lonLat: [number, number], zoom?: number): void;
	zoomBy(delta: number): void;
	resetNorth(): void;
	onBearing(fn: (bearing: number) => void): () => void;
}

interface Props {
	network: Network;
	tracker: Tracker;
	theme: ThemeName;
	visibleLines: Set<string>;
	selection: Selection;
	follow: boolean;
	onSelect: (s: Selection) => void;
	onFollowChange: (follow: boolean) => void;
	onReady: (api: MapApi) => void;
	/** Where to open instead of central London (e.g. the user's home station). */
	initialView?: { center: [number, number]; zoom: number };
}

interface TrainDatum {
	id: string;
	position: [number, number];
	angle: number;
	offset: [number, number];
	icon: ReturnType<typeof trainIcon>;
	colour: string;
	opacity: number;
	train: LiveTrain;
}

interface Hover {
	x: number;
	y: number;
	train: LiveTrain;
}

const LONDON: [number, number] = [-0.118, 51.509];

export default function MapView(props: Props) {
	const container = useRef<HTMLDivElement>(null);
	const mapRef = useRef<MlMap | null>(null);
	const overlayRef = useRef<MapboxOverlay | null>(null);
	const propsRef = useRef(props);
	propsRef.current = props;
	const [hover, setHover] = useState<Hover | null>(null);

	// --- Create the map once ---------------------------------------------------
	useEffect(() => {
		const { network, theme, initialView } = propsRef.current;
		const small = window.innerWidth < 720;
		const map = new maplibregl.Map({
			container: container.current!,
			style: THEMES[theme].style,
			center: initialView?.center ?? LONDON,
			zoom: initialView ? initialView.zoom - (small ? 0.3 : 0) : small ? 11 : 12.2,
			minZoom: 8.5,
			maxZoom: 18,
			maxBounds: [
				[-1.2, 51.15],
				[0.75, 51.85],
			],
			attributionControl: { compact: true },
			dragRotate: true,
			pitchWithRotate: false,
			fadeDuration: 150,
		});
		mapRef.current = map;
		map.touchZoomRotate.disableRotation();
		// Keep an initial focus point clear of the panels, as flyTo does.
		if (initialView) map.jumpTo({ center: initialView.center, padding: panelPadding() });

		const overlay = new MapboxOverlay({ interleaved: false, layers: [] });
		overlayRef.current = overlay;
		map.addControl(overlay);

		let styleTheme = theme;
		map.on('style.load', () => {
			const t = THEMES[styleTheme];
			addNetworkLayers(map, network, t);
			const p = propsRef.current;
			applyLineFilter(map, p.visibleLines, focusLineOf(p));
			highlightStation(map, p.selection?.kind === 'station' ? p.selection.id : null);
		});
		(map as MlMap & { __setTheme?: (t: ThemeName) => void }).__setTheme = (t: ThemeName) => {
			if (t === styleTheme) return;
			styleTheme = t;
			map.setStyle(THEMES[t].style, { diff: false });
		};

		// Selection: trains (deck) take priority over stations (maplibre).
		map.on('click', (e) => {
			const picked = overlay.pickObject({ x: e.point.x, y: e.point.y, radius: 6, layerIds: ['trains'] });
			if (picked?.object) {
				propsRef.current.onSelect({ kind: 'train', id: (picked.object as TrainDatum).id });
				return;
			}
			const st = map.queryRenderedFeatures(
				[
					[e.point.x - 6, e.point.y - 6],
					[e.point.x + 6, e.point.y + 6],
				],
				{ layers: [STATION_LAYER] },
			)[0];
			if (st) propsRef.current.onSelect({ kind: 'station', id: st.properties.id as string });
			else propsRef.current.onSelect(null);
		});

		let hoverQueued = false;
		map.on('mousemove', (e) => {
			if (hoverQueued) return;
			hoverQueued = true;
			requestAnimationFrame(() => {
				hoverQueued = false;
				const picked = overlay.pickObject({ x: e.point.x, y: e.point.y, radius: 6, layerIds: ['trains'] });
				const train = (picked?.object as TrainDatum | undefined)?.train;
				const overStation =
					!train && map.getLayer(STATION_LAYER)
						? map.queryRenderedFeatures(e.point, { layers: [STATION_LAYER] }).length > 0
						: false;
				map.getCanvas().style.cursor = train || overStation ? 'pointer' : '';
				setHover(train ? { x: e.point.x, y: e.point.y, train } : null);
			});
		});
		map.on('mouseout', () => setHover(null));
		map.on('dragstart', () => {
			if (propsRef.current.follow) propsRef.current.onFollowChange(false);
		});

		const bearingListeners = new Set<(b: number) => void>();
		map.on('rotate', () => bearingListeners.forEach((fn) => fn(map.getBearing())));
		propsRef.current.onReady({
			flyTo: (lonLat, zoom) =>
				map.flyTo({
					center: lonLat,
					zoom: Math.max(map.getZoom(), zoom ?? 14),
					padding: panelPadding(),
					speed: 1.6,
					essential: true,
				}),
			zoomBy: (d) => map.easeTo({ zoom: map.getZoom() + d, duration: 250 }),
			resetNorth: () => map.easeTo({ bearing: 0, pitch: 0, duration: 400 }),
			onBearing: (fn) => {
				bearingListeners.add(fn);
				return () => bearingListeners.delete(fn);
			},
		});

		// --- Render loop: runs outside React ---------------------------------------
		let raf = 0;
		const data: TrainDatum[] = [];
		const loop = () => {
			raf = requestAnimationFrame(loop);
			const now = Date.now();
			const p = propsRef.current;
			const t = THEMES[styleTheme];
			const z = map.getZoom();
			const size = interpolateStops(TRAIN_SIZE_STOPS, z);
			const laneW = interpolateStops(LINE_WIDTH_STOPS, z);
			const selectedId = p.selection?.kind === 'train' ? p.selection.id : null;
			const focusLine = focusLineOf(p);
			const outline = '#ffffff';

			data.length = 0;
			let selected: TrainDatum | null = null;
			for (const train of p.tracker.frame(now)) {
				const lineId = train.info.lineId;
				if (!p.visibleLines.has(lineId) && train.id !== selectedId) continue;
				// Screen-space heading, so rotation is right whatever the map bearing.
				const a = map.project(train.lonLat);
				const b = map.project(train.path.lonLatAt(train.dist + 15));
				let sx = b.x - a.x;
				let sy = b.y - a.y;
				const len = Math.hypot(sx, sy);
				if (len < 1e-6) {
					const r = ((train.bearing - map.getBearing()) * Math.PI) / 180;
					sx = Math.sin(r);
					sy = -Math.cos(r);
				} else {
					sx /= len;
					sy /= len;
				}
				// Left-hand running: offset each direction to its own side of the track, and onto
				// this line's lane where several lines share the track.
				const edge = train.edge >= 0 ? p.network.edges[train.edge] : null;
				const lane = edge && edge.l.length > 1 ? edge.l.indexOf(lineId) - (edge.l.length - 1) / 2 : 0;
				const toRight = (train.reversed ? -1 : 1) * lane * laneW;
				const toLeft = size * 0.3 - toRight;
				const isSelected = train.id === selectedId;
				const dim = focusLine && lineId !== focusLine ? 0.35 : 1;
				const colour = lineColour(p.network, t, lineId);
				const d: TrainDatum = {
					id: train.id,
					position: train.lonLat,
					angle: -((Math.atan2(sx, -sy) * 180) / Math.PI),
					offset: [sy * toLeft, -sx * toLeft],
					icon: trainIcon(colour, outline),
					colour,
					opacity: train.opacity * dim,
					train,
				};
				if (isSelected) selected = d;
				else data.push(d);
			}
			if (selected) data.push(selected); // draw on top

			if (selected && p.follow) map.jumpTo({ center: selected.train.lonLat, padding: panelPadding() });

			// Breathing glow under the selected train. It is an icon with the same pixel offset as
			// the train, so it stays centred on the marker rather than on the track centreline.
			const pulse = 0.5 + 0.5 * Math.sin(now / 420);
			overlay.setProps({
				layers: [
					new IconLayer<TrainDatum>({
						id: 'selected-halo',
						data: selected ? [selected] : [],
						billboard: true,
						sizeUnits: 'pixels',
						getIcon: (d) => haloIcon(d.colour),
						getPosition: (d) => d.position,
						getPixelOffset: (d) => d.offset,
						getSize: size * (1.45 + 0.25 * pulse),
						getColor: (d) => [255, 255, 255, Math.round(255 * d.opacity * (0.75 + 0.25 * (1 - pulse)))],
						updateTriggers: { getPosition: now, getPixelOffset: now, getSize: now, getColor: now },
						parameters: { depthCompare: 'always' },
					}),
					new IconLayer<TrainDatum>({
						id: 'trains',
						data: [...data],
						pickable: true,
						billboard: true,
						sizeUnits: 'pixels',
						getSize: (d) => (d.id === selectedId ? size * 1.3 : size),
						getIcon: (d) => d.icon,
						getPosition: (d) => d.position,
						getAngle: (d) => d.angle,
						getPixelOffset: (d) => d.offset,
						getColor: (d) => [255, 255, 255, Math.round(255 * d.opacity)],
						alphaCutoff: 0.05,
						updateTriggers: {
							getPosition: now,
							getAngle: now,
							getPixelOffset: now,
							getColor: now,
							getSize: [size, selectedId],
						},
						parameters: { depthCompare: 'always' },
					}),
				],
			});
		};
		raf = requestAnimationFrame(loop);

		return () => {
			cancelAnimationFrame(raf);
			map.remove();
			mapRef.current = null;
		};
	}, []);

	// --- React to prop changes ---------------------------------------------------
	useEffect(() => {
		const map = mapRef.current as (MlMap & { __setTheme?: (t: ThemeName) => void }) | null;
		map?.__setTheme?.(props.theme);
	}, [props.theme]);

	useEffect(() => {
		const map = mapRef.current;
		if (map?.isStyleLoaded()) applyLineFilter(map, props.visibleLines, focusLineOf(props));
	}, [props.visibleLines, props.selection]); // eslint-disable-line react-hooks/exhaustive-deps

	useEffect(() => {
		const map = mapRef.current;
		if (map?.isStyleLoaded()) highlightStation(map, props.selection?.kind === 'station' ? props.selection.id : null);
	}, [props.selection]);

	return (
		<div className='map-wrap'>
			<div ref={container} className='map' />
			{hover && <TrainTooltip hover={hover} network={props.network} />}
		</div>
	);
}

/** Keep the focus point clear of the floating panels (bottom sheet on phones, side panels on desktop). */
function panelPadding() {
	const w = window.innerWidth;
	const h = window.innerHeight;
	if (w <= 720) return { top: 40, bottom: Math.round(h * 0.5), left: 0, right: 0 };
	return { top: 0, bottom: 0, left: w > 1100 ? 350 : 0, right: 370 };
}

function focusLineOf(p: Props): string | null {
	if (p.selection?.kind !== 'train') return null;
	return p.tracker.getTrain(p.selection.id)?.info.lineId ?? null;
}

function TrainTooltip({ hover, network }: { hover: Hover; network: Network }) {
	const { train } = hover;
	const line = network.lines.find((l) => l.id === train.info.lineId);
	return (
		<div className='tooltip' style={{ transform: `translate(${hover.x + 14}px, ${hover.y + 14}px)` }}>
			<span className='dot' style={{ background: line?.color }} />
			<div>
				<strong>{line?.name}</strong>
				<span>{train.info.destination ? `to ${train.info.destination}` : 'Destination not shown'}</span>
			</div>
		</div>
	);
}
