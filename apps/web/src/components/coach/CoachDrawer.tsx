'use client';

import { ArrowUp, Eraser, PanelRightClose, PanelRightOpen, RotateCcw, X } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import type { CommandResultDto } from '@cadence/contracts';
import { notifyDataChanged, runUndo } from '../../lib/client/api';
import { IconCoach, IconNutritionist, IconPrep, IconQuick, IconSpark, IconStrength, IconTdee, type CadenceIcon } from '../ui/CadenceIcons';
import { cx, Kbd } from '../ui/kit';
import { StagingList } from '../nutrition/StagingList';
import { SetStaging } from '../training/SetStaging';
import { ClarificationCard, ConfirmationCard, diffSpecFrom, EngineBadge, ReceiptCard, RevisionDiffCard } from './Cards';
import { COACH_MODES, useCoach, type CoachMode, type InstrumentKind, type ThreadItem } from './CoachProvider';
import { Instrument } from './Instruments';
import { MicButton, useVoiceRecorder, VoicePanel } from './VoiceRecorder';

interface Starter {
  label: string;
  prompt?: string;
  tool?: InstrumentKind;
}

const MODE_ICON: Record<CoachMode, CadenceIcon> = {
  quick: IconQuick,
  nutritionist: IconNutritionist,
  strength: IconStrength,
  tdee: IconTdee,
  prep: IconPrep,
};

/** One-tap openers shown on an empty thread. Each runs a deterministic instrument, so they work with no model. */
const QUICK_ACTIONS: { label: string; hint: string; mode: CoachMode; tool: InstrumentKind; seed: string; icon: CadenceIcon; tone: 'terracotta' | 'amber' | 'cobalt' }[] = [
  { label: 'Fill my protein gap', hint: 'Foods that close today’s gap', mode: 'nutritionist', tool: 'macro_gap', seed: 'Fill my protein gap', icon: IconNutritionist, tone: 'terracotta' },
  { label: 'Build a 20m finisher', hint: 'EMOM, AMRAP or intervals', mode: 'strength', tool: 'finisher', seed: '20', icon: IconStrength, tone: 'amber' },
  { label: 'Hype or roast my week', hint: 'Your numbers, two moods', mode: 'tdee', tool: 'week_recap', seed: 'hype', icon: IconSpark, tone: 'cobalt' },
];

const STARTERS: Record<CoachMode, Starter[]> = {
  quick: [
    { label: '180g cooked rice and 150g chicken, then change rice to 250g', prompt: 'Log 180g cooked rice and 150g chicken, then change rice to 250g' },
    { label: 'Bulk: breakfast + lunch in one go', prompt: 'Breakfast: 80g oats, 250ml milk, 1 banana; Lunch: 180g cooked rice and 150g chicken' },
    { label: 'weight 78.9 kg', prompt: 'weight 78.9 kg' },
    { label: '3x8 bench 85kg rir 2', prompt: '3x8 bench 85kg rir 2' },
    { label: 'run 5 km 27:30 hr 148', prompt: 'run 5 km 27:30 hr 148' },
  ],
  nutritionist: [
    { label: 'Macro gap finder', tool: 'macro_gap' },
    { label: '45 g protein under 420 kcal', tool: 'macro_gap' },
    { label: 'Cooked ↔ raw yield check', tool: 'yield_check' },
    { label: 'Micronutrient audit', tool: 'micro_audit' },
  ],
  strength: [
    { label: 'Build a 20m finisher', tool: 'finisher' },
    { label: 'Warm-up ramp', tool: 'warmup_ramp' },
    { label: 'Next overload step', tool: 'overload' },
    { label: 'Rotating cycle insight', tool: 'cycle_insight' },
  ],
  tdee: [
    { label: 'Show your math', tool: 'tdee_math' },
    { label: 'Hype or roast my week', tool: 'week_recap' },
    { label: 'Sodium spike or fat gain?', tool: 'spike_filter' },
  ],
  prep: [
    { label: 'Split a recipe Mon–Fri', tool: 'prep_split' },
    { label: 'Cooked ↔ raw yield check', tool: 'yield_check' },
  ],
};

