import { useEffect, useRef } from 'react';

/**
 * Text typed into a form that is hidden while access is checked. In memory only, and it lives in
 * the screen that owns it, so it goes when that screen closes or the person signs out.
 */
export type Draft = {
  read: () => unknown;
  write: (values: unknown) => void;
  clear: () => void;
};

export function createDraft(): Draft {
  let kept: unknown;
  return {
    read: () => kept,
    write: (values) => {
      kept = values;
    },
    clear: () => {
      kept = undefined;
    },
  };
}

/** Lets a save that outlives its form report the result another way. */
export function useMounted() {
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  return mounted;
}
