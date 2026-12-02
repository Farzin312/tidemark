'use client';

import { ChevronRight, RotateCcw } from 'lucide-react';
import Link from 'next/link';
import { useEffect, useRef, type ReactNode } from 'react';
import type { CommandResultDto } from '@cadence/contracts';
import { api, notifyDataChanged, runUndo } from '../../lib/client/api';
import { localDate } from '../../lib/client/format';
import { useApi } from '../../lib/client/hooks';
import { formatEnergy, useSharedSettings, useUnits } from '../../lib/client/units';
import { TideMascot } from '../mascot/TideMascot';
import { SetStaging } from '../training/SetStaging';
import { IconCoach, IconLiveBars, IconNutritionist, IconQuick, IconShield, IconSpark, IconStrength, IconTdee, IconTrophyCrest, type CadenceIcon, type IconTone } from '../ui/CadenceIcons';
import { cx } from '../ui/kit';
import { CoachMealPreview, ExerciseChoices, ClarificationCard, ConfirmationCard, diffSpecFrom, ReceiptCard, RevisionDiffCard, UndoButton, type OnMealCommitted } from './Cards';
import { MODE_ICON } from './CoachComposer';
import { COACH_MODES, useCoach, type CoachMode, type InstrumentKind, type ThreadItem } from './CoachProvider';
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

// ─────────────────────────────────────────────────────────────── empty state

interface Starter {
  label: string;
  hint: string;
  mode: CoachMode;
  tool: InstrumentKind;
  seed: string;
  icon: CadenceIcon;
}

/** Each starter runs a local instrument straight away — read-only arithmetic, so it works with no model. */
const STARTERS: Starter[] = [
  { label: 'Fill my protein gap', hint: 'Foods that close it today', mode: 'nutritionist', tool: 'macro_gap', seed: 'Fill my protein gap', icon: IconNutritionist },
  { label: 'Build a 20-min finisher', hint: 'EMOM, AMRAP or intervals', mode: 'strength', tool: 'finisher', seed: '20', icon: IconStrength },
  { label: 'Show my TDEE math', hint: 'Why expenditure moved', mode: 'tdee', tool: 'tdee_math', seed: '', icon: IconTdee },
  { label: 'Recap my week', hint: 'Hype reel or gentle roast', mode: 'tdee', tool: 'week_recap', seed: 'hype', icon: IconSpark },
];

interface AskChip {
  label: string;
  /** Sent to the connected model (it can call the matching tool: preferences, gamification, inbox, logging). */
  prompt: string;
  mode: CoachMode;
  icon: CadenceIcon;
  tone: IconTone;
  /** With no model connected, the same request opens the manual screen that answers it. */
  href?: string;
  /** With no model connected, place text in the composer instead (the local grammar logs it). */
  draft?: string;
}

/** The expanded Coach + MCP engine in four taps. Every chip still has a manual path without a model. */
const ASK_CHIPS: AskChip[] = [
  { label: 'Set up my profile & daily targets', prompt: 'Help me set up my profile, units and daily targets.', mode: 'tdee', icon: IconTdee, tone: 'accent', href: '/settings#profile' },
  { label: 'Check my Tide level, streaks & next medals', prompt: 'What is my Tide level, my current streaks, and which medals am I closest to?', mode: 'tdee', icon: IconTrophyCrest, tone: 'gold', href: '/progress' },
  { label: 'Review my pending approvals', prompt: 'Show my pending approvals and explain each change.', mode: 'quick', icon: IconShield, tone: 'cobalt', href: '/activity?tab=inbox' },
  { label: 'Log a meal or workout', prompt: '', mode: 'quick', icon: IconQuick, tone: 'coral', draft: '' },
];

/**
 * The calm first screen: Tide beside one question, the mode switcher, four engine chips (profile, Tide level,
 * approvals, logging) and four local instruments that run at once with no model.
 */
