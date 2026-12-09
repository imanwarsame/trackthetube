import { useEffect, useState } from 'react';
import type { MapApi } from '../map/MapView';
import type { ThemeName } from '../map/theme';
import { Icon } from './Icon';

interface Props {
	api: MapApi | null;
	theme: ThemeName;
	onTheme: (t: ThemeName) => void;
}

export default function MapControls({ api, theme, onTheme }: Props) {
	const [bearing, setBearing] = useState(0);
	const [locating, setLocating] = useState(false);
	useEffect(() => api?.onBearing(setBearing), [api]);

	const locate = () => {
		if (!api || !navigator.geolocation) return;
		setLocating(true);
		navigator.geolocation.getCurrentPosition(
			(pos) => {
				setLocating(false);
				api.flyTo([pos.coords.longitude, pos.coords.latitude], 14.5);
			},
			() => setLocating(false),
			{ enableHighAccuracy: true, timeout: 10_000 },
		);
	};

	return (
		<div className='controls'>
			<div className='control-group'>
				<button className='icon-btn' onClick={() => api?.zoomBy(1)} aria-label='Zoom in'>
					<Icon name='plus' />
				</button>
				<button className='icon-btn' onClick={() => api?.zoomBy(-1)} aria-label='Zoom out'>
					<Icon name='minus' />
				</button>
			</div>
			{Math.abs(bearing) > 0.5 && (
				<button className='icon-btn solo' onClick={() => api?.resetNorth()} aria-label='Reset to north'>
					<span style={{ transform: `rotate(${-bearing}deg)`, display: 'flex' }}>
						<Icon name='compass' />
					</span>
				</button>
			)}
			<button className={`icon-btn solo ${locating ? 'busy' : ''}`} onClick={locate} aria-label='Show my location'>
				<Icon name='locate' />
			</button>
			<button
				className='icon-btn solo'
				onClick={() => onTheme(theme === 'dark' ? 'light' : 'dark')}
				aria-label={theme === 'dark' ? 'Switch to light map' : 'Switch to dark map'}
			>
				<Icon name={theme === 'dark' ? 'sun' : 'moon'} />
			</button>
		</div>
	);
}
