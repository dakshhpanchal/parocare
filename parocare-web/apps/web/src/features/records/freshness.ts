import { useSyncExternalStore } from 'react';

/** How long sensitive records may stay on screen after the API last confirmed access. */
export const MAX_AGE_MS = 5 * 60_000;

/** Two clocks: the wall clock can be set back, and the other one can stop while a device sleeps. */
export type Moment = { wall: number; steady: number };

export function thisMoment(): Moment {
  return { wall: Date.now(), steady: performance.now() };
}

/** Milliseconds until a check made at that moment is too old. Whichever clock ran further wins. */
export function timeLeft(checkedAt: Moment): number {
  const now = thisMoment();
  const elapsed = now.wall - checkedAt.wall;
  // Set back past the check, the wall clock cannot say how old it is.
  return elapsed < 0 ? 0 : MAX_AGE_MS - Math.max(elapsed, now.steady - checkedAt.steady);
}

/** Older Safari leaves a page, for example into the back/forward cache, without hiding it first. */
let left = false;

function watch(onChange: () => void) {
  const update = (event: Event) => {
    if (event.type !== 'visibilitychange') {
      left = event.type === 'pagehide';
    }
    onChange();
  };
  document.addEventListener('visibilitychange', update);
  window.addEventListener('pagehide', update);
  window.addEventListener('pageshow', update);
  return () => {
    left = false;
    document.removeEventListener('visibilitychange', update);
    window.removeEventListener('pagehide', update);
    window.removeEventListener('pageshow', update);
  };
}

/**
 * Whether the tab is hidden: another tab, another app, or the screen turned off. An external
 * store renders before the browser moves on, so a page frozen on hiding is already blank.
 */
export function useAway(): boolean {
  return useSyncExternalStore(
    watch,
    () => left || document.hidden,
    () => false,
  );
}
