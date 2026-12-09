/**
 * Train markers, drawn as SVG and packed into deck.gl's icon atlas.
 *
 * A train is a capsule pointing in its direction of travel, with a tapered
 * front and a chevron on the nose, filled with the line colour, outlined, and
 * lifted off the map with a soft shadow. Every image is square and centred, so
 * markers rotate about their middle and the selection glow is concentric.
 */
const SIZE = 64;
/** Fraction of the icon box the capsule's length takes, for spacing calculations. */
export const BODY_LENGTH = 48 / SIZE;
export const BODY_WIDTH = 24 / SIZE;

export interface IconDef {
	id: string;
	url: string;
	width: number;
	height: number;
	anchorX: number;
	anchorY: number;
	mask: false;
}

const cache = new Map<string, IconDef>();

function def(id: string, svg: string): IconDef {
	let d = cache.get(id);
	if (!d) {
		d = {
			id,
			url: `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`,
			width: SIZE,
			height: SIZE,
			anchorX: SIZE / 2,
			anchorY: SIZE / 2,
			mask: false,
		};
		cache.set(id, d);
	}
	return d;
}

/** Relative luminance of a #rrggbb colour (0 = black, 1 = white). */
function luminance(hex: string): number {
	const n = parseInt(hex.slice(1), 16);
	const lin = (c: number) => {
		const s = c / 255;
		return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
	};
	return 0.2126 * lin((n >> 16) & 255) + 0.7152 * lin((n >> 8) & 255) + 0.0722 * lin(n & 255);
}

export function trainIcon(colour: string, outline: string): IconDef {
	// Dark chevron on pale lines (Circle, Hammersmith & City, Jubilee, Waterloo & City), white on the rest.
	const mark = luminance(colour) > 0.35 ? '#1b1d21' : '#ffffff';
	// Capsule 24 x 48 centred on (32, 32), front at the top.
	const body = 'M32 8 C39.5 8 44 13.5 44 21 L44 50 Q44 56 38 56 L26 56 Q20 56 20 50 L20 21 C20 13.5 24.5 8 32 8 Z';
	return def(
		`train|${colour}|${outline}`,
		`<svg xmlns="http://www.w3.org/2000/svg" width="${SIZE}" height="${SIZE}" viewBox="0 0 ${SIZE} ${SIZE}">
	<defs>
		<filter id="s" x="-50%" y="-50%" width="200%" height="200%">
			<feDropShadow dx="0" dy="1.5" stdDeviation="2" flood-color="#000" flood-opacity="0.45"/>
		</filter>
	</defs>
	<path d="${body}" fill="${colour}" stroke="${outline}" stroke-width="3.5" stroke-linejoin="round" filter="url(#s)"/>
	<path d="M25.5 27.5 L32 21 L38.5 27.5" fill="none" stroke="${mark}" stroke-width="3.6" stroke-linecap="round" stroke-linejoin="round"/>
</svg>`,
	);
}

/** Soft ring drawn under the selected train. */
export function haloIcon(colour: string): IconDef {
	return def(
		`halo|${colour}`,
		`<svg xmlns="http://www.w3.org/2000/svg" width="${SIZE}" height="${SIZE}" viewBox="0 0 ${SIZE} ${SIZE}">
	<defs>
		<radialGradient id="g">
			<stop offset="0.45" stop-color="${colour}" stop-opacity="0.45"/>
			<stop offset="1" stop-color="${colour}" stop-opacity="0.12"/>
		</radialGradient>
	</defs>
	<circle cx="32" cy="32" r="28" fill="url(#g)"/>
	<circle cx="32" cy="32" r="28" fill="none" stroke="${colour}" stroke-width="3"/>
	<circle cx="32" cy="32" r="30.5" fill="none" stroke="#ffffff" stroke-width="1.5" stroke-opacity="0.85"/>
</svg>`,
	);
}
