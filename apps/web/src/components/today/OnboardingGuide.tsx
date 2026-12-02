'use client';

import { ENERGY_FLOOR_KCAL } from '@cadence/contracts';
import { ArrowRight, Check, ChevronDown, Download, Loader2, Plug, Smartphone, X } from 'lucide-react';
import Link from 'next/link';
import { useEffect, useId, useState, type InputHTMLAttributes, type ReactNode } from 'react';
import { api, isQueued, notifyDataChanged, type GoalValues, type ProgressOverviewDto, type SettingsPatch, type SettingsView } from '../../lib/client/api';
import { fmt, toNumber } from '../../lib/client/format';
import { displayToKcal, FLUID_UNIT_PREF, formatEnergy, kcalToDisplay, useUnits, type Units } from '../../lib/client/units';
import { KCAL_PER_KG } from '../../lib/client/goal-math';
import { useApi, type ApiState } from '../../lib/client/hooks';
import {
  ACTIVITY_LEVELS,
  cmToFtIn,
  coachProfilePatch,
  day1Estimate,
  DIETARY_PREFERENCES,
  ftInToCm,
  GOAL_FOCUS,
  LB_PER_KG,
  NOTE_MAX,
  proteinFor,
  readCoachProfile,
  readOnboardingDone,
  splitTargets,
  suggestTargets,
  toggleDiet,
  TRAINING_EQUIPMENT,
  writeOnboardingDone,
  type ActivityLevel,
  type Day1Estimate,
  type EnergySex,
  type GoalFocus,
  type TargetSuggestion,
} from '../settings/coach-profile';
import { useInstallPrompt } from '../settings/install';
import { useCoach } from '../coach/CoachProvider';
import { TideMascot } from '../mascot/TideMascot';
import { IconCoach } from '../ui/CadenceIcons';
import { Num } from '../ui/Num';
import { cx, InlineError, Segmented, Switch } from '../ui/kit';
import { useToast } from '../ui/Toast';

const DAY_BOUNDARIES = [0, 60, 120, 180, 240, 300] as const;
type Profile = SettingsView['profile'];
export type SetupStep = 0 | 1 | 2 | 3;
type Step = SetupStep;
const LAST_STEP: Step = 3;
const AUTO_LOG_PREF = 'agent.auto_execute_tier1';

const STEPS: { tab: string; title: string; note: string }[] = [
  { tab: 'Body & units', title: 'Body stats & units', note: 'The inputs behind your starting energy estimate.' },
  { tab: 'Goals & targets', title: 'Goal & daily targets', note: 'A Day-1 estimate with its working shown, ready to edit.' },
  { tab: 'Routine & diet', title: 'Training & food context', note: 'What the Coach should know before it suggests anything.' },
  { tab: 'AI & apps', title: 'AI, apps & phone', note: 'Optional ways to get more out of Tidemark.' },
];

/** Steps 0–2 write something; `same` means the step was valid but nothing had changed. */
type SaveResult = false | 'saved' | 'same';

/**
 * Setup Studio on Today: four named steps — body stats, goal and daily targets, training and food context, then
 * AI, apps and phone. First run: it shows until `profile.onboarding_completed_at` is set ("Skip for now" and
 * "Finish setup" set it). Adjust mode (`forceOpen`): it opens on `initialStep` even after setup is done, keeps the
 * completion timestamp intact, and `onClose` fires when the athlete closes it. Pass the page's own `settings`
 * reader to avoid a second request.
 */
export function OnboardingGuide({
  className,
  settings: shared,
  forceOpen = false,
  initialStep,
  onClose,
}: {
  className?: string;
  settings?: ApiState<SettingsView>;
  forceOpen?: boolean;
  initialStep?: 0 | 1 | 2 | 3;
  onClose?: () => void;
}) {
  const own = useApi(shared ? null : 'settings', (signal) => api.settings.get(signal));
  const settings = shared ?? own;
  // null until storage has been read, so the guide never flashes for someone who already finished it.
  const [done, setDone] = useState<boolean | null>(null);
  useEffect(() => setDone(readOnboardingDone()), []);

  const data = settings.data;
  if (!data) return null;
  if (forceOpen) return <Guide mode="adjust" initialStep={initialStep} settings={data} onSettings={settings.setData} onDone={() => onClose?.()} className={className} />;
  if (done !== false || data.profile.onboarding_completed_at) return null;
  return (
    <Guide
      mode="first-run"
      initialStep={initialStep}
      settings={data}
      onSettings={settings.setData}
      onDone={() => {
        setDone(true);
        onClose?.();
      }}
      className={className}
    />
  );
}

// ─────────────────────────────────────────────────────────────── answers

/** Everything the guide asks. Text fields hold what was typed, in the units on screen. */
interface Answers {
  weight: string;
  heightCm: string;
  heightFt: string;
  heightIn: string;
  birthYear: string;
  sex: EnergySex | null;
  activity: ActivityLevel | null;
  focus: GoalFocus | null;
  targetWeight: string;
  equipment: string | null;
  days: number | null;
  diets: string[];
  dietNotes: string;
  injuries: string;
}

/** Macro fields stay undefined until edited, so they keep following the estimate (or the goal already in effect). */
interface MacroDraft {
  kcal?: string;
  protein?: string;
  carbs?: string;
  fat?: string;
}

type Draft = Partial<Answers>;

const tidy = (n: number, decimals = 1) => String(Math.round(n * 10 ** decimals) / 10 ** decimals);
const str = (n: number | null | undefined) => (n === null || n === undefined ? '' : tidy(n, 0));

function latestWeightKg(progress: ProgressOverviewDto | null): number | null {
  const weight = progress?.weight;
  if (!weight || weight.observations.length === 0) return null;
  const latest = weight.observations.reduce((a, b) => (b.measured_at > a.measured_at ? b : a));
  return weight.unit === 'lb' ? latest.value / LB_PER_KG : latest.value;
}

/** Re-expresses typed weights and height when the unit system flips, so "180" never silently changes meaning. */
function convertDraft(draft: Draft, toImperial: boolean): Draft {
  const next: Draft = { ...draft };
  for (const key of ['weight', 'targetWeight'] as const) {
    const n = draft[key] !== undefined ? toNumber(draft[key]) : null;
    if (n !== null) next[key] = tidy(toImperial ? n * LB_PER_KG : n / LB_PER_KG);
  }
  if (toImperial) {
    const cm = draft.heightCm !== undefined ? toNumber(draft.heightCm) : null;
    if (cm !== null) {
      const { ft, inch } = cmToFtIn(cm);
      next.heightFt = String(ft);
      next.heightIn = String(inch);
    }
    delete next.heightCm;
  } else {
    const ft = draft.heightFt !== undefined ? toNumber(draft.heightFt) : null;
    if (ft !== null) next.heightCm = tidy(ftInToCm(ft, toNumber(draft.heightIn ?? '') ?? 0));
    delete next.heightFt;
    delete next.heightIn;
  }
  return next;
}

