'use client';

import { Archive, Check, Copy, Eye, Loader2, Pencil, Play, Plus, SlidersHorizontal } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import {
  api,
  notifyDataChanged,
  type ProgramCategory,
  type ProgramPresetDto,
  type TrainingOverviewDto,
  type WorkoutTemplateSummaryDto,
} from '../../lib/client/api';
import { titleCase } from '../../lib/client/format';
import { useApi } from '../../lib/client/hooks';
import { CATEGORY_LABEL, DRIFT_LABEL, LEVEL_LABEL, SCHEDULE_LABEL, WEEKDAYS } from '../../lib/client/programs';
import { useCoach } from '../coach/CoachProvider';
import { IconCoach } from '../ui/CadenceIcons';
import { useToast } from '../ui/Toast';
import { cx, LoadError, SectionHead, Sheet, SkeletonRows } from '../ui/kit';
import { ProgramBuilder, seedFromPreset, seedFromTemplate, type ProgramBuilderMode, type ProgramSeed } from './ProgramBuilder';
import { planDayMeta, readPlan } from './plan';
import { CyclePlanner, isDeloadDay, PlannedExerciseList } from './Sections';

type CategoryFilter = 'all' | ProgramCategory;

const CATEGORY_FILTERS: CategoryFilter[] = ['all', 'hypertrophy', 'strength', 'glutes_lower', 'home_dumbbell', 'bootcamp'];

const COACH_PROGRAM_PROMPT = 'Help me design a workout program tailored to my goal and schedule, then save it with training_program_manage.';
const COACH_REVIEW_PROMPT = (name: string) => `Review my active program “${name}” against my recent training and suggest specific changes. Change it with training_program_manage only after I confirm.`;

interface BuilderState {
  mode: ProgramBuilderMode;
  seed: ProgramSeed | null;
}

function exerciseCount(days: { planned_exercises: unknown[] }[]): number {
  return days.reduce((n, d) => n + readPlan(d.planned_exercises).length, 0);
}

function avgMinutes(days: { estimated_duration_min: number | null }[]): number | null {
  const known = days.map((d) => d.estimated_duration_min).filter((m): m is number => typeof m === 'number' && m > 0);
  if (known.length === 0) return null;
  return Math.round(known.reduce((a, b) => a + b, 0) / known.length / 5) * 5;
}

/** Day-level deload settings, carried along when a program is copied. */
function deloadFields(day: object): { is_deload?: true; deload?: { set_fraction?: number; load_fraction?: number } } {
  const d = day as { is_deload?: unknown; deload?: { set_fraction?: number; load_fraction?: number } | null };
  return { ...(d.is_deload === true ? { is_deload: true as const } : {}), ...(d.deload && typeof d.deload === 'object' ? { deload: d.deload } : {}) };
}

function plural(n: number, word: string): string {
  return `${n} ${word}${n === 1 ? '' : 's'}`;
}

