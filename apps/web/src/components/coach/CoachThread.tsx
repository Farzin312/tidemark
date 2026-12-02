'use client';

import { RotateCcw } from 'lucide-react';
import Link from 'next/link';
import { useEffect, useRef, type ReactNode } from 'react';
import type { CommandResultDto } from '@cadence/contracts';
import { api, notifyDataChanged, runUndo } from '../../lib/client/api';
import { localDate, splitWorkoutTitle } from '../../lib/client/format';
import { useApi, useOnline } from '../../lib/client/hooks';
import { formatEnergy, useSharedSettings, useUnits } from '../../lib/client/units';
import { TideMascot } from '../mascot/TideMascot';
import { SetStaging } from '../training/SetStaging';
import { IconCoach, IconLiveBars, IconQuick, IconSpark, IconStrength, IconTrophyCrest } from '../ui/CadenceIcons';
import { cx } from '../ui/kit';
import { CoachMealPreview, ExerciseChoices, ClarificationCard, ConfirmationCard, diffSpecFrom, ReceiptCard, RevisionDiffCard, UndoButton, type OnMealCommitted } from './Cards';
import { useCoach, type CoachMode, type ThreadItem } from './CoachProvider';
import { Instrument } from './Instruments';
import { VisionGateNotice, VisionResultCard } from './VisionAttach';

/**
 * The Coach conversation, shared by `/coach` and the drawer. User turns are soft tonal bubbles on the right;
 * everything the Coach says or shows is frameless on the canvas beside a 20px Coach glyph.
 */
export function CoachThread({ onNavigate, className, endClassName }: { onNavigate?: () => void; className?: string; endClassName?: string }) {
  const { thread, busy, send, retryImage, replace } = useCoach();
  const endRef = useRef<HTMLDivElement>(null);
  const seen = useRef<string | null>(null);

  // Follow the conversation only when it moves: a new turn, or a pending turn that just resolved.
  const last = thread[thread.length - 1];
  const marker = last ? `${thread.length}:${last.id}:${last.kind}` : null;
  useEffect(() => {
    if (!marker) {
      seen.current = null;
      return;
    }
    const first = seen.current === null;
    if (seen.current === marker) return;
    seen.current = marker;
    endRef.current?.scrollIntoView({ block: 'end', behavior: first ? 'auto' : 'smooth' });
  }, [marker]);

  return (
    <div className={cx('space-y-7', className)} aria-live="polite">
      {thread.map((item) => (
        <Turn
          key={item.id}
          item={item}
          busy={busy}
          onRetry={(text) => void send(text)}
          onChoose={(runId, choice, original) => void send(original, { parentRunId: runId, choice })}
          onResolved={(id, text, result) => replace(id, { id, kind: 'result', text, result, preview: null })}
          onRetryImage={(id, grant) => void retryImage(id, { grant })}
          onNavigate={onNavigate}
        />
      ))}
      <div ref={endRef} className={cx('h-px', endClassName)} aria-hidden />
    </div>
  );
}

/** The assistant column: a 20px glyph, then the content flush on the canvas. */
function Assistant({ children, label = 'Coach' }: { children: ReactNode; label?: string }) {
  return (
    <div className="rise flex gap-3" aria-label={label} role="group">
      <span className="mt-[3px] grid h-5 w-5 shrink-0 place-items-center text-ink" aria-hidden>
        <IconCoach size={18} tone="accent" />
      </span>
      <div className="min-w-0 flex-1">{children}</div>
    </div>
  );
}

function Thinking({ label }: { label: string }) {
  return (
    <div className="flex min-h-6 items-center gap-2.5 text-[13px] text-ink-3" role="status">
      <IconLiveBars size={16} tone="accent" className="shrink-0" />
      <span>{label}</span>
    </div>
  );
}