function Guide({
  mode,
  initialStep,
  settings,
  onSettings,
  onDone,
  className,
}: {
  mode: 'first-run' | 'adjust';
  initialStep?: Step;
  settings: SettingsView;
  onSettings: (next: SettingsView) => void;
  onDone: () => void;
  className?: string;
}) {
  const toast = useToast();
  const coach = useCoach();
  const goals = useApi('goals', (signal) => api.goals.overview(signal));
  const progress = useApi('progress:30', (signal) => api.progress.overview(30, signal));
  const [step, setStep] = useState<Step>(initialStep ?? 0);
  const [visited, setVisited] = useState<ReadonlySet<Step>>(() => new Set<Step>());
  const [draft, setDraft] = useState<Draft>({});
  const [macros, setMacros] = useState<MacroDraft>({});
  const [busy, setBusy] = useState<'save' | 'stay' | 'finish' | 'skip' | 'auto' | null>(null);
  const [error, setError] = useState<unknown>(null);
  /** The weight this guide already logged, so going back and saving again never logs it twice. */
  const [loggedKg, setLoggedKg] = useState<number | null>(null);
  // Steps 2 and 3 compare against the goals in effect, so they wait for that answer before saving.
  const waitingOnGoals = goals.initial;
  const adjusting = mode === 'adjust';

  // A deep link (`/?setup=1&step=2`) or a second "Adjust" tap moves the studio to the asked-for step.
  useEffect(() => {
    if (initialStep === undefined) return;
    setError(null);
    setStep(initialStep);
  }, [initialStep]);

  const units = useUnits(settings);
  const profile = settings.profile;
  const imperial = profile.unit_system === 'imperial';
  const weightUnit = imperial ? 'lb' : 'kg';
  const year = new Date().getFullYear();
  const stored = readCoachProfile(settings.preferences);
  const active = goals.data?.active ?? [];
  const nutrition = active.find((g) => g.kind === 'nutrition_targets') ?? null;
  const bodyGoal = active.find((g) => g.kind === 'body_weight') ?? null;
  const frequency = active.find((g) => g.kind === 'training_frequency') ?? null;
  const knownKg = loggedKg ?? latestWeightKg(progress.data);

  const display = (kg: number) => tidy(imperial ? kg * LB_PER_KG : kg);
  const storedHeight = profile.height_cm !== null ? cmToFtIn(profile.height_cm) : null;
  // Untouched fields follow what the server already knows; a typed or picked value always wins.
  const a: Answers = {
    weight: knownKg !== null ? display(knownKg) : '',
    heightCm: profile.height_cm !== null ? tidy(profile.height_cm) : '',
    heightFt: storedHeight ? String(storedHeight.ft) : '',
    heightIn: storedHeight ? String(storedHeight.inch) : '',
    birthYear: profile.birth_year ? String(profile.birth_year) : '',
    sex: profile.sex_for_energy_equations,
    activity: profile.activity_level,
    focus: stored.goalFocus,
    targetWeight: bodyGoal?.target_weight_kg != null ? display(bodyGoal.target_weight_kg) : '',
    equipment: stored.trainingEquipment,
    days: stored.trainingDaysPerWeek ?? frequency?.sessions_per_week ?? null,
    diets: stored.dietaryPreferences,
    dietNotes: stored.dietaryNotes,
    injuries: stored.injuriesOrNotes,
    ...draft,
  };
  const set = (patch: Draft) => setDraft((d) => ({ ...d, ...patch }));

  // ── parsed body stats
  const toKg = (textValue: string): number | null => {
    const n = toNumber(textValue);
    return n === null ? null : imperial ? n / LB_PER_KG : n;
  };
  const plausibleKg = (kg: number | null) => kg !== null && kg >= 20 && kg <= 400;
  const weightKg = toKg(a.weight);
  const weightBad = a.weight.trim() !== '' && !plausibleKg(weightKg);
  const heightTyped = imperial ? a.heightFt.trim() !== '' || a.heightIn.trim() !== '' : a.heightCm.trim() !== '';
  const heightFt = toNumber(a.heightFt);
  const heightInches = a.heightIn.trim() === '' ? 0 : toNumber(a.heightIn);
  // Feet and inches round to the nearest inch, so an untouched height keeps the stored centimetres exactly.
  const heightEdited = draft.heightCm !== undefined || draft.heightFt !== undefined || draft.heightIn !== undefined;
  const heightCm = !heightEdited ? profile.height_cm : !heightTyped ? null : imperial ? (heightFt !== null && heightInches !== null ? ftInToCm(heightFt, heightInches) : null) : toNumber(a.heightCm);
  const heightBad = heightEdited && heightTyped && (heightCm === null || heightCm < 50 || heightCm > 272);
  const birthYear = toNumber(a.birthYear);
  const birthBad = a.birthYear.trim() !== '' && (birthYear === null || !Number.isInteger(birthYear) || birthYear < 1900 || birthYear > year);

  // ── Day-1 estimate and the targets it suggests
  const goodKg = plausibleKg(weightKg) ? weightKg : null;
  const estimate = day1Estimate({ weightKg: goodKg, heightCm: heightBad ? null : heightCm, birthYear: birthBad ? null : birthYear, sex: a.sex, activity: a.activity, year });
  const suggestion = suggestTargets(estimate, goodKg, a.focus);
  const followGoal = nutrition !== null && macros.kcal === undefined;
  const seedKcal = nutrition?.energy_kcal ?? suggestion?.kcal ?? null;
  const kcalText = macros.kcal ?? (seedKcal === null ? '' : String(Math.round(kcalToDisplay(seedKcal, units.energy_unit))));
  const typedEnergy = toNumber(kcalText);
  const kcal = macros.kcal === undefined ? seedKcal : typedEnergy === null ? null : displayToKcal(typedEnergy, units.energy_unit);
  const proteinSeed = followGoal ? nutrition.protein_g : proteinFor(goodKg, a.focus);
  const proteinText = macros.protein ?? str(proteinSeed);
  const protein = toNumber(proteinText);
  const derived = !followGoal && kcal !== null && kcal > 0 && protein !== null ? splitTargets(kcal, protein) : null;
  const carbsText = macros.carbs ?? (followGoal ? str(nutrition.carbohydrate_g) : derived ? String(derived.carbsG) : '');
  const fatText = macros.fat ?? (followGoal ? str(nutrition.fat_g) : derived ? String(derived.fatG) : '');
  const carbs = toNumber(carbsText);
  const fat = toNumber(fatText);
  const targetKg = toKg(a.targetWeight);
  const targetBad = a.targetWeight.trim() !== '' && !plausibleKg(targetKg);
  const kcalBad = kcal !== null && kcal <= ENERGY_FLOOR_KCAL;

  // The weekly rate the chosen intake implies against the estimate, kept only when it heads toward the target.
  const impliedRate = estimate && kcal !== null && kcal > 0 ? ((kcal - estimate.tdeeKcal) * 7) / KCAL_PER_KG : null;
  const gapKg = goodKg !== null && plausibleKg(targetKg) && targetKg !== null ? targetKg - goodKg : null;
  const towardTarget = impliedRate !== null && gapKg !== null && Math.abs(gapKg) >= 0.05 && Math.abs(impliedRate) >= 0.02 && Math.sign(impliedRate) === Math.sign(gapKg);
  const rateKg = towardTarget && impliedRate !== null ? Math.max(-1.5, Math.min(1.5, Math.round(impliedRate * 100) / 100)) : null;

  // ── writes, one per step
  const patchSettings = async (patch: SettingsPatch) => onSettings(await api.settings.patch(patch));

  const saveBody = async (): Promise<SaveResult> => {
    if (weightBad || heightBad || birthBad) return false;
    const patch: Partial<Profile> = {};
    if (heightEdited && heightCm !== null && heightCm !== profile.height_cm) patch.height_cm = heightCm;
    if (birthYear !== null && birthYear !== profile.birth_year) patch.birth_year = birthYear;
    if (a.sex !== profile.sex_for_energy_equations) patch.sex_for_energy_equations = a.sex;
    if (a.activity !== null && a.activity !== profile.activity_level) patch.activity_level = a.activity;
    const changed = Object.keys(patch).length > 0;
    if (changed) await patchSettings({ profile: patch });

    const typed = toNumber(a.weight);
    // Only a weight typed here is logged; the pre-filled latest weigh-in is never logged again.
    const isNew = draft.weight !== undefined && goodKg !== null && typed !== null && (knownKg === null || Math.abs(goodKg - knownKg) >= 0.05);
    let queued = false;
    if (isNew && goodKg !== null && typed !== null) {
      queued = isQueued(await api.body.log({ metric: 'body_weight', value: typed, unit: weightUnit }));
      setLoggedKg(goodKg);
    }
    if (changed || isNew) {
      notifyDataChanged();
      toast.push({ title: 'Body stats saved', detail: isNew ? `${a.weight.trim()} ${weightUnit} ${queued ? 'queued as' : 'logged as'} today's weigh-in` : undefined, tone: queued ? 'attn' : 'ok', ttlMs: 2600 });
      return 'saved';
    }
    return 'same';
  };

  const saveTargets = async (): Promise<SaveResult> => {
    if (targetBad || kcalBad) return false;
    let wrote = false;
    if (a.focus && a.focus !== stored.goalFocus) {
      await patchSettings({ preferences: { 'coach_profile.goal_focus': a.focus } });
      wrote = true;
    }
    // Blank fields are left unset (no target), never sent as 0.
    const values: GoalValues = {};
    if (kcal !== null && kcal > 0) values.energy_kcal = Math.round(kcal);
    if (protein !== null && protein > 0) values.protein_g = Math.round(protein);
    if (carbs !== null && carbs > 0) values.carbohydrate_g = Math.round(carbs);
    if (fat !== null && fat > 0) values.fat_g = Math.round(fat);
    const untouched = nutrition !== null && Object.keys(macros).length === 0;
    const same =
      untouched ||
      (nutrition !== null &&
        (values.energy_kcal ?? null) === nutrition.energy_kcal &&
        (values.protein_g ?? null) === nutrition.protein_g &&
        (values.carbohydrate_g ?? null) === nutrition.carbohydrate_g &&
        (values.fat_g ?? null) === nutrition.fat_g);
    const notes: string[] = [];
    const rationale = adjusting ? 'Adjusted in Setup Studio' : 'Set during first-time setup';
    if (Object.keys(values).length > 0 && !same) {
      const res = await api.goals.activate({ kind: 'nutrition_targets', ...values, rationale });
      notes.push(...res.safety_notes);
      wrote = true;
    }
    const target = plausibleKg(targetKg) && targetKg !== null ? Math.round(targetKg * 10) / 10 : null;
    if (draft.targetWeight !== undefined && target !== null && target !== bodyGoal?.target_weight_kg) {
      const res = await api.goals.activate({ kind: 'body_weight', target_weight_kg: target, ...(rateKg !== null ? { target_rate_kg_per_week: rateKg } : {}), rationale });
      notes.push(...res.safety_notes);
      wrote = true;
    }
    if (wrote) {
      notifyDataChanged();
      goals.reload();
      toast.push({
        title: values.energy_kcal != null ? `Daily target set · ${formatEnergy(values.energy_kcal, units)}` : 'Goal saved',
        detail: notes.length > 0 ? notes.join(' · ') : 'Adjust it any time from Today or Goals',
        tone: notes.length > 0 ? 'attn' : 'ok',
      });
      return 'saved';
    }
    return 'same';
  };

  const saveContext = async (): Promise<SaveResult> => {
    const patch = coachProfilePatch(stored, {
      goalFocus: stored.goalFocus,
      dietaryPreferences: a.diets,
      dietaryNotes: a.dietNotes,
      trainingEquipment: a.equipment,
      trainingDaysPerWeek: a.days,
      injuriesOrNotes: a.injuries,
    });
    const changed = Object.keys(patch).length > 0;
    if (changed) await patchSettings({ preferences: patch });
    const newFrequency = a.days !== null && a.days !== frequency?.sessions_per_week;
    if (newFrequency && a.days !== null) await api.goals.activate({ kind: 'training_frequency', sessions_per_week: a.days, rationale: adjusting ? 'Adjusted in Setup Studio' : 'Set during first-time setup' });
    if (changed || newFrequency) {
      notifyDataChanged();
      goals.reload();
      toast.push({ title: 'Coach context saved', detail: newFrequency && a.days !== null ? `Training goal · ${a.days} session${a.days === 1 ? '' : 's'}/wk` : undefined, tone: 'ok', ttlMs: 2600 });
      return 'saved';
    }
    return 'same';
  };

  const saveStep = (): Promise<SaveResult> => (step === 0 ? saveBody() : step === 1 ? saveTargets() : step === 2 ? saveContext() : Promise.resolve('same'));

  const markVisited = (at: Step) => setVisited((v) => (v.has(at) ? v : new Set(v).add(at)));

  /** Saves the step on screen; `stay` keeps it open (adjust mode), otherwise the next step follows. */
  const commit = async (stay: boolean) => {
    setBusy(stay ? 'stay' : 'save');
    setError(null);
    try {
      const result = await saveStep();
      if (result === false) return;
      markVisited(step);
      if (stay) {
        if (result === 'same') toast.push({ title: 'Nothing changed', detail: `${STEPS[step]?.tab ?? 'This step'} already matches`, tone: 'ok', ttlMs: 2000 });
      } else {
        setStep((s) => Math.min(LAST_STEP, s + 1) as Step);
      }
    } catch (cause) {
      setError(cause);
    } finally {
      setBusy(null);
    }
  };

  const go = (to: number) => {
    setError(null);
    markVisited(step);
    setStep(Math.max(0, Math.min(LAST_STEP, to)) as Step);
  };

  const close = async (how: 'finish' | 'skip') => {
    if (adjusting) {
      if (how === 'finish') toast.push({ title: 'Setup updated', detail: 'Adjust it again any time from Today', tone: 'ok', ttlMs: 2400 });
      onDone();
      return;
    }
    setBusy(how);
    try {
      onSettings(await api.settings.patchProfile({ onboarding_completed_at: new Date().toISOString() }));
    } catch {
      // Older servers do not store the timestamp. The device remembers instead; nothing else is lost.
    }
    writeOnboardingDone();
    if (how === 'finish') toast.push({ title: 'Setup finished', detail: 'Adjust any step from Today → Adjust setup', tone: 'ok' });
    onDone();
  };

  /** Units apply at once (they change what the fields mean); typed values are converted along with them. */
  const switchUnits = async (to: Profile['unit_system']) => {
    if (to === profile.unit_system) return;
    setBusy('save');
    try {
      const next = await api.settings.patch({
        preferences: { [FLUID_UNIT_PREF]: to === 'metric' ? 'ml' : 'fl oz' },
        profile: to === 'metric' ? { unit_system: to, body_weight_unit: 'kg', load_unit: 'kg', length_unit: 'cm', distance_unit: 'km' } : { unit_system: to, body_weight_unit: 'lb', load_unit: 'lb', length_unit: 'in', distance_unit: 'mi' },
      });
      setDraft((d) => convertDraft(d, to === 'imperial'));
      onSettings(next);
      notifyDataChanged();
    } catch (cause) {
      toast.fail("Units weren't changed", cause);
    } finally {
      setBusy(null);
    }
  };

  // The Coach route: it asks the same questions in conversation and proposes targets for approval. Nothing is
  // written until the athlete approves a proposal, so the manual steps stay available alongside it.
  const askCoach = () =>
    coach.compose(
      `${adjusting ? 'Help me adjust my Tidemark setup' : 'Set up Tidemark for me'}. Ask me what you need (body stats, goal, training days and food preferences), one question at a time, then propose my daily energy and macro targets for me to approve. Start with: ${STEPS[step]?.title ?? 'body stats'}.`,
      'nutritionist',
    );

  const saveNow = async (patch: SettingsPatch, label: string) => {
    try {
      await patchSettings(patch);
      notifyDataChanged();
      toast.push({ title: label, tone: 'ok', ttlMs: 2200 });
    } catch (cause) {
      toast.fail("Setting wasn't saved", cause);
    }
  };

  const autoLog = settings.preferences[AUTO_LOG_PREF] === true;
  const setAutoLog = async (next: boolean) => {
    setBusy('auto');
    try {
      await patchSettings({ preferences: { [AUTO_LOG_PREF]: next } });
      toast.push({ title: next ? 'Fast Coach Auto-Log on' : 'Coach will ask first', detail: next ? 'Routine logs apply at once with Undo' : undefined, tone: 'ok', ttlMs: 2400 });
    } catch (cause) {
      toast.fail("Auto-log wasn't changed", cause);
    } finally {
      setBusy(null);
    }
  };

  const titleId = useId();
  const locked = busy !== null;
  const waiting = step > 0 && step < LAST_STEP && waitingOnGoals;

  return (
    <section aria-labelledby={titleId} className={cx('@container/guide card animate-enter p-5 sm:p-7', className)}>
      {/* ── Header: Tide, one title, one subtitle, the Coach route and the way out. */}
      <div className="grid grid-cols-[auto_minmax(0,1fr)] items-center gap-x-4 gap-y-4 @2xl/guide:grid-cols-[auto_minmax(0,1fr)_auto]">
        <TideMascot stage="rookie" mood="encouraging" size={68} interactive ariaLabel="Tide, your training companion, cheering you on" className="shrink-0" />
        <div className="min-w-0">
          <p className="text-[12.5px] font-semibold text-accent-ink">
            {adjusting ? 'Setup Studio · adjusting' : 'Setup Studio'} · step <span className="num">{step + 1}</span> of <span className="num">{STEPS.length}</span>
          </p>
          <h2 id={titleId} className="mt-1 text-[20px] font-semibold tracking-[-0.025em] text-ink sm:text-[22px]">
            {adjusting ? 'Adjust your setup' : "Let's set up Tidemark"}
          </h2>
          <p className="mt-1 text-[13px] leading-relaxed text-ink-2">
            {adjusting ? 'Change any step. Your history stays intact and goals update from today.' : 'Four short steps. Fill them in yourself, or let the Coach ask the questions.'}
          </p>
        </div>
        <div className="col-span-2 flex flex-wrap items-center gap-2 @2xl/guide:col-span-1 @2xl/guide:justify-end">
          <button type="button" className="btn tactile min-w-0 flex-1 @2xl/guide:flex-none" disabled={locked} onClick={askCoach}>
            <IconCoach size={16} tone="accent" className="shrink-0 text-accent" /> <span className="truncate">Ask Coach to set up</span>
          </button>
          {adjusting ? (
            <button type="button" className="btn btn-quiet btn-sm" disabled={locked} onClick={() => void close('skip')}>
              <X size={14} aria-hidden /> Close
            </button>
          ) : (
            <button type="button" className="btn btn-quiet btn-sm" disabled={locked} onClick={() => void close('skip')}>
              {busy === 'skip' ? <Loader2 size={13} className="animate-spin" aria-hidden /> : null} Skip for now
            </button>
          )}
        </div>
      </div>

      {/* ── Named, clickable stepper. A 2×2 grid on a phone so every step stays whole; one wrapping row above. */}
      <ol className="mt-5 grid grid-cols-2 gap-2 sm:flex sm:flex-wrap" aria-label="Setup steps">
        {STEPS.map((s, i) => {
          const on = i === step;
          const seen = !on && visited.has(i as Step);
          return (
            <li key={s.tab} className="min-w-0 sm:shrink-0">
              <button
                type="button"
                onClick={() => go(i)}
                aria-current={on ? 'step' : undefined}
                aria-label={`Step ${i + 1}: ${s.title}${seen ? ', visited' : ''}`}
                className={cx(
                  'tactile inline-flex h-10 w-full min-w-0 items-center gap-2 whitespace-nowrap rounded-full border px-3.5 text-[13px] sm:w-auto font-semibold transition-colors duration-150',
                  on ? 'border-accent bg-accent text-on-accent' : seen ? 'border-line-strong bg-elevated text-ink hover:border-accent' : 'border-line bg-elevated text-ink-2 hover:border-line-strong hover:text-ink',
                )}
              >
                {seen ? <Check size={14} strokeWidth={2.6} className="shrink-0 text-accent" aria-hidden /> : <span className="num shrink-0">{i + 1}.</span>}
                <span className="min-w-0 truncate">{s.tab}</span>
              </button>
            </li>
          );
        })}
      </ol>

      <div className="mt-5 border-t border-line pt-5">
        <h3 className="text-[15px] font-semibold tracking-[-0.01em] text-ink">{STEPS[step]?.title}</h3>
        <p className="mt-0.5 text-[13px] leading-relaxed text-ink-2">{STEPS[step]?.note}</p>
        <div className="mt-5">
          {step === 0 ? (
            <BodyStep
              profile={profile}
              a={a}
              set={set}
              imperial={imperial}
              weightUnit={weightUnit}
              year={year}
              bad={{ weight: weightBad, height: heightBad, birth: birthBad }}
              hasWeighIn={knownKg !== null}
              disabled={locked}
              onUnits={(to) => void switchUnits(to)}
              onSaveNow={(patch, label) => void saveNow(patch, label)}
            />
          ) : null}
          {step === 1 ? (
            <TargetsStep
              units={units}
              a={a}
              set={set}
              weightUnit={weightUnit}
              imperial={imperial}
              estimate={estimate}
              suggestion={suggestion}
              fields={{ kcal: kcalText, protein: proteinText, carbs: carbsText, fat: fatText }}
              numbers={{ kcal, protein, carbs, fat }}
              onMacro={(patch) => setMacros((m) => ({ ...m, ...patch }))}
              onUseEstimate={() => suggestion && setMacros({ kcal: String(Math.round(kcalToDisplay(suggestion.kcal, units.energy_unit))), protein: String(suggestion.proteinG), carbs: String(suggestion.carbsG), fat: String(suggestion.fatG) })}
              inEffect={followGoal}
              bad={{ target: targetBad, kcal: kcalBad }}
              pace={gapKg === null || targetKg === null ? null : { gapKg, rateKg, targetText: a.targetWeight.trim() }}
              onBack={() => go(0)}
            />
          ) : null}
          {step === 2 ? <ContextStep a={a} set={set} /> : null}
          {step === 3 ? <LaunchStep autoLog={autoLog} autoBusy={busy === 'auto'} onAutoLog={(next) => void setAutoLog(next)} /> : null}
        </div>
      </div>

      {error ? (
        <div className="mt-4">
          <InlineError error={error} />
        </div>
      ) : null}

      {/* ── Footer */}
      <div className="mt-6 flex flex-wrap items-center justify-between gap-3 border-t border-line pt-5">
        <button type="button" className={cx('btn btn-quiet', step === 0 && 'invisible')} disabled={locked} onClick={() => go(step - 1)}>
          Back
        </button>
        {step < LAST_STEP ? (
          <span className="flex flex-wrap items-center justify-end gap-2">
            {adjusting ? (
              <button type="button" className="btn tactile" disabled={locked || waiting} onClick={() => void commit(true)}>
                {busy === 'stay' ? <Loader2 size={15} className="animate-spin" aria-hidden /> : <Check size={15} aria-hidden />} Save step
              </button>
            ) : (
              <button type="button" className="btn btn-quiet" disabled={locked} onClick={() => go(step + 1)}>
                Skip step
              </button>
            )}
            <button type="button" className="btn btn-primary tactile" disabled={locked || waiting} onClick={() => void commit(false)}>
              {busy === 'save' ? <Loader2 size={15} className="animate-spin" aria-hidden /> : null} Save &amp; continue <ArrowRight size={15} aria-hidden />
            </button>
          </span>
        ) : (
          <button type="button" className="btn btn-primary tactile" disabled={locked} onClick={() => void close('finish')}>
            {busy === 'finish' ? <Loader2 size={15} className="animate-spin" aria-hidden /> : <Check size={15} aria-hidden />} {adjusting ? 'Done adjusting' : 'Finish setup'}
          </button>
        )}
      </div>
    </section>
  );
}