/** Programs: the running program up top, the account's saved programs, then a filterable starter library. */
export function ProgramsHub({ overview, onStarted }: { overview: TrainingOverviewDto; onStarted: (sessionId: string) => void }) {
  const toast = useToast();
  const coach = useCoach();
  const list = useApi('templates-list', (signal) => api.templates.list(signal));
  const [builder, setBuilder] = useState<BuilderState | null>(null);
  const [preview, setPreview] = useState<ProgramPresetDto | null>(null);
  const [category, setCategory] = useState<CategoryFilter>('all');
  const [busy, setBusy] = useState<string | null>(null);
  const [confirmArchive, setConfirmArchive] = useState<string | null>(null);

  const template = overview.template;
  const templates = list.data?.templates ?? [];
  const presets = useMemo(() => list.data?.presets ?? [], [list.data]);
  const activeFull = template ? (templates.find((t) => t.id === template.id) ?? null) : null;
  const shownPresets = useMemo(() => (category === 'all' ? presets : presets.filter((p) => p.category === category)), [presets, category]);
  const presentCategories = useMemo(() => new Set(presets.map((p) => p.category)), [presets]);

  // The archive confirmation disarms itself after a few seconds.
  useEffect(() => {
    if (!confirmArchive) return;
    const timer = window.setTimeout(() => setConfirmArchive(null), 4000);
    return () => window.clearTimeout(timer);
  }, [confirmArchive]);

  const run = async (key: string, fn: () => Promise<unknown>, title: string, detail?: string) => {
    setBusy(key);
    try {
      await fn();
      notifyDataChanged();
      toast.push({ title, detail, tone: 'ok' });
      return true;
    } catch (error) {
      toast.fail('Nothing was changed', error);
      return false;
    } finally {
      setBusy(null);
    }
  };

  const startPreset = async (p: ProgramPresetDto) => {
    const ok = await run(`install:${p.id}`, () => api.templates.installPreset(p.id, { activate: true }), `${p.name} is now your program`, p.days[0] ? `Up next: ${p.days[0].name}` : undefined);
    if (ok) setPreview(null);
  };

  const duplicate = (t: WorkoutTemplateSummaryDto) =>
    run(
      `dup:${t.id}`,
      () =>
        api.templates.create({
          name: `${t.name} (copy)`.slice(0, 120),
          description: t.description ?? null,
          schedule_mode: t.schedule_mode,
          cycle_span_days: t.cycle_span_days,
          drift_policy: t.drift_policy,
          catch_up_window_days: t.catch_up_window_days ?? null,
          activate: false,
          days: [...t.days]
            .sort((a, b) => a.cycle_position - b.cycle_position)
            .map((d) => ({ name: d.name, focus: d.focus, day_offset: d.day_offset, estimated_duration_min: d.estimated_duration_min, planned_exercises: readPlan(d.planned_exercises), ...deloadFields(d) })),
        }),
      `${t.name} duplicated`,
      'Saved as a separate program',
    );

  const archive = async (t: WorkoutTemplateSummaryDto) => {
    if (confirmArchive !== t.id) {
      setConfirmArchive(t.id);
      return;
    }
    setConfirmArchive(null);
    await run(`archive:${t.id}`, () => api.templates.archive(t.id), `${t.name} archived`, t.id === template?.id ? 'No program is active now' : undefined);
  };

  return (
    <div className="space-y-10">
      {/* ── 1 · active program */}
      <section aria-label="Active program">
        {template ? (
          <>
            <div className="flex flex-wrap items-end justify-between gap-x-4 gap-y-3 pb-5">
              <div className="min-w-0">
                <p className="eyebrow">Active program</p>
                <h3 className="display mt-1 break-words text-[30px] leading-[0.95] sm:text-[36px]">{template.name}</h3>
                <p className="mt-1.5 text-[13px] text-ink-2">
                  {SCHEDULE_LABEL[template.schedule_mode]} · {DRIFT_LABEL[template.drift_policy]} · <span className="num">{plural(template.cycle_length, 'day')}</span> ·{' '}
                  <span className="num">{plural(exerciseCount(template.days), 'exercise')}</span>
                </p>
                {activeFull?.description ? <p className="mt-1 max-w-[62ch] text-[12.5px] leading-snug text-ink-3">{activeFull.description}</p> : null}
              </div>
              <div className="flex flex-wrap gap-2">
                <button type="button" className="btn tactile" onClick={() => setBuilder({ mode: 'edit', seed: seedFromTemplate(activeFull ?? template) })}>
                  <Pencil size={14} aria-hidden /> Edit program
                </button>
                <button type="button" className="btn btn-quiet tactile" onClick={() => setBuilder({ mode: 'create', seed: null })}>
                  <Plus size={14} aria-hidden /> New program
                </button>
                <button type="button" className="btn btn-quiet tactile" title="Optional: the Coach reviews this program with you. Nothing changes until you confirm." onClick={() => coach.ask(COACH_REVIEW_PROMPT(template.name), 'strength')}>
                  <IconCoach size={16} /> Ask Coach
                </button>
              </div>
            </div>
            <CyclePlanner overview={overview} onStarted={onStarted} embedded />
          </>
        ) : (
          <div className="max-w-[60ch] py-2">
            <p className="eyebrow">No active program</p>
            <h3 className="display mt-1 text-[28px] leading-[1] sm:text-[34px]">Follow a plan, or write your own.</h3>
            <p className="mt-2 text-[13.5px] leading-snug text-ink-2">
              A program lays out every training day (sets, rep targets, RIR and rest) and moves to the next day as you finish each one. Pick a starter program below or build one from scratch. Drafting with the Coach is optional.
            </p>
            <div className="mt-4 flex flex-wrap gap-2">
              <button type="button" className="btn btn-primary tactile" onClick={() => setBuilder({ mode: 'create', seed: null })}>
                <Plus size={15} aria-hidden /> Build custom program
              </button>
              <button type="button" className="btn tactile" title="Optional: the Coach drafts a program with you" onClick={() => coach.ask(COACH_PROGRAM_PROMPT, 'strength')}>
                <IconCoach size={16} /> Draft with AI
              </button>
            </div>
          </div>
        )}
      </section>

      {/* ── 2 · saved programs */}
      <section aria-label="My programs" className="band pt-5">
        <SectionHead
          title="My programs"
          sub="Switch, edit, duplicate or archive. Logged sessions keep their history."
          aside={
            <span className="flex items-center gap-2">
              {templates.length > 0 ? <span className="num text-[11.5px] text-ink-3">{templates.length} saved</span> : null}
              <button type="button" className="btn btn-quiet btn-sm" title="Optional: the Coach drafts a new program with you" onClick={() => coach.ask(COACH_PROGRAM_PROMPT, 'strength')}>
                <IconCoach size={15} /> Draft with AI
              </button>
            </span>
          }
        />
        {list.initial ? (
          <SkeletonRows rows={2} />
        ) : list.error && !list.data ? (
          <LoadError error={list.error} what="your programs" onRetry={list.reload} compact />
        ) : templates.length === 0 ? (
          <p className="text-[13px] text-ink-3">Programs you build, customize or start appear here.</p>
        ) : (
          <ul className="divide-y divide-line border-t border-line">
            {templates.map((t) => {
              const active = t.id === template?.id || (t.is_active ?? false);
              const arming = confirmArchive === t.id;
              return (
                <li key={t.id} className="flex flex-col gap-2 py-3 sm:flex-row sm:items-center sm:justify-between">
                  <div className="min-w-0">
                    <p className="flex min-w-0 items-center gap-2">
                      <span className="truncate text-[15px] font-semibold">{t.name}</span>
                      {active ? (
                        <span className="chip chip-accent shrink-0">
                          <Check size={11} aria-hidden /> Active
                        </span>
                      ) : null}
                    </p>
                    <p className="num mt-0.5 text-[12px] text-ink-3">
                      {plural(t.days.length, 'day')} · {plural(exerciseCount(t.days), 'exercise')} · {SCHEDULE_LABEL[t.schedule_mode]}
                    </p>
                  </div>
                  <div className="-mx-1 flex shrink-0 gap-1 overflow-x-auto px-1">
                    {!active ? (
                      <button
                        type="button"
                        className="btn btn-sm tactile shrink-0"
                        disabled={busy !== null}
                        onClick={() => void run(`activate:${t.id}`, () => api.templates.update(t.id, { is_active: true }), `${t.name} is now active`)}
                      >
                        {busy === `activate:${t.id}` ? <Loader2 size={13} className="animate-spin" /> : <Play size={13} aria-hidden />} Set active
                      </button>
                    ) : null}
                    <button type="button" className="btn btn-quiet btn-sm shrink-0" onClick={() => setBuilder({ mode: 'edit', seed: seedFromTemplate(t) })}>
                      <Pencil size={13} aria-hidden /> Edit
                    </button>
                    <button type="button" className="btn btn-quiet btn-sm shrink-0" disabled={busy !== null} onClick={() => void duplicate(t)}>
                      {busy === `dup:${t.id}` ? <Loader2 size={13} className="animate-spin" /> : <Copy size={13} aria-hidden />} Duplicate
                    </button>
                    <button
                      type="button"
                      className={cx('btn btn-sm shrink-0', arming ? 'border-attn text-attn' : 'btn-quiet')}
                      disabled={busy !== null}
                      aria-label={arming ? `Confirm archiving ${t.name}` : `Archive ${t.name}`}
                      onClick={() => void archive(t)}
                    >
                      {busy === `archive:${t.id}` ? <Loader2 size={13} className="animate-spin" /> : <Archive size={13} aria-hidden />} {arming ? 'Tap to confirm' : 'Archive'}
                    </button>
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </section>

      {/* ── 3 · starter library */}
      <section aria-label="Starter programs" className="band pt-5">
        <SectionHead title="Starter programs" sub="Proven templates. Start as-is in one tap, or customize a copy first." aside={presets.length > 0 ? <span className="num text-[11.5px] text-ink-3">{presets.length} programs</span> : undefined} />
        <div role="radiogroup" aria-label="Program category" className="-mx-1 mb-4 flex gap-1.5 overflow-x-auto px-1 pb-1">
          {CATEGORY_FILTERS.filter((c) => c === 'all' || presentCategories.size === 0 || presentCategories.has(c)).map((c) => (
            <button key={c} type="button" role="radio" aria-checked={category === c} data-on={category === c} data-tone="quiet" className="pill shrink-0" onClick={() => setCategory(c)}>
              {c === 'all' ? 'All' : CATEGORY_LABEL[c]}
            </button>
          ))}
        </div>
        {list.initial ? (
          <SkeletonRows rows={3} />
        ) : list.error && !list.data ? (
          <LoadError error={list.error} what="the starter library" onRetry={list.reload} compact />
        ) : shownPresets.length === 0 ? (
          <p className="text-[13px] text-ink-3">{presets.length === 0 ? 'The starter library is not available on this server yet.' : 'No starter programs in this category.'}</p>
        ) : (
          <ul className="grid gap-x-8 sm:grid-cols-2">
            {shownPresets.map((p) => {
              const mins = avgMinutes(p.days);
              return (
                <li key={p.id} className="flex flex-col border-t border-line py-4">
                  <p className="eyebrow !text-[10px]">
                    {CATEGORY_LABEL[p.category] ?? titleCase(p.category)} · {LEVEL_LABEL[p.level] ?? titleCase(p.level)}
                  </p>
                  <h4 className="display mt-1 text-[22px] leading-[1.05]">{p.name}</h4>
                  <p className="mt-1 text-[13px] leading-snug text-ink-2">{p.tagline}</p>
                  <p className="num mt-2 text-[12px] text-ink-3">
                    {p.days_per_week} days/wk{mins ? ` · ~${mins} min` : ''} · {plural(p.days.length, 'session')}
                  </p>
                  {p.equipment.length > 0 ? (
                    <p className="mt-1.5 flex flex-wrap gap-1">
                      {p.equipment.slice(0, 4).map((e) => (
                        <span key={e} className="chip !h-5 !text-[10.5px]">
                          {titleCase(e.replace(/_/g, ' '))}
                        </span>
                      ))}
                      {p.equipment.length > 4 ? <span className="chip num !h-5 !text-[10.5px]">+{p.equipment.length - 4}</span> : null}
                    </p>
                  ) : null}
                  <div className="mt-auto flex flex-wrap gap-1.5 pt-3">
                    <button type="button" className="btn btn-primary btn-sm tactile" disabled={busy !== null} onClick={() => void startPreset(p)}>
                      {busy === `install:${p.id}` ? <Loader2 size={13} className="animate-spin" /> : <Play size={13} fill="currentColor" aria-hidden />} Start program
                    </button>
                    <button type="button" className="btn btn-sm" onClick={() => setPreview(p)}>
                      <Eye size={13} aria-hidden /> Preview
                    </button>
                    <button type="button" className="btn btn-quiet btn-sm" onClick={() => setBuilder({ mode: 'preset', seed: seedFromPreset(p) })}>
                      <SlidersHorizontal size={13} aria-hidden /> Customize
                    </button>
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </section>

      <PresetPreview
        preset={preview}
        busy={preview !== null && busy === `install:${preview.id}`}
        disabled={busy !== null}
        onClose={() => setPreview(null)}
        onStart={(p) => void startPreset(p)}
        onCustomize={(p) => {
          setPreview(null);
          setBuilder({ mode: 'preset', seed: seedFromPreset(p) });
        }}
      />
      <ProgramBuilder open={builder !== null} mode={builder?.mode ?? 'create'} seed={builder?.seed ?? null} onClose={() => setBuilder(null)} />
    </div>
  );
}

function PresetPreview({
  preset,
  busy,
  disabled,
  onClose,
  onStart,
  onCustomize,
}: {
  preset: ProgramPresetDto | null;
  busy: boolean;
  disabled: boolean;
  onClose: () => void;
  onStart: (p: ProgramPresetDto) => void;
  onCustomize: (p: ProgramPresetDto) => void;
}) {
  if (!preset) return null;
  const mins = avgMinutes(preset.days);
  return (
    <Sheet
      open
      onClose={onClose}
      eyebrow={`${CATEGORY_LABEL[preset.category] ?? titleCase(preset.category)} · ${LEVEL_LABEL[preset.level] ?? titleCase(preset.level)}`}
      title={preset.name}
      width={640}
      footer={
        <div className="flex gap-2">
          <button type="button" className="btn flex-1" onClick={() => onCustomize(preset)}>
            <SlidersHorizontal size={14} aria-hidden /> Customize copy
          </button>
          <button type="button" className="btn btn-primary tactile flex-[1.4]" disabled={disabled} onClick={() => onStart(preset)}>
            {busy ? <Loader2 size={15} className="animate-spin" /> : <Play size={15} fill="currentColor" aria-hidden />} Start this program
          </button>
        </div>
      }
    >
      <p className="text-[14px] leading-snug text-ink-2">{preset.description}</p>
      <dl className="mt-4 grid grid-cols-2 gap-x-6 gap-y-3 border-y border-line py-3 text-[12.5px] sm:grid-cols-4">
        <div>
          <dt className="eyebrow !text-[10px]">Goal</dt>
          <dd className="mt-0.5 text-ink">{preset.goal}</dd>
        </div>
        <div>
          <dt className="eyebrow !text-[10px]">Frequency</dt>
          <dd className="num mt-0.5 text-ink">{preset.days_per_week} days/wk</dd>
        </div>
        <div>
          <dt className="eyebrow !text-[10px]">Session</dt>
          <dd className="num mt-0.5 text-ink">{mins ? `~${mins} min` : '—'}</dd>
        </div>
        <div>
          <dt className="eyebrow !text-[10px]">Schedule</dt>
          <dd className="mt-0.5 text-ink">{SCHEDULE_LABEL[preset.schedule_mode]}</dd>
        </div>
      </dl>
      {preset.equipment.length > 0 ? (
        <p className="mt-3 text-[12px] text-ink-3">
          Equipment: <span className="text-ink-2">{preset.equipment.map((e) => titleCase(e.replace(/_/g, ' '))).join(', ')}</span>
        </p>
      ) : null}
      <ol className="mt-5 space-y-6">
        {preset.days.map((d, i) => (
          <li key={`${d.name}-${i}`}>
            <div className="flex items-baseline justify-between gap-3 border-b border-line pb-1.5">
              <h4 className="min-w-0 truncate text-[15px] font-semibold">
                <span className="num text-ink-3">{preset.schedule_mode === 'weekly_fixed' && d.day_offset != null ? WEEKDAYS[d.day_offset] : `${i + 1}.`}</span> {d.name}
              </h4>
              <span className="num shrink-0 text-[11.5px] text-ink-3">
                {d.focus}
                {d.estimated_duration_min ? ` · ~${d.estimated_duration_min} min` : ''}
              </span>
            </div>
            <PlannedExerciseList planned={readPlan(d.planned_exercises)} dense dayDeload={isDeloadDay(d) || planDayMeta(d.planned_exercises).is_deload} />
          </li>
        ))}
      </ol>
    </Sheet>
  );
}
