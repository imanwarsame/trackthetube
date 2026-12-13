import { Icon } from './Icon';

/** Always-visible maker's badge, floating over the map. */
export default function MadeBy() {
	return (
		<a className='made-by' href='https://warsame.dev' target='_blank' rel='noopener'>
			<span className='made-by-mark' aria-hidden='true'>
				IW
			</span>
			<span>
				Made by <strong>Iman Warsame</strong>
			</span>
			<Icon name='external' />
		</a>
	);
}