export function CoachEmptyState({ onNavigate, compact = false, className }: { onNavigate?: () => void; compact?: boolean; className?: string }) {
  const { mode, setMode, runInstrument, engine, send, compose } = useCoach();
  const units = useUnits();
  const settings = useSharedSettings();
  const date = localDate();
  const today = useApi(`coach-today:${date}`, (signal) => api.today(date, signal));
  const remaining = today.data?.nutrition.remaining?.energy_kcal;
  const next = today.data?.training.next_planned?.day_name;
  const tide = today.data?.gamification;
  const mascotOn = settings?.data?.preferences['ui.mascot_enabled'] !== false;
  const context = [
    units.ready && remaining != null ? `${formatEnergy(Math.abs(remaining), units)} ${remaining < 0 ? 'over target' : 'left today'}` : null,
    today.data?.training.active_session ? 'Workout in progress' : next ? `${next} next` : null,
    tide ? `Tide level ${tide.level.level}` : null,
  ].filter(Boolean).join(' · ');
  const linkClass = 'link-target font-medium text-ink-2 underline decoration-line-strong underline-offset-4 transition-colors hover:text-ink';
  const chipClass = cx(
    'group flex min-h-11 w-full items-center gap-2.5 rounded-xl border border-line bg-elevated px-3 text-left shadow-[var(--shadow-lip)] transition-[border-color,transform,box-shadow] duration-150',
    'hover:border-accent/50 active:translate-y-px active:shadow-none',
    compact ? 'py-2' : 'py-2 sm:py-2.5',
  );
  const chipBody = (chip: AskChip) => (
    <>
      <span className="grid h-8 w-8 shrink-0 place-items-center rounded-lg bg-surface">
        <chip.icon size={18} tone={chip.tone} />
      </span>
      <span className={cx('min-w-0 flex-1 font-semibold leading-snug tracking-[-0.01em] text-ink', compact ? 'text-[13px]' : 'text-[13.5px]')}>{chip.label}</span>
      <ChevronRight size={15} className="shrink-0 text-ink-3 transition-transform duration-150 group-hover:translate-x-0.5" aria-hidden />
    </>
  );

  return (
    <div className={cx('animate-enter', className)}>
      <div className={cx('flex items-center', compact ? 'gap-3' : 'gap-4 sm:gap-6')}>
        {mascotOn ? (
          <TideMascot stage="steady" mood="encouraging" size={compact ? 76 : 92} interactive ariaLabel="Tide, your training companion, ready to help" className="shrink-0" />
        ) : null}
        <div className="min-w-0">
          <p className="eyebrow !text-accent-ink">{mascotOn ? 'Tide · your Coach' : 'Coach'}</p>
          <h2 className={cx('display mt-1 text-ink', compact ? 'text-[21px]' : 'text-[28px] sm:text-[34px]')}>What are we working on?</h2>
          <p className={cx('mt-1.5 max-w-[46ch] text-ink-3', compact ? 'text-[13px]' : 'text-[14.5px]')}>Log a meal, a set or a weigh-in in plain words — or ask about your numbers.</p>
          {context ? <p className="num mt-1.5 text-[12px] text-ink-2">{context}</p> : null}
        </div>
      </div>

      {/* The mode strip scrolls out to the screen (or drawer) edge on phones rather than clipping at the gutter. */}
      <div className={cx('no-scrollbar flex gap-1.5 overflow-x-auto pb-1', compact ? '-mx-5 mt-4 px-5' : '-mx-4 mt-5 px-4 sm:-mx-1 sm:mt-6 sm:px-1')} role="radiogroup" aria-label="Coach mode">
        {COACH_MODES.map((m) => {
          const Icon = MODE_ICON[m.id];
          const on = m.id === mode;
          return (
            <button key={m.id} type="button" role="radio" aria-checked={on} data-on={on} data-tone="accent" className="pill shrink-0" title={m.blurb} onClick={() => setMode(m.id)}>
              <Icon size={14} tone={on ? 'accent' : 'ink'} className="shrink-0" />
              {m.label}
            </button>
          );
        })}
      </div>

      <p className={cx('eyebrow', compact ? 'mt-4' : 'mt-5 sm:mt-6')}>{engine.hasModel ? 'Ask your Coach' : 'Jump in'}</p>
      <ul className={cx('mt-2 grid gap-2', !compact && 'sm:grid-cols-2')}>
        {ASK_CHIPS.map((chip) => (
          <li key={chip.label}>
            {!engine.hasModel && chip.href ? (
              <Link href={chip.href} onClick={onNavigate} className={chipClass}>
                {chipBody(chip)}
              </Link>
            ) : (
              <button
                type="button"
                className={chipClass}
                onClick={() => {
                  setMode(chip.mode);
                  if (chip.draft !== undefined || !engine.hasModel) compose(chip.draft ?? '', chip.mode);
                  else void send(chip.prompt, { mode: chip.mode });
                }}
              >
                {chipBody(chip)}
              </button>
            )}
          </li>
        ))}
      </ul>

      <p className={cx('eyebrow', compact ? 'mt-4' : 'mt-5 sm:mt-6')}>Local instruments · $0</p>
      {/* Frameless hairline grid on the canvas: no box around the instruments. */}
      <ul className={cx('mt-2 grid grid-cols-2 border-y border-line', !compact && 'sm:grid-cols-4')}>
        {STARTERS.map((s, i) => (
          <li key={s.label} className={cx('border-line', i % 2 === 1 && 'border-l', i >= 2 && 'border-t', !compact && i >= 1 && 'sm:border-l', !compact && i >= 2 && 'sm:border-t-0')}>
            <button
              type="button"
              className={cx('group flex h-full min-h-11 w-full flex-col items-start gap-2 text-left transition-colors duration-150 hover:bg-surface', compact ? 'p-3' : 'p-3.5')}
              onClick={() => {
                setMode(s.mode);
                runInstrument(s.tool, s.seed, s.label, s.mode);
              }}
            >
              <s.icon size={compact ? 18 : 20} tone="ink" className="text-ink-2 group-hover:text-accent-ink group-focus-visible:text-accent-ink" />
              <span className="min-w-0">
                <span className={cx('block font-semibold leading-snug tracking-[-0.01em] text-ink', compact ? 'text-[13px]' : 'text-[13.5px]')}>{s.label}</span>
                <span className="mt-0.5 block text-[12px] leading-snug text-ink-3">{s.hint}</span>
              </span>
            </button>
          </li>
        ))}
      </ul>

      <p className="mt-4 text-[12px] leading-relaxed text-ink-3">
        Quick Log parses offline. The 11 local instruments cost $0 and calculate with data already loaded.
        Optionally connect ChatGPT or Claude in{' '}
        <Link href="/settings#apps" onClick={onNavigate} className={linkClass}>
          Settings → Apps
        </Link>
        {!engine.hasModel && !engine.loading ? (
          <>
            {' '}or{' '}
            <Link href="/settings#models" onClick={onNavigate} className={linkClass}>
              connect a model
            </Link>
          </>
        ) : null}
        .
      </p>
    </div>
  );
}
