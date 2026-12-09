import { useLayoutEffect, useRef } from 'react';

interface Options {
	/** Only behaves as a sheet when enabled (phones); otherwise it leaves the element alone. */
	enabled: boolean;
	expanded: boolean;
	onExpandedChange: (expanded: boolean) => void;
	/** If given, dragging down past the peek position dismisses the sheet. */
	onDismiss?: () => void;
}

const TRANSITION_MS = 340;

/**
 * Draggable bottom sheet with two snap points: expanded (fully visible) and peek (only the
 * elements marked `data-sheet-peek` showing). Drag from anything inside `data-sheet-drag`;
 * a quick flick is enough. Scroll containers marked `data-sheet-scroll` reset when it collapses.
 */
export function useBottomSheet<T extends HTMLElement>({ enabled, expanded, onExpandedChange, onDismiss }: Options) {
	const ref = useRef<T>(null);
	const opts = useRef({ expanded, onExpandedChange, onDismiss });
	opts.current = { expanded, onExpandedChange, onDismiss };
	const snapRef = useRef<((animate: boolean) => void) | null>(null);

	useLayoutEffect(() => {
		const el = ref.current;
		if (!el || !enabled) return;

		let y = 0;
		let dismissed = false;
		const setY = (v: number, animate: boolean) => {
			y = v;
			el.classList.toggle('sheet-dragging', !animate);
			el.style.transform = `translate3d(0, ${v}px, 0)`;
		};
		const peekOffset = () => {
			const top = el.getBoundingClientRect().top;
			let bottom = 0;
			el.querySelectorAll('[data-sheet-peek]').forEach((n) => {
				// Measure as if unscrolled, so a scrolled list doesn't move the peek line.
				const scrolled = n.closest('[data-sheet-scroll]')?.scrollTop ?? 0;
				bottom = Math.max(bottom, n.getBoundingClientRect().bottom - top + scrolled);
			});
			const pad = parseFloat(getComputedStyle(el).paddingBottom) || 0;
			return Math.max(0, el.offsetHeight - (bottom + 10 + pad));
		};
		const snap = (animate: boolean) => {
			if (dismissed) return;
			if (!opts.current.expanded) el.querySelectorAll<HTMLElement>('[data-sheet-scroll]').forEach((n) => (n.scrollTop = 0));
			setY(opts.current.expanded ? 0 : peekOffset(), animate);
		};
		snapRef.current = snap;

		// Slide in from below on first show.
		setY(el.offsetHeight, false);
		void el.offsetHeight;
		requestAnimationFrame(() => snap(true));

		// Keep the peek position right as content changes size (search results, new arrivals).
		let dragging = false;
		const ro = new ResizeObserver(() => {
			if (!dragging) snap(true);
		});
		ro.observe(el);
		el.querySelectorAll('[data-sheet-peek]').forEach((n) => ro.observe(n));

		let start: { x: number; y: number; base: number; id: number } | null = null;
		let samples: { t: number; y: number }[] = [];

		const down = (e: PointerEvent) => {
			const target = e.target as Element;
			if (e.button !== 0 || !target.closest('[data-sheet-drag]') || target.closest('[data-sheet-nodrag]')) return;
			start = { x: e.clientX, y: e.clientY, base: y, id: e.pointerId };
			samples = [{ t: performance.now(), y: e.clientY }];
		};
		const move = (e: PointerEvent) => {
			if (!start || e.pointerId !== start.id) return;
			const dy = e.clientY - start.y;
			if (!dragging) {
				// Wait for a clear vertical drag so taps and horizontal gestures still work.
				if (Math.abs(dy) < 6 || Math.abs(dy) < Math.abs(e.clientX - start.x)) return;
				dragging = true;
				el.setPointerCapture(e.pointerId);
				(document.activeElement as HTMLElement | null)?.blur?.();
			}
			e.preventDefault();
			const max = peekOffset();
			let v = start.base + dy;
			if (v < 0) v *= 0.25; // resist past fully open
			else if (v > max && !opts.current.onDismiss) v = max + (v - max) * 0.25;
			setY(v, false);
			samples.push({ t: performance.now(), y: e.clientY });
			if (samples.length > 6) samples.shift();
		};
		const up = (e: PointerEvent) => {
			if (!start || e.pointerId !== start.id) return;
			const wasDragging = dragging;
			const base = start.base;
			start = null;
			dragging = false;
			if (!wasDragging) return;

			// A drag must not also count as a tap on whatever it started on.
			const swallow = (ev: Event) => {
				ev.stopPropagation();
				ev.preventDefault();
			};
			el.addEventListener('click', swallow, { capture: true, once: true });
			setTimeout(() => el.removeEventListener('click', swallow, true), 300);

			const a = samples[0];
			const b = samples[samples.length - 1];
			const vel = b.t > a.t ? (b.y - a.y) / (b.t - a.t) : 0; // px/ms, positive = down
			const max = peekOffset();
			const { onDismiss: dismiss, onExpandedChange: change, expanded: was } = opts.current;
			// A flick, or a deliberate drag of 60 px or more, goes the way it was heading;
			// anything smaller springs back.
			const moved = y - base;
			const down = vel > 0.35 || (Math.abs(vel) <= 0.35 && moved > 60);
			const up = vel < -0.35 || (Math.abs(vel) <= 0.35 && moved < -60);
			if (dismiss && (y > max + 90 || (down && base >= max - 4))) {
				dismissed = true;
				setY(el.offsetHeight, true);
				setTimeout(dismiss, TRANSITION_MS * 0.7);
				return;
			}
			const next = up ? true : down ? false : was;
			if (next === was) snap(true);
			else change(next);
		};

		el.addEventListener('pointerdown', down);
		el.addEventListener('pointermove', move);
		el.addEventListener('pointerup', up);
		el.addEventListener('pointercancel', up);
		window.addEventListener('resize', onResize);
		function onResize() {
			snap(false);
		}
		return () => {
			ro.disconnect();
			el.removeEventListener('pointerdown', down);
			el.removeEventListener('pointermove', move);
			el.removeEventListener('pointerup', up);
			el.removeEventListener('pointercancel', up);
			window.removeEventListener('resize', onResize);
			el.style.transform = '';
			el.classList.remove('sheet-dragging');
			snapRef.current = null;
		};
	}, [enabled]);

	useLayoutEffect(() => {
		snapRef.current?.(true);
	}, [expanded]);

	return ref;
}
