'use client';

import { Bookmark, Check, Loader2 } from 'lucide-react';
import { useState, useSyncExternalStore } from 'react';
import type { WorkoutSessionDto } from '@cadence/contracts';
import { api, notifyDataChanged, type TrainingOverviewDto, type WorkoutFinishedDto } from '../../lib/client/api';
import { fmtDate, fmtDuration } from '../../lib/client/format';
import { useApi } from '../../lib/client/hooks';
import { groupsForExercise, MUSCLE_LABEL, type Muscle } from '../../lib/client/muscles';
import { formatVolume, useSharedSettings, useUnits } from '../../lib/client/units';
import { useSession } from '../shell/ShellFrame';
import { TideMascot } from '../mascot/TideMascot';
import { PR_LABEL, PrMedal } from '../ui/CadenceIcons';
import { Num } from '../ui/Num';
import { useToast } from '../ui/Toast';
import { cx, InlineError, Sheet } from '../ui/kit';
import { AdherenceSummary } from './Adherence';
import { kgText, setLoadText, setQuantityText } from './live';
import { readPlan } from './plan';

// ─────────────────────────────────────────────────────────────── saved templates (quick-start refs)

/**
 * A template saved from a finished session. The overview only reports the active rotation, so the
 * quick-start strip remembers templates saved on this device (and merges any the server lists).
 * Starting one uses its template day when known, else clones the session it was saved from.
 */
export interface SavedTemplateRef {
  id: string;
  name: string;
  template_day_id: string | null;
  source_session_id: string | null;
  saved_at: string;
}

const savedKey = (userId: string) => `cadence.saved-templates.v1:${userId}`;
const SAVED_EVENT = 'cadence:saved-templates';
const SAVED_MAX = 12;
const EMPTY: SavedTemplateRef[] = [];
let snapshot: { raw: string | null; list: SavedTemplateRef[] } = { raw: null, list: EMPTY };

function str(v: unknown): string | null {
  return typeof v === 'string' && v.length > 0 ? v : null;
}

function asRef(v: unknown): SavedTemplateRef | null {
  if (typeof v !== 'object' || v === null) return null;
  const r = v as Record<string, unknown>;
  const id = str(r.id);
  const name = str(r.name);
  if (!id || !name) return null;
  const days = Array.isArray(r.days) ? (r.days as unknown[]) : [];
  const firstDay = days[0];
  const dayId = str(r.template_day_id) ?? str(r.day_id) ?? (typeof firstDay === 'object' && firstDay !== null ? str((firstDay as Record<string, unknown>).id) : null);
  return { id, name, template_day_id: dayId, source_session_id: str(r.source_session_id), saved_at: str(r.saved_at) ?? str(r.created_at) ?? '' };
}

function readSaved(userId?: string): SavedTemplateRef[] {
  if (!userId) return EMPTY;
  let raw: string | null = null;
  try {
    raw = window.localStorage.getItem(savedKey(userId));
  } catch {
    raw = null;
  }
  if (raw === snapshot.raw) return snapshot.list;
  let list: SavedTemplateRef[] = EMPTY;
  try {
    const parsed: unknown = raw ? JSON.parse(raw) : [];
    list = Array.isArray(parsed) ? parsed.flatMap((x) => asRef(x) ?? []) : EMPTY;
  } catch {
    list = EMPTY;
  }
  snapshot = { raw, list };
  return list;
}

function subscribeSaved(listener: () => void): () => void {
  window.addEventListener(SAVED_EVENT, listener);
  window.addEventListener('storage', listener);
  return () => {
    window.removeEventListener(SAVED_EVENT, listener);
    window.removeEventListener('storage', listener);
  };
}

export function rememberSavedTemplate(userId: string | undefined, ref: SavedTemplateRef): void {
  if (!userId) return;
  try {
    const next = [ref, ...readSaved(userId).filter((t) => t.id !== ref.id)].slice(0, SAVED_MAX);
    window.localStorage.setItem(savedKey(userId), JSON.stringify(next));
  } catch {
    /* storage unavailable: the template is still saved on the server */
  }
  window.dispatchEvent(new CustomEvent(SAVED_EVENT));
}

export function forgetSavedTemplate(userId: string | undefined, id: string): void {
  if (!userId) return;
  try {
    window.localStorage.setItem(savedKey(userId), JSON.stringify(readSaved(userId).filter((t) => t.id !== id)));
  } catch {
    /* storage unavailable */
  }
  window.dispatchEvent(new CustomEvent(SAVED_EVENT));
}

