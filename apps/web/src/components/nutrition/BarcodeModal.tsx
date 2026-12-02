'use client';

import { energyCrossCheck } from '@cadence/domain';
import { Camera, CameraOff, ImagePlus, Loader2, ScanBarcode, ScanText, Search } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import type { MealSlot } from '@cadence/contracts';
import { api, isQueued, notifyDataChanged, type FoodSearchResult, type VisionLabel } from '../../lib/client/api';
import { fmt, fmtDate, SLOT_LABEL, slotForHour, toNumber } from '../../lib/client/format';
import { playSound } from '../../lib/client/sound';
import { energyValue, useUnits } from '../../lib/client/units';
import { AttachButton, useVisionRun, usePhotoAttachment, VisionGateNotice, VisionResultCard, VisionSummary } from '../coach/VisionAttach';
import { IconSpark } from '../ui/CadenceIcons';
import { Num } from '../ui/Num';
import { cx, Field, InlineError, SectionHead, Segmented, Sheet, ViewTabs } from '../ui/kit';
import { useToast } from '../ui/Toast';
import { preferredGrams } from './FoodSearch';
import { SourceChip } from './StagingList';

interface DetectedCode {
  rawValue: string;
}
interface Detector {
  detect: (source: CanvasImageSource) => Promise<DetectedCode[]>;
}
type DetectorCtor = new (opts?: { formats?: string[] }) => Detector;

function detectorCtor(): DetectorCtor | null {
  if (typeof window === 'undefined') return null;
  const ctor = (window as unknown as { BarcodeDetector?: DetectorCtor }).BarcodeDetector;
  return typeof ctor === 'function' ? ctor : null;
}

const LABEL_FIELDS = [
  { code: 'energy_kcal', label: 'Energy', unit: 'kcal' },
  { code: 'protein_g', label: 'Protein', unit: 'g' },
  { code: 'carbohydrate_g', label: 'Carbohydrate', unit: 'g' },
  { code: 'fat_g', label: 'Fat', unit: 'g' },
  { code: 'saturated_fat_g', label: 'Saturated fat', unit: 'g' },
  { code: 'fiber_g', label: 'Fiber', unit: 'g' },
  { code: 'sugars_g', label: 'Sugars', unit: 'g' },
  { code: 'sodium_mg', label: 'Sodium', unit: 'mg' },
] as const;

type LabelCode = (typeof LABEL_FIELDS)[number]['code'];
type Lookup = { status: 'idle' } | { status: 'loading'; code: string } | { status: 'found'; code: string; foods: FoodSearchResult[] } | { status: 'missing'; code: string } | { status: 'error'; code: string; error: unknown };

export type ScanTab = 'meal' | 'label' | 'barcode';

const SCAN_TABS: { value: ScanTab; label: string }[] = [
  { value: 'meal', label: 'Meal photo' },
  { value: 'label', label: 'Label photo' },
  { value: 'barcode', label: 'Barcode' },
];

/**
 * Scan & Photo — three ways to turn the thing in front of you into a diary entry:
 * a photo of the plate (items staged for review), a photo of a Nutrition Facts panel (a custom food,
 * pre-filled), or a barcode (camera when the browser can, digits always).
 */
export function BarcodeModal({ open, onClose, date, slot, initialTab = 'meal' }: { open: boolean; onClose: () => void; date: string; slot?: MealSlot; initialTab?: ScanTab }) {
  return (
    <Sheet open={open} onClose={onClose} eyebrow={fmtDate(date)} title="Scan & Photo" width={560}>
      {/* The sheet unmounts its children when closed, so every open starts on a clean tab. */}
      <ScanBody date={date} slot={slot} initialTab={initialTab} onClose={onClose} />
    </Sheet>
  );
}

export { BarcodeModal as ScanPhotoSheet };

