/**
 * Photo → structured reading. One path for every surface (Scan & Photo, the Coach composer, the Quick-Log bar):
 * prepare the image on the device (resize, strip metadata), send it once, and classify what came back —
 * including the two dead ends a tap can fix (`CONSENT_REQUIRED`, `NO_VISION_MODEL`).
 */
import { api, consentGate, isNoVisionModel, type ConsentGate, type ConsentType, type CustomFoodInput, type SetInput, type VisionAnalysisDto, type VisionConfidence, type VisionKind, type VisionLabel, type VisionWorkout } from './api';
import { uuid } from './format';
import { ImagePrepError, isImageFile, prepareVisionImage } from './image';

export type VisionFailure =
  | { kind: 'consent'; gate: ConsentGate }
  | { kind: 'no_model' }
  | { kind: 'image'; message: string }
  | { kind: 'error'; error: unknown };

/** Prepares the photo in the browser, then asks the server's vision model to read it. */
export async function analyzePhoto(file: File, kind: VisionKind | 'auto' = 'auto', note?: string, signal?: AbortSignal): Promise<VisionAnalysisDto> {
  const prepared = await prepareVisionImage(file);
  return api.vision.analyze(prepared, kind, note, signal);
}

export function classifyVisionError(error: unknown): VisionFailure {
  const gate = consentGate(error, 'remote_vision');
  if (gate) return { kind: 'consent', gate };
  if (isNoVisionModel(error)) return { kind: 'no_model' };
  if (error instanceof ImagePrepError) return { kind: 'image', message: error.message };
  return { kind: 'error', error };
}

/** Records the user's "allow", scoped to the connection the server named when it named one. */
export async function grantConsent(gate: ConsentGate): Promise<void> {
  await api.consents.update({
    consent_type: gate.consent_type,
    decision: 'granted',
    ...(gate.connection_id ? { subject_type: 'model_connection' as const, subject_id: gate.connection_id } : {}),
  });
}

/** What each remote-AI permission lets leave the device, in one sentence. */
export const CONSENT_COPY: Record<ConsentType, { title: string; body: string; allow: string }> = {
  external_ai_transmission: {
    title: 'Remote AI model',
    body: 'Prompts and the diary context they need are sent to your connected third-party model.',
    allow: 'Allow remote AI',
  },
  remote_stt: {
    title: 'Remote speech-to-text',
    body: 'Voice recordings are sent to your connected speech model to be transcribed. Audio is not stored.',
    allow: 'Allow voice transcription',
  },
  remote_vision: {
    title: 'Remote photo analysis',
    body: 'Photos are resized, stripped of location and device metadata, and sent to your connected vision model. Images are not stored.',
    allow: 'Allow photo analysis',
  },
  tts: {
    title: 'Remote text-to-speech',
    body: 'Coach replies are sent to your connected speech model to be read aloud.',
    allow: 'Allow spoken replies',
  },
};

export const CONFIDENCE_LABEL: Record<VisionConfidence, string> = { high: 'High confidence', medium: 'Medium confidence', low: 'Low confidence' };
export const CONFIDENCE_CHIP: Record<VisionConfidence, string> = { high: 'chip-ok', medium: '', low: 'chip-attn' };
export const KIND_LABEL: Record<VisionKind, string> = { meal: 'Meal', label: 'Nutrition label', scale: 'Scale reading', workout: 'Workout' };

/** The first image in a paste or drop, if there is one. */
export function imageFrom(transfer: DataTransfer | null): File | null {
  if (!transfer) return null;
  for (const file of Array.from(transfer.files)) if (isImageFile(file)) return file;
  for (const item of Array.from(transfer.items ?? [])) {
    if (item.kind !== 'file') continue;
    const file = item.getAsFile();
    if (file && isImageFile(file)) return file;
  }
  return null;
}

const known = (v: number | null | undefined): number | null => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : null);

/**
 * A label reading → a custom food. Label values are per serving, so per-100 g needs the serving weight;
 * without it nothing is guessed and the caller must ask. Unlisted nutrients stay null (unknown, not 0).
 */
export function labelToFood(label: VisionLabel, overrides: { name?: string; servingGrams?: number | null } = {}): CustomFoodInput | null {
  const name = (overrides.name ?? label.name ?? '').trim();
  const serving = known(overrides.servingGrams ?? label.serving_grams);
  if (!name || serving === null || serving <= 0) return null;
  const per100 = (v: number | null | undefined) => {
    const n = known(v);
    return n === null ? null : (n * 100) / serving;
  };
  return {
    name,
    ...(label.brand?.trim() ? { brand: label.brand.trim() } : {}),
    preparation_state: 'as_packaged',
    per_100g: {
      energy_kcal: per100(label.kcal),
      protein_g: per100(label.protein_g),
      carbohydrate_g: per100(label.carbs_g),
      fat_g: per100(label.fat_g),
      saturated_fat_g: per100(label.saturated_fat_g),
      fiber_g: per100(label.fiber_g),
      sugars_g: per100(label.sugars_g),
      sodium_mg: per100(label.sodium_mg),
    },
    serving: { label: label.serving_size?.trim() || 'serving', gram_weight: serving },
  };
}

/** A recognised workout → loggable sets. Exercise names are resolved by the server; RPE maps to reps in reserve. */
export function workoutToSets(workout: VisionWorkout): SetInput[] {
  const sets: SetInput[] = [];
  for (const exercise of workout.exercises ?? []) {
    const name = (exercise.name ?? '').trim();
    if (!name) continue;
    for (const set of exercise.sets ?? []) {
      const reps = known(set.reps);
      const weight = known(set.weight);
      const rpe = known(set.rpe);
      if (reps === null && weight === null) continue;
      const unit = (set.unit ?? '').toLowerCase().startsWith('lb') ? 'lb' : 'kg';
      sets.push({
        client_set_id: uuid(),
        exercise: name,
        ...(reps !== null && reps > 0 ? { reps: Math.round(reps) } : {}),
        ...(weight !== null && weight > 0 ? { load: { value: weight, unit } } : {}),
        ...(rpe !== null && rpe >= 5 && rpe <= 10 ? { rir: Math.max(0, Math.round(10 - rpe)) } : {}),
      });
    }
  }
  return sets;
}

export function workoutSetCount(workout: VisionWorkout): number {
  return (workout.exercises ?? []).reduce((n, e) => n + (e.sets?.length ?? 0), 0);
}