function Turn({
  item,
  busy,
  onRetry,
  onChoose,
  onResolved,
  onRetryImage,
  onNavigate,
}: {
  item: ThreadItem;
  busy: boolean;
  onRetry: (text: string) => void;
  onChoose: (runId: string, choice: string, original: string) => void;
  onResolved: (id: string, text: string, result: CommandResultDto) => void;
  onRetryImage: (id: string, grant: boolean) => void;
  /** Called when a link inside a turn leaves the page (the drawer closes itself). */
  onNavigate?: () => void;
}) {
  const { engine, replace } = useCoach();
  const mealCommitted: OnMealCommitted = ({ items, meals, undo, unresolved }) => {
    replace(item.id, {
      id: item.id, kind: 'note', title: items ? `Logged ${items} meal item${items === 1 ? '' : 's'}` : 'No items logged',
      tone: unresolved.length ? 'attn' : 'info', text: unresolved.length ? `Still unresolved: ${unresolved.join(', ')}` : `Saved to ${meals} meal${meals === 1 ? '' : 's'}.`, undo,
    });
  };
  switch (item.kind) {
    case 'user':
      return (
        <div className="rise flex flex-col items-end gap-1.5" aria-label="You" role="group">
          {item.image ? (
            // The user's own photo from a local object URL: nothing to optimise.
            // eslint-disable-next-line @next/next/no-img-element
            <img src={item.image} alt="Photo you sent" className="max-h-52 max-w-[62%] rounded-2xl rounded-br-sm border border-line/60 object-cover" />
          ) : null}
          {item.text ? (
            <p className="max-w-[82%] whitespace-pre-wrap break-words rounded-2xl rounded-br-sm bg-accent-soft px-4 py-2.5 text-[14.5px] leading-relaxed text-ink">{item.text}</p>
          ) : null}
          {item.via === 'voice' ? <span className="pr-1 text-[12px] font-medium text-ink-3">voice</span> : null}
        </div>
      );
    case 'vision':
      return (
        <Assistant>
          {item.state === 'done' && item.result ? (
            <VisionResultCard result={item.result} date={item.date} onNavigate={onNavigate} className="animate-enter" />
          ) : item.failure ? (
            <VisionGateNotice
              failure={item.failure}
              busy={item.state === 'granting' || item.state === 'working'}
              onGrant={() => onRetryImage(item.id, true)}
              onRetry={() => onRetryImage(item.id, false)}
              onNavigate={onNavigate}
            />
          ) : (
            <Thinking label="Reading the photo…" />
          )}
        </Assistant>
      );
    case 'pending':
      return (
        <Assistant>
          <Thinking label={item.label} />
        </Assistant>
      );
    case 'result': {
      const diff = diffSpecFrom(item.preview);
      const failed = item.result.status === 'failed' || item.result.status === 'timed_out';
      return (
        <Assistant>
          <div className="space-y-3">
            {item.result.status === 'awaiting_confirmation' && item.result.pending_confirmation ? (
              <ConfirmationCard result={item.result} onResolved={(next) => onResolved(item.id, item.text, next)} />
            ) : item.result.status === 'awaiting_clarification' && item.result.clarification ? (
              <ClarificationCard
                result={item.result}
                disabled={busy}
                onMealCommitted={mealCommitted}
                onChoose={(choice) => (item.result.run_id ? onChoose(item.result.run_id, choice, item.text) : onRetry(`${item.text} (${choice})`))}
              />
            ) : (
              <ReceiptCard result={item.result} engine={engine} onMealCommitted={mealCommitted} />
            )}
            {diff && !failed ? <RevisionDiffCard spec={diff} result={item.result} /> : null}
            {failed ? (
              <button type="button" className="btn btn-quiet btn-sm -ml-2" onClick={() => onRetry(item.text)}>
                <RotateCcw size={13} /> Retry
              </button>
            ) : null}
          </div>
        </Assistant>
      );
    }
    case 'staging':
      return (
        <Assistant>
          <section className="animate-enter">
            <p className="eyebrow">Preview · nothing saved yet</p>
            <p className="mb-3 mt-1 text-[15px] font-semibold tracking-[-0.01em] text-ink">
              <span className="num">{item.rows.length}</span> meal items
            </p>
            <CoachMealPreview initialRows={item.rows} date={item.date} onCommitted={mealCommitted} onUndo={(ref) => runUndo(ref).then(() => notifyDataChanged())} />
          </section>
        </Assistant>
      );
    case 'sets':
      return (
        <Assistant>
          <section className="animate-enter">
            <p className="eyebrow">Preview · nothing saved yet</p>
            <p className="mb-3 mt-1 text-[15px] font-semibold tracking-[-0.01em] text-ink">Sets</p>
            <SetStaging initialLines={item.lines} />
          </section>
        </Assistant>
      );
    case 'instrument':
      return (
        <Assistant>
          <Instrument tool={item.tool} seed={item.seed} />
        </Assistant>
      );
    case 'note':
      return (
        <Assistant>
          <div
            role={item.tone === 'err' ? 'alert' : 'status'}
            className={cx('animate-enter rounded-r-xl border-l-2 bg-surface/55 px-4 py-3', item.tone === 'err' ? 'border-err' : item.tone === 'attn' ? 'border-attn' : 'border-line-strong')}
          >
            <p className="text-[13.5px] font-semibold text-ink">{item.title}</p>
            <p className="mt-0.5 break-words text-[13px] leading-snug text-ink-2">{item.text}</p>
            {item.undo && <UndoButton undo={item.undo} onDone={() => replace(item.id, { ...item, undo: null, tone: 'info', title: 'Meal log reverted', text: '' })} />}
            <ExerciseChoices data={item.details} />
            {item.retry ? (
              <button type="button" className="btn btn-sm mt-2.5 bg-bg" onClick={() => onRetry(item.retry ?? '')}>
                <RotateCcw size={13} /> Retry
              </button>
            ) : null}
          </div>
        </Assistant>
      );
  }
}