// ─────────────────────────────────────────────────────────────── shared bits

function useDeviceZone(): string | null {
  const [zone, setZone] = useState<string | null>(null);
  useEffect(() => {
    try {
      setZone(Intl.DateTimeFormat().resolvedOptions().timeZone || null);
    } catch {
      setZone(null);
    }
  }, []);
  return zone;
}

/** One question: a 13.5px label, the control, then a calm 12.5px hint (or the error in its place). */
function Question({ label, hint, error, htmlFor, className, children }: { label: ReactNode; hint?: ReactNode; error?: ReactNode; htmlFor?: string; className?: string; children: ReactNode }) {
  return (
    <div className={cx('min-w-0', className)}>
      {htmlFor ? (
        <label htmlFor={htmlFor} className="mb-1.5 block text-[13.5px] font-semibold text-ink">
          {label}
        </label>
      ) : (
        <p className="mb-1.5 text-[13.5px] font-semibold text-ink">{label}</p>
      )}
      {children}
      {error ? <p className="mt-1.5 text-[12.5px] font-medium text-err">{error}</p> : hint ? <p className="mt-1.5 text-[12.5px] leading-snug text-ink-3">{hint}</p> : null}
    </div>
  );
}

/** A compact numeric input: left-aligned value, the unit as a quiet suffix inside the field. */
function UnitInput({ unit, invalid, className, ...props }: { unit: string; invalid?: boolean; className?: string } & Omit<InputHTMLAttributes<HTMLInputElement>, 'className' | 'aria-invalid'>) {
  return (
    <span className={cx('relative block min-w-0', className)}>
      <input
        {...props}
        aria-invalid={invalid || undefined}
        className={cx('input num h-11 !min-h-11 font-medium text-ink sm:text-[15px]', unit.length > 2 ? '!pr-14' : '!pr-10')}
      />
      <span aria-hidden className="pointer-events-none absolute inset-y-0 right-3 flex items-center text-[12.5px] font-medium text-ink-3">
        {unit}
      </span>
    </span>
  );
}

