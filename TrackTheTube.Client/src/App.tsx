import { useCallback, useEffect, useMemo, useState } from 'react';
import { loadNetwork, type Network } from './data/network';
import { Tracker } from './engine/tracker';
import { useMediaQuery, useStoredState, useTracker } from './lib/hooks';
import MapView, { type MapApi } from './map/MapView';
import type { ThemeName } from './map/theme';
import type { Selection } from './types';
import DetailCard from './ui/DetailCard';
import MadeBy from './ui/MadeBy';
import MapControls from './ui/MapControls';
import Sidebar from './ui/Sidebar';

export default function App() {
	const [network, setNetwork] = useState<Network | null>(null);
	const [error, setError] = useState<string | null>(null);

	useEffect(() => {
		loadNetwork().then(setNetwork, (e: Error) => setError(e.message));
	}, []);

	if (error) {
		return (
			<div className='splash'>
				<p>Couldn’t load the Underground map: {error}</p>
				<button className='btn' onClick={() => location.reload()}>
					Try again
				</button>
			</div>
		);
	}
	if (!network) {
		return (
			<div className='splash'>
				<div className='roundel big' aria-hidden>
					<span />
				</div>
				<p>Loading the Underground…</p>
			</div>
		);
	}
	return <Tracking network={network} />;
}

function Tracking({ network }: { network: Network }) {
	const tracker = useMemo(() => new Tracker(network), [network]);
	const snapshot = useTracker(tracker);
	const [api, setApi] = useState<MapApi | null>(null);
	// Optional home station: the app opens zoomed in on it with its departure board showing.
	const [storedHome, setHome] = useStoredState<string | null>('ttt.home', () => null);
	const home = storedHome && network.stations[storedHome] ? storedHome : null;
	const [selection, setSelection] = useState<Selection>(() => (home ? { kind: 'station', id: home } : null));
	const [initialView] = useState(() => (home ? { center: network.stations[home].c, zoom: 14.5 } : undefined));
	const [follow, setFollow] = useState(false);
	const [sheetExpanded, setSheetExpanded] = useState(false);
	const mobile = useMediaQuery('(max-width: 720px)');
	const [theme, setTheme] = useStoredState<ThemeName>('ttt.theme', () =>
		window.matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark',
	);
	const allLines = useMemo(() => network.lines.map((l) => l.id), [network]);
	const [visibleList, setVisibleList] = useStoredState<string[]>('ttt.lines', () => allLines);
	const visibleLines = useMemo(() => new Set(visibleList.filter((l) => allLines.includes(l))), [visibleList, allLines]);

	useEffect(() => {
		tracker.start();
		if (import.meta.env.DEV) (window as unknown as { __tracker: Tracker }).__tracker = tracker;
		return () => tracker.stop();
	}, [tracker]);

	useEffect(() => {
		document.documentElement.dataset.theme = theme;
	}, [theme]);

	const select = useCallback(
		(s: Selection) => {
			setSelection(s);
			if (s?.kind !== 'train') setFollow(false);
			if (s?.kind === 'station') api?.flyTo(network.stations[s.id].c, 14);
			if (s?.kind === 'train') {
				const t = tracker.getTrain(s.id);
				if (t) api?.flyTo(t.lonLat, 13.5);
			}
		},
		[api, network, tracker],
	);

	// Keyboard: "/" to search, Escape to clear the selection.
	useEffect(() => {
		const onKey = (e: KeyboardEvent) => {
			const typing = e.target instanceof HTMLInputElement;
			if (e.key === '/' && !typing) {
				e.preventDefault();
				setSheetExpanded(true);
				document.getElementById('station-search')?.focus();
			} else if (e.key === 'Escape' && !typing) {
				setSelection(null);
				setFollow(false);
			}
		};
		window.addEventListener('keydown', onKey);
		return () => window.removeEventListener('keydown', onKey);
	}, []);

	const showSidebar = !(mobile && selection);

	return (
		<div className='app'>
			<MapView
				network={network}
				tracker={tracker}
				theme={theme}
				visibleLines={visibleLines}
				selection={selection}
				follow={follow}
				onSelect={(s) => {
					setSelection(s);
					if (s?.kind !== 'train') setFollow(false);
				}}
				onFollowChange={setFollow}
				onReady={setApi}
				initialView={initialView}
			/>
			{showSidebar && (
				<Sidebar
					network={network}
					tracker={tracker}
					snapshot={snapshot}
					visibleLines={visibleLines}
					onVisibleLines={(s) => setVisibleList([...s])}
					onPickStation={(id) => {
						select({ kind: 'station', id });
						setSheetExpanded(false);
					}}
					home={home}
					onGoHome={() => home && select({ kind: 'station', id: home })}
					onClearHome={() => setHome(null)}
					sheet={mobile}
					expanded={!mobile || sheetExpanded}
					onExpandedChange={setSheetExpanded}
				/>
			)}
			{selection && (
				<DetailCard
					key={`${selection.kind}:${selection.id}`}
					sheet={mobile}
					home={home}
					onHome={setHome}
					network={network}
					tracker={tracker}
					selection={selection}
					follow={follow}
					onFollow={setFollow}
					onSelect={select}
					onClose={() => {
						setSelection(null);
						setFollow(false);
					}}
				/>
			)}
			<MapControls api={api} theme={theme} onTheme={setTheme} />
			<MadeBy />
		</div>
	);
}
