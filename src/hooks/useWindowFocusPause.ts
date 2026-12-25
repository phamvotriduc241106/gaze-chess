import { useEffect, useState } from 'react';

/**
 * Tracks whether the browser tab is hidden or unfocused so gaze move
 * generation pauses safely whenever the user leaves the window.
 */
export function useWindowFocusPause(onPause?: () => void): boolean {
  const [tabPaused, setTabPaused] = useState(false);

  useEffect(() => {
    const handleVisibilityOrFocus = () => {
      const hiddenOrUnfocused = document.hidden || !document.hasFocus();
      setTabPaused(hiddenOrUnfocused);
      if (hiddenOrUnfocused) {
        onPause?.();
      }
    };

    document.addEventListener('visibilitychange', handleVisibilityOrFocus);
    window.addEventListener('blur', handleVisibilityOrFocus);
    window.addEventListener('focus', handleVisibilityOrFocus);

    return () => {
      document.removeEventListener('visibilitychange', handleVisibilityOrFocus);
      window.removeEventListener('blur', handleVisibilityOrFocus);
      window.removeEventListener('focus', handleVisibilityOrFocus);
    };
  }, [onPause]);

  return tabPaused;
}
