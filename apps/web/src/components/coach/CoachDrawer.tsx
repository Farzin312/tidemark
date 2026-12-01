'use client';

import { ArrowUp, Eraser, PanelRightClose, PanelRightOpen, RotateCcw, X } from 'lucide-react';
import Link from 'next/link';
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
import { AttachButton, AttachmentPreview, usePhotoAttachment, VisionGateNotice, VisionResultCard } from './VisionAttach';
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

/** One-tap openers shown on an empty thread. Each runs a local instrument, so they work with no model. */
const QUICK_ACTIONS: { label: string; hint: string; mode: CoachMode; tool: InstrumentKind; seed: string; icon: CadenceIcon; tone: 'terracotta' | 'amber' | 'cobalt' }[] = [
  { label: 'Fill my protein gap', hint: 'Foods that close it', mode: 'nutritionist', tool: 'macro_gap', seed: 'Fill my protein gap', icon: IconNutritionist, tone: 'terracotta' },
  { label: 'Build a 20-min finisher', hint: 'EMOM, AMRAP, intervals', mode: 'strength', tool: 'finisher', seed: '20', icon: IconStrength, tone: 'amber' },
  { label: 'Recap my week', hint: 'Hype or roast', mode: 'tdee', tool: 'week_recap', seed: 'hype', icon: IconSpark, tone: 'cobalt' },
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
  const { open, setOpen, mode, setMode, thread, busy, engine, send, sendImage, retryImage, runInstrument, replace, clear, docked, setDocked, focusRef, draftRef } = coach;
  const attachment = usePhotoAttachment();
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

  const photo = attachment.photo;
  const submit = () => {
    const text = draft.trim();
    if (busy || (!text && !photo)) return;
    setDraft('');
    const meta = voiceMeta;
    setVoiceMeta(null);
    if (photo) {
      // The thread keeps its own thumbnail, so the composer's copy can be released straight away.
      void sendImage(photo.file, text);
      attachment.clear();
      return;
    }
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
          'fixed inset-y-0 right-0 z-[60] flex w-full flex-col border-l border-line bg-elevated transition-transform duration-300 ease-out sm:max-w-[430px] xl:max-w-[392px] 2xl:max-w-[430px]',
          open ? 'translate-x-0' : 'pointer-events-none translate-x-full',
        )}
        style={{ boxShadow: open ? 'var(--shadow-sheet)' : 'none' }}
      >
        {/* header */}
        <header className="safe-t border-b border-line pb-2.5 pl-5 pr-2.5 pt-2.5">
          <div className="flex items-center gap-2">
            <IconCoach size={20} className="shrink-0 text-ink" />
            <p className="display text-[18px] text-ink">Coach</p>
            <div className="min-w-0 flex-1">
              <EngineBadge engine={engine} />
            </div>
            <button
              type="button"
              className="btn btn-quiet btn-icon hidden shrink-0 xl:inline-flex"
              onClick={() => setDocked(!docked)}
              aria-pressed={docked}
              title={docked ? 'Float over the page' : 'Dock beside the page'}
              aria-label={docked ? 'Undock coach' : 'Dock coach beside the page'}
            >
              {docked ? <PanelRightClose size={16} /> : <PanelRightOpen size={16} />}
            </button>
            <button type="button" className="btn btn-quiet btn-icon shrink-0" onClick={clear} title="Clear thread" aria-label="Clear thread" disabled={thread.length === 0}>
              <Eraser size={15} />
            </button>
            <button type="button" className="btn btn-quiet btn-icon shrink-0" onClick={() => setOpen(false)} aria-label="Close coach">
              <X size={18} />
            </button>
          </div>
          <div role="tablist" aria-label="Coach mode" className="no-scrollbar -ml-5 -mr-2.5 mt-2 flex gap-1.5 overflow-x-auto pl-5 pr-2.5">
            {COACH_MODES.map((m) => {
              const ModeIcon = MODE_ICON[m.id];
              const on = mode === m.id;
              return (
                <button key={m.id} type="button" role="tab" aria-selected={on} data-on={on} className="pill shrink-0 !pl-2.5" onClick={() => setMode(m.id)}>
                  <ModeIcon size={15} tone={on ? 'ink' : 'terracotta'} />
                  {m.label}
                </button>
              );
            })}
          </div>
        </header>

        {/* thread */}
        <div className="scroll-quiet min-h-0 flex-1 space-y-3 overflow-y-auto overscroll-contain px-5 py-4" aria-live="polite">
          {thread.length === 0 ? (
            <div className="animate-enter">
              <p className="eyebrow">Start with</p>
              <ul className="mt-2.5 grid gap-2">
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
                      <span className="grid h-9 w-9 shrink-0 place-items-center rounded-full bg-surface text-ink">
                        <a.icon size={19} tone={a.tone} />
                      </span>
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-[14px] font-semibold tracking-[-0.01em] text-ink">{a.label}</span>
                        <span className="block truncate text-[12px] text-ink-3">{a.hint}</span>
                      </span>
                      <ArrowUp size={15} className="shrink-0 rotate-45 text-ink-3 transition-colors duration-150 group-hover:text-ink" aria-hidden />
                    </button>
                  </li>
                ))}
              </ul>
              {!engine.hasModel && !engine.loading ? (
                <p className="mt-3 text-[12.5px] text-ink-3">
                  Local grammar active ·{' '}
                  <Link href="/settings#models" onClick={() => setOpen(false)} className="font-medium text-ink-2 underline decoration-line-strong underline-offset-4 transition-colors hover:text-ink">
                    Connect an AI model in Settings →
                  </Link>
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
              onRetryImage={(id, grant) => void retryImage(id, { grant })}
              onNavigate={() => setOpen(false)}
            />
          ))}
          <div ref={endRef} />
        </div>

        {/* starters */}
        <div className="no-scrollbar flex gap-1.5 overflow-x-auto border-t border-line px-5 py-2">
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
              <span className="max-w-[210px] truncate">{s.label}</span>
            </button>
          ))}
        </div>

        {/* composer */}
        <div className="relative border-t border-line bg-bg px-4 pb-[calc(env(safe-area-inset-bottom)+0.75rem)] pt-3 sm:px-5" {...attachment.dropProps}>
          {attachment.dragging ? (
            <div className="pointer-events-none absolute inset-1 z-10 grid place-items-center rounded-[20px] border border-dashed border-accent bg-bg/90 text-[13px] font-semibold text-accent-ink" aria-hidden>
              Drop the photo to attach it
            </div>
          ) : null}
          <VoicePanel voice={voice} />
          {photo ? <AttachmentPreview photo={photo} onRemove={attachment.clear} hint="Meal, label, scale or workout — add a note if it helps." className="mb-2" /> : null}
          {attachment.refusal ? (
            <p role="alert" className="mb-2 text-[12px] text-attn">
              {attachment.refusal}
            </p>
          ) : null}
          <div className="aurora-focus flex items-end gap-1 rounded-[24px] p-1.5 pl-1.5">
            <AttachButton onFile={(file) => attachment.attach(file)} disabled={busy} label="Attach a photo" />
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
              placeholder={photo ? 'Add a note (optional)' : engine.hasModel || mode !== 'quick' ? current.placeholder : 'rice 250g · w 78.9kg · 3x8 bench'}
              aria-label="Command"
              className="scroll-quiet max-h-[148px] min-h-[40px] flex-1 resize-none bg-transparent py-2.5 text-[14.5px] leading-snug text-ink outline-none focus-visible:!outline-none placeholder:text-ink-3"
              style={{ height: Math.min(148, 40 + (draft.split('\n').length - 1) * 20) }}
            />
            <MicButton voice={voice} />
            <button type="button" className="btn btn-primary btn-icon shrink-0" onClick={submit} disabled={busy || (draft.trim() === '' && !photo)} aria-label={photo ? 'Send photo' : 'Send'}>
              <ArrowUp size={17} strokeWidth={2.6} />
            </button>
          </div>
          {voiceMeta ? <p className="mt-2 text-[11.5px] text-ink-3">Voice transcript — review, then send.</p> : null}
          <p className="mt-2 hidden items-center gap-1.5 text-[11px] text-ink-3 sm:flex">
            <Kbd>↵</Kbd> send <span aria-hidden>·</span> <Kbd>⇧↵</Kbd> new line <span aria-hidden>·</span> <Kbd>⌘K</Kbd> focus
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
  onRetryImage,
  onNavigate,
}: {
  item: ThreadItem;
  busy: boolean;
  onRetry: (text: string) => void;
  onChoose: (runId: string, choice: string, original: string) => void;
  onResolved: (id: string, text: string, result: CommandResultDto) => void;
  onRetryImage: (id: string, grant: boolean) => void;
  /** Closes the drawer when a link inside a row leaves the page. */
  onNavigate: () => void;
}) {
  const { engine } = useCoach();
  switch (item.kind) {
    case 'user':
      return (
        <div className="rise flex flex-col items-end gap-1.5">
          {item.image ? (
            // The user's own photo from a local object URL: nothing to optimise.
            // eslint-disable-next-line @next/next/no-img-element
            <img src={item.image} alt="Photo you sent" className="max-h-44 max-w-[62%] rounded-[18px] rounded-br-md object-cover" />
          ) : null}
          {item.text ? (
            <p className="max-w-[88%] whitespace-pre-wrap break-words rounded-[18px] rounded-br-md bg-ink px-3.5 py-2 text-[14px] leading-snug text-bg">
              {item.via === 'voice' ? <span className="mr-1.5 text-[10.5px] font-bold uppercase tracking-[0.1em] opacity-60">voice</span> : null}
              {item.text}
            </p>
          ) : null}
        </div>
      );
    case 'vision':
      if (item.state === 'done' && item.result) return <VisionResultCard result={item.result} date={item.date} onNavigate={onNavigate} className="animate-enter border-l-2 border-line-strong pl-3.5" />;
      if (item.failure) {
        return <VisionGateNotice failure={item.failure} busy={item.state === 'granting' || item.state === 'working'} onGrant={() => onRetryImage(item.id, true)} onRetry={() => onRetryImage(item.id, false)} onNavigate={onNavigate} />;
      }
      return (
        <div className="rise flex items-center gap-2.5 text-[13px] text-ink-3" role="status">
          <span className="flex gap-1">
            {[0, 1, 2].map((i) => (
              <span key={i} className="thinking-dot h-1.5 w-1.5 rounded-full bg-accent" style={{ animationDelay: `${i * 140}ms` }} />
            ))}
          </span>
          Reading the photo…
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
        <div className="animate-enter rounded-2xl border border-line bg-bg px-4 py-3.5">
          <p className="eyebrow">Preview</p>
          <p className="mb-3 mt-1 text-[16px] font-semibold tracking-[-0.01em] text-ink">
            <span className="num">{item.rows.length}</span> meal items
          </p>
          <StagingList initialRows={item.rows} date={item.date} compact onUndo={(ref) => runUndo(ref).then(() => notifyDataChanged())} />
        </div>
      );
    case 'sets':
      return (
        <div className="animate-enter rounded-2xl border border-line bg-bg px-4 py-3.5">
          <p className="eyebrow">Preview</p>
          <p className="mb-3 mt-1 text-[16px] font-semibold tracking-[-0.01em] text-ink">Sets</p>
          <SetStaging initialLines={item.lines} />
        </div>
      );
    case 'instrument':
      return <Instrument tool={item.tool} seed={item.seed} />;
    case 'note':
      return (
        <div
          role={item.tone === 'err' ? 'alert' : 'status'}
          className={cx('animate-enter rounded-2xl border px-4 py-3', item.tone === 'err' ? 'border-err/40 bg-err/5' : item.tone === 'attn' ? 'border-attn/40 bg-surface/60' : 'border-line bg-surface/60')}
        >
          <p className="text-[13.5px] font-semibold text-ink">{item.title}</p>
          <p className="mt-0.5 break-words text-[12.5px] leading-snug text-ink-2">{item.text}</p>
          {item.retry ? (
            <button type="button" className="btn btn-sm mt-2.5" onClick={() => onRetry(item.retry ?? '')}>
              <RotateCcw size={13} /> Retry
            </button>
          ) : null}
        </div>
      );
  }
}