/** Cobalt-selected choice pills (single or multi). */
function ChoicePills<T extends string>({ label, options, isOn, onPick, multi = false }: { label: string; options: readonly { value: T; label: string }[]; isOn: (value: T) => boolean; onPick: (value: T) => void; multi?: boolean }) {
  return (
    <div role={multi ? 'group' : 'radiogroup'} aria-label={label} className="flex flex-wrap gap-2">
      {options.map((o) => {
        const on = isOn(o.value);
        return (
          <button key={o.value} type="button" role={multi ? 'checkbox' : 'radio'} aria-checked={on} data-on={on} data-tone="accent" className="pill tactile min-h-10 !px-3.5 !text-[13px]" onClick={() => onPick(o.value)}>
            {multi && on ? <Check size={13} strokeWidth={2.6} aria-hidden /> : null}
            {o.label}
          </button>
        );
      })}
    </div>
  );
}

const Section = ({ children, className }: { children: ReactNode; className?: string }) => <div className={cx('mt-6 border-t border-line pt-5', className)}>{children}</div>;

// ─────────────────────────────────────────────────────────────── 1 · body stats & units

function BodyStep({
  profile,
  a,
  set,
  imperial,
  weightUnit,
  year,
  bad: invalid,
  hasWeighIn,
  disabled,
  onUnits,
  onSaveNow,
}: {
  profile: Profile;
  a: Answers;
  set: (patch: Draft) => void;
  imperial: boolean;
  weightUnit: 'kg' | 'lb';
  year: number;
  bad: { weight: boolean; height: boolean; birth: boolean };
  /** A weigh-in already exists, so the field shows it rather than asking for a first one. */
  hasWeighIn: boolean;
  disabled: boolean;
  onUnits: (to: Profile['unit_system']) => void;
  onSaveNow: (patch: SettingsPatch, label: string) => void;
}) {
  const deviceZone = useDeviceZone();
  const id = useId();

  return (
    <div aria-busy={disabled || undefined}>
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
        <div className="min-w-0">
          <p className="text-[13.5px] font-semibold text-ink">Units</p>
          <p className="text-[12.5px] text-ink-3">{imperial ? 'lb · ft/in · mi · fl oz' : 'kg · cm · km · ml'}</p>
        </div>
        <Segmented
          label="Unit system"
          tone="accent"
          value={profile.unit_system}
          onChange={onUnits}
          options={[
            { value: 'metric', label: 'Metric' },
            { value: 'imperial', label: 'Imperial' },
          ]}
        />
      </div>

      <div className="mt-5 grid gap-4 @lg/guide:grid-cols-3">
        <Question
          label="Body weight"
          htmlFor={`${id}-w`}
          error={invalid.weight ? (imperial ? 'Enter 44–880 lb.' : 'Enter 20–400 kg.') : undefined}
          hint={hasWeighIn ? 'Your latest weigh-in. Change it to log a new one.' : "Logged as today's weigh-in."}
        >
          <UnitInput id={`${id}-w`} unit={weightUnit} inputMode="decimal" placeholder={imperial ? '180' : '80'} invalid={invalid.weight} value={a.weight} onChange={(e) => set({ weight: e.target.value })} />
        </Question>
        {imperial ? (
          <Question label="Height" error={invalid.height ? '1 ft 8 in – 8 ft 11 in.' : undefined}>
            <span className="grid grid-cols-2 gap-2">
              <UnitInput unit="ft" inputMode="numeric" placeholder="5" aria-label="Height, feet" invalid={invalid.height} value={a.heightFt} onChange={(e) => set({ heightFt: e.target.value })} />
              <UnitInput unit="in" inputMode="decimal" placeholder="10" aria-label="Height, inches" invalid={invalid.height} value={a.heightIn} onChange={(e) => set({ heightIn: e.target.value })} />
            </span>
          </Question>
        ) : (
          <Question label="Height" htmlFor={`${id}-h`} error={invalid.height ? 'Enter 50–272 cm.' : undefined}>
            <UnitInput id={`${id}-h`} unit="cm" inputMode="decimal" placeholder="178" invalid={invalid.height} value={a.heightCm} onChange={(e) => set({ heightCm: e.target.value })} />
          </Question>
        )}
        <Question label="Birth year" htmlFor={`${id}-y`} error={invalid.birth ? `Enter 1900–${year}.` : undefined}>
          <UnitInput id={`${id}-y`} unit="year" inputMode="numeric" placeholder="1992" invalid={invalid.birth} value={a.birthYear} onChange={(e) => set({ birthYear: e.target.value })} />
        </Question>
      </div>

      <Section>
        <p className="text-[13.5px] font-semibold text-ink">Activity level</p>
        <p className="mt-0.5 text-[12.5px] text-ink-3">Your usual week, training included. Tap again to clear.</p>
        <div role="radiogroup" aria-label="Activity level" className="mt-3 grid gap-2 @md/guide:grid-cols-2 @4xl/guide:grid-cols-5">
          {ACTIVITY_LEVELS.map((level) => {
            const on = a.activity === level.value;
            return (
              <button
                key={level.value}
                type="button"
                role="radio"
                aria-checked={on}
                onClick={() => set({ activity: on ? null : level.value })}
                className={cx(
                  'tactile flex min-h-[68px] min-w-0 flex-col justify-center rounded-xl px-3.5 py-2.5 text-left transition-colors duration-150',
                  on ? 'bg-accent-soft text-accent-ink ring-2 ring-accent' : 'bg-surface hover:bg-sunken',
                )}
              >
                <span className={cx('flex items-center justify-between gap-2 text-[13.5px] font-semibold', on ? 'text-accent-ink' : 'text-ink')}>
                  {level.label}
                  {on ? <Check size={15} strokeWidth={2.6} className="shrink-0 text-accent" aria-hidden /> : <span className="num text-[12px] font-medium text-ink-3">×{level.factor}</span>}
                </span>
                <span className="mt-0.5 text-[12.5px] leading-snug text-ink-2">{level.tip}</span>
              </button>
            );
          })}
        </div>
      </Section>

      <Section className="grid gap-5 @2xl/guide:grid-cols-2">
        <Question label="Sex for the energy equation" hint="Only picks the constant in the Mifflin-St Jeor estimate. Skip it and the midpoint is used.">
          <Segmented
            label="Sex used in the energy equation"
            tone="accent"
            value={a.sex ?? 'skip'}
            onChange={(v) => set({ sex: v === 'skip' ? null : v })}
            options={[
              { value: 'female', label: 'Female' },
              { value: 'male', label: 'Male' },
              { value: 'skip', label: 'Skip', tip: 'Prefer not to say' },
            ]}
          />
        </Question>
        <Question label="Day ends at" hint="A late snack before this time counts toward the previous day. Saves at once.">
          <Segmented
            label="Day boundary"
            size="sm"
            tone="accent"
            value={String(profile.day_boundary_minutes)}
            onChange={(v) => onSaveNow({ profile: { day_boundary_minutes: Number(v) } }, 'Day boundary saved')}
            options={DAY_BOUNDARIES.map((m) => ({ value: String(m), label: m === 0 ? 'Midnight' : `${m / 60} am` }))}
          />
        </Question>
      </Section>

      {deviceZone && deviceZone !== profile.timezone ? (
        <Section className="flex flex-wrap items-center justify-between gap-3">
          <div className="min-w-0">
            <p className="text-[13.5px] font-semibold text-ink">Time zone</p>
            <p className="text-[12.5px] leading-snug text-ink-3">
              Days are filed in {profile.timezone}. This device is on {deviceZone}.
            </p>
          </div>
          <button type="button" className="btn btn-sm" onClick={() => onSaveNow({ timezone: deviceZone }, 'Time zone saved')}>
            Use device zone
          </button>
        </Section>
      ) : null}
    </div>
  );
}