export function CoachDrawer() {
  const coach = useCoach();
  const { open, setOpen, mode, setMode, thread, busy, engine, send, runInstrument, replace, clear, docked, setDocked, focusRef, draftRef } = coach;
  const [draft, setDraft] = useState('');
  const [voiceMeta, setVoiceMeta] = useState<{ confidence?: number } | null>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const endRef = useRef<HTMLDivElement>(null);

  const voice = useVoiceRecorder(
    useCallback((t) => {
      // The transcript lands in the composer, editable, before anything is sent (06 §1.2 S2).
      setDraft(t.text);
      setVoiceMeta({ confidence: t.confidence });
      inputRef.current?.focus();
    }, []),
  );

  useEffect(() => {
    focusRef.current = () => inputRef.current?.focus();
    draftRef.current = (text: string) => {
      setDraft(text);
      const el = inputRef.current;
      if (el) {
        el.focus();
        window.requestAnimationFrame(() => el.setSelectionRange(text.length, text.length));
      }
    };
    return () => {
      focusRef.current = null;
      draftRef.current = null;
    };
  }, [focusRef, draftRef]);

  useEffect(() => {
    if (open) endRef.current?.scrollIntoView({ block: 'end', behavior: 'smooth' });
  }, [thread.length, open]);

  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !event.defaultPrevented) setOpen(false);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, setOpen]);

  const submit = () => {
    const text = draft.trim();
    if (!text || busy) return;
    setDraft('');
    const meta = voiceMeta;
    setVoiceMeta(null);
    void send(text, meta ? { via: 'voice', confidence: meta.confidence } : {});
  };

  const current = COACH_MODES.find((m) => m.id === mode) ?? COACH_MODES[0]!;

  return (
    <>
      {open ? <button type="button" aria-label="Close coach" tabIndex={-1} className={cx('fade-in fixed inset-0 z-[55] cursor-default', docked ? 'xl:hidden' : '')} style={{ background: 'var(--scrim)' }} onClick={() => setOpen(false)} /> : null}
      <aside
        aria-label="Tidemark AI Coach"
        inert={!open}
        className={cx(
          'fixed inset-y-0 right-0 z-[60] flex w-full max-w-[460px] flex-col border-l border-line bg-elevated transition-transform duration-300 ease-spring',
          open ? 'translate-x-0' : 'pointer-events-none translate-x-full',
        )}
        style={{ boxShadow: open ? 'var(--shadow-sheet)' : 'none' }}
      >
        {/* header */}
        <header className="safe-t border-b border-line px-5 pb-3 pt-4">
          <div className="flex items-start gap-3">
            <span className="orb !h-9 !w-9 shrink-0 [&::before]:hidden" aria-hidden>
              <IconCoach size={19} tone="ink" live={busy} />
            </span>
            <div className="min-w-0 flex-1">
              <p className="display text-[23px] leading-none text-ink">
                Tidemark <span className="display-italic text-accent-ink">Coach</span>
              </p>
              <p className="mt-1.5 text-[12px] text-ink-3">{current.blurb}</p>
            </div>
            <button
              type="button"
              className="btn btn-quiet btn-icon btn-sm hidden xl:inline-flex"
              onClick={() => setDocked(!docked)}
              aria-pressed={docked}
              title={docked ? 'Float over the page' : 'Dock beside the page'}
              aria-label={docked ? 'Undock coach' : 'Dock coach beside the page'}
            >
              {docked ? <PanelRightClose size={16} /> : <PanelRightOpen size={16} />}
            </button>
            <button type="button" className="btn btn-quiet btn-icon btn-sm" onClick={clear} title="Clear this thread" aria-label="Clear this thread" disabled={thread.length === 0}>
              <Eraser size={15} />
            </button>
            <button type="button" className="btn btn-quiet btn-icon btn-sm" onClick={() => setOpen(false)} aria-label="Close coach">
              <X size={17} />
            </button>
          </div>
          <div role="tablist" aria-label="Coach mode" className="no-scrollbar -mx-5 mt-3 flex gap-1.5 overflow-x-auto px-5 pb-0.5">
            {COACH_MODES.map((m) => {
              const ModeIcon = MODE_ICON[m.id];
              return (
                <button key={m.id} type="button" role="tab" aria-selected={mode === m.id} data-on={mode === m.id} data-tone="accent" className="pill shrink-0 !pl-2" onClick={() => setMode(m.id)}>
                  <ModeIcon size={15} tone={mode === m.id ? 'ink' : 'terracotta'} />
                  {m.label}
                </button>
              );
            })}
          </div>
          <div className="mt-2.5">
            <EngineBadge engine={engine} />
          </div>
        </header>

        {/* thread */}
        <div className="scroll-quiet min-h-0 flex-1 space-y-3 overflow-y-auto px-5 py-4" aria-live="polite">
          {thread.length === 0 ? (
            <div className="pt-2">
              <p className="display text-[28px] leading-[1.08] text-ink">
                Say it once.
                <br />
                <span className="display-italic text-ink-3">See exactly what changed.</span>
              </p>
              <p className="mt-3 text-[13.5px] leading-relaxed text-ink-2">
                Results come back as receipts attached to your data — with the channel, the cost and an Undo — not as a chat transcript. Paste several lines to stage a bulk add.
              </p>
              <ul className="mt-4 grid gap-2">
                {QUICK_ACTIONS.map((a) => (
                  <li key={a.label}>
                    <button
                      type="button"
                      className="tactile group flex w-full items-center gap-3 rounded-2xl border border-line bg-bg px-3.5 py-3 text-left"
                      onClick={() => {
                        setMode(a.mode);
                        runInstrument(a.tool, a.seed);
                      }}
                    >
                      <span className="grid h-10 w-10 shrink-0 place-items-center rounded-full bg-surface text-ink">
                        <a.icon size={21} tone={a.tone} />
                      </span>
                      <span className="min-w-0 flex-1">
                        <span className="block text-[14.5px] font-bold tracking-[-0.01em] text-ink">{a.label}</span>
                        <span className="block text-[12px] text-ink-3">{a.hint}</span>
                      </span>
                      <ArrowUp size={15} className="rotate-45 text-ink-3 transition-transform duration-200 ease-spring group-hover:translate-x-0.5 group-hover:-translate-y-0.5 group-hover:text-accent-ink" aria-hidden />
                    </button>
                  </li>
                ))}
              </ul>
              {!engine.hasModel && !engine.loading ? (
                <p className="mt-3 rounded-xl border border-dashed border-line-strong px-3 py-2 text-[12.5px] text-ink-2">
                  No model is connected, so commands use the deterministic grammar (<span className="num">rice 250g</span>, <span className="num">w 78.9 kg</span>, <span className="num">3x8 bench 85kg</span>). Sentence-level
                  understanding needs a model in Settings — a chat subscription is not an API key.
                </p>
              ) : null}
            </div>
          ) : null}

          {thread.map((item) => (
            <ThreadRow
              key={item.id}
              item={item}
              busy={busy}
              onRetry={(text) => void send(text)}
              onChoose={(runId, choice, original) => void send(original, { parentRunId: runId, choice })}
              onResolved={(id, text, result) => replace(id, { id, kind: 'result', text, result, preview: null })}
            />
          ))}
          <div ref={endRef} />
        </div>

        {/* starters */}
        <div className="no-scrollbar flex gap-1.5 overflow-x-auto border-t border-line px-5 py-2.5">
          {STARTERS[mode].map((s) => (
            <button
              key={s.label}
              type="button"
              className="pill shrink-0 !font-medium"
              onClick={() => {
                if (s.tool) runInstrument(s.tool, s.label);
                else if (s.prompt) {
                  setDraft(s.prompt);
                  inputRef.current?.focus();
                }
              }}
            >
              {s.tool ? <IconSpark size={13} /> : null}
              <span className="max-w-[230px] truncate">{s.label}</span>
            </button>
          ))}
        </div>

        {/* composer */}
        <div className="safe-b border-t border-line bg-bg px-5 pb-4 pt-3">
          <VoicePanel voice={voice} />
          <div className="flex items-end gap-2 rounded-[22px] border border-line-strong bg-elevated p-1.5 pl-3.5 focus-within:border-accent">
            <textarea
              ref={inputRef}
              rows={1}
              value={draft}
              onChange={(e) => {
                setDraft(e.target.value);
                if (voiceMeta && e.target.value.trim() === '') setVoiceMeta(null);
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                  e.preventDefault();
                  submit();
                }
              }}
              placeholder={engine.hasModel || mode !== 'quick' ? current.placeholder : 'Search foods or type  rice 250g'}
              aria-label="Command"
              className="scroll-quiet max-h-[148px] min-h-[40px] flex-1 resize-none bg-transparent py-2.5 text-[14.5px] leading-snug text-ink outline-none placeholder:text-ink-3"
              style={{ height: Math.min(148, 40 + (draft.split('\n').length - 1) * 20) }}
            />
            <MicButton voice={voice} />
            <button type="button" className="btn btn-primary btn-icon shrink-0" onClick={submit} disabled={busy || draft.trim() === ''} aria-label="Send">
              <ArrowUp size={17} strokeWidth={2.6} />
            </button>
          </div>
          <p className="mt-2 flex items-center justify-between text-[11px] text-ink-3">
            <span>
              <Kbd>↵</Kbd> send · <Kbd>⇧↵</Kbd> new line · <Kbd>⌘K</Kbd> focus
            </span>
            {voiceMeta ? <span className="chip chip-dashed">voice transcript — check before sending</span> : null}
          </p>
        </div>
      </aside>
    </>
  );
}