/** Saved templates: any the server lists on the overview (optional field), then this device's, de-duplicated. */
export function useSavedTemplates(overview?: TrainingOverviewDto): SavedTemplateRef[] {
  const { user } = useSession();
  const local = useSyncExternalStore(subscribeSaved, () => readSaved(user?.user_id), () => EMPTY);
  if (!user) return EMPTY;
  const extra = overview as (TrainingOverviewDto & { saved_templates?: unknown; templates?: unknown }) | undefined;
  const rawServer = extra?.saved_templates ?? extra?.templates;
  const server = Array.isArray(rawServer) ? rawServer.flatMap((x) => asRef(x) ?? []) : EMPTY;
  if (server.length === 0) return local;
  const activeId = overview?.template?.id ?? null;
  const merged = new Map<string, SavedTemplateRef>();
  for (const t of server) if (t.id !== activeId) merged.set(t.id, t);
  for (const t of local) {
    const known = merged.get(t.id);
    if (known) merged.set(t.id, { ...t, ...known, template_day_id: known.template_day_id ?? t.template_day_id, source_session_id: known.source_session_id ?? t.source_session_id });
    else merged.set(t.id, t);
  }
  return [...merged.values()].slice(0, SAVED_MAX);
}

// ─────────────────────────────────────────────────────────────── save as template

export function SaveTemplateInline({ session, compact = false }: { session: Pick<WorkoutSessionDto, 'id' | 'title' | 'local_date'>; compact?: boolean }) {
  const toast = useToast();
  const { user } = useSession();
  const [name, setName] = useState(session.title ? `${session.title}` : `Session ${fmtDate(session.local_date, { weekday: false })}`);
  const [busy, setBusy] = useState(false);
  const [saved, setSaved] = useState<string | null>(null);
  const [error, setError] = useState<unknown>(null);
  const valid = name.trim().length > 0 && name.trim().length <= 120;

  const save = async () => {
    if (!valid || busy) return;
    setBusy(true);
    setError(null);
    try {
      const res = await api.workouts.saveAsTemplate(session.id, { name: name.trim() });
      const ref = asRef(res.template);
      rememberSavedTemplate(user?.user_id, {
        id: res.template.id,
        name: res.template.name,
        template_day_id: ref?.template_day_id ?? null,
        source_session_id: session.id,
        saved_at: new Date().toISOString(),
      });
      setSaved(res.template.name);
      notifyDataChanged();
      toast.push({ title: `Saved “${res.template.name}”`, detail: 'Start it from Quick start on Training', tone: 'ok' });
    } catch (cause) {
      setError(cause);
    } finally {
      setBusy(false);
    }
  };

  if (saved) {
    return (
      <p className="flex items-center gap-2 border-l-2 border-ok pl-3 text-[13px] text-ink-2">
        <Check size={15} className="shrink-0 text-ok" aria-hidden /> Saved as <span className="font-semibold text-ink">{saved}</span> · in Quick start
      </p>
    );
  }

  return (
    <div>
      {compact ? null : <span className="label">Save as template</span>}
      <form
        className="flex items-stretch gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          void save();
        }}
      >
        <input
          className="input min-h-[44px] min-w-0 flex-1 text-[16px] sm:text-[14px]"
          aria-label="Template name"
          placeholder="Template name"
          value={name}
          maxLength={120}
          onChange={(e) => {
            setName(e.target.value);
            setError(null);
          }}
        />
        <button type="submit" className="btn tactile min-h-[44px] shrink-0" disabled={!valid || busy}>
          {busy ? <Loader2 size={15} className="animate-spin" /> : <Bookmark size={15} />} Save
        </button>
      </form>
      {error ? <InlineError error={error} /> : null}
    </div>
  );
}

// ─────────────────────────────────────────────────────────────── recap

type SessionSet = WorkoutSessionDto['blocks'][number]['sets'][number];

export function sessionRecapStats(session: WorkoutSessionDto) {
  let workingSets = 0;
  const muscles = new Map<Muscle, number>();
  const prs: { exercise: string; set: SessionSet }[] = [];
  for (const block of session.blocks) {
    const groups = groupsForExercise(block.exercise_name);
    for (const s of block.sets) {
      if (s.set_type !== 'warmup') {
        workingSets += 1;
        for (const g of groups) muscles.set(g, (muscles.get(g) ?? 0) + 1);
      }
      if (s.pr_flags.length > 0) prs.push({ exercise: block.exercise_name, set: s });
    }
  }
  return { workingSets, muscles: [...muscles.entries()].sort((a, b) => b[1] - a[1]), prs };
}