function ScanBody({ date, slot, initialTab, onClose }: { date: string; slot?: MealSlot; initialTab: ScanTab; onClose: () => void }) {
  const [tab, setTab] = useState<ScanTab>(initialTab);
  return (
    <>
      <ViewTabs label="Scan method" value={tab} onChange={setTab} options={SCAN_TABS} className="-mt-2 mb-5" />
      {tab === 'meal' ? (
        <div role="tabpanel" aria-label="Meal photo">
          <PhotoTab kind="meal" date={date} slot={slot} onClose={onClose} />
        </div>
      ) : tab === 'label' ? (
        <div role="tabpanel" aria-label="Label photo">
          <PhotoTab kind="label" date={date} slot={slot} onClose={onClose} />
        </div>
      ) : (
        <div role="tabpanel" aria-label="Barcode">
          <BarcodeTab date={date} slot={slot} />
        </div>
      )}
    </>
  );
}

// ─────────────────────────────────────────────────────────────── meal photo · label photo

const PHOTO_COPY = {
  meal: {
    prompt: 'Photograph the plate from above, in good light.',
    note: 'e.g. cooked in butter, about two cups of rice',
    action: 'Analyze meal',
    working: 'Reading the plate…',
  },
  label: {
    prompt: 'Photograph the Nutrition Facts panel, flat and sharp.',
    note: 'e.g. values are per 2 biscuits',
    action: 'Read label',
    working: 'Reading the label…',
  },
} as const;

function PhotoTab({ kind, date, slot, onClose }: { kind: 'meal' | 'label'; date: string; slot?: MealSlot; onClose: () => void }) {
  const attachment = usePhotoAttachment();
  const vision = useVisionRun();
  const [note, setNote] = useState('');
  const copy = PHOTO_COPY[kind];
  const photo = attachment.photo;
  const working = vision.status === 'working';

  const pick = (file: File) => {
    vision.reset();
    attachment.attach(file);
  };
  const startOver = () => {
    vision.reset();
    attachment.clear();
    setNote('');
  };

  return (
    <div className="space-y-4" {...attachment.dropProps}>
      <div className={cx('relative grid aspect-[16/10] max-h-[38vh] w-full place-items-center overflow-hidden rounded-2xl border bg-sunken transition-colors', attachment.dragging ? 'border-accent' : 'border-line')}>
        {photo ? (
          <>
            {/* A local object URL of the user's own file — shown as-is; the upload is a resized, metadata-free copy. */}
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={photo.url} alt="Selected photo" className="absolute inset-0 h-full w-full object-contain" />
            {working ? (
              <span className="absolute inset-0 grid place-items-center bg-bg/55" role="status">
                <span className="flex items-center gap-2 rounded-xl border border-line bg-elevated px-3.5 py-2 text-[12.5px] font-semibold text-ink">
                  <Loader2 size={14} className="animate-spin text-accent-ink" aria-hidden /> {copy.working}
                </span>
              </span>
            ) : null}
          </>
        ) : (
          <div className="px-6 text-center">
            {kind === 'meal' ? <ImagePlus size={32} strokeWidth={1.4} className="mx-auto text-ink-3" aria-hidden /> : <ScanText size={32} strokeWidth={1.4} className="mx-auto text-ink-3" aria-hidden />}
            <p className="mt-2 text-[13px] text-ink-2">{copy.prompt}</p>
            <p className="mt-0.5 text-[11.5px] text-ink-3">Or paste or drop an image here.</p>
          </div>
        )}
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <AttachButton capture onFile={pick} disabled={working} className="btn btn-sm">
          <Camera size={14} aria-hidden /> {photo ? 'Retake' : 'Take photo'}
        </AttachButton>
        <AttachButton onFile={pick} disabled={working} className="btn btn-sm">
          <ImagePlus size={14} aria-hidden /> {photo ? 'Choose another' : 'Choose photo'}
        </AttachButton>
        {photo && vision.status !== 'idle' ? (
          <button type="button" className="btn btn-quiet btn-sm ml-auto" onClick={startOver} disabled={working}>
            Start over
          </button>
        ) : null}
      </div>
      {attachment.refusal ? (
        <p role="alert" className="text-[12px] text-gold-ink">
          {attachment.refusal}
        </p>
      ) : null}

      {photo && vision.status !== 'done' ? (
        <form
          className="flex flex-wrap items-end gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            if (!working) void vision.run(photo.file, kind, note);
          }}
        >
          <Field label="Note · optional" className="min-w-[180px] flex-1">
            <input className="input" value={note} maxLength={500} onChange={(e) => setNote(e.target.value)} placeholder={copy.note} disabled={working} />
          </Field>
          <button type="submit" className="btn btn-primary" disabled={working}>
            {working ? <Loader2 size={15} className="animate-spin" aria-hidden /> : <IconSpark size={15} tone="ink" />} {copy.action}
          </button>
        </form>
      ) : null}
      {photo && vision.status === 'idle' ? <p className="-mt-2 text-[11.5px] text-ink-3">The photo is resized and stripped of location data on this device before it is sent.</p> : null}

      {vision.failure ? <VisionGateNotice failure={vision.failure} busy={vision.granting || working} onGrant={() => void vision.grantAndRetry()} onRetry={() => void vision.retry()} onNavigate={onClose} /> : null}

      {vision.result ? (
        kind === 'meal' || vision.result.kind !== 'label' ? (
          <VisionResultCard key={`${vision.result.model_id}:${vision.result.summary}`} result={vision.result} date={date} slot={slot} autoStage onNavigate={onClose} className="border-t border-line pt-4" />
        ) : (
          <div className="border-t border-line pt-4">
            <VisionSummary result={vision.result} />
            {vision.result.label ? (
              <div className="mt-4">
                <LabelForm key={vision.result.summary} barcode="" date={date} slot={slot} initial={vision.result.label} />
              </div>
            ) : (
              <p className="mt-3 text-[12.5px] text-ink-3">The nutrition panel couldn&apos;t be read. Try a flatter, sharper photo — or enter the label by hand under Barcode.</p>
            )}
          </div>
        )
      ) : null}
    </div>
  );
}