// ─────────────────────────────────────────────────────────────── 2 · goal & daily targets

function TargetsStep({
  units,
  a,
  set,
  weightUnit,
  imperial,
  estimate,
  suggestion,
  fields,
  numbers,
  onMacro,
  onUseEstimate,
  inEffect,
  bad: invalid,
  pace,
  onBack,
}: {
  units: Units;
  a: Answers;
  set: (patch: Draft) => void;
  weightUnit: 'kg' | 'lb';
  imperial: boolean;
  estimate: Day1Estimate | null;
  suggestion: TargetSuggestion | null;
  fields: Required<MacroDraft>;
  numbers: { kcal: number | null; protein: number | null; carbs: number | null; fat: number | null };
  onMacro: (patch: MacroDraft) => void;
  onUseEstimate: () => void;
  /** The fields show the target already in effect rather than the estimate. */
  inEffect: boolean;
  bad: { target: boolean; kcal: boolean };
  pace: { gapKg: number; rateKg: number | null; targetText: string } | null;
  onBack: () => void;
}) {
  const id = useId();
  const focus = GOAL_FOCUS.find((g) => g.value === a.focus);
  const matchesEstimate = suggestion !== null && Math.round(numbers.kcal ?? 0) === suggestion.kcal && numbers.protein === suggestion.proteinG && numbers.carbs === suggestion.carbsG && numbers.fat === suggestion.fatG;
  const { kcal, protein, carbs, fat } = numbers;
  const macroKcal = protein !== null && carbs !== null && fat !== null ? protein * 4 + carbs * 4 + fat * 9 : null;
  const mismatch = macroKcal !== null && kcal !== null && kcal > 0 && Math.abs(macroKcal - kcal) > Math.max(50, kcal * 0.05);
  const why = 'A Day-1 estimate from the equation, not a measurement';
  const shift = focus && focus.energy !== 1 ? `${focus.label} · ${focus.energy > 1 ? '+' : '−'}${Math.round(Math.abs(focus.energy - 1) * 100)}%` : focus ? focus.label : 'At expenditure';

  return (
    <div>
      <Question label="Goal focus" hint={focus ? focus.blurb : 'Pick one to shape the suggestion. You can change it later.'}>
        <ChoicePills label="Goal focus" options={GOAL_FOCUS} isOn={(v) => v === a.focus} onPick={(v) => set({ focus: v })} />
      </Question>

      {/* Day-1 estimate: two calm figures; the arithmetic is one tap away, never a wall of tiny type. */}
      <Section>
        <p className="text-[13.5px] font-semibold text-ink">Day-1 estimate</p>
        {estimate ? (
          <>
            <div className="mt-3 grid gap-3 @md/guide:grid-cols-2">
              <div className="rounded-xl bg-surface px-4 py-3.5">
                <p className="text-[13px] text-ink-2">Estimated daily burn</p>
                <p className="mt-1 text-[22px] font-semibold leading-none tracking-[-0.02em] text-ink">
                  <Num value={kcalToDisplay(estimate.tdeeKcal, units.energy_unit)} unit={units.energy_unit} estimated why={why} />
                </p>
              </div>
              <div className="rounded-xl bg-surface px-4 py-3.5">
                <p className="text-[13px] text-ink-2">Suggested target · {shift}</p>
                <p className="mt-1 text-[22px] font-semibold leading-none tracking-[-0.02em] text-ink">
                  {suggestion ? <Num value={kcalToDisplay(suggestion.kcal, units.energy_unit)} unit={units.energy_unit} estimated why={why} /> : <Num value={null} unknownTip="Pick a goal focus" />}
                </p>
              </div>
            </div>
            <details className="group mt-3">
              <summary className="link-target inline-flex min-h-9 cursor-pointer list-none items-center gap-1.5 text-[13px] font-semibold text-accent-ink [&::-webkit-details-marker]:hidden">
                <ChevronDown size={15} className="transition-transform duration-200 group-open:rotate-180" aria-hidden />
                {estimate.method === 'per_kg' ? `Show the ${formatEnergy(32, units)}-per-kg working` : 'Show Mifflin-St Jeor formula'}
              </summary>
              <ul className="num mt-2 space-y-1 border-l-2 border-accent pl-4 text-[12.5px] leading-relaxed text-ink-2">
                {estimate.steps.map((line) => (
                  <li key={line}>{line}</li>
                ))}
                {suggestion ? (
                  <li>
                    Macros: protein {suggestion.proteinG} g ({focus?.proteinPerKg ?? 1.6} g/kg), fat {suggestion.fatG} g (28% of energy), carbs {suggestion.carbsG} g (the rest)
                  </li>
                ) : null}
              </ul>
            </details>
            <p className="mt-2 max-w-[66ch] text-[13px] leading-relaxed text-ink-2">A starting point, not a measurement. Tidemark replaces it with your own expenditure as weigh-ins and diary days build a trend.</p>
          </>
        ) : (
          <p className="mt-2 text-[13px] leading-relaxed text-ink-2">
            Add your body weight to see an estimate.{' '}
            <button type="button" className="link-target font-semibold text-accent-ink underline underline-offset-4" onClick={onBack}>
              Back to body stats
            </button>
          </p>
        )}
      </Section>

      <Section>
        <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
          <p className="flex items-center gap-2 text-[13.5px] font-semibold text-ink">
            Daily targets
            {inEffect ? <span className="chip chip-accent">In effect now</span> : null}
          </p>
          {suggestion && !matchesEstimate ? (
            <button type="button" className="btn btn-primary btn-sm tactile" onClick={onUseEstimate}>
              Apply estimate
            </button>
          ) : null}
        </div>
        <div className="mt-3 grid grid-cols-2 gap-3 @2xl/guide:grid-cols-4">
          <Question label="Energy" htmlFor={`${id}-e`}>
            <UnitInput id={`${id}-e`} unit={units.energy_unit} inputMode="numeric" placeholder={String(Math.round(kcalToDisplay(2000, units.energy_unit)))} invalid={invalid.kcal} value={fields.kcal} onChange={(e) => onMacro({ kcal: e.target.value })} />
          </Question>
          <Question label="Protein" htmlFor={`${id}-p`}>
            <UnitInput id={`${id}-p`} unit="g" inputMode="numeric" placeholder="—" value={fields.protein} onChange={(e) => onMacro({ protein: e.target.value })} />
          </Question>
          <Question label="Carbs" htmlFor={`${id}-c`}>
            <UnitInput id={`${id}-c`} unit="g" inputMode="numeric" placeholder="—" value={fields.carbs} onChange={(e) => onMacro({ carbs: e.target.value })} />
          </Question>
          <Question label="Fat" htmlFor={`${id}-f`}>
            <UnitInput id={`${id}-f`} unit="g" inputMode="numeric" placeholder="—" value={fields.fat} onChange={(e) => onMacro({ fat: e.target.value })} />
          </Question>
        </div>
        <p className={cx('mt-2 text-[12.5px] leading-snug', invalid.kcal ? 'font-medium text-err' : 'text-ink-3')}>
          {invalid.kcal
            ? `Tidemark never sets an energy target at or below ${formatEnergy(ENERGY_FLOOR_KCAL, units)}.`
            : mismatch && macroKcal !== null
              ? `These macros add up to ${formatEnergy(macroKcal, units)} against a target of ${formatEnergy(kcal ?? 0, units)}.`
              : 'A blank field means no target for it, not zero.'}
        </p>
      </Section>

      <Section className="grid gap-4 @xl/guide:grid-cols-[200px_minmax(0,1fr)] @xl/guide:items-start">
        <Question label="Target weight" htmlFor={`${id}-t`} error={invalid.target ? (imperial ? 'Enter 44–880 lb.' : 'Enter 20–400 kg.') : undefined} hint="Optional">
          <UnitInput id={`${id}-t`} unit={weightUnit} inputMode="decimal" placeholder="—" invalid={invalid.target} value={a.targetWeight} onChange={(e) => set({ targetWeight: e.target.value })} />
        </Question>
        <p className="text-[13px] leading-relaxed text-ink-2 @xl/guide:pt-8">
          {pace === null ? (
            'Saved as a body-weight goal. Leave blank to skip.'
          ) : Math.abs(pace.gapKg) < 0.05 ? (
            'You are already at this weight.'
          ) : pace.rateKg !== null ? (
            <>
              At this intake you {pace.rateKg < 0 ? 'lose' : 'gain'} <Num value={Math.abs(imperial ? pace.rateKg * LB_PER_KG : pace.rateKg)} decimals={2} unit={`${weightUnit}/wk`} estimated why="From the Day-1 estimate" />, about{' '}
              <span className="num font-semibold text-ink">{fmt(Math.max(1, Math.round(Math.abs(pace.gapKg / pace.rateKg))))}</span> weeks to {pace.targetText} {weightUnit}.
            </>
          ) : (
            'At this intake the estimate does not move toward that weight; the goal is saved without a pace.'
          )}
        </p>
      </Section>
    </div>
  );
}

