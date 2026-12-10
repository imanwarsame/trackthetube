const PATHS: Record<string, string> = {
	search: 'M11 4a7 7 0 1 0 4.2 12.6l4.1 4.1 1.4-1.4-4.1-4.1A7 7 0 0 0 11 4Zm0 2a5 5 0 1 1 0 10 5 5 0 0 1 0-10Z',
	close: 'M6.4 5 5 6.4 10.6 12 5 17.6 6.4 19l5.6-5.6 5.6 5.6 1.4-1.4-5.6-5.6L19 6.4 17.6 5 12 10.6Z',
	plus: 'M11 5h2v6h6v2h-6v6h-2v-6H5v-2h6Z',
	minus: 'M5 11h14v2H5Z',
	compass: 'M12 2 7.5 12h9L12 2Z',
	sun: 'M12 7a5 5 0 1 0 0 10 5 5 0 0 0 0-10ZM11 1h2v3h-2Zm0 19h2v3h-2ZM1 11h3v2H1Zm19 0h3v2h-3ZM4.2 2.8l2.1 2.1-1.4 1.4-2.1-2.1Zm14.1 14.1 2.1 2.1-1.4 1.4-2.1-2.1ZM2.8 19.8l2.1-2.1 1.4 1.4-2.1 2.1ZM16.9 5.7 19 3.6 20.4 5l-2.1 2.1Z',
	moon: 'M12.3 2a8 8 0 1 0 9.7 9.7A7 7 0 0 1 12.3 2Z',
	locate: 'M11 2h2v2.1A8 8 0 0 1 19.9 11H22v2h-2.1A8 8 0 0 1 13 19.9V22h-2v-2.1A8 8 0 0 1 4.1 13H2v-2h2.1A8 8 0 0 1 11 4.1Zm1 4a6 6 0 1 0 0 12 6 6 0 0 0 0-12Zm0 3a3 3 0 1 1 0 6 3 3 0 0 1 0-6Z',
	follow: 'M12 2a7 7 0 0 0-7 7c0 5.2 7 13 7 13s7-7.8 7-13a7 7 0 0 0-7-7Zm0 4.5a2.5 2.5 0 1 1 0 5 2.5 2.5 0 0 1 0-5Z',
	eye: 'M12 5c-5 0-9 4.5-10 7 1 2.5 5 7 10 7s9-4.5 10-7c-1-2.5-5-7-10-7Zm0 3a4 4 0 1 1 0 8 4 4 0 0 1 0-8Zm0 2a2 2 0 1 0 0 4 2 2 0 0 0 0-4Z',
	'eye-off':
		'M3.3 2 2 3.3l3.4 3.4C3.7 8 2.5 10.2 2 12c1 2.5 5 7 10 7 1.8 0 3.4-.5 4.8-1.3l3.9 3.9 1.3-1.3Zm8.7 4c-.9 0-1.8.1-2.6.4l1.8 1.8a4 4 0 0 1 4.6 4.6l3 3c1.5-1.3 2.6-2.8 3.2-3.8-1-2.5-5-6-10-6Z',
	external: 'M14 4h6v6h-2V7.4l-7.3 7.3-1.4-1.4L16.6 6H14ZM5 6h6v2H6v10h10v-5h2v6a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1Z',
	chevron: 'M9 6 15 12 9 18 7.6 16.6 12.2 12 7.6 7.4Z',
	star: 'M12 2.8 14.8 8.6l6.3.8-4.6 4.4 1.2 6.3L12 17l-5.7 3.1 1.2-6.3-4.6-4.4 6.3-.8Z',
	'star-outline': 'M12 2.8 14.8 8.6l6.3.8-4.6 4.4 1.2 6.3L12 17l-5.7 3.1 1.2-6.3-4.6-4.4 6.3-.8Z',
};

export function Icon({ name, className }: { name: keyof typeof PATHS | string; className?: string }) {
	return (
		<svg className={`icon ${className ?? ''}`} viewBox='0 0 24 24' width='18' height='18' aria-hidden focusable='false'>
			{name === 'star-outline' ? (
				<path d={PATHS[name]} fill='none' stroke='currentColor' strokeWidth='1.8' strokeLinejoin='round' />
			) : (
				<path d={PATHS[name]} fill='currentColor' />
			)}
			{name === 'compass' && <path d='M12 22 7.5 12h9L12 22Z' fill='currentColor' opacity='0.35' />}
		</svg>
	);
}