export function useCoachToday(enabled: boolean) {
  const date = localDate();
  const { data } = useApi(enabled ? `coach-today:${date}` : null, (signal) => api.today(date, signal));
  return {
    data,
    mascotOn: useSharedSettings()?.data?.preferences['ui.mascot_enabled'] !== false,
  };
}

export function CoachEmptyState({ context, compact = false, variant = 'drawer' }: {
  context: ReturnType<typeof useCoachToday>;
  compact?: boolean;
  variant?: 'drawer' | 'page';
}) {
  const units = useUnits();
  const { data, mascotOn } = context;
  const remaining = data?.nutrition.remaining?.energy_kcal;
  const nextDay = data?.training.next_planned?.day_name;
  const nextTitle = nextDay ? splitWorkoutTitle(nextDay).title : '';
  const tide = data?.gamification;
  const questsLeft = tide?.daily_quests.filter((quest) => !quest.completed).length ?? 0;
  const stats = [
    units.ready && remaining != null ? `${formatEnergy(Math.abs(remaining), units)} ${remaining < 0 ? 'over target' : 'left'}` : null,
    data?.training.active_session ? 'Workout in progress' : nextTitle ? `${nextTitle} next` : null,
    tide ? `Lv ${tide.level.level} · ${questsLeft} ${questsLeft === 1 ? 'quest' : 'quests'} left` : null,
  ].filter((stat): stat is string => stat !== null);

  return (
    <div className="animate-enter flex flex-col items-center gap-3 text-center">
      {mascotOn ? (
        <TideMascot
          stage={tide?.mascot.stage ?? 'steady'}
          mood={tide?.mascot.mood ?? 'encouraging'}
          stance={tide?.mascot.training_stance}
          size={variant === 'page' ? 96 : 76}
          interactive
        />
      ) : null}
      <h2 className={cx('display text-ink', compact ? 'text-[23px]' : 'text-[30px] sm:text-[38px]')}>What are we working on?</h2>
      {stats.length > 0 ? (
        <ul aria-label="Today's context" className="flex max-w-full flex-wrap justify-center gap-1.5">
          {stats.map((stat) => (
            <li key={stat} title={stat} className="num max-w-full truncate rounded-full border border-line/80 bg-surface/60 px-2.5 py-1 text-[12px] font-medium text-ink-2">
              {stat}
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}

export function CoachStarters({ compact = false, onNavigate }: { compact?: boolean; onNavigate?: () => void }) {
  const { busy, engine, focusRef, runInstrument, send, setMode } = useCoach();
  const connected = useOnline() && engine.hasModel;
  const focus = (mode: CoachMode) => {
    setMode(mode);
    focusRef.current?.();
  };
  const ask = (prompt: string, mode: CoachMode) => {
    setMode(mode);
    void send(prompt, { mode });
  };
  const buttonClass = cx(
    'flex min-h-11 items-center justify-center gap-1.5 border border-line/80 bg-surface/60 px-3 text-center text-[12px] font-medium leading-snug text-ink-2 transition-colors hover:bg-accent-soft hover:text-ink disabled:opacity-60',
    compact ? 'h-full w-full rounded-xl' : 'rounded-full',
  );
  const starters = [
    { label: 'Log a meal or water', icon: IconQuick, action: () => focus('quick') },
    {
      label: 'Build a workout', icon: IconStrength,
      action: () => connected ? ask('Help me build my next workout.', 'strength') : focus('strength'),
    },
    {
      label: 'Check quests & level', icon: IconTrophyCrest,
      action: () => {
        if (connected) ask('Show my Tide level, daily quests, and closest medals.', 'tdee');
        else runInstrument('week_recap', 'hype', 'Recap my week', 'tdee');
      },
    },
  ];

  return (
    <ul aria-label="Conversation starters" className={cx('gap-2', compact ? 'grid w-full grid-cols-2' : 'flex flex-wrap justify-center')}>
      {starters.map(({ label, icon: Icon, action }) => (
        <li key={label}>
          <button type="button" disabled={busy} className={buttonClass} onClick={action}>
            <Icon size={15} tone="accent" className="shrink-0" />
            {label}
          </button>
        </li>
      ))}
      <li>
        {connected ? (
          <button type="button" disabled={busy} className={buttonClass} onClick={() => ask('Customize my Tide companion', 'quick')}>
            <IconSpark size={15} tone="accent" className="shrink-0" /> Customize Tide
          </button>
        ) : (
          <Link href="/progress?tab=awards#studio" className={buttonClass} onClick={onNavigate}>
            <IconSpark size={15} tone="accent" className="shrink-0" /> Customize Tide
          </Link>
        )}
      </li>
    </ul>
  );
}