/** Workout Complete: a frameless slide-over with the session's totals, PRs, and one-tap Save as template. */
export function SessionRecapSheet({ result, onClose }: { result: WorkoutFinishedDto | null; onClose: () => void }) {
  const session = result?.session ?? null;
  const stats = session ? sessionRecapStats(session) : null;
  const units = useUnits();
  const mascotOn = useSharedSettings()?.data?.preferences['ui.mascot_enabled'] !== false;
  // Finishing returns the bare session; adherence against the plan comes with the session view. Optional: the recap never waits on it.
  const view = useApi(session ? `workout-recap:${session.id}` : null, (signal) => api.workouts.get(session?.id ?? '', signal));
  const adherence = view.data && view.data.id === session?.id ? (view.data.adherence ?? null) : null;
  return (
    <Sheet
      open={result !== null}
      onClose={onClose}
      eyebrow="Workout complete"
      title={session?.title ?? 'Workout'}
      width={560}
      footer={
        <button type="button" className="btn btn-primary btn-lg tactile w-full" onClick={onClose}>
          Done
        </button>
      }
    >
      {session && stats ? (
        <div className="space-y-6">
          <div className="flex flex-wrap items-center gap-4 border-b border-line pb-5">
            {mascotOn && <TideMascot stage="forged" mood="celebrating" size={88} ariaLabel="Tide, your training companion, celebrating" />}
            <dl className="grid min-w-[11rem] flex-1 grid-cols-2 gap-x-3 gap-y-4">
              <RecapStat label="Tonnage" value={formatVolume(session.summary.volume_kg, units, { unit: false })} unit={units.load_unit} />
              <RecapStat label="Sets logged" value={String(session.summary.set_count)} />
              <RecapStat label="Duration" value={session.summary.duration_s ? fmtDuration(session.summary.duration_s) : null} />
              <RecapStat label="PRs" value={String(session.summary.pr_count)} gold={session.summary.pr_count > 0} />
            </dl>
          </div>

          <section>
            <p className="eyebrow">Muscles hit</p>
            {stats.muscles.length > 0 ? (
              <ul className="mt-2 flex flex-wrap gap-1.5">
                {stats.muscles.map(([m, n]) => (
                  <li key={m} className="chip num !h-auto !py-1">
                    {MUSCLE_LABEL[m]} <span>{n}</span>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="mt-1.5 text-[13px] text-ink-3">— Not matched to a muscle group.</p>
            )}
          </section>

          {adherence ? <AdherenceSummary adherence={adherence} plan={readPlan(session.plan)} /> : null}

          {stats.prs.length > 0 ? (
            <section>
              <p className="eyebrow !text-gold-ink">Personal records</p>
              <ul className="mt-2 divide-y divide-line border-y border-line">
                {stats.prs.map(({ exercise, set }) => (
                  <li key={set.id} className="flex items-center gap-2.5 py-2.5">
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-[14px] font-semibold text-ink">{exercise}</span>
                      <span className="num block text-[12.5px] text-ink-2">
                        {setLoadText(set, units.load_unit)} × {setQuantityText(set)}
                        {set.e1rm_kg !== null ? <span className="text-ink-3"> · e1RM ~{kgText(set.e1rm_kg, units.load_unit)}</span> : null}
                      </span>
                    </span>
                    {set.pr_flags.map((f) => (
                      <span key={f} title={`Personal record: ${PR_LABEL[f]}`} className="shrink-0">
                        <PrMedal flag={f} size={20} active />
                      </span>
                    ))}
                  </li>
                ))}
              </ul>
            </section>
          ) : null}

          <section>
            <p className="eyebrow">Exercises</p>
            <ul className="mt-2 divide-y divide-line border-y border-line">
              {session.blocks.map((b) => (
                <li key={`${b.block_index}-${b.exercise_id}`} className="flex items-baseline justify-between gap-3 py-2 text-[13.5px]">
                  <span className="min-w-0 truncate">{b.exercise_name}</span>
                  <span className="num shrink-0 text-ink-2">
                    {b.sets.length} set{b.sets.length === 1 ? '' : 's'}
                  </span>
                </li>
              ))}
            </ul>
            {result?.next_planned ? (
              <p className="mt-2.5 text-[12.5px] text-ink-3">
                Next up: <span className="font-semibold text-ink-2">{result.next_planned.day_name}</span>
              </p>
            ) : null}
          </section>

          <section className="border-t border-line pt-5">
            <SaveTemplateInline session={session} />
            <p className="mt-1.5 text-[11.5px] text-ink-3">Reuse these exercises as a one-tap quick start.</p>
          </section>
        </div>
      ) : null}
    </Sheet>
  );
}

function RecapStat({ label, value, unit, gold }: { label: string; value: string | null; unit?: string; gold?: boolean }) {
  return (
    <div className="min-w-0">
      <dt className="eyebrow !text-[10px]">{label}</dt>
      <dd className={cx('kin mt-1 break-words text-[30px] leading-none sm:text-[34px]', gold ? 'text-gold-ink' : 'text-accent-ink')} style={{ fontVariantNumeric: 'tabular-nums' }}>
        {value === null ? <Num value={null} unknownTip="No duration recorded" /> : value}
        {unit && value !== null ? <span className="text-[13px] text-ink-3"> {unit}</span> : null}
      </dd>
    </div>
  );
}
