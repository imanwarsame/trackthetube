import { useMemo, useRef, useState, type KeyboardEvent } from 'react';
import type { Network, Station } from '../data/network';
import type { Tracker, TrackerSnapshot } from '../engine/tracker';
import { normaliseName } from '../engine/trains';
import { ago, severityClass } from '../lib/format';
import { useNow } from '../lib/hooks';
import { Icon } from './Icon';
import { useBottomSheet } from './useBottomSheet';

interface Props {
	network: Network;
	tracker: Tracker;
	snapshot: TrackerSnapshot;
	visibleLines: Set<string>;
	onVisibleLines: (s: Set<string>) => void;
	onPickStation: (id: string) => void;
	home: string | null;
	onGoHome: () => void;
	onClearHome: () => void;
	/** Phones: behave as a draggable bottom sheet */
	sheet: boolean;
	expanded: boolean;
	onExpandedChange: (expanded: boolean) => void;
}

export default function Sidebar(p: Props) {
	const ref = useBottomSheet<HTMLElement>({ enabled: p.sheet, expanded: p.expanded, onExpandedChange: p.onExpandedChange });
	return (
		<aside ref={ref} className='panel sidebar sheet' aria-label='Lines and search'>
			<button
				className='sheet-handle'
				data-sheet-drag
				data-sheet-peek
				onClick={() => p.onExpandedChange(!p.expanded)}
				aria-label={p.expanded ? 'Collapse panel' : 'Expand panel'}
				aria-expanded={p.expanded}
			>
				<span />
			</button>
			<header className='brand' data-sheet-drag data-sheet-peek>
				<div className='roundel' aria-hidden>
					<span />
				</div>
				<div className='brand-text'>
					<h1>Track the Tube</h1>
					<LiveStatus snapshot={p.snapshot} onRetry={p.tracker.retryNow} />
				</div>
			</header>
			<StationSearch network={p.network} onPick={p.onPickStation} onFocus={() => p.sheet && p.onExpandedChange(true)} />
			<div className='sidebar-body' data-sheet-scroll>
				{p.home && (
					<div className='home-row'>
						<button className='home-go' onClick={p.onGoHome} title='Show your home station'>
							<Icon name='star' />
							<span>
								<small>Home station</small>
								{p.network.stations[p.home].n}
							</span>
						</button>
						<button className='icon-btn home-clear' onClick={p.onClearHome} aria-label='Remove home station'>
							<Icon name='close' />
						</button>
					</div>
				)}
				<LineList {...p} />
				<p className='footnote'>
					Live positions are estimated along the real track from TfL arrival predictions, updated every 20 seconds.
					Powered by TfL Open Data.
				</p>
				<a className='credit' href='https://warsame.dev' target='_blank' rel='noopener'>
					Made by <strong>Iman Warsame</strong>
					<Icon name='external' />
				</a>
			</div>
		</aside>
	);
}

function LiveStatus({ snapshot, onRetry }: { snapshot: TrackerSnapshot; onRetry: () => void }) {
	const now = useNow(1000);
	if (snapshot.status === 'loading') {
		return (
			<p className='live loading'>
				<span className='pulse' /> Connecting to TfL…
			</p>
		);
	}
	const stale = snapshot.lastUpdate !== null && now - snapshot.lastUpdate > 75_000;
	if (snapshot.status === 'error' || (snapshot.error && stale)) {
		const wait = snapshot.nextRetry ? Math.max(0, Math.ceil((snapshot.nextRetry - now) / 1000)) : 0;
		return (
			<p className='live error'>
				<span className='pulse' /> Can’t reach TfL{wait ? ` · retrying in ${wait}s` : ''}{' '}
				<button className='link' onClick={onRetry}>
					Retry
				</button>
			</p>
		);
	}
	return (
		<p className={`live ${stale ? 'stale' : ''}`}>
			<span className='pulse' />
			<strong>{snapshot.trainCount}</strong> trains live · updated {ago(now - (snapshot.lastUpdate ?? now))}
		</p>
	);
}

