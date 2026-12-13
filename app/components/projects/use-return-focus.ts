import { useEffect, useState } from 'react';

/**
 * Give the keyboard back to the button that opened this dialog. The dialog library does that only for a button it
 * draws itself; without it, focus falls to the top of the page. Call it in the dialog's own component.
 * @param fallbackId - The element to focus when that button is gone, e.g. the heading of the list a deleted card
 *   was in. A heading needs `tabIndex={-1}` to take it.
 */
export function useReturnFocus(fallbackId?: string): void {
  // Read while the dialog first renders, before it takes the focus.
  const [opener] = useState(() => document.activeElement);

  useEffect(() => {
    return () => {
      // After the dialog has let go of the focus.
      setTimeout(() => {
        const canReturn = opener instanceof HTMLElement && opener !== document.body && opener.isConnected;
        const target = canReturn ? opener : fallbackId && document.getElementById(fallbackId);

        if (target) {
          target.focus();
        }
      });
    };
  }, [opener, fallbackId]);
}