function ThreadRow({
  item,
  busy,
  onRetry,
  onChoose,
  onResolved,
}: {
  item: ThreadItem;
  busy: boolean;
  onRetry: (text: string) => void;
  onChoose: (runId: string, choice: string, original: string) => void;
  onResolved: (id: string, text: string, result: CommandResultDto) => void;
}) {
  const { engine } = useCoach();
  switch (item.kind) {
    case 'user':
      return (
        <div className="rise flex justify-end">
          <p className="max-w-[88%] whitespace-pre-wrap rounded-[18px] rounded-br-md bg-ink px-3.5 py-2 text-[14px] leading-snug text-bg">
            {item.via === 'voice' ? <span className="mr-1.5 text-[10.5px] font-bold uppercase tracking-[0.1em] opacity-60">voice</span> : null}
            {item.text}
          </p>
        </div>
      );
    case 'pending':
      return (
        <div className="rise flex items-center gap-2.5 text-[13px] text-ink-3" role="status">
          <span className="flex gap-1">
            {[0, 1, 2].map((i) => (
              <span key={i} className="thinking-dot h-1.5 w-1.5 rounded-full bg-accent" style={{ animationDelay: `${i * 140}ms` }} />
            ))}
          </span>
          {item.label}
        </div>
      );
    case 'result': {
      const diff = diffSpecFrom(item.preview);
      const failed = item.result.status === 'failed' || item.result.status === 'timed_out';
      return (
        <div className="space-y-2.5">
          {item.result.status === 'awaiting_confirmation' && item.result.pending_confirmation ? (
            <ConfirmationCard result={item.result} onResolved={(next) => onResolved(item.id, item.text, next)} />
          ) : item.result.status === 'awaiting_clarification' && item.result.clarification ? (
            <ClarificationCard result={item.result} disabled={busy} onChoose={(choice) => (item.result.run_id ? onChoose(item.result.run_id, choice, item.text) : onRetry(`${item.text} (${choice})`))} />
          ) : (
            <ReceiptCard result={item.result} engine={engine} />
          )}
          {diff && !failed ? <RevisionDiffCard spec={diff} result={item.result} /> : null}
          {failed ? (
            <button type="button" className="btn btn-sm" onClick={() => onRetry(item.text)}>
              <RotateCcw size={13} /> Retry
            </button>
          ) : null}
        </div>
      );
    }
    case 'staging':
      return (
        <div className="rise rounded-[18px] border border-line bg-bg px-4 py-3.5">
          <p className="eyebrow">Bulk staging · nothing is logged yet</p>
          <p className="display mb-3 mt-1 text-[21px] text-ink">
            <span className="num text-[19px]">{item.rows.length}</span> items staged
          </p>
          <StagingList initialRows={item.rows} date={item.date} compact onUndo={(ref) => runUndo(ref).then(() => notifyDataChanged())} />
        </div>
      );
    case 'sets':
      return (
        <div className="rise rounded-[18px] border border-line bg-bg px-4 py-3.5">
          <p className="eyebrow">Bulk sets · nothing is logged yet</p>
          <p className="display mb-3 mt-1 text-[21px] text-ink">Routine staged</p>
          <SetStaging initialLines={item.lines} />
        </div>
      );
    case 'instrument':
      return <Instrument tool={item.tool} seed={item.seed} />;
    case 'note':
      return (
        <div
          role={item.tone === 'err' ? 'alert' : 'status'}
          className={cx('rise rounded-[18px] border border-dashed px-4 py-3', item.tone === 'err' ? 'border-err/60' : item.tone === 'attn' ? 'border-attn/60' : 'border-line-strong')}
        >
          <p className="text-[13.5px] font-semibold text-ink">{item.title}</p>
          <p className="mt-1 text-[12.5px] leading-snug text-ink-2">{item.text}</p>
          {item.retry ? (
            <button type="button" className="btn btn-sm mt-2.5" onClick={() => onRetry(item.retry ?? '')}>
              <RotateCcw size={13} /> Retry
            </button>
          ) : null}
        </div>
      );
  }
}

