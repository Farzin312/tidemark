'use client';

import { Plus } from 'lucide-react';
import { useEffect } from 'react';
import { AutoLogToggle } from '../../../components/coach/AutoLogToggle';
import { EngineBadge } from '../../../components/coach/Cards';
import { CoachComposer, MODE_ICON } from '../../../components/coach/CoachComposer';
import { COACH_MODES, useCoach } from '../../../components/coach/CoachProvider';
import { CoachEmptyState, CoachThread } from '../../../components/coach/CoachThread';

/**
 * The full-canvas Coach: one centred column, a minimal status strip, the frameless thread, and the composer
 * pinned above the mobile tab bar. The shell hides the floating orb and drawer on this route.
 */
export default function CoachPage() {
  const { thread, mode, engine, clear, setOpen, focusRef } = useCoach();
  const empty = thread.length === 0;
  const current = COACH_MODES.find((m) => m.id === mode) ?? COACH_MODES[0]!;
  const ModeIcon = MODE_ICON[mode];

  // While this page is showing, the Coach counts as open: replies are never "unread" and ⌘K focuses the composer.
  // On touch screens the arrival focus is skipped so the keyboard does not cover the page uninvited.
  useEffect(() => {
    let timer = 0;
    if (window.matchMedia('(hover: none)').matches) {
      const focus = focusRef.current;
      focusRef.current = null;
      setOpen(true);
      timer = window.setTimeout(() => {
        if (focusRef.current === null) focusRef.current = focus;
      }, 150);
    } else {
      setOpen(true);
    }
    return () => {
      window.clearTimeout(timer);
      setOpen(false);
    };
  }, [setOpen, focusRef]);

  return (
    <div className="mx-auto flex min-h-[calc(100dvh_-_4.25rem_-_env(safe-area-inset-top))] w-full max-w-[740px] flex-col pb-[calc(3.75rem+env(safe-area-inset-bottom))] md:min-h-[calc(100dvh_-_4.75rem)] md:pb-0">
      <header className="flex min-h-11 flex-wrap items-center gap-x-2.5 gap-y-2 border-b border-line/70 pb-3">
        <h1 className="text-[17px] font-semibold tracking-[-0.015em] text-ink">Coach</h1>
        {!engine.loading && <>
          <span aria-hidden className="text-ink-3">{' · '}</span>
          <EngineBadge engine={engine} />
        </>}
        <span aria-hidden className="text-ink-3">{' · '}</span>
        <span className="inline-flex min-w-0 items-center gap-1.5 text-[13px] font-medium text-ink-2">
          <ModeIcon size={14} tone="accent" className="shrink-0" />
          <span className="truncate">{current.label}</span>
        </span>
        <div className="ml-auto flex shrink-0 items-center gap-2">
          <AutoLogToggle />
          {!empty ? (
            <button type="button" className="btn btn-quiet btn-sm shrink-0" onClick={clear} title="Start a new conversation">
              <Plus size={14} aria-hidden /> New chat
            </button>
          ) : null}
        </div>
      </header>

      <div className="flex flex-1 flex-col">
        {empty ? <CoachEmptyState className="pb-12 pt-4 sm:pb-8 sm:pt-8" /> : <CoachThread className="pb-6 pt-4" />}
      </div>

      <div className="sticky bottom-[calc(3.75rem+env(safe-area-inset-bottom))] z-20 border-t border-line bg-bg pb-3 pt-3 md:bottom-0 md:pb-5">
        <CoachComposer variant="page" />
      </div>
    </div>
  );
}
