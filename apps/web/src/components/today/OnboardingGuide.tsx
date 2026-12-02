'use client';

import { ENERGY_FLOOR_KCAL } from '@cadence/contracts';
import { ArrowRight, Check, Download, Loader2, Plug, Smartphone } from 'lucide-react';
import Link from 'next/link';
import { useEffect, useState, type ReactNode } from 'react';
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
import { Pills } from '../settings/CoachProfile';
import { useInstallPrompt } from '../settings/install';
import { useCoach } from '../coach/CoachProvider';
import { TideMascot } from '../mascot/TideMascot';
import { IconCoach } from '../ui/CadenceIcons';
import { Num } from '../ui/Num';
import { cx, Field, InlineError, Segmented } from '../ui/kit';
import { useToast } from '../ui/Toast';

const DAY_BOUNDARIES = [0, 60, 120, 180, 240, 300] as const;
type Profile = SettingsView['profile'];
type Step = 0 | 1 | 2 | 3;
const LAST_STEP: Step = 3;

const STEPS: { title: string; note: string }[] = [
  { title: 'Body stats & units', note: 'The inputs behind your starting energy estimate.' },
  { title: 'Goal & daily targets', note: 'A Day-1 estimate you can see the working of, and edit.' },
  { title: 'Training & food context', note: 'What the Coach should know before it suggests anything.' },
  { title: 'AI, apps & phone', note: 'Optional: three ways to get more out of Tidemark.' },
];

/**
 * First-run guide on Today: four short steps — body stats, goal and daily targets, training and food context,
 * then AI, apps and phone. "Save & continue" writes a step; "Skip step" and "Skip for now" write nothing more.
 * It renders nothing once `profile.onboarding_completed_at` is set. Pass the page's own `settings` reader to
 * avoid a second request.
 */