function StationSearch({ network, onPick, onFocus }: { network: Network; onPick: (id: string) => void; onFocus: () => void }) {
	const [q, setQ] = useState('');
	const [active, setActive] = useState(0);
	const input = useRef<HTMLInputElement>(null);
	const stations = useMemo(() => Object.values(network.stations).sort((a, b) => a.n.localeCompare(b.n)), [network]);
	const results = useMemo(() => {
		const n = normaliseName(q);
		if (!n) return [];
		const starts: Station[] = [];
		const contains: Station[] = [];
		for (const s of stations) {
			const sn = normaliseName(s.n);
			if (sn.startsWith(n)) starts.push(s);
			else if (sn.includes(n)) contains.push(s);
		}
		return [...starts, ...contains].slice(0, 8);
	}, [q, stations]);

	const pick = (s: Station) => {
		onPick(s.id);
		setQ('');
		input.current?.blur();
	};
	const onKey = (e: KeyboardEvent) => {
		if (e.key === 'ArrowDown') setActive((a) => Math.min(results.length - 1, a + 1));
		else if (e.key === 'ArrowUp') setActive((a) => Math.max(0, a - 1));
		else if (e.key === 'Enter' && results[active]) pick(results[active]);
		else if (e.key === 'Escape') {
			setQ('');
			input.current?.blur();
		} else return;
		e.preventDefault();
	};

	return (
		<div className='search' data-sheet-drag data-sheet-peek>
			<Icon name='search' />
			<input
				ref={input}
				id='station-search'
				value={q}
				onChange={(e) => {
					setQ(e.target.value);
					setActive(0);
				}}
				onKeyDown={onKey}
				onFocus={onFocus}
				placeholder='Find a station'
				autoComplete='off'
				spellCheck={false}
				role='combobox'
				aria-expanded={results.length > 0}
				aria-controls='station-results'
			/>
			<kbd>/</kbd>
			{results.length > 0 && (
				<ul className='results' id='station-results' role='listbox' data-sheet-nodrag>
					{results.map((s, i) => (
						<li
							key={s.id}
							role='option'
							aria-selected={i === active}
							className={i === active ? 'active' : ''}
							onMouseEnter={() => setActive(i)}
							onMouseDown={(e) => {
								e.preventDefault();
								pick(s);
							}}
						>
							<span>{s.n}</span>
							<span className='line-dots'>
								{s.l.map((l) => (
									<i key={l} style={{ background: network.lines.find((x) => x.id === l)?.color }} />
								))}
							</span>
						</li>
					))}
				</ul>
			)}
		</div>
	);
}

function LineList({ network, snapshot, visibleLines, onVisibleLines }: Props) {
	const all = visibleLines.size === network.lines.length;
	const toggle = (id: string) => {
		const next = new Set(visibleLines);
		if (next.has(id)) next.delete(id);
		else next.add(id);
		onVisibleLines(next);
	};
	return (
		<section className='lines'>
			<div className='section-head'>
				<h2>Lines</h2>
				<button
					className='link'
					onClick={() => onVisibleLines(all ? new Set() : new Set(network.lines.map((l) => l.id)))}
				>
					{all ? 'Hide all' : 'Show all'}
				</button>
			</div>
			<ul>
				{network.lines.map((line) => {
					const status = snapshot.lineStatus[line.id];
					const on = visibleLines.has(line.id);
					const count = snapshot.countsByLine[line.id] ?? 0;
					return (
						<li key={line.id} className={on ? '' : 'off'}>
							<button
								className='line-row'
								onClick={() => toggle(line.id)}
								aria-pressed={on}
								title={status?.reason ?? undefined}
							>
								<span className='swatch' style={{ background: line.color }} />
								<span className='line-name'>
									{line.name}
									<small className={`status ${severityClass(status?.severity)}`}>
										{status?.description ?? (snapshot.status === 'loading' ? '…' : 'Status unavailable')}
									</small>
								</span>
								<span className='count' aria-label={`${count} trains`}>
									{snapshot.lastUpdate ? count : ''}
								</span>
								<span className='check' aria-hidden>
									<Icon name={on ? 'eye' : 'eye-off'} />
								</span>
							</button>
							<button
								className='only'
								onClick={() => onVisibleLines(new Set([line.id]))}
								aria-label={`Show only the ${line.name} line`}
							>
								Only
							</button>
						</li>
					);
				})}
			</ul>
		</section>
	);
}
