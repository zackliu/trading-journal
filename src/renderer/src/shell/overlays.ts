import { useEffect, useRef } from 'react';

/**
 * One registered overlay — a dialog, a popover, a context menu. Registration order IS stacking order,
 * so the most recently opened overlay owns Escape.
 */
interface Overlay {
  escape: () => void;
  /** A modal dialog covers the app and owns the keyboard; a popover (menu / drawer) does not. */
  blocking: boolean;
}

const stack: Overlay[] = [];

function onKeyDown(event: KeyboardEvent): void {
  if (event.key !== 'Escape') return;
  const top = stack[stack.length - 1];
  if (!top) return;
  top.escape();
}

/**
 * Register an open overlay for the session's lifetime.
 *
 * Escape dismisses ONLY the topmost overlay: cancelling a confirmation opened from Settings must not
 * also close Settings. Every overlay shares this one listener, so "which one does Escape close" is a
 * single ordering rule instead of each dialog racing its own window listener.
 *
 * `active` lets a component that always renders (a popover living inside a toolbar) register only
 * while its popover is actually open.
 */
export function useOverlay(escape: () => void, options: { active?: boolean; blocking?: boolean } = {}): void {
  const escapeRef = useRef(escape);
  escapeRef.current = escape;
  const active = options.active ?? true;
  const blocking = options.blocking ?? true;

  useEffect(() => {
    if (!active) return;
    const entry: Overlay = { escape: () => escapeRef.current(), blocking };
    stack.push(entry);
    if (stack.length === 1) window.addEventListener('keydown', onKeyDown);
    return () => {
      const index = stack.indexOf(entry);
      if (index >= 0) stack.splice(index, 1);
      if (stack.length === 0) window.removeEventListener('keydown', onKeyDown);
    };
  }, [active, blocking]);
}

/**
 * True while a modal dialog owns the keyboard. Global canvas shortcuts (delete the selection, undo,
 * new review) must stand down: acting on the review hidden behind a dialog is invisible to the user.
 */
export function blockingOverlayOpen(): boolean {
  return stack.some((overlay) => overlay.blocking);
}

/** True while any overlay (dialog, menu, popover) is open — it owns Escape before anything else. */
export function anyOverlayOpen(): boolean {
  return stack.length > 0;
}