// ─────────────────────────────────────────────────────────────── barcode

/** Camera scanning when the browser supports it; typing digits always works. */
function BarcodeTab({ date, slot }: { date: string; slot?: MealSlot }) {
  const [code, setCode] = useState('');
  const [lookup, setLookup] = useState<Lookup>({ status: 'idle' });
  const [showForm, setShowForm] = useState(false);
  const valid = /^[0-9]{8,14}$/.test(code);

  const find = useCallback(async (value: string) => {
    if (!/^[0-9]{8,14}$/.test(value)) return;
    setLookup({ status: 'loading', code: value });
    setShowForm(false);
    try {
      const foods = await api.foods.search({ barcode: value, ...(slot ? { meal_slot: slot } : {}) });
      setLookup(foods.length > 0 ? { status: 'found', code: value, foods } : { status: 'missing', code: value });
    } catch (error) {
      setLookup({ status: 'error', code: value, error });
    }
  }, [slot]);

  const onDetected = useCallback(
    (value: string) => {
      setCode(value);
      void find(value);
    },
    [find],
  );

  return (
    <div className="space-y-6">
      <Scanner active onDetected={onDetected} />

      <form
        onSubmit={(e) => {
          e.preventDefault();
          void find(code);
        }}
        className="flex items-end gap-2"
      >
        <Field label="Barcode" className="min-w-0 flex-1">
          <input
            className="input num !text-[16px] tracking-[0.08em]"
            inputMode="numeric"
            pattern="[0-9]*"
            value={code}
            onChange={(e) => setCode(e.target.value.replace(/\D/g, '').slice(0, 14))}
            placeholder="3017620422003"
            aria-invalid={code !== '' && !valid}
          />
        </Field>
        <button type="submit" className="btn btn-ink" disabled={!valid || lookup.status === 'loading'}>
          {lookup.status === 'loading' ? <Loader2 size={15} className="animate-spin" aria-hidden /> : <Search size={15} aria-hidden />} Look up
        </button>
      </form>
      {code !== '' && !valid ? <p className="-mt-4 text-[11.5px] text-ink-3">8–14 digits (<span className="num">{code.length}</span> entered)</p> : null}

      {lookup.status === 'found' ? (
        <section>
          <SectionHead title="Match" aside={<span className="num text-[11.5px] text-ink-3">{lookup.code}</span>} />
          <ul className="divide-y divide-line border-y border-line">
            {lookup.foods.map((food) => (
              <FoundFood key={food.food_id} food={food} date={date} slot={slot} />
            ))}
          </ul>
          <button type="button" className="btn btn-quiet btn-sm mt-3" onClick={() => setShowForm(true)}>
            Enter label manually
          </button>
        </section>
      ) : lookup.status === 'missing' ? (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-line border-l-[3px] border-l-accent bg-surface/65 p-3.5">
          <p className="text-[13.5px] font-semibold text-ink">
            No match for <span className="num">{lookup.code}</span>
          </p>
          {!showForm ? (
            <button type="button" className="btn btn-primary btn-sm" onClick={() => setShowForm(true)}>
              Enter label
            </button>
          ) : null}
        </div>
      ) : lookup.status === 'error' ? (
        <InlineError error={lookup.error} />
      ) : null}

      {showForm || lookup.status === 'idle' ? (
        <section className={cx(lookup.status === 'idle' && 'border-t border-line pt-5')}>
          {lookup.status === 'idle' && !showForm ? (
            <button type="button" className="btn btn-sm" onClick={() => setShowForm(true)}>
              Enter label without barcode
            </button>
          ) : (
            <LabelForm barcode={valid ? code : ''} date={date} slot={slot} />
          )}
        </section>
      ) : null}
    </div>
  );
}

