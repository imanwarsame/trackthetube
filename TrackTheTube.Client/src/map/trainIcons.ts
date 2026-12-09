/**
 * Train marker: a disc with a nose pointing in the direction of travel, filled
 * with the line colour and outlined so it reads on any background.
 */
const SIZE = 64;

function svg(fill: string, outline: string, ring?: string): string {
	// Disc centred at (32, 37), radius 17, with a short nose up to y = 11.
	const body = 'M32 11 L42.4 23.6 A17 17 0 1 1 21.6 23.6 Z';
	return `<svg xmlns="http://www.w3.org/2000/svg" width="${SIZE}" height="${SIZE}" viewBox="0 0 ${SIZE} ${SIZE}">
	${ring ? `<circle cx="32" cy="37" r="26" fill="none" stroke="${ring}" stroke-width="4" opacity="0.9"/>` : ''}
	<path d="${body}" fill="${fill}" stroke="${outline}" stroke-width="4.5" stroke-linejoin="round"/>
	<circle cx="32" cy="37" r="5.2" fill="${outline}" opacity="0.92"/>
</svg>`;
}

export interface IconDef {
	id: string;
	url: string;
	width: number;
	height: number;
	anchorY: number;
	mask: false;
}

const cache = new Map<string, IconDef>();

export function trainIcon(colour: string, outline: string, selected: boolean): IconDef {
	const id = `${colour}|${outline}|${selected ? 1 : 0}`;
	let def = cache.get(id);
	if (!def) {
		def = {
			id,
			url: `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg(colour, outline, selected ? outline : undefined))}`,
			width: SIZE,
			height: SIZE,
			// Anchor on the disc centre so rotation pivots around it.
			anchorY: 37,
			mask: false,
		};
		cache.set(id, def);
	}
	return def;
}
