import React, { useEffect } from 'react';

export type DeletePick = 'left' | 'right' | 'both';

interface DeletePagePromptProps {
  /** 1-based page numbers as they sit on screen (left / right). */
  leftPage: number;
  rightPage: number;
  /** False when deleting both would leave the file with no pages. */
  bothAllowed: boolean;
  darkMode: boolean;
  onPick: (pick: DeletePick) => void;
  onCancel: () => void;
}

/**
 * Ctrl+Shift+X with two pages on screen: which one goes? "Left" and "Right"
 * mean screen position, so in right-to-left reading Left is the later page.
 * Keys: ← left, → right, B both, Esc cancel. The listener runs in the capture
 * phase and swallows the key so nothing behind the box (page turns, sort keys)
 * reacts while it is open; App also switches its own hotkeys off meanwhile.
 */
export default function DeletePagePrompt({ leftPage, rightPage, bothAllowed, darkMode, onPick, onCancel }: DeletePagePromptProps) {
  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      e.preventDefault();
      e.stopImmediatePropagation();
      if (e.type !== 'keydown' || e.repeat) return;
      if (e.key === 'ArrowLeft') onPick('left');
      else if (e.key === 'ArrowRight') onPick('right');
      else if ((e.key === 'b' || e.key === 'B') && bothAllowed) onPick('both');
      else if (e.key === 'Escape') onCancel();
    };
    window.addEventListener('keydown', handler, true);
    return () => window.removeEventListener('keydown', handler, true);
  }, [onPick, onCancel, bothAllowed]);

  const panel = darkMode ? 'bg-zinc-900 text-zinc-100 border-zinc-700' : 'bg-white text-zinc-900 border-zinc-300';
  const btn = `px-3 py-2 rounded text-sm font-medium transition-colors ${darkMode ? 'bg-zinc-800 hover:bg-red-700' : 'bg-zinc-100 hover:bg-red-600 hover:text-white'}`;
  const hint = darkMode ? 'text-zinc-500' : 'text-zinc-500';

  return (
    <div className="fixed inset-0 z-[70] flex items-center justify-center bg-black/50" onClick={onCancel}>
      <div className={`rounded-lg border shadow-xl px-5 py-4 ${panel}`} onClick={e => e.stopPropagation()}>
        <p className="text-sm font-semibold mb-3">Delete which page from the file?</p>
        <div className="flex gap-2">
          <button className={btn} onClick={() => onPick('left')}>← Left (page {leftPage})</button>
          <button
            className={`${btn} disabled:opacity-40 disabled:pointer-events-none`}
            disabled={!bothAllowed}
            title={bothAllowed ? undefined : 'The file would have no pages left'}
            onClick={() => onPick('both')}
          >Both (B)</button>
          <button className={btn} onClick={() => onPick('right')}>Right (page {rightPage}) →</button>
        </div>
        <p className={`text-xs mt-3 ${hint}`}>Esc to cancel</p>
      </div>
    </div>
  );
}