// ─────────────────────────────────────────────────────────────── 3 · training & food context

function ContextStep({ a, set }: { a: Answers; set: (patch: Draft) => void }) {
  const id = useId();
  return (
    <div>
      <Question label="Where you train">
        <ChoicePills label="Training environment" options={TRAINING_EQUIPMENT} isOn={(v) => v === a.equipment} onPick={(v) => set({ equipment: v })} />
      </Question>

      <Section>
        <Question label="Training sessions per week" hint="Saved as your weekly training goal.">
          <Segmented label="Training sessions per week" tone="accent" value={a.days !== null ? String(a.days) : null} onChange={(v) => set({ days: Number(v) })} options={['1', '2', '3', '4', '5', '6', '7'].map((n) => ({ value: n, label: <span className="num min-w-[1.25rem] text-center">{n}</span> }))} />
        </Question>
      </Section>

      <Section>
        <Question label="How you eat" hint="Pick any that apply.">
          <ChoicePills label="Dietary preferences" multi options={DIETARY_PREFERENCES} isOn={(v) => a.diets.includes(v)} onPick={(v) => set({ diets: toggleDiet(a.diets, v) })} />
        </Question>
      </Section>

      <Section className="grid gap-4 @xl/guide:grid-cols-2">
        <Question label="Allergies, dislikes, foods to avoid" htmlFor={`${id}-diet`}>
          <textarea id={`${id}-diet`} className="input !min-h-[88px] sm:text-[14px]" maxLength={NOTE_MAX} placeholder="Optional" value={a.dietNotes} onChange={(e) => set({ dietNotes: e.target.value })} />
        </Question>
        <Question label="Injuries or anything to work around" htmlFor={`${id}-inj`}>
          <textarea id={`${id}-inj`} className="input !min-h-[88px] sm:text-[14px]" maxLength={NOTE_MAX} placeholder="Optional" value={a.injuries} onChange={(e) => set({ injuries: e.target.value })} />
        </Question>
      </Section>
      <p className="mt-3 max-w-[70ch] text-[12.5px] leading-snug text-ink-3">The Coach reads these with your stats and goals, so they also reach any AI model or assistant app you connect.</p>
    </div>
  );
}