/**
 * The Coach capsule. Phones: a calm 48px pill above the tab bar. Desktop: the top-bar command pill and ⌘K
 * already open the Coach, so the capsule only appears when there is something waiting for you.
 */
export function CoachOrb() {
  const { open, setOpen, unread, needsYou, busy } = useCoach();
  if (open) return null;
  const waiting = needsYou || busy || unread > 0;
  return (
    <button
      type="button"
      onClick={() => setOpen(true)}
      data-attn={needsYou || busy}
      aria-label={`Open Coach${unread > 0 ? `, ${unread} new` : ''}${needsYou ? ', needs your confirmation' : ''}`}
      title="Coach  ⌘K"
      className={cx('orb fixed bottom-[calc(env(safe-area-inset-bottom)+70px)] right-4 z-[45] md:bottom-6 md:right-6', !waiting && 'md:hidden')}
    >
      <IconCoach size={22} tone="ink" />
      {needsYou || unread > 0 ? (
        <span className={cx('num absolute -right-1 -top-1 grid h-5 min-w-5 place-items-center rounded-full border-2 border-bg px-1 text-[10.5px] font-bold', needsYou ? 'bg-ink text-bg' : 'bg-accent text-on-accent')}>
          {needsYou ? '!' : unread}
        </span>
      ) : null}
    </button>
  );
}
