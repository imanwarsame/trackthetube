import { useState } from 'react';
import type { Network } from '../data/network';
import type { Tracker } from '../engine/tracker';
import { describeAt } from '../engine/trains';
import { ago, clock, countdown } from '../lib/format';
import { useNow } from '../lib/hooks';
import type { Selection } from '../types';
import { Icon } from './Icon';
import { useBottomSheet } from './useBottomSheet';

interface Props {
	network: Network;
	tracker: Tracker;
	selection: Exclude<Selection, null>;
	follow: boolean;
	onFollow: (f: boolean) => void;
	onSelect: (s: Selection) => void;
	onClose: () => void;
	/** Phones: behave as a draggable bottom sheet */
	sheet?: boolean;
	home: string | null;
	onHome: (id: string | null) => void;
}

export default function DetailCard(p: Props) {
	const [expanded, setExpanded] = useState(true);
	const ref = useBottomSheet<HTMLElement>({
		enabled: !!p.sheet,
		expanded,
		onExpandedChange: setExpanded,
		onDismiss: p.onClose,
	});
	return (
		<section ref={ref} className='panel detail sheet' aria-live='polite'>
			<button
				className='sheet-handle'
				data-sheet-drag
				data-sheet-peek
				onClick={() => setExpanded((e) => !e)}
				aria-label={expanded ? 'Collapse details' : 'Expand details'}
				aria-expanded={expanded}
			>
				<span />
			</button>
			<button className='icon-btn close' onClick={p.onClose} aria-label='Close'>
				<Icon name='close' />
			</button>
			<div className='detail-scroll' data-sheet-scroll>
				{p.selection.kind === 'train' ? <TrainDetail {...p} id={p.selection.id} /> : <StationDetail {...p} id={p.selection.id} />}
			</div>
		</section>
	);
}

function TrainDetail({ network, tracker, id, follow, onFollow, onSelect }: Props & { id: string }) {
	const now = useNow(1000);
	const train = tracker.getTrain(id);
	if (!train || train.removing !== null) {
		return (
			<div className='detail-empty'>
				<h2>Train no longer tracked</h2>
				<p>This train has left the live feed — it may have finished its journey or gone out of service.</p>
			</div>
		);
	}
	const { info } = train;
	const tl = info.timeline;
	const line = network.lines.find((l) => l.id === info.lineId)!;
	const st = (idx: number) => network.stations[tl.route.s[idx]].n;
	const where = describeAt(tl, Math.min(now, train.clock)); // match the marker on the map
	const upcoming = tl.stops.filter((s) => s.depart > now).slice(0, 8);
	const terminus = tl.route.s[tl.route.s.length - 1];

	return (
		<>
			<div className='detail-head' data-sheet-drag data-sheet-peek style={{ ['--line' as string]: line.color }}>
				<span className='eyebrow'>
					<span className='swatch' style={{ background: line.color }} />
					{line.name} line
				</span>
				<h2>{info.destination ? `To ${info.destination}` : `Towards ${network.stations[terminus].n}`}</h2>
			</div>

			<div className='now-card' data-sheet-drag data-sheet-peek>
				{where.state === 'at' ? (
					<p>
						<span className='label'>At platform</span>
						<strong>{st(where.from)}</strong>
					</p>
				) : (
					<>
						<div className='between'>
							<span>{st(where.from)}</span>
							<Icon name='chevron' />
							<span>{st(where.to!)}</span>
						</div>
						<div className='progress' aria-hidden>
							<div style={{ width: `${Math.round(where.progress * 100)}%`, background: line.color }} />
						</div>
					</>
				)}
				<p className='source'>
					TfL reported {ago(now - info.observedAt)}: {info.currentLocation || 'no location given'}
				</p>
			</div>

			<div className='actions'>
				<button className={`btn ${follow ? 'on' : ''}`} onClick={() => onFollow(!follow)} aria-pressed={follow}>
					<Icon name='follow' />
					{follow ? 'Following' : 'Follow train'}
				</button>
			</div>

			<h3 className='list-title'>Next stops</h3>
			<ol className='stops' style={{ ['--line' as string]: line.color }}>
				{upcoming.map((s) => {
					const atNow = s.arrive <= now;
					return (
						<li key={s.station} className={atNow ? 'here' : ''}>
							<button className='stop' onClick={() => onSelect({ kind: 'station', id: s.station })}>
								<span className='stop-name'>{s.name}</span>
								<span className='stop-time'>
									{atNow ? 'Now' : (s.predicted ? '' : '~') + countdown(s.arrive - now)}
									<small>{clock(s.arrive)}</small>
								</span>
							</button>
						</li>
					);
				})}
			</ol>
		</>
	);
}

function StationDetail({ network, tracker, id, onSelect, home, onHome }: Props & { id: string }) {
	const now = useNow(1000);
	const station = network.stations[id];
	if (!station) return null;
	const arrivals = tracker.arrivalsAt(id);
	const platforms = new Map<string, typeof arrivals>();
	for (const a of arrivals) {
		const list = platforms.get(a.platform) ?? [];
		if (list.length < 4) list.push(a);
		platforms.set(a.platform, list);
	}
	const sorted = [...platforms.entries()].sort((a, b) => a[0].localeCompare(b[0], 'en', { numeric: true }));

	return (
		<>
			<div className='detail-head' data-sheet-drag data-sheet-peek>
				<span className='eyebrow'>
					Station{station.z ? ` · Zone ${station.z.replace(/\+/g, '/')}` : ''}
				</span>
				<h2>{station.n}</h2>
				<div className='pills'>
					{station.l.map((l) => {
						const line = network.lines.find((x) => x.id === l)!;
						return (
							<span key={l} className='pill' style={{ ['--line' as string]: line.color }}>
								{line.name}
							</span>
						);
					})}
				</div>
				<button
					className={`home-toggle ${home === id ? 'on' : ''}`}
					aria-pressed={home === id}
					onClick={() => onHome(home === id ? null : id)}
					title={home === id ? 'Stop opening the app here' : 'Open the app here, with this board showing'}
				>
					<Icon name={home === id ? 'star' : 'star-outline'} />
					{home === id ? 'Home station · opens here' : 'Set as home station'}
				</button>
			</div>
			{sorted.length === 0 && <p className='muted'>No live arrivals right now.</p>}
			<div className='boards'>
				{sorted.map(([platform, list]) => (
					<div className='board' key={platform}>
						<h3 className='list-title'>{platform || 'Platform'}</h3>
						<ul>
							{list.map((a, i) => {
								const line = network.lines.find((x) => x.id === a.lineId);
								return (
									<li key={`${a.trainId ?? i}-${a.arrive}`}>
										<button
											className='arrival'
											disabled={!a.trainId}
											onClick={() => a.trainId && onSelect({ kind: 'train', id: a.trainId })}
										>
											<span className='swatch' style={{ background: line?.color }} />
											<span className='dest'>{a.destination || 'Check front of train'}</span>
											<span className='mins'>{countdown(a.arrive - now)}</span>
										</button>
									</li>
								);
							})}
						</ul>
					</div>
				))}
			</div>
		</>
	);
}
