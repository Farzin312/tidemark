'use client';

import { ArrowRight, Check, ImagePlus, Loader2, RotateCcw, X } from 'lucide-react';
import Link from 'next/link';
import { useCallback, useEffect, useRef, useState, type ClipboardEvent, type DragEvent, type ReactNode } from 'react';
import type { MealSlot } from '@cadence/contracts';
import { api, isQueued, notifyDataChanged, runUndo, type VisionAnalysisDto, type VisionKind, type VisionLabel, type VisionScale, type VisionWorkout } from '../../lib/client/api';
import { isLocalDate } from '../../lib/client/calendar';
import { fmtDate, fmtTrim, localDate, slotForHour, toNumber } from '../../lib/client/format';
import { isImageFile } from '../../lib/client/image';
import { rowsFromVision } from '../../lib/client/staging';
import { analyzePhoto, classifyVisionError, CONFIDENCE_CHIP, CONFIDENCE_LABEL, CONSENT_COPY, grantConsent, imageFrom, KIND_LABEL, labelToFood, workoutSetCount, workoutToSets, type VisionFailure } from '../../lib/client/vision';
import { StagingList } from '../nutrition/StagingList';
import { Num } from '../ui/Num';
import { useToast } from '../ui/Toast';
import { cx, InlineError } from '../ui/kit';

// ─────────────────────────────────────────────────────────────── attachment

export interface PhotoAttachment {
  file: File;
  /** Object URL for the thumbnail; revoked when the attachment is replaced, cleared or unmounted. */
  url: string;
}

export interface PhotoAttachmentController {
  photo: PhotoAttachment | null;
  /** Why the last file was refused (not an image), or null. */
  refusal: string | null;
  attach: (file: File | null | undefined) => boolean;
  clear: () => void;
  /** Spread on a container to accept a pasted or dropped image. */
  dropProps: {
    onPaste: (event: ClipboardEvent) => void;
    onDragOver: (event: DragEvent) => void;
    onDragLeave: (event: DragEvent) => void;
    onDrop: (event: DragEvent) => void;
  };
  /** True while an image is being dragged over the container. */
  dragging: boolean;
}

/** One optional photo beside a composer: attach, paste or drop it; remove it again. */
export function usePhotoAttachment(): PhotoAttachmentController {
  const [photo, setPhoto] = useState<PhotoAttachment | null>(null);
  const [refusal, setRefusal] = useState<string | null>(null);
  const [dragging, setDragging] = useState(false);
  const urlRef = useRef<string | null>(null);

  const release = useCallback(() => {
    if (urlRef.current) URL.revokeObjectURL(urlRef.current);
    urlRef.current = null;
  }, []);

  useEffect(() => release, [release]);

  const attach = useCallback(
    (file: File | null | undefined) => {
      if (!file) return false;
      if (!isImageFile(file)) {
        setRefusal('Only photos can be attached (JPEG, PNG, WebP or HEIC).');
        return false;
      }
      release();
      const url = URL.createObjectURL(file);
      urlRef.current = url;
      setPhoto({ file, url });
      setRefusal(null);
      return true;
    },
    [release],
  );

  const clear = useCallback(() => {
    release();
    setPhoto(null);
    setRefusal(null);
  }, [release]);

  const dropProps = {
    onPaste: (event: ClipboardEvent) => {
      const file = imageFrom(event.clipboardData);
      if (!file) return;
      event.preventDefault();
      attach(file);
    },
    onDragOver: (event: DragEvent) => {
      if (!Array.from(event.dataTransfer.types).includes('Files')) return;
      event.preventDefault();
      setDragging(true);
    },
    onDragLeave: (event: DragEvent) => {
      if (event.currentTarget.contains(event.relatedTarget as Node | null)) return;
      setDragging(false);
    },
    onDrop: (event: DragEvent) => {
      setDragging(false);
      const file = imageFrom(event.dataTransfer);
      if (!file) return;
      event.preventDefault();
      attach(file);
    },
  };

  return { photo, refusal, attach, clear, dropProps, dragging };
}

