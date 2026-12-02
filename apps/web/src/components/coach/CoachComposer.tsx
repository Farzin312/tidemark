'use client';

import { ArrowUp, Check, ChevronDown, Loader2, SlidersHorizontal } from 'lucide-react';
import { useCallback, useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { formatEnergy, formatWeight, useUnits } from '../../lib/client/units';
import { IconNutritionist, IconPrep, IconQuick, IconStrength, IconTdee, type CadenceIcon, type IconTone } from '../ui/CadenceIcons';
import { cx, Kbd } from '../ui/kit';
import { COACH_MODES, useCoach, type CoachMode, type InstrumentKind } from './CoachProvider';
import { AttachButton, AttachmentPreview, usePhotoAttachment } from './VisionAttach';
import { MicButton, useVoiceRecorder, VoicePanel } from './VoiceRecorder';

export const MODE_ICON: Record<CoachMode, CadenceIcon> = {
  quick: IconQuick,
  nutritionist: IconNutritionist,
  strength: IconStrength,
  tdee: IconTdee,
  prep: IconPrep,
};

interface ToolEntry {
  tool: InstrumentKind;
  label: string;
  seed: string;
}

/** Every local instrument, two clicks from the composer. All read-only arithmetic over the user's own records. */
const TOOL_GROUPS: { label: string; icon: CadenceIcon; tone: IconTone; tools: ToolEntry[] }[] = [
  {
    label: 'Nutrition',
    icon: IconNutritionist,
    tone: 'terracotta',
    tools: [
      { tool: 'macro_gap', label: 'Macro gap', seed: 'Fill my protein gap' },
      { tool: 'yield_check', label: 'Yield check', seed: '' },
      { tool: 'micro_audit', label: 'Micro audit', seed: '' },
    ],
  },
  {
    label: 'Energy',
    icon: IconTdee,
    tone: 'cobalt',
    tools: [
      { tool: 'tdee_math', label: 'TDEE math', seed: '' },
      { tool: 'spike_filter', label: 'Spike filter', seed: '' },
      { tool: 'week_recap', label: 'Week recap', seed: 'hype' },
    ],
  },
  {
    label: 'Strength',
    icon: IconStrength,
    tone: 'amber',
    tools: [
      { tool: 'warmup_ramp', label: 'Warm-up ramp', seed: '' },
      { tool: 'overload', label: 'Overload', seed: '' },
      { tool: 'cycle_insight', label: 'Cycle insight', seed: '' },
      { tool: 'finisher', label: '20m Finisher', seed: '20' },
    ],
  },
  {
    label: 'Prep',
    icon: IconPrep,
    tone: 'terracotta',
    tools: [{ tool: 'prep_split', label: 'Meal prep split', seed: '' }],
  },
];

// ─────────────────────────────────────────────────────────────── menu popover

/** A small upward menu anchored to the composer: outside-click and Escape close it, arrows/Home/End move. */
function useMenu() {
  const [open, setOpen] = useState(false);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onDown = (event: PointerEvent) => {
      const target = event.target as Node;
      if (menuRef.current?.contains(target) || triggerRef.current?.contains(target)) return;
      setOpen(false);
    };
    document.addEventListener('pointerdown', onDown);
    const raf = window.requestAnimationFrame(() => {
      const menu = menuRef.current;
      const target = menu?.querySelector<HTMLElement>('[aria-checked="true"]') ?? menu?.querySelector<HTMLElement>('[role^="menuitem"]');
      target?.focus();
    });
    return () => {
      document.removeEventListener('pointerdown', onDown);
      window.cancelAnimationFrame(raf);
    };
  }, [open]);

  const close = useCallback((refocus = true) => {
    setOpen(false);
    if (refocus) triggerRef.current?.focus();
  }, []);

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const items = Array.from(menuRef.current?.querySelectorAll<HTMLElement>('[role^="menuitem"]') ?? []);
    const index = items.indexOf(document.activeElement as HTMLElement);
    if (event.key === 'Escape') {
      // Keep the drawer open: only this menu closes.
      event.preventDefault();
      event.stopPropagation();
      close();
      return;
    }
    if (event.key === 'Tab') {
      setOpen(false);
      return;
    }
    let next = -1;
    if (event.key === 'ArrowDown') next = (index + 1) % items.length;
    else if (event.key === 'ArrowUp') next = (index - 1 + items.length) % items.length;
    else if (event.key === 'Home') next = 0;
    else if (event.key === 'End') next = items.length - 1;
    if (next >= 0) {
      event.preventDefault();
      items[next]?.focus();
    }
  };

  return { open, setOpen, close, triggerRef, menuRef, onKeyDown };
}

function MenuSurface({ menu, label, children, className }: { menu: ReturnType<typeof useMenu>; label: string; children: ReactNode; className?: string }) {
  if (!menu.open) return null;
  return (
    <div
      ref={menu.menuRef}
      role="menu"
      aria-label={label}
      onKeyDown={menu.onKeyDown}
      className={cx(
        'animate-enter scroll-quiet absolute bottom-full left-0 z-30 mb-2 max-h-[min(62vh,440px)] w-[min(340px,100%)] overflow-y-auto rounded-xl border border-line bg-elevated p-1.5 shadow-[0_14px_36px_-14px_rgb(0_0_0/0.28)]',
        className,
      )}
    >
      {children}
    </div>
  );
}