// ─────────────────────────────────────────────────────────────── 4 · AI, apps & phone

function LaunchStep({ autoLog, autoBusy, onAutoLog }: { autoLog: boolean; autoBusy: boolean; onAutoLog: (next: boolean) => void }) {
  const toast = useToast();
  const id = useId();
  const models = useApi('models', (signal) => api.models.list(signal));
  const installer = useInstallPrompt();
  const chat = (models.data ?? []).filter((m) => m.purpose === 'chat');
  const active = chat.find((m) => m.is_default) ?? chat[0] ?? null;

  const install = async () => {
    const outcome = await installer.install();
    if (outcome === 'accepted') toast.push({ title: 'Tidemark installed', detail: 'Open it from your Home Screen', tone: 'ok' });
  };

  return (
    <div>
      <ul className="grid @2xl/guide:grid-cols-3">
        <Launch icon={<Plug size={18} aria-hidden />} title="Link ChatGPT or Claude" where="Settings / Apps" href="/settings#apps">
          Add Tidemark as an MCP app and sign in with your own account. Voice, photos and analysis then run on your own plan.
        </Launch>
        <Launch icon={<IconCoach size={19} tone="ink" />} title="AI Coach & Vision models" where="Settings / Models" href="/settings#models" chip={active ? (active.scope === 'instance' ? 'Shared by admin' : 'Ready') : undefined}>
          {active ? `${active.display_name} drives the built-in Coach.` : 'Typed logging already works. A model adds conversation, meal photos and voice inside Tidemark.'}
        </Launch>
        <Launch
          icon={<Smartphone size={18} aria-hidden />}
          title="Add to your Home Screen"
          where="Settings / Account"
          href="/settings#install"
          chip={installer.installed ? 'Installed' : undefined}
          action={
            installer.canInstall ? (
              <button type="button" className="btn btn-sm tactile" onClick={() => void install()}>
                <Download size={13} aria-hidden /> Install app
              </button>
            ) : undefined
          }
        >
          {installer.platform === 'ios' ? 'In Safari: Share, then Add to Home Screen.' : 'Install Tidemark like an app: full screen, one tap from your phone.'}
        </Launch>
      </ul>

      {/* Fast Coach Auto-Log: the same `agent.auto_execute_tier1` preference as Settings → Coach. */}
      <Section className="flex items-start justify-between gap-4">
        <div className="min-w-0">
          <p id={`${id}-auto`} className="flex flex-wrap items-center gap-2 text-[13.5px] font-semibold text-ink">
            Fast Coach Auto-Log
            <span className={cx('chip', autoLog ? 'chip-accent' : '')}>{autoLog ? 'On' : 'Off'}</span>
          </p>
          <p id={`${id}-auto-note`} className="mt-1 max-w-[62ch] text-[13px] leading-relaxed text-ink-2">
            Auto-log routine meals, sets &amp; weigh-ins with Undo; goals &amp; deletions always ask.
          </p>
        </div>
        <span className="flex shrink-0 items-center gap-2">
          {autoBusy ? <Loader2 size={15} className="animate-spin text-ink-3" aria-hidden /> : null}
          <Switch on={autoLog} onChange={onAutoLog} disabled={autoBusy} labelledBy={`${id}-auto`} describedBy={`${id}-auto-note`} />
        </span>
      </Section>
    </div>
  );
}