/** Floating pulsing Coach Orb with an unread / needs-you status dot. */
export function CoachOrb() {
  const { open, setOpen, unread, needsYou, busy } = useCoach();
  if (open) return null;
  return (
    <button
      type="button"
      onClick={() => setOpen(true)}
      aria-label={`Open Tidemark Coach${unread > 0 ? `, ${unread} new` : ''}${needsYou ? ', needs your confirmation' : ''}`}
      title="Tidemark Coach  ⌘K"
      className="orb fixed bottom-[calc(env(safe-area-inset-bottom)+84px)] right-4 z-50 md:bottom-7 md:right-7"
    >
      <span className="orb-orbit" aria-hidden>
        <span />
      </span>
      <IconCoach size={27} tone="ink" live strokeWidth={1.6} className={busy ? 'animate-pulse' : ''} />
      {needsYou || unread > 0 ? (
        <span
          className={cx(
            'num absolute -right-0.5 -top-0.5 grid h-[21px] min-w-[21px] place-items-center rounded-full border-2 border-bg px-1 text-[10.5px] font-bold',
            needsYou ? 'bg-attn text-bg' : 'bg-ink text-bg',
          )}
        >
          {needsYou ? '!' : unread}
        </span>
      ) : (
        <span className="absolute right-0.5 top-0.5 h-3 w-3 rounded-full border-2 border-bg bg-ok" aria-hidden />
      )}
    </button>
  );
}