function Scanner({ active, onDetected }: { active: boolean; onDetected: (code: string) => void }) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const [on, setOn] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const supported = detectorCtor() !== null;

  useEffect(() => {
    if (!on || !active) return;
    const Ctor = detectorCtor();
    if (!Ctor) return;
    let stream: MediaStream | null = null;
    let timer: number | null = null;
    let stopped = false;
    const detector = new Ctor({ formats: ['ean_13', 'ean_8', 'upc_a', 'upc_e'] });

    const tick = async () => {
      const video = videoRef.current;
      if (stopped || !video) return;
      if (video.readyState >= 2) {
        try {
          const hits = await detector.detect(video);
          const hit = hits.find((h) => /^[0-9]{8,14}$/.test(h.rawValue));
          if (hit && !stopped) {
            onDetected(hit.rawValue);
            setOn(false);
            return;
          }
        } catch {
          /* a single failed frame is not an error worth surfacing */
        }
      }
      timer = window.setTimeout(() => void tick(), 280);
    };

    navigator.mediaDevices
      .getUserMedia({ video: { facingMode: { ideal: 'environment' } }, audio: false })
      .then((s) => {
        if (stopped) {
          s.getTracks().forEach((t) => t.stop());
          return;
        }
        stream = s;
        const video = videoRef.current;
        if (video) {
          video.srcObject = s;
          void video.play().catch(() => undefined);
        }
        setNotice(null);
        void tick();
      })
      .catch((error: unknown) => {
        const name = error instanceof DOMException ? error.name : '';
        setNotice(
          name === 'NotAllowedError'
            ? 'Camera permission denied. Type the digits instead.'
            : name === 'NotFoundError'
              ? 'No camera found. Type the digits instead.'
              : "Camera couldn't start. Type the digits instead.",
        );
        setOn(false);
      });

    return () => {
      stopped = true;
      if (timer !== null) window.clearTimeout(timer);
      stream?.getTracks().forEach((t) => t.stop());
    };
  }, [on, active, onDetected]);

  return (
    <div>
      <div className="relative grid aspect-[16/9] max-h-[38vh] w-full place-items-center overflow-hidden rounded-2xl border border-line bg-sunken">
        {on ? (
          <>
            <video ref={videoRef} className="absolute inset-0 h-full w-full object-cover" muted playsInline />
            <span className="pointer-events-none absolute inset-x-[12%] top-1/2 h-[2px] -translate-y-1/2 bg-coral" aria-hidden />
            <span className="pointer-events-none absolute inset-[14%] rounded-xl border-2 border-bg/80" aria-hidden />
          </>
        ) : (
          <div className="px-6 text-center">
            <ScanBarcode size={34} strokeWidth={1.4} className="mx-auto text-ink-3" aria-hidden />
            <p className="mt-2 text-[13px] text-ink-2">{supported ? 'Point the camera at the barcode.' : 'Camera scanning unavailable in this browser — type the digits.'}</p>
          </div>
        )}
      </div>
      <div className="mt-2.5 flex flex-wrap items-center gap-2">
        <button type="button" className="btn btn-sm" disabled={!supported} onClick={() => setOn((v) => !v)} aria-pressed={on}>
          {on ? <CameraOff size={14} aria-hidden /> : <Camera size={14} aria-hidden />} {on ? 'Stop camera' : 'Start camera'}
        </button>
        {notice ? (
          <p role="alert" className="min-w-0 flex-1 text-[12px] leading-snug text-gold-ink">
            {notice}
          </p>
        ) : null}
      </div>
    </div>
  );
}