const TOOLBAR_BTN =
  'inline-flex h-11 shrink-0 items-center gap-1 rounded-full px-2 sm:gap-1.5 sm:px-2.5 text-[12.5px] font-medium text-ink-2 transition-colors duration-150 hover:bg-surface hover:text-ink disabled:opacity-50 aria-expanded:bg-surface aria-expanded:text-ink sm:h-9';
const ICON_BTN = 'btn btn-icon btn-quiet !h-11 !w-11 shrink-0 !rounded-full !border-transparent sm:!h-9 sm:!w-9';

// ─────────────────────────────────────────────────────────────── composer

/**
 * The one Coach composer, shared by `/coach` and the drawer: an auto-growing textarea (Enter sends, Shift+Enter
 * breaks the line, paste or drop a photo) over one integrated toolbar — Mode, Tools, Photo, Voice, Send.
 */
export function CoachComposer({ variant = 'drawer', className }: { variant?: 'drawer' | 'page'; className?: string }) {
  const { mode, setMode, busy, engine, send, sendImage, runInstrument, focusRef, draftRef } = useCoach();
  const units = useUnits();
  const attachment = usePhotoAttachment();
  const [draft, setDraft] = useState('');
  const [voiceMeta, setVoiceMeta] = useState<{ confidence?: number } | null>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const modeMenu = useMenu();
  const toolMenu = useMenu();
  const maxHeight = variant === 'page' ? 220 : 168;

  const voice = useVoiceRecorder(
    useCallback((t) => {
      // The transcript lands in the composer, editable, before anything is sent.
      setDraft(t.text);
      setVoiceMeta({ confidence: t.confidence });
      inputRef.current?.focus();
    }, []),
  );

  // ⌘K focus and `compose(...)` drafts land here. Only release the hooks if they are still ours.
  useEffect(() => {
    const focus = () => inputRef.current?.focus({ preventScroll: variant === 'page' });
    const setText = (text: string) => {
      setDraft(text);
      const el = inputRef.current;
      if (el) {
        el.focus();
        window.requestAnimationFrame(() => el.setSelectionRange(text.length, text.length));
      }
    };
    focusRef.current = focus;
    draftRef.current = setText;
    return () => {
      if (focusRef.current === focus) focusRef.current = null;
      if (draftRef.current === setText) draftRef.current = null;
    };
  }, [focusRef, draftRef, variant]);

  // Auto-grow up to a cap, then scroll inside.
  useEffect(() => {
    const el = inputRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(maxHeight, el.scrollHeight)}px`;
  }, [draft, maxHeight]);

  const photo = attachment.photo;
  const canSend = !busy && (draft.trim() !== '' || photo !== null);

  const submit = () => {
    const text = draft.trim();
    if (!canSend) return;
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
  const ModeIcon = MODE_ICON[mode];
  const examples: Record<CoachMode, string> = {
    quick: engine.hasModel ? current.placeholder : `rice 250g · w ${formatWeight(78.9, units, { decimals: units.body_weight_unit === 'kg' ? 1 : 0 })} · 3x8 bench`,
    strength: `Warm-up ramp to ${units.load_unit === 'lb' ? 225 : 100} ${units.load_unit}`,
    nutritionist: `45g protein under ${formatEnergy(420, units)}?`,
    prep: current.placeholder,
    tdee: current.placeholder,
  };
  const placeholder = photo ? 'Add a note (optional)' : units.ready ? examples[mode] : 'Message Coach';

  return (
    <div className={cx('relative', className)} {...attachment.dropProps}>
      <VoicePanel voice={voice} />
      {attachment.refusal ? (
        <p role="alert" className="mb-2 px-1 text-[12px] text-attn">
          {attachment.refusal}
        </p>
      ) : null}

      <MenuSurface menu={modeMenu} label="Coach mode">
        <p className="px-2.5 pb-1 pt-1.5 text-[10.5px] font-semibold uppercase tracking-[0.12em] text-ink-3">Mode</p>
        {COACH_MODES.map((m) => {
          const Icon = MODE_ICON[m.id];
          const on = m.id === mode;
          return (
            <button
              key={m.id}
              type="button"
              role="menuitemradio"
              aria-checked={on}
              className="flex w-full items-center gap-3 rounded-lg px-2.5 py-2 text-left outline-none transition-colors hover:bg-surface focus-visible:bg-surface focus-visible:!outline-none"
              onClick={() => {
                setMode(m.id);
                modeMenu.close(false);
                inputRef.current?.focus();
              }}
            >
              <Icon size={17} tone={on ? 'terracotta' : 'ink'} className="shrink-0" />
              <span className="min-w-0 flex-1">
                <span className="block text-[13.5px] font-medium text-ink">{m.label}</span>
                <span className="block truncate text-[11.5px] text-ink-3">{m.blurb}</span>
              </span>
              {on ? <Check size={14} className="shrink-0 text-ink" aria-hidden /> : null}
            </button>
          );
        })}
      </MenuSurface>

      <MenuSurface menu={toolMenu} label="Coach tools">
        {TOOL_GROUPS.map((group) => (
          <div key={group.label} className="pb-1">
            <p className="px-2.5 pb-1 pt-1.5 text-[10.5px] font-semibold uppercase tracking-[0.12em] text-ink-3">{group.label}</p>
            <div className="grid grid-cols-2 gap-0.5">
              {group.tools.map((t) => (
                <button
                  key={t.tool}
                  type="button"
                  role="menuitem"
                  className="flex min-h-9 items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[13px] font-medium text-ink outline-none transition-colors hover:bg-surface focus-visible:bg-surface focus-visible:!outline-none"
                  onClick={() => {
                    toolMenu.close(false);
                    runInstrument(t.tool, t.seed, t.label);
                  }}
                >
                  <group.icon size={15} tone={group.tone} className="shrink-0" />
                  <span className="min-w-0 truncate">{t.label}</span>
                </button>
              ))}
            </div>
          </div>
        ))}
      </MenuSurface>

      <div className="relative rounded-2xl border border-line bg-elevated shadow-[var(--shadow-lip)] transition-[border-color,box-shadow] duration-200 focus-within:border-accent focus-within:shadow-[0_2px_0_var(--accent-lip)]">
        {attachment.dragging ? (
          <div className="pointer-events-none absolute inset-0 z-10 grid place-items-center rounded-2xl border border-dashed border-ink-3 bg-bg/92 text-[13px] font-medium text-ink-2" aria-hidden>
            Drop the photo to attach it
          </div>
        ) : null}
        {photo ? <AttachmentPreview photo={photo} onRemove={attachment.clear} hint="Meal, label, scale or workout — add a note if it helps." className="px-3 pt-3" /> : null}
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
          placeholder={placeholder}
          aria-label="Message Coach"
          enterKeyHint="send"
          className="scroll-quiet block w-full resize-none bg-transparent px-4 pb-1 pt-3 text-[16px] leading-snug text-ink outline-none placeholder:text-ink-3 focus-visible:!outline-none sm:text-[15px]"
          style={{ maxHeight }}
        />
        <div className="flex items-center gap-0.5 px-1.5 pb-1.5">
          <button
            ref={modeMenu.triggerRef}
            type="button"
            className={TOOLBAR_BTN}
            aria-haspopup="menu"
            aria-expanded={modeMenu.open}
            aria-label={`Mode: ${current.label}`}
            onClick={() => modeMenu.setOpen(!modeMenu.open)}
          >
            <ModeIcon size={15} tone="terracotta" />
            <span className="max-w-[96px] truncate">{current.label}</span>
            <ChevronDown size={13} className={cx('text-ink-3 transition-transform duration-150', modeMenu.open && 'rotate-180')} aria-hidden />
          </button>
          <button
            ref={toolMenu.triggerRef}
            type="button"
            className={TOOLBAR_BTN}
            aria-haspopup="menu"
            aria-expanded={toolMenu.open}
            aria-label="Tools"
            title="Tools — local calculators"
            onClick={() => toolMenu.setOpen(!toolMenu.open)}
          >
            <SlidersHorizontal size={15} aria-hidden />
            <span className="hidden min-[360px]:inline">Tools</span>
          </button>
          <AttachButton
            onFile={(file) => {
              if (attachment.attach(file)) inputRef.current?.focus();
            }}
            disabled={busy}
            label="Attach a photo"
            className={ICON_BTN}
          />
          <MicButton voice={voice} className="!h-11 !w-11 shrink-0 !rounded-full !border-transparent sm:!h-9 sm:!w-9" />
          <span className="flex-1" />
          <button
            type="button"
            onClick={submit}
            disabled={!canSend}
            aria-label={photo ? 'Send photo' : 'Send'}
            title="Send (Enter)"
            className="grid h-11 w-11 shrink-0 place-items-center rounded-full bg-accent text-on-accent shadow-[0_2px_0_var(--accent-lip)] transition-[background-color,color,transform,box-shadow] duration-150 active:translate-y-px active:shadow-none disabled:bg-line/80 disabled:text-ink-3 disabled:shadow-none sm:h-9 sm:w-9"
          >
            {busy ? <Loader2 size={16} className="animate-spin" aria-hidden /> : <ArrowUp size={17} strokeWidth={2.5} aria-hidden />}
          </button>
        </div>
      </div>

      {voiceMeta ? (
        <p className="mt-1.5 px-1 text-[11.5px] text-ink-3">Voice transcript — review, then send.</p>
      ) : variant === 'page' ? (
        <p className="mt-1.5 hidden items-center justify-center gap-1.5 text-[11px] text-ink-3 sm:flex">
          <Kbd>↵</Kbd> send <span aria-hidden>·</span> <Kbd>⇧↵</Kbd> new line
        </p>
      ) : null}
    </div>
  );
}