/** One launchpad entry: open type on the canvas, split from its neighbours by a hairline only. */
function Launch({ icon, title, where, href, chip, action, children }: { icon: ReactNode; title: string; where: string; href: string; chip?: string; action?: ReactNode; children: ReactNode }) {
  return (
    <li className="flex min-w-0 flex-col border-t border-line py-4 first:border-t-0 first:pt-0 @2xl/guide:border-l @2xl/guide:border-t-0 @2xl/guide:px-5 @2xl/guide:py-0 @2xl/guide:first:border-l-0 @2xl/guide:first:pl-0 @2xl/guide:last:pr-0">
      <p className="flex items-center gap-2.5 text-ink">
        <span className="grid h-9 w-9 shrink-0 place-items-center rounded-lg bg-accent-soft text-accent-ink">{icon}</span>
        <span className="min-w-0 text-[14px] font-semibold tracking-[-0.01em]">{title}</span>
        {chip ? <span className="chip chip-accent ml-auto shrink-0">{chip}</span> : null}
      </p>
      <p className="mt-2.5 flex-1 text-[13px] leading-relaxed text-ink-2">{children}</p>
      <p className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-2">
        {action}
        <Link href={href} className="group inline-flex min-h-9 items-center gap-1 text-[13px] font-semibold text-accent-ink transition-colors hover:text-ink">
          {where} <ArrowRight size={14} className="transition-transform group-hover:translate-x-0.5" aria-hidden />
        </Link>
      </p>
    </li>
  );
}