function FoundFood({ food, date, slot: defaultSlot }: { food: FoodSearchResult; date: string; slot?: MealSlot }) {
  const toast = useToast();
  const units = useUnits();
  const [grams, setGrams] = useState<number | null>(() => preferredGrams(food));
  const [slot, setSlot] = useState<MealSlot>(() => defaultSlot ?? slotForHour(new Date().getHours()));
  const [busy, setBusy] = useState(false);
  const scale = (v: number | null) => (v === null || grams === null ? null : (v * grams) / 100);

  const log = async () => {
    if (!grams || grams <= 0) return;
    setBusy(true);
    try {
      const res = await api.meals.create({ logged_date: date, meal_slot: slot, items: [{ food_id: food.food_id, quantity: grams, unit: 'g' }] });
      playSound('log');
      if (isQueued(res)) toast.push({ title: 'Queued', detail: 'Syncs when online', tone: 'attn' });
      else {
        notifyDataChanged();
        toast.push({ title: `${food.name} logged`, detail: `${fmt(grams)} g · ${SLOT_LABEL[slot]}`, tone: 'ok' });
      }
    } catch (error) {
      toast.fail("Wasn't logged", error);
    } finally {
      setBusy(false);
    }
  };

  return (
    <li className="py-3">
      <div className="flex flex-wrap items-center gap-2">
        <p className="min-w-0 flex-1 text-[14px] font-semibold text-ink">
          {food.name}
          {food.brand ? <span className="ml-1.5 font-normal text-ink-3">{food.brand}</span> : null}
        </p>
        <SourceChip food={food} />
        {food.untrusted_text ? <span className="chip chip-attn" data-tip="Name and brand from a community database" data-tip-align="right">community</span> : null}
      </div>
      <p className="mt-1.5 flex flex-wrap gap-x-3 text-[12.5px] text-ink-2">
        <span className="font-semibold text-ink">
          <Num value={energyValue(scale(food.per_100g.energy_kcal), units)} unit={units.energy_unit} />
        </span>
        <span>
          <span className="font-semibold text-accent-ink">P</span> <Num value={scale(food.per_100g.protein_g)} decimals={1} />
        </span>
        <span>
          <span className="font-semibold text-coral-ink">C</span> <Num value={scale(food.per_100g.carbohydrate_g)} decimals={1} />
        </span>
        <span>
          <span className="font-semibold text-gold-ink">F</span> <Num value={scale(food.per_100g.fat_g)} decimals={1} />
        </span>
        <span className="text-ink-3">
          for <span className="num">{grams ?? '—'}</span> g
        </span>
      </p>
      <div className="mt-2.5 flex flex-wrap items-center gap-2">
        <input className="input input-sm input-num !w-[76px]" inputMode="decimal" aria-label="Grams" defaultValue={grams ?? ''} onChange={(e) => setGrams(toNumber(e.target.value))} />
        <span className="text-[11.5px] text-ink-3">g</span>
        <select className="input input-sm !w-auto" aria-label="Meal slot" value={slot} onChange={(e) => setSlot(e.target.value as MealSlot)}>
          {(['breakfast', 'lunch', 'dinner', 'snack'] as const).map((s) => (
            <option key={s} value={s}>
              {SLOT_LABEL[s]}
            </option>
          ))}
        </select>
        <button type="button" className="btn btn-primary btn-sm ml-auto" disabled={busy || !grams} onClick={() => void log()}>
          {busy ? <Loader2 size={13} className="animate-spin" aria-hidden /> : null} Log
        </button>
      </div>
    </li>
  );
}