/** Icon button that opens the photo library / camera. `capture` asks phones for the rear camera first. */
export function AttachButton({
  onFile,
  disabled = false,
  capture = false,
  label = 'Attach a photo',
  className,
  children,
}: {
  onFile: (file: File) => void;
  disabled?: boolean;
  capture?: boolean;
  label?: string;
  className?: string;
  children?: ReactNode;
}) {
  const inputRef = useRef<HTMLInputElement>(null);
  return (
    <>
      <input
        ref={inputRef}
        type="file"
        accept="image/*"
        {...(capture ? { capture: 'environment' as const } : {})}
        className="sr-only"
        tabIndex={-1}
        aria-hidden
        onChange={(e) => {
          const file = e.target.files?.[0];
          // Reset so picking the same photo twice still fires `change`.
          e.target.value = '';
          if (file) onFile(file);
        }}
      />
      <button type="button" className={className ?? 'btn btn-icon btn-quiet'} disabled={disabled} onClick={() => inputRef.current?.click()} aria-label={children ? undefined : label} title={children ? undefined : label}>
        {children ?? <ImagePlus size={17} aria-hidden />}
      </button>
    </>
  );
}

function fileSize(bytes: number): string {
  return bytes >= 1_048_576 ? `${(bytes / 1_048_576).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

/** Removable thumbnail for an attached photo. */
export function AttachmentPreview({ photo, onRemove, busy = false, hint, className }: { photo: PhotoAttachment; onRemove: () => void; busy?: boolean; hint?: ReactNode; className?: string }) {
  return (
    <div className={cx('animate-enter flex items-center gap-2.5', className)}>
      <span className="relative block h-12 w-12 shrink-0 overflow-hidden rounded-lg bg-sunken">
        {/* A local object URL of the user's own file: nothing to optimise, and it never leaves the device here. */}
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src={photo.url} alt="Attached photo" className="h-full w-full object-cover" />
        {busy ? (
          <span className="absolute inset-0 grid place-items-center bg-bg/60">
            <Loader2 size={16} className="animate-spin text-ink" aria-hidden />
          </span>
        ) : null}
      </span>
      <div className="min-w-0 flex-1">
        <p className="truncate text-[12.5px] font-semibold text-ink">{photo.file.name || 'Photo'}</p>
        <p className="truncate text-[11.5px] text-ink-3">{hint ?? <span className="num">{fileSize(photo.file.size)}</span>}</p>
      </div>
      <button type="button" className="btn btn-quiet btn-icon btn-sm shrink-0" onClick={onRemove} disabled={busy} aria-label="Remove photo">
        <X size={14} aria-hidden />
      </button>
    </div>
  );
}

// ─────────────────────────────────────────────────────────────── one analysis run

export interface VisionRun {
  status: 'idle' | 'working' | 'done' | 'failed';
  result: VisionAnalysisDto | null;
  failure: VisionFailure | null;
  granting: boolean;
  run: (file: File, kind?: VisionKind | 'auto', note?: string) => Promise<VisionAnalysisDto | null>;
  /** Re-sends the last photo unchanged. */
  retry: () => Promise<VisionAnalysisDto | null>;
  /** Records the consent the server asked for, then re-sends the last photo. */
  grantAndRetry: () => Promise<VisionAnalysisDto | null>;
  reset: () => void;
}

/** Analyse a photo, remembering the request so a consent grant or a retry can replay it. */
export function useVisionRun(): VisionRun {
  const [status, setStatus] = useState<VisionRun['status']>('idle');
  const [result, setResult] = useState<VisionAnalysisDto | null>(null);
  const [failure, setFailure] = useState<VisionFailure | null>(null);
  const [granting, setGranting] = useState(false);
  const last = useRef<{ file: File; kind: VisionKind | 'auto'; note?: string } | null>(null);
  const abort = useRef<AbortController | null>(null);

  useEffect(() => () => abort.current?.abort(), []);

  const run = useCallback<VisionRun['run']>(async (file, kind = 'auto', note) => {
    abort.current?.abort();
    const controller = new AbortController();
    abort.current = controller;
    last.current = { file, kind, ...(note ? { note } : {}) };
    setStatus('working');
    setFailure(null);
    setResult(null);
    try {
      const res = await analyzePhoto(file, kind, note, controller.signal);
      if (controller.signal.aborted) return null;
      setResult(res);
      setStatus('done');
      return res;
    } catch (error) {
      if (controller.signal.aborted) return null;
      setFailure(classifyVisionError(error));
      setStatus('failed');
      return null;
    }
  }, []);

  const retry = useCallback<VisionRun['retry']>(async () => {
    const req = last.current;
    return req ? run(req.file, req.kind, req.note) : null;
  }, [run]);

  const grantAndRetry = useCallback<VisionRun['grantAndRetry']>(async () => {
    if (failure?.kind !== 'consent') return retry();
    setGranting(true);
    try {
      await grantConsent(failure.gate);
    } catch (error) {
      setFailure({ kind: 'error', error });
      return null;
    } finally {
      setGranting(false);
    }
    return retry();
  }, [failure, retry]);

  const reset = useCallback(() => {
    abort.current?.abort();
    last.current = null;
    setStatus('idle');
    setResult(null);
    setFailure(null);
  }, []);

  return { status, result, failure, granting, run, retry, grantAndRetry, reset };
}

// ─────────────────────────────────────────────────────────────── dead ends a tap can fix

/**
 * Why a photo was not analysed, and the one action that clears it. Hangs off a left rule like every other
 * inline detail — it is a sentence on the canvas, not a boxed alert.
 */
export function VisionGateNotice({
  failure,
  busy = false,
  onGrant,
  onRetry,
  onNavigate,
  className,
}: {
  failure: VisionFailure;
  busy?: boolean;
  /** Record the consent and replay the request. */
  onGrant: () => void;
  onRetry: () => void;
  /** Called when the Settings link is followed, so a sheet or drawer can close itself. */
  onNavigate?: () => void;
  className?: string;
}) {
  if (failure.kind === 'consent') {
    const copy = CONSENT_COPY[failure.gate.consent_type];
    return (
      <div role="alert" className={cx('animate-enter border-l-2 border-accent pl-3', className)}>
        <p className="text-[13.5px] font-semibold text-ink">{copy.allow}?</p>
        <p className="mt-0.5 text-[12.5px] leading-snug text-ink-2">{copy.body}</p>
        <div className="mt-2.5 flex flex-wrap items-center gap-x-3 gap-y-2">
          <button type="button" className="btn btn-primary btn-sm tactile" disabled={busy} onClick={onGrant}>
            {busy ? <Loader2 size={13} className="animate-spin" aria-hidden /> : <Check size={13} strokeWidth={2.6} aria-hidden />} Allow &amp; continue
          </button>
          <Link href="/settings#models" onClick={onNavigate} className="text-[12px] font-medium text-ink-3 underline decoration-line-strong underline-offset-4 transition-colors hover:text-ink">
            Manage in Settings
          </Link>
        </div>
      </div>
    );
  }
  if (failure.kind === 'no_model') {
    return (
      <div role="alert" className={cx('animate-enter border-l-2 border-line-strong pl-3', className)}>
        <p className="text-[13.5px] font-semibold text-ink">No vision model connected</p>
        <p className="mt-0.5 text-[12.5px] leading-snug text-ink-2">Photos are read by a vision-capable model you connect. Barcode scanning and manual entry work without one.</p>
        <Link href="/settings#models" onClick={onNavigate} className="mt-2 inline-flex min-h-9 items-center gap-1 text-[12.5px] font-semibold text-accent-ink underline-offset-4 hover:underline">
          Connect one in Settings → Models <ArrowRight size={13} aria-hidden />
        </Link>
      </div>
    );
  }
  if (failure.kind === 'image') {
    return (
      <p role="alert" className={cx('animate-enter border-l-2 border-attn pl-3 text-[12.5px] leading-snug text-attn', className)}>
        {failure.message}
      </p>
    );
  }
  return (
    <div className={cx('animate-enter', className)}>
      <InlineError error={failure.error} />
      <div className="mt-2 flex items-center gap-3">
        <button type="button" className="btn btn-sm" disabled={busy} onClick={onRetry}>
          <RotateCcw size={13} aria-hidden /> Try again
        </button>
        <span className="text-[11.5px] text-ink-3">Nothing was logged.</span>
      </div>
    </div>
  );
}

// ─────────────────────────────────────────────────────────────── the reading

/** What the model saw: one summary line, how sure it is, and what it could not tell. */
export function VisionSummary({ result, className }: { result: VisionAnalysisDto; className?: string }) {
  return (
    <div className={className}>
      <p className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <span className="eyebrow">{KIND_LABEL[result.kind]} · photo</span>
        <span className={cx('chip', CONFIDENCE_CHIP[result.confidence])} data-tip="The model's own confidence in this reading">
          {CONFIDENCE_LABEL[result.confidence]}
        </span>
      </p>
      {result.summary ? <p className="mt-1.5 text-[13.5px] leading-snug text-ink">{result.summary}</p> : null}
      {result.caveats.length > 0 ? (
        <ul className="mt-1.5 space-y-0.5 text-[12px] leading-snug text-ink-3">
          {result.caveats.map((caveat, i) => (
            <li key={i} className="flex gap-1.5">
              <span aria-hidden>·</span>
              <span className="min-w-0">{caveat}</span>
            </li>
          ))}
        </ul>
      ) : null}
      <p className="mt-1.5 text-[11px] text-ink-3">
        Estimated by <span className="num">{result.model_id}</span> — check before logging.
      </p>
    </div>
  );
}

/**
 * A photo reading plus the one action it leads to: stage the meal items, log the weigh-in, save the label as a
 * food, or start the workout. Nothing is written until that action is pressed.
 */
export function VisionResultCard({
  result,
  date,
  slot,
  autoStage = false,
  onNavigate,
  className,
}: {
  result: VisionAnalysisDto;
  /** The day meal items and weigh-ins land on. */
  date: string;
  slot?: MealSlot;
  /** Open the editable meal staging list immediately instead of behind "Stage meal items". */
  autoStage?: boolean;
  onNavigate?: () => void;
  className?: string;
}) {
  const [staging, setStaging] = useState(autoStage);
  const items = result.kind === 'meal' ? (result.items ?? []) : [];
  const mealSlot = slot ?? slotForHour(new Date().getHours() + new Date().getMinutes() / 60);

  return (
    <div className={className}>
      <VisionSummary result={result} />
      <div className="mt-3">
        {result.kind === 'meal' ? (
          items.length === 0 ? (
            <p className="text-[12.5px] text-ink-3">No food was recognised. Try a closer, brighter photo, or describe the meal in words.</p>
          ) : staging ? (
            <StagingList initialRows={rowsFromVision(items, mealSlot)} date={date} compact onUndo={(ref) => runUndo(ref).then(() => notifyDataChanged())} />
          ) : (
            <button type="button" className="btn btn-primary btn-sm tactile" onClick={() => setStaging(true)}>
              Stage <span className="num">{items.length}</span> meal item{items.length === 1 ? '' : 's'}
            </button>
          )
        ) : result.kind === 'scale' ? (
          result.scale ? (
            <WeighInAction scale={result.scale} date={date} />
          ) : (
            <p className="text-[12.5px] text-ink-3">The display couldn&apos;t be read. Type the weight instead — e.g. “weight 78.4 kg”.</p>
          )
        ) : result.kind === 'label' ? (
          result.label ? (
            <LabelQuickSave label={result.label} />
          ) : (
            <p className="text-[12.5px] text-ink-3">The nutrition panel couldn&apos;t be read. Try a flatter, sharper photo of the table.</p>
          )
        ) : result.workout && result.workout.exercises.length > 0 ? (
          <WorkoutAction workout={result.workout} onNavigate={onNavigate} />
        ) : (
          <p className="text-[12.5px] text-ink-3">No sets could be read from this photo.</p>
        )}
      </div>
    </div>
  );
}

function WeighInAction({ scale, date }: { scale: VisionScale; date: string }) {
  const toast = useToast();
  const [state, setState] = useState<'idle' | 'busy' | 'done'>('idle');
  const onDate = isLocalDate(scale.measured_date) ? scale.measured_date : date;

  const log = async () => {
    setState('busy');
    try {
      // A backdated reading is stamped on its own day; today's keeps the real time of logging.
      const when = onDate !== localDate() ? { local_date: onDate } : {};
      const res = await api.body.log({ metric: 'body_weight', value: scale.weight, unit: scale.unit, ...when });
      if (typeof scale.body_fat_pct === 'number') await api.body.log({ metric: 'body_fat_pct', value: scale.body_fat_pct, unit: 'pct', ...when }).catch(() => undefined);
      setState('done');
      if (isQueued(res)) {
        toast.push({ title: 'Weigh-in queued', detail: 'Syncs when online', tone: 'attn' });
        return;
      }
      notifyDataChanged();
      toast.push({
        title: `Weight ${fmtTrim(scale.weight)} ${scale.unit}`,
        detail: res.plausibility === 'unusual_jump' ? 'Logged — flagged as an unusual jump against your trend' : `Logged for ${fmtDate(onDate)}`,
        tone: res.plausibility === 'unusual_jump' ? 'attn' : 'ok',
        undo: res.undo ?? null,
      });
    } catch (error) {
      setState('idle');
      toast.fail("Weigh-in wasn't logged", error);
    }
  };

  return (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
      <p className="text-[22px] font-medium leading-none tracking-[-0.03em] text-ink">
        <Num value={scale.weight} decimals={scale.weight % 1 === 0 ? 0 : 1} unit={scale.unit} estimated why="Read from the photo — check the digits" />
      </p>
      {typeof scale.body_fat_pct === 'number' ? (
        <p className="text-[12.5px] text-ink-2">
          Body fat <Num value={scale.body_fat_pct} decimals={1} unit="%" estimated why="Read from the photo" />
        </p>
      ) : null}
      <p className="text-[12px] text-ink-3">{fmtDate(onDate)}</p>
      {state === 'done' ? (
        <span className="chip chip-ok ml-auto">Logged</span>
      ) : (
        <button type="button" className="btn btn-primary btn-sm tactile ml-auto" disabled={state === 'busy'} onClick={() => void log()}>
          {state === 'busy' ? <Loader2 size={13} className="animate-spin" aria-hidden /> : null} Log weigh-in
        </button>
      )}
    </div>
  );
}

function LabelQuickSave({ label }: { label: VisionLabel }) {
  const toast = useToast();
  const [name, setName] = useState(label.name?.trim() ?? '');
  const [serving, setServing] = useState(typeof label.serving_grams === 'number' && label.serving_grams > 0 ? String(label.serving_grams) : '');
  const [state, setState] = useState<'idle' | 'busy' | 'done'>('idle');
  const servingG = toNumber(serving);
  const food = labelToFood(label, { name, servingGrams: servingG });

  const save = async () => {
    if (!food) return;
    setState('busy');
    try {
      const created = await api.foods.create(food);
      notifyDataChanged();
      setState('done');
      toast.push({ title: `“${created.name}” saved`, detail: 'Find it under Recent and Search', tone: 'ok' });
    } catch (error) {
      setState('idle');
      toast.fail("Food wasn't saved", error);
    }
  };

  return (
    <div>
      <p className="flex flex-wrap gap-x-3 gap-y-1 text-[12.5px] text-ink-2">
        <span className="font-semibold text-ink">
          <Num value={label.kcal} unit="kcal" estimated why="Read from the label photo" />
        </span>
        <span>
          P <Num value={label.protein_g} decimals={1} estimated />
        </span>
        <span>
          C <Num value={label.carbs_g} decimals={1} estimated />
        </span>
        <span>
          F <Num value={label.fat_g} decimals={1} estimated />
        </span>
        <span className="text-ink-3">per {label.serving_size?.trim() || 'serving'}</span>
      </p>
      <div className="mt-2.5 flex flex-wrap items-end gap-2">
        <label className="min-w-[140px] flex-1">
          <span className="label">Name</span>
          <input className="input input-sm" value={name} onChange={(e) => setName(e.target.value)} placeholder="Product name" maxLength={160} />
        </label>
        <label>
          <span className="label">Serving (g)</span>
          <input className={cx('input input-sm input-num !w-[84px]', (servingG === null || servingG <= 0) && '!border-attn')} inputMode="decimal" value={serving} onChange={(e) => setServing(e.target.value)} placeholder="—" aria-label="Serving size in grams" />
        </label>
        {state === 'done' ? (
          <span className="chip chip-ok mb-1.5">Saved</span>
        ) : (
          <button type="button" className="btn btn-primary btn-sm tactile" disabled={!food || state === 'busy'} onClick={() => void save()}>
            {state === 'busy' ? <Loader2 size={13} className="animate-spin" aria-hidden /> : null} Save food
          </button>
        )}
      </div>
      {!food && state !== 'done' ? <p className="mt-1.5 text-[11.5px] text-attn">{name.trim() === '' ? 'Name the food to save it.' : 'Enter the serving weight in grams — label values are per serving.'}</p> : null}
    </div>
  );
}

function WorkoutAction({ workout, onNavigate }: { workout: VisionWorkout; onNavigate?: () => void }) {
  const toast = useToast();
  const [state, setState] = useState<'idle' | 'busy' | 'done'>('idle');
  const total = workoutSetCount(workout);

  const start = async () => {
    setState('busy');
    try {
      const started = await api.workouts.start({ ad_hoc_title: workout.title?.trim() || 'Workout from photo' });
      const sets = workoutToSets(workout);
      let detail = 'No sets were added';
      if (sets.length > 0) {
        try {
          const res = await api.workouts.addSets(started.session.id, sets);
          detail = isQueued(res) ? `${sets.length} sets queued` : `${sets.length} set${sets.length === 1 ? '' : 's'} added`;
        } catch (error) {
          toast.fail('The session started, but its sets were not added', error);
        }
      }
      notifyDataChanged();
      setState('done');
      toast.push({ title: 'Workout started', detail, tone: 'ok', undo: started.undo ?? null });
    } catch (error) {
      setState('idle');
      toast.fail("Workout wasn't started", error);
    }
  };

  return (
    <div>
      <ul className="divide-y divide-line border-y border-line">
        {workout.exercises.slice(0, 8).map((exercise, i) => (
          <li key={i} className="flex items-baseline justify-between gap-3 py-1.5 text-[12.5px]">
            <span className="min-w-0 truncate font-medium text-ink">{exercise.name}</span>
            <span className="num shrink-0 text-ink-3">
              {exercise.sets.length} × {setSummary(exercise.sets[0])}
            </span>
          </li>
        ))}
      </ul>
      {workout.exercises.length > 8 ? <p className="mt-1 text-[11.5px] text-ink-3">+{workout.exercises.length - 8} more</p> : null}
      <div className="mt-2.5 flex flex-wrap items-center gap-3">
        {state === 'done' ? (
          <Link href="/training" onClick={onNavigate} className="btn btn-sm">
            Open Training <ArrowRight size={13} aria-hidden />
          </Link>
        ) : (
          <button type="button" className="btn btn-primary btn-sm tactile" disabled={state === 'busy'} onClick={() => void start()}>
            {state === 'busy' ? <Loader2 size={13} className="animate-spin" aria-hidden /> : null} Start workout
          </button>
        )}
        <span className="text-[11.5px] text-ink-3">
          <span className="num">{workout.exercises.length}</span> exercise{workout.exercises.length === 1 ? '' : 's'} · <span className="num">{total}</span> set{total === 1 ? '' : 's'}
        </span>
      </div>
    </div>
  );
}

function setSummary(set: VisionWorkout['exercises'][number]['sets'][number] | undefined): string {
  if (!set) return '—';
  const reps = typeof set.reps === 'number' ? `${set.reps}` : '—';
  return typeof set.weight === 'number' && set.weight > 0 ? `${reps} @ ${fmtTrim(set.weight)} ${set.unit ?? 'kg'}` : reps;
}