export function OnboardingGuide({ className, settings: shared }: { className?: string; settings?: ApiState<SettingsView> }) {
  const own = useApi(shared ? null : 'settings', (signal) => api.settings.get(signal));
  const settings = shared ?? own;
  // null until storage has been read, so the guide never flashes for someone who already finished it.
  const [done, setDone] = useState<boolean | null>(null);
  useEffect(() => setDone(readOnboardingDone()), []);

  const data = settings.data;
  if (!data || done !== false || data.profile.onboarding_completed_at) return null;
  return <Guide settings={data} onSettings={settings.setData} onDone={() => setDone(true)} className={className} />;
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

function Guide({ settings, onSettings, onDone, className }: { settings: SettingsView; onSettings: (next: SettingsView) => void; onDone: () => void; className?: string }) {
  const toast = useToast();
  const coach = useCoach();
  const goals = useApi('goals', (signal) => api.goals.overview(signal));
  const progress = useApi('progress:30', (signal) => api.progress.overview(30, signal));
  const [step, setStep] = useState<Step>(0);
  const [draft, setDraft] = useState<Draft>({});
  const [macros, setMacros] = useState<MacroDraft>({});
  const [busy, setBusy] = useState<'save' | 'finish' | 'skip' | null>(null);
  const [error, setError] = useState<unknown>(null);
  /** The weight this guide already logged, so going back and saving again never logs it twice. */
  const [loggedKg, setLoggedKg] = useState<number | null>(null);
  // Steps 2 and 3 compare against the goals in effect, so they wait for that answer before saving.
  const waitingOnGoals = goals.initial;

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

  const saveBody = async (): Promise<boolean> => {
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
    }
    return true;
  };

  const saveTargets = async (): Promise<boolean> => {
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
    if (Object.keys(values).length > 0 && !same) {
      const res = await api.goals.activate({ kind: 'nutrition_targets', ...values, rationale: 'Set during first-time setup' });
      notes.push(...res.safety_notes);
      wrote = true;
    }
    const target = plausibleKg(targetKg) && targetKg !== null ? Math.round(targetKg * 10) / 10 : null;
    if (draft.targetWeight !== undefined && target !== null && target !== bodyGoal?.target_weight_kg) {
      const res = await api.goals.activate({ kind: 'body_weight', target_weight_kg: target, ...(rateKg !== null ? { target_rate_kg_per_week: rateKg } : {}), rationale: 'Set during first-time setup' });
      notes.push(...res.safety_notes);
      wrote = true;
    }
    if (wrote) {
      notifyDataChanged();
      goals.reload();
      toast.push({
        title: values.energy_kcal != null ? `Daily target set · ${formatEnergy(values.energy_kcal, units)}` : 'Goal saved',
        detail: notes.length > 0 ? notes.join(' · ') : 'Adjust it any time on Goals',
        tone: notes.length > 0 ? 'attn' : 'ok',
      });
    }
    return true;
  };

  const saveContext = async (): Promise<boolean> => {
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
    if (newFrequency && a.days !== null) await api.goals.activate({ kind: 'training_frequency', sessions_per_week: a.days, rationale: 'Set during first-time setup' });
    if (changed || newFrequency) {
      notifyDataChanged();
      goals.reload();
      toast.push({ title: 'Coach context saved', detail: newFrequency && a.days !== null ? `Training goal · ${a.days} session${a.days === 1 ? '' : 's'}/wk` : undefined, tone: 'ok', ttlMs: 2600 });
    }
    return true;
  };

  const advance = async () => {
    setBusy('save');
    setError(null);
    try {
      const ok = step === 0 ? await saveBody() : step === 1 ? await saveTargets() : await saveContext();
      if (ok) setStep((s) => Math.min(LAST_STEP, s + 1) as Step);
    } catch (cause) {
      setError(cause);
    } finally {
      setBusy(null);
    }
  };

  const go = (to: number) => {
    setError(null);
    setStep(Math.max(0, Math.min(LAST_STEP, to)) as Step);
  };

  const close = async (how: 'finish' | 'skip') => {
    setBusy(how);
    try {
      onSettings(await api.settings.patchProfile({ onboarding_completed_at: new Date().toISOString() }));
    } catch {
      // Older servers do not store the timestamp. The device remembers instead; nothing else is lost.
    }
    writeOnboardingDone();
    if (how === 'finish') toast.push({ title: 'Setup finished', detail: 'Change any of it in Settings → Profile', tone: 'ok' });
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
      `Set up Tidemark for me. Ask me what you need (body stats, goal, training days and food preferences), one question at a time, then propose my daily energy and macro targets for me to approve. Start with: ${STEPS[step]?.title ?? 'body stats'}.`,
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

  return (
    <section aria-label="First-time setup" className={cx('@container/guide card animate-enter p-4 sm:p-6', className)}>
      <div className="grid grid-cols-[auto_minmax(0,1fr)] items-center gap-x-3 gap-y-3 sm:gap-x-5 @2xl/guide:grid-cols-[auto_minmax(0,1fr)_auto]">
        <TideMascot stage="rookie" mood="encouraging" size={76} interactive ariaLabel="Tide the otter, cheering you on" className="shrink-0" />
        <div className="min-w-0">
          <p className="eyebrow">
            Setup · <span className="num">{step + 1}</span> of <span className="num">{STEPS.length}</span>
          </p>
          <h2 className="mt-1 text-[19px] font-semibold tracking-[-0.02em] text-ink">{STEPS[step]?.title}</h2>
          <p className="mt-0.5 text-[12.5px] text-ink-3">{STEPS[step]?.note}</p>
          <p className="mt-1.5 hidden text-[12.5px] font-medium text-ink-2 sm:block">Tide&apos;s got you. Fill it in yourself, or let the Coach ask the questions.</p>
        </div>
        <div className="col-span-2 flex flex-wrap items-center gap-2 @2xl/guide:col-span-1 @2xl/guide:justify-end">
          <button type="button" className="btn btn-primary tactile min-w-0 flex-1 @2xl/guide:flex-none" disabled={busy !== null} onClick={askCoach}>
            <IconCoach size={16} tone="ink" className="shrink-0" /> <span className="truncate">Let Coach set this up for me</span>
          </button>
          <button type="button" className="btn btn-quiet btn-sm" disabled={busy !== null} onClick={() => void close('skip')}>
            {busy === 'skip' ? <Loader2 size={13} className="animate-spin" aria-hidden /> : null} Skip for now
          </button>
        </div>
      </div>

      <ol className="mt-3 flex gap-1.5" aria-label="Setup steps">
        {STEPS.map((s, i) => (
          <li key={s.title} className="min-w-0 flex-1">
            <button type="button" onClick={() => go(i)} aria-current={i === step ? 'step' : undefined} aria-label={`Step ${i + 1}: ${s.title}`} className="group block w-full py-1.5">
              <span className={cx('block h-[3px] rounded-full transition-colors duration-200', i === step ? 'bg-accent' : i < step ? 'bg-ink-2' : 'bg-line-strong group-hover:bg-ink-3')} />
            </button>
          </li>
        ))}
      </ol>

      <div className="mt-3">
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
            disabled={busy !== null}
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
        {step === 3 ? <LaunchStep /> : null}
      </div>

      {error ? (
        <div className="mt-4">
          <InlineError error={error} />
        </div>
      ) : null}

      <div className="mt-5 flex flex-wrap items-center justify-between gap-3">
        <button type="button" className={cx('btn btn-quiet', step === 0 && 'invisible')} disabled={busy !== null} onClick={() => go(step - 1)}>
          Back
        </button>
        {step < LAST_STEP ? (
          <span className="flex items-center gap-2">
            <button type="button" className="btn btn-quiet" disabled={busy !== null} onClick={() => go(step + 1)}>
              Skip step
            </button>
            <button type="button" className="btn btn-ink tactile" disabled={busy !== null || (step > 0 && waitingOnGoals)} onClick={() => void advance()}>
              {busy === 'save' ? <Loader2 size={15} className="animate-spin" aria-hidden /> : null} Save &amp; continue <ArrowRight size={15} aria-hidden />
            </button>
          </span>
        ) : (
          <button type="button" className="btn btn-primary tactile" disabled={busy !== null} onClick={() => void close('finish')}>
            {busy === 'finish' ? <Loader2 size={15} className="animate-spin" aria-hidden /> : <Check size={15} aria-hidden />} Finish setup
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

function Row({ label, hint, children }: { label: string; hint?: ReactNode; children: ReactNode }) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 py-3">
      <dt className="min-w-0 max-w-[46ch]">
        <span className="block text-[13.5px] font-medium text-ink">{label}</span>
        {hint ? <span className="block text-[11.5px] leading-snug text-ink-3">{hint}</span> : null}
      </dt>
      <dd className="shrink-0">{children}</dd>
    </div>
  );
}

const bad = (message: string) => <span className="text-err">{message}</span>;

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
  const level = ACTIVITY_LEVELS.find((l) => l.value === a.activity);

  return (
    <div className={cx(disabled && ' transition-opacity')}>
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 border-y border-line py-3">
        <p className="min-w-0">
          <span className="block text-[13.5px] font-medium text-ink">Units</span>
          <span className="block text-[11.5px] text-ink-3">{imperial ? 'lb · ft/in · mi' : 'kg · cm · km'}</span>
        </p>
        <Segmented
          label="Unit system"
          tone="accent"
          size="sm"
          value={profile.unit_system}
          onChange={onUnits}
          options={[
            { value: 'metric', label: 'Metric' },
            { value: 'imperial', label: 'Imperial' },
          ]}
        />
      </div>

      <div className="grid grid-cols-2 gap-x-3 gap-y-3 py-4 @xl/guide:grid-cols-3">
        <Field label={`Body weight (${weightUnit})`} hint={invalid.weight ? bad(imperial ? '44–880 lb.' : '20–400 kg.') : hasWeighIn ? 'Your latest weigh-in. Change it to log a new one.' : "Logged as today's weigh-in."}>
          <input className="input input-num" inputMode="decimal" placeholder="—" aria-invalid={invalid.weight} value={a.weight} onChange={(e) => set({ weight: e.target.value })} />
        </Field>
        {imperial ? (
          <div>
            <span className="label">Height (ft / in)</span>
            <span className="flex gap-1.5">
              <input className="input input-num" inputMode="numeric" placeholder="ft" aria-label="Height, feet" aria-invalid={invalid.height} value={a.heightFt} onChange={(e) => set({ heightFt: e.target.value })} />
              <input className="input input-num" inputMode="decimal" placeholder="in" aria-label="Height, inches" aria-invalid={invalid.height} value={a.heightIn} onChange={(e) => set({ heightIn: e.target.value })} />
            </span>
            {invalid.height ? <span className="mt-1 block text-[11.5px] text-err">1 ft 8 in – 8 ft 11 in.</span> : null}
          </div>
        ) : (
          <Field label="Height (cm)" hint={invalid.height ? bad('50–272 cm.') : undefined}>
            <input className="input input-num" inputMode="decimal" placeholder="—" aria-invalid={invalid.height} value={a.heightCm} onChange={(e) => set({ heightCm: e.target.value })} />
          </Field>
        )}
        <Field label="Birth year" hint={invalid.birth ? bad(`1900–${year}.`) : undefined} className="col-span-2 @xl/guide:col-span-1">
          <input className="input input-num" inputMode="numeric" placeholder="—" aria-invalid={invalid.birth} value={a.birthYear} onChange={(e) => set({ birthYear: e.target.value })} />
        </Field>
      </div>

      <dl className="divide-y divide-line border-y border-line">
        <Row label="Sex for the energy equation" hint="Only picks the constant in the BMR estimate (Mifflin-St Jeor). Skip it and the midpoint is used.">
          <Segmented
            label="Sex used in the energy equation"
            size="sm"
            value={a.sex ?? 'skip'}
            onChange={(v) => set({ sex: v === 'skip' ? null : v })}
            options={[
              { value: 'female', label: 'Female' },
              { value: 'male', label: 'Male' },
              { value: 'skip', label: 'Skip', tip: 'Prefer not to say' },
            ]}
          />
        </Row>
        <Row label="Activity level" hint={level ? level.tip : 'Your usual week, training included.'}>
          <select className="input input-sm !w-[148px]" aria-label="Activity level" value={a.activity ?? ''} onChange={(e) => set({ activity: (e.target.value || null) as ActivityLevel | null })}>
            <option value="">Not set</option>
            {ACTIVITY_LEVELS.map((l) => (
              <option key={l.value} value={l.value}>
                {l.label}
              </option>
            ))}
          </select>
        </Row>
        <Row label="Day ends at" hint="A late snack before this time counts toward the previous day.">
          <select
            className="input input-sm !w-[148px]"
            aria-label="Day boundary"
            value={String(profile.day_boundary_minutes)}
            onChange={(e) => onSaveNow({ profile: { day_boundary_minutes: Number(e.target.value) } }, 'Day boundary saved')}
          >
            {DAY_BOUNDARIES.map((m) => (
              <option key={m} value={String(m)}>
                {m === 0 ? 'Midnight' : `${m / 60}:00 am`}
              </option>
            ))}
          </select>
        </Row>
        {deviceZone && deviceZone !== profile.timezone ? (
          <Row label="Time zone" hint={`Days are filed in ${profile.timezone}. This device is on ${deviceZone}.`}>
            <button type="button" className="btn btn-sm" onClick={() => onSaveNow({ timezone: deviceZone }, 'Time zone saved')}>
              Use device zone
            </button>
          </Row>
        ) : null}
      </dl>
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
  const focus = GOAL_FOCUS.find((g) => g.value === a.focus);
  const matchesEstimate = suggestion !== null && Math.round(numbers.kcal ?? 0) === suggestion.kcal && numbers.protein === suggestion.proteinG && numbers.carbs === suggestion.carbsG && numbers.fat === suggestion.fatG;
  const { kcal, protein, carbs, fat } = numbers;
  const macroKcal = protein !== null && carbs !== null && fat !== null ? protein * 4 + carbs * 4 + fat * 9 : null;
  const mismatch = macroKcal !== null && kcal !== null && kcal > 0 && Math.abs(macroKcal - kcal) > Math.max(50, kcal * 0.05);
  const why = 'A Day-1 estimate from the equation, not a measurement';

  return (
    <div>
      <span className="label">Goal focus</span>
      <Pills label="Goal focus" options={GOAL_FOCUS} isOn={(v) => v === a.focus} onPick={(v) => set({ focus: v })} />
      <p className="mt-1.5 text-[11.5px] text-ink-3">{focus ? focus.blurb : 'Pick one to shape the suggestion. You can change it later.'}</p>

      {/* The working hangs off a rule on the open canvas: an estimate, shown with its arithmetic. */}
      <div className="mt-4 border-l-2 border-accent pl-4">
        <p className="eyebrow">Day-1 estimate · {estimate?.method === 'per_kg' ? `${formatEnergy(32, units)} per kg` : 'Mifflin-St Jeor'}</p>
        {estimate ? (
          <>
            <p className="mt-1.5 flex flex-wrap items-baseline gap-x-5 gap-y-1 text-ink">
              <span>
                <span className="text-[24px] font-semibold leading-none tracking-[-0.03em]">
                  <Num value={kcalToDisplay(estimate.tdeeKcal, units.energy_unit)} unit={units.energy_unit} estimated why={why} />
                </span>
                <span className="ml-1.5 text-[12px] text-ink-3">burned per day</span>
              </span>
              {suggestion ? (
                <span>
                  <span className="text-[24px] font-semibold leading-none tracking-[-0.03em]">
                    <Num value={kcalToDisplay(suggestion.kcal, units.energy_unit)} unit={units.energy_unit} estimated why={why} />
                  </span>
                  <span className="ml-1.5 text-[12px] text-ink-3">
                    to eat{focus && focus.energy !== 1 ? ` · ${focus.label.toLowerCase()} ${focus.energy > 1 ? '+' : '−'}${Math.round(Math.abs(focus.energy - 1) * 100)}%` : ''}
                  </span>
                </span>
              ) : null}
            </p>
            <ul className="num mt-2 space-y-0.5 text-[11.5px] leading-snug text-ink-3">
              {estimate.steps.map((line) => (
                <li key={line}>{line}</li>
              ))}
              {suggestion ? (
                <li>
                  Macros: protein {suggestion.proteinG} g ({focus?.proteinPerKg ?? 1.6} g/kg), fat {suggestion.fatG} g (28% of energy), carbs {suggestion.carbsG} g (the rest)
                </li>
              ) : null}
            </ul>
            <p className="mt-2 max-w-[62ch] text-[12px] leading-snug text-ink-2">A starting point, not a measurement. Tidemark replaces it with your own expenditure as weigh-ins and diary days build a trend.</p>
          </>
        ) : (
          <p className="mt-1.5 text-[13px] leading-snug text-ink-2">
            Add your body weight to see an estimate.{' '}
            <button type="button" className="font-semibold text-ink underline decoration-dotted underline-offset-4" onClick={onBack}>
              Back to body stats
            </button>
          </p>
        )}
      </div>

      <div className="mt-5 flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
        <span className="label !mb-0">Daily targets{inEffect ? ' · in effect now' : ''}</span>
        {suggestion && !matchesEstimate ? (
          <button type="button" className="btn btn-quiet btn-sm" onClick={onUseEstimate}>
            Use the estimate
          </button>
        ) : null}
      </div>
      <div className="mt-2 grid grid-cols-2 gap-x-3 gap-y-3 @xl/guide:grid-cols-4">
        <Field label={`Energy (${units.energy_unit})`}>
          <input className="input input-num" inputMode="numeric" placeholder={String(Math.round(kcalToDisplay(2000, units.energy_unit)))} aria-invalid={invalid.kcal} value={fields.kcal} onChange={(e) => onMacro({ kcal: e.target.value })} />
        </Field>
        <Field label="Protein (g)">
          <input className="input input-num" inputMode="numeric" placeholder="—" value={fields.protein} onChange={(e) => onMacro({ protein: e.target.value })} />
        </Field>
        <Field label="Carbs (g)">
          <input className="input input-num" inputMode="numeric" placeholder="—" value={fields.carbs} onChange={(e) => onMacro({ carbs: e.target.value })} />
        </Field>
        <Field label="Fat (g)">
          <input className="input input-num" inputMode="numeric" placeholder="—" value={fields.fat} onChange={(e) => onMacro({ fat: e.target.value })} />
        </Field>
      </div>
      <p className={cx('mt-2 text-[11.5px]', invalid.kcal ? 'text-err' : 'text-ink-3')}>
        {invalid.kcal
          ? `Tidemark never sets an energy target at or below ${formatEnergy(ENERGY_FLOOR_KCAL, units)}.`
          : mismatch && macroKcal !== null
            ? `These macros add up to ${formatEnergy(macroKcal, units)} against a target of ${formatEnergy(kcal ?? 0, units)}.`
            : 'A blank field means no target for it, not zero.'}
      </p>

      <div className="mt-4 flex flex-wrap items-end gap-x-4 gap-y-2 border-t border-line pt-4">
        <Field label={`Target weight (${weightUnit}) · optional`} className="w-[168px]">
          <input className="input input-num" inputMode="decimal" placeholder="—" aria-invalid={invalid.target} value={a.targetWeight} onChange={(e) => set({ targetWeight: e.target.value })} />
        </Field>
        <p className={cx('min-w-0 flex-1 basis-[220px] pb-2 text-[12px] leading-snug', invalid.target ? 'text-err' : 'text-ink-3')}>
          {invalid.target ? (
            imperial ? '44–880 lb.' : '20–400 kg.'
          ) : pace === null ? (
            'Saved as a body-weight goal. Leave blank to skip.'
          ) : Math.abs(pace.gapKg) < 0.05 ? (
            'You are already at this weight.'
          ) : pace.rateKg !== null ? (
            <>
              At this intake you {pace.rateKg < 0 ? 'lose' : 'gain'} <Num value={Math.abs(imperial ? pace.rateKg * LB_PER_KG : pace.rateKg)} decimals={2} unit={`${weightUnit}/wk`} estimated why="From the Day-1 estimate" />, about <span className="num font-medium text-ink-2">{fmt(Math.max(1, Math.round(Math.abs(pace.gapKg / pace.rateKg))))}</span> weeks to {pace.targetText} {weightUnit}.
            </>
          ) : (
            'At this intake the estimate does not move toward that weight; the goal is saved without a pace.'
          )}
        </p>
      </div>
    </div>
  );
}

// ─────────────────────────────────────────────────────────────── 3 · training & food context

function ContextStep({ a, set }: { a: Answers; set: (patch: Draft) => void }) {
  return (
    <div>
      <span className="label">Where you train</span>
      <Pills label="Training environment" options={TRAINING_EQUIPMENT} isOn={(v) => v === a.equipment} onPick={(v) => set({ equipment: v })} />

      <div className="mt-4 flex flex-wrap items-center justify-between gap-x-4 gap-y-2 border-t border-line pt-4">
        <p className="min-w-0">
          <span className="block text-[13.5px] font-medium text-ink">Training sessions per week</span>
          <span className="block text-[11.5px] text-ink-3">Saved as your weekly training goal.</span>
        </p>
        <Segmented label="Training sessions per week" size="sm" value={a.days !== null ? String(a.days) : null} onChange={(v) => set({ days: Number(v) })} options={['1', '2', '3', '4', '5', '6', '7'].map((n) => ({ value: n, label: n }))} />
      </div>

      <div className="mt-4 border-t border-line pt-4">
        <span className="label">How you eat</span>
        <Pills label="Dietary preferences" multi options={DIETARY_PREFERENCES} isOn={(v) => a.diets.includes(v)} onPick={(v) => set({ diets: toggleDiet(a.diets, v) })} />
      </div>

      <div className="mt-4 grid gap-3 @xl/guide:grid-cols-2">
        <Field label="Allergies, dislikes, foods to avoid">
          <textarea className="input !min-h-[72px] text-[13.5px]" maxLength={NOTE_MAX} placeholder="Optional" value={a.dietNotes} onChange={(e) => set({ dietNotes: e.target.value })} />
        </Field>
        <Field label="Injuries or anything to work around">
          <textarea className="input !min-h-[72px] text-[13.5px]" maxLength={NOTE_MAX} placeholder="Optional" value={a.injuries} onChange={(e) => set({ injuries: e.target.value })} />
        </Field>
      </div>
      <p className="mt-2 max-w-[68ch] text-[11.5px] leading-snug text-ink-3">The Coach reads these with your stats and goals, so they also reach any AI model or assistant app you connect.</p>
    </div>
  );
}

// ─────────────────────────────────────────────────────────────── 4 · AI, apps & phone

function LaunchStep() {
  const toast = useToast();
  const models = useApi('models', (signal) => api.models.list(signal));
  const installer = useInstallPrompt();
  const chat = (models.data ?? []).filter((m) => m.purpose === 'chat');
  const active = chat.find((m) => m.is_default) ?? chat[0] ?? null;

  const install = async () => {
    const outcome = await installer.install();
    if (outcome === 'accepted') toast.push({ title: 'Tidemark installed', detail: 'Open it from your Home Screen', tone: 'ok' });
  };

  return (
    <ul className="grid border-y border-line @2xl/guide:grid-cols-3">
      <Launch icon={<Plug size={18} aria-hidden />} title="Link ChatGPT or Claude" where="Settings → Apps" href="/settings#apps">
        Add Tidemark as an MCP app and sign in with your own account. Voice, photos and analysis then run on your ChatGPT Plus or Pro plan.
      </Launch>
      <Launch icon={<IconCoach size={19} />} title="AI Coach & Vision models" where="Settings → Models" href="/settings#models" chip={active ? (active.scope === 'instance' ? 'Shared by admin' : 'Ready') : undefined}>
        {active ? `${active.display_name} drives the built-in Coach.` : 'Typed logging already works. A model adds conversation, meal photos and voice inside Tidemark.'}
      </Launch>
      <Launch
        icon={<Smartphone size={18} aria-hidden />}
        title="Add to your Home Screen"
        where="Settings → Account"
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
  );
}

/** One launchpad entry: open type on the canvas, split from its neighbours by a hairline only. */
function Launch({ icon, title, where, href, chip, action, children }: { icon: ReactNode; title: string; where: string; href: string; chip?: string; action?: ReactNode; children: ReactNode }) {
  return (
    <li className="flex min-w-0 flex-col border-t border-line py-4 first:border-t-0 @2xl/guide:border-l @2xl/guide:border-t-0 @2xl/guide:px-5 @2xl/guide:first:border-l-0 @2xl/guide:first:pl-0 @2xl/guide:last:pr-0">
      <p className="flex items-center gap-2 text-ink">
        <span className="grid h-8 w-8 shrink-0 place-items-center rounded-lg bg-surface text-ink-2">{icon}</span>
        <span className="min-w-0 text-[14px] font-semibold tracking-[-0.01em]">{title}</span>
        {chip ? <span className="chip chip-ok ml-auto shrink-0">{chip}</span> : null}
      </p>
      <p className="mt-2 flex-1 text-[12.5px] leading-snug text-ink-3">{children}</p>
      <p className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-2">
        {action}
        <Link href={href} className="group inline-flex min-h-9 items-center gap-1 text-[12.5px] font-semibold text-ink-2 transition-colors hover:text-ink">
          {where} <ArrowRight size={13} className="transition-transform group-hover:translate-x-0.5" aria-hidden />
        </Link>
      </p>
    </li>
  );
}