const text = (v: number | null | undefined): string => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? String(Math.round(v * 100) / 100) : '');

/** Label values as read from a photo. A panel lists values per serving, so the form opens on that basis. */
function valuesFrom(label: VisionLabel | undefined): Record<LabelCode, string> {
  return {
    energy_kcal: text(label?.kcal),
    protein_g: text(label?.protein_g),
    carbohydrate_g: text(label?.carbs_g),
    fat_g: text(label?.fat_g),
    saturated_fat_g: text(label?.saturated_fat_g),
    fiber_g: text(label?.fiber_g),
    sugars_g: text(label?.sugars_g),
    sodium_mg: text(label?.sodium_mg),
  };
}

/** The custom-food form. `initial` pre-fills it from a label photo; every value stays editable before saving. */
function LabelForm({ barcode, date, slot, initial }: { barcode: string; date: string; slot?: MealSlot; initial?: VisionLabel }) {
  const toast = useToast();
  const [name, setName] = useState(initial?.name?.trim() ?? '');
  const [brand, setBrand] = useState(initial?.brand?.trim() ?? '');
  const [basis, setBasis] = useState<'per_100g' | 'per_serving'>(initial ? 'per_serving' : 'per_100g');
  const [servingText, setServingText] = useState(text(initial?.serving_grams));
  const serving = toNumber(servingText);
  const [values, setValues] = useState<Record<LabelCode, string>>(() => valuesFrom(initial));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [saved, setSaved] = useState<FoodSearchResult | null>(null);

  const factor = basis === 'per_100g' ? 1 : serving && serving > 0 ? 100 / serving : null;
  const per100 = (code: LabelCode): number | null => {
    const n = toNumber(values[code]);
    return n === null || n < 0 || factor === null ? null : n * factor;
  };
  const filled = LABEL_FIELDS.filter((f) => values[f.code].trim() !== '').length;
  let check: ReturnType<typeof energyCrossCheck> | null = null;
  try {
    check = energyCrossCheck({ energyKcal: per100('energy_kcal'), proteinG: per100('protein_g'), carbohydrateG: per100('carbohydrate_g'), fatG: per100('fat_g'), alcoholG: 0 });
  } catch {
    check = null;
  }
  const ready = name.trim() !== '' && filled > 0 && factor !== null;

  const save = async () => {
    if (!ready) return;
    setBusy(true);
    setError(null);
    try {
      const per_100g: Record<string, number | null> = {};
      for (const f of LABEL_FIELDS) per_100g[f.code] = per100(f.code);
      const food = await api.foods.create({
        name: name.trim(),
        ...(brand.trim() ? { brand: brand.trim() } : {}),
        ...(barcode ? { barcode_gtin: barcode } : {}),
        preparation_state: 'as_packaged',
        per_100g,
        ...(serving && serving > 0 ? { serving: { label: 'serving', gram_weight: serving } } : {}),
      });
      playSound('log');
      notifyDataChanged();
      toast.push({ title: `“${food.name}” saved`, detail: `${filled} of ${LABEL_FIELDS.length} label values`, tone: 'ok' });
      setSaved({
        food_id: food.id,
        name: food.name,
        brand: food.brand,
        kind: food.kind,
        preparation_state: food.preparation_state,
        verification: food.verification,
        source: food.current_source,
        per_100g: { energy_kcal: per_100g.energy_kcal ?? null, protein_g: per_100g.protein_g ?? null, carbohydrate_g: per_100g.carbohydrate_g ?? null, fat_g: per_100g.fat_g ?? null },
        completeness_core_pct: food.completeness.core_pct,
        default_portion: serving && serving > 0 ? { label: 'serving', gram_weight: serving } : null,
        match: { method: 'barcode', score: 1 },
      });
    } catch (cause) {
      setError(cause);
    } finally {
      setBusy(false);
    }
  };

  if (saved) {
    return (
      <section>
        <SectionHead title="Saved" />
        <ul>
          <FoundFood food={saved} date={date} slot={slot} />
        </ul>
      </section>
    );
  }

  return (
    <section>
      <SectionHead
        title="Label"
        sub={initial ? `Pre-filled from the photo${initial.serving_size ? ` · serving: ${initial.serving_size}` : ''}. Check each value against the pack.` : undefined}
        aside={barcode ? <span className="num text-[11.5px] text-ink-3">{barcode}</span> : undefined}
      />
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Name">
          <input className="input" value={name} onChange={(e) => setName(e.target.value)} placeholder="Hazelnut spread" />
        </Field>
        <Field label="Brand">
          <input className="input" value={brand} onChange={(e) => setBrand(e.target.value)} placeholder="Optional" />
        </Field>
      </div>
      <div className="mt-3 flex flex-wrap items-end gap-3">
        <div>
          <span className="label">Values are</span>
          <Segmented
            size="sm"
            label="Label basis"
            value={basis}
            onChange={setBasis}
            tone="accent"
            options={[
              { value: 'per_100g', label: 'Per 100 g' },
              { value: 'per_serving', label: 'Per serving' },
            ]}
          />
        </div>
        <label>
          <span className="label">Serving size</span>
          <span className="flex items-center gap-1.5">
            <input className="input input-sm input-num !w-[84px]" inputMode="decimal" value={servingText} onChange={(e) => setServingText(e.target.value)} placeholder="—" />
            <span className="text-[11.5px] text-ink-3">g</span>
          </span>
        </label>
      </div>
      {basis === 'per_serving' && factor === null ? <p className="mt-1.5 text-[11.5px] text-gold-ink">Enter the serving size in grams.</p> : null}

      <p className="mt-4 text-[12px] text-ink-3">Enter values from the label (leave blank if unlisted).</p>
      <div className="mt-2 grid grid-cols-1 gap-x-6 gap-y-2.5 sm:grid-cols-2">
        {LABEL_FIELDS.map((f) => (
          <label key={f.code} className="flex items-center justify-between gap-2 border-b border-line pb-2">
            <span className="text-[13px] text-ink-2">{f.label}</span>
            <span className="flex items-center gap-1.5">
              <input
                className="input input-sm input-num !w-[80px]"
                inputMode="decimal"
                value={values[f.code]}
                placeholder="—"
                aria-label={`${f.label} in ${f.unit}`}
                onChange={(e) => setValues((v) => ({ ...v, [f.code]: e.target.value }))}
              />
              <span className="w-[26px] text-[11px] text-ink-3">{f.unit}</span>
            </span>
          </label>
        ))}
      </div>

      {check && check.atwaterKcal !== null && check.energyKcal !== null ? (
        <p className={cx('mt-3 text-[12px] leading-snug', check.infoBadge || check.zeroDenominatorMismatch ? 'text-gold-ink' : 'text-ink-3')}>
          Atwater check: <span className="num">{fmt(check.atwaterKcal)}</span> vs <span className="num">{fmt(check.energyKcal)}</span> kcal
          {check.energy_discrepancy_pct !== null ? (
            <>
              {' '}
              (<span className="num">{fmt(check.energy_discrepancy_pct, 1)}%</span>)
            </>
          ) : null}
        </p>
      ) : null}
      {error ? (
        <div className="mt-3">
          <InlineError error={error} />
        </div>
      ) : null}
      <button type="button" className="btn btn-primary mt-4 w-full" disabled={busy || !ready} onClick={() => void save()}>
        {busy ? <Loader2 size={15} className="animate-spin" aria-hidden /> : null} Save food
      </button>
    </section>
  );
}
