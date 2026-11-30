'use client';

import { energyCrossCheck } from '@cadence/domain';
import { Camera, CameraOff, Loader2, ScanBarcode, Search } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import type { MealSlot } from '@cadence/contracts';
import { api, isQueued, notifyDataChanged, type FoodSearchResult } from '../../lib/client/api';
import { fmt, SLOT_LABEL, slotForHour, toNumber } from '../../lib/client/format';
import { Num } from '../ui/Num';
import { cx, Field, InlineError, SectionHead, Segmented, Sheet } from '../ui/kit';
import { useToast } from '../ui/Toast';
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

/** Barcode Scanner + Custom Label Food. Camera scanning when the browser supports it; typing digits always works. */
export function BarcodeModal({ open, onClose, date }: { open: boolean; onClose: () => void; date: string }) {
  const [code, setCode] = useState('');
  const [lookup, setLookup] = useState<Lookup>({ status: 'idle' });
  const [showForm, setShowForm] = useState(false);
  const valid = /^[0-9]{8,14}$/.test(code);

  const find = useCallback(async (value: string) => {
    if (!/^[0-9]{8,14}$/.test(value)) return;
    setLookup({ status: 'loading', code: value });
    setShowForm(false);
    try {
      const foods = await api.foods.search({ barcode: value });
      setLookup(foods.length > 0 ? { status: 'found', code: value, foods } : { status: 'missing', code: value });
    } catch (error) {
      setLookup({ status: 'error', code: value, error });
    }
  }, []);

  const onDetected = useCallback(
    (value: string) => {
      setCode(value);
      void find(value);
    },
    [find],
  );

  return (
    <Sheet open={open} onClose={onClose} eyebrow="Barcode & label" title="Scan it, or type the digits." width={560}>
      <div className="space-y-6">
        <Scanner active={open} onDetected={onDetected} />

        <form
          onSubmit={(e) => {
            e.preventDefault();
            void find(code);
          }}
          className="flex items-end gap-2"
        >
          <Field label="Barcode (EAN / UPC, 8–14 digits)" className="flex-1">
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
            {lookup.status === 'loading' ? <Loader2 size={15} className="animate-spin" /> : <Search size={15} />} Look up
          </button>
        </form>
        {code !== '' && !valid ? <p className="-mt-4 text-[11.5px] text-ink-3">A barcode is 8 to 14 digits — <span className="num">{code.length}</span> so far.</p> : null}

        {lookup.status === 'found' ? (
          <section>
            <SectionHead index="✓" title="Match" sub={<span className="num">{lookup.code}</span>} />
            <ul className="space-y-2.5">
              {lookup.foods.map((food) => (
                <FoundFood key={food.food_id} food={food} date={date} />
              ))}
            </ul>
            <button type="button" className="btn btn-quiet btn-sm mt-3" onClick={() => setShowForm(true)}>
              Not right? Enter the label yourself
            </button>
          </section>
        ) : lookup.status === 'missing' ? (
          <div className="rounded-2xl border border-dashed border-line-strong px-4 py-4">
            <p className="text-[14px] font-semibold text-ink">
              No food found for <span className="num">{lookup.code}</span>
            </p>
            <p className="mt-1 text-[12.5px] leading-snug text-ink-3">Nothing was guessed. Copy the numbers from the packet — leave anything the label doesn&apos;t state empty, and it stays unknown.</p>
            {!showForm ? (
              <button type="button" className="btn btn-primary btn-sm mt-3" onClick={() => setShowForm(true)}>
                Create custom label food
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
                Skip the barcode — create a custom label food
              </button>
            ) : (
              <LabelForm barcode={valid ? code : ''} date={date} />
            )}
          </section>
        ) : null}
      </div>
    </Sheet>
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
            ? 'Camera permission was denied. Allow it in the browser site settings, or type the digits below.'
            : name === 'NotFoundError'
              ? 'No camera was found on this device. Type the digits below.'
              : 'The camera could not start (it needs HTTPS or localhost). Type the digits below.',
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
      <div className="relative grid aspect-[16/9] place-items-center overflow-hidden rounded-2xl border border-line-strong bg-sunken">
        {on ? (
          <>
            <video ref={videoRef} className="absolute inset-0 h-full w-full object-cover" muted playsInline />
            <span className="pointer-events-none absolute inset-x-[12%] top-1/2 h-[2px] -translate-y-1/2 bg-accent shadow-[0_0_14px_2px_var(--accent)]" aria-hidden />
            <span className="pointer-events-none absolute inset-[14%] rounded-xl border-2 border-dashed border-bg/70" aria-hidden />
          </>
        ) : (
          <div className="px-6 text-center">
            <ScanBarcode size={34} strokeWidth={1.4} className="mx-auto text-ink-3" aria-hidden />
            <p className="mt-2 text-[13px] text-ink-2">{supported ? 'Point the camera at the barcode.' : 'This browser has no built-in barcode detector.'}</p>
            {!supported ? <p className="mt-1 text-[11.5px] text-ink-3">Scanning works in Chrome, Edge and Android browsers. Typing the digits works everywhere.</p> : null}
          </div>
        )}
      </div>
      <div className="mt-2.5 flex flex-wrap items-center gap-2">
        <button type="button" className="btn btn-sm" disabled={!supported} onClick={() => setOn((v) => !v)} aria-pressed={on}>
          {on ? <CameraOff size={14} /> : <Camera size={14} />} {on ? 'Stop camera' : 'Start camera'}
        </button>
        {notice ? (
          <p role="alert" className="min-w-0 flex-1 text-[12px] leading-snug text-attn">
            {notice}
          </p>
        ) : null}
      </div>
    </div>
  );
}

function FoundFood({ food, date }: { food: FoodSearchResult; date: string }) {
  const toast = useToast();
  const [grams, setGrams] = useState<number | null>(food.default_portion ? Math.round(food.default_portion.gram_weight) : 100);
  const [slot, setSlot] = useState<MealSlot>(() => slotForHour(new Date().getHours()));
  const [busy, setBusy] = useState(false);
  const scale = (v: number | null) => (v === null || grams === null ? null : (v * grams) / 100);

  const log = async () => {
    if (!grams || grams <= 0) return;
    setBusy(true);
    try {
      const res = await api.meals.create({ logged_date: date, meal_slot: slot, items: [{ food_id: food.food_id, quantity: grams, unit: 'g' }] });
      if (isQueued(res)) toast.push({ title: 'Saved on this device', detail: 'Will sync when you reconnect', tone: 'attn' });
      else {
        notifyDataChanged();
        toast.push({ title: `${food.name} logged`, detail: `${fmt(grams)} g · ${SLOT_LABEL[slot]}`, tone: 'ok' });
      }
    } catch (error) {
      toast.fail('Nothing was logged', error);
    } finally {
      setBusy(false);
    }
  };

  return (
    <li className="rounded-2xl border border-line px-3.5 py-3">
      <div className="flex flex-wrap items-center gap-2">
        <p className="min-w-0 flex-1 text-[14px] font-semibold text-ink">
          {food.name}
          {food.brand ? <span className="ml-1.5 font-normal text-ink-3">{food.brand}</span> : null}
        </p>
        <SourceChip food={food} />
        {food.untrusted_text ? <span className="chip chip-attn" data-tip="Name and brand come from a community database and are shown as untrusted text">community text</span> : null}
      </div>
      <p className="mt-1.5 flex flex-wrap gap-x-3 text-[12.5px] text-ink-2">
        <span>
          <Num value={scale(food.per_100g.energy_kcal)} unit="kcal" />
        </span>
        <span>
          P <Num value={scale(food.per_100g.protein_g)} decimals={1} />
        </span>
        <span>
          C <Num value={scale(food.per_100g.carbohydrate_g)} decimals={1} />
        </span>
        <span>
          F <Num value={scale(food.per_100g.fat_g)} decimals={1} />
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
          {busy ? <Loader2 size={13} className="animate-spin" /> : null} Log it
        </button>
      </div>
    </li>
  );
}

function LabelForm({ barcode, date }: { barcode: string; date: string }) {
  const toast = useToast();
  const [name, setName] = useState('');
  const [brand, setBrand] = useState('');
  const [basis, setBasis] = useState<'per_100g' | 'per_serving'>('per_100g');
  const [serving, setServing] = useState<number | null>(null);
  const [values, setValues] = useState<Record<LabelCode, string>>({ energy_kcal: '', protein_g: '', carbohydrate_g: '', fat_g: '', saturated_fat_g: '', fiber_g: '', sugars_g: '', sodium_mg: '' });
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
      notifyDataChanged();
      toast.push({ title: `“${food.name}” saved to your foods`, detail: `${filled} of ${LABEL_FIELDS.length} label values · the rest stay unknown`, tone: 'ok' });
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
        <SectionHead index="✓" title="Saved — log it now?" />
        <ul>
          <FoundFood food={saved} date={date} />
        </ul>
      </section>
    );
  }

  return (
    <section>
      <SectionHead index="+" title="Custom label food" sub={barcode ? <span className="num">Barcode {barcode}</span> : 'No barcode attached'} />
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Name">
          <input className="input" value={name} onChange={(e) => setName(e.target.value)} placeholder="Hazelnut spread" />
        </Field>
        <Field label="Brand (optional)">
          <input className="input" value={brand} onChange={(e) => setBrand(e.target.value)} />
        </Field>
      </div>
      <div className="mt-3 flex flex-wrap items-end gap-3">
        <div>
          <span className="label">Label values are</span>
          <Segmented
            size="sm"
            label="Label basis"
            value={basis}
            onChange={setBasis}
            options={[
              { value: 'per_100g', label: 'Per 100 g' },
              { value: 'per_serving', label: 'Per serving' },
            ]}
          />
        </div>
        <label>
          <span className="label">Serving size{basis === 'per_serving' ? '' : ' (optional)'}</span>
          <span className="flex items-center gap-1.5">
            <input className="input input-sm input-num !w-[84px]" inputMode="decimal" onChange={(e) => setServing(toNumber(e.target.value))} placeholder="—" />
            <span className="text-[11.5px] text-ink-3">g</span>
          </span>
        </label>
      </div>
      {basis === 'per_serving' && factor === null ? <p className="mt-1.5 text-[11.5px] text-attn">Enter the serving size in grams so per-serving values can be converted.</p> : null}

      <div className="mt-4 grid grid-cols-2 gap-x-4 gap-y-2.5">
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
      <p className="mt-2 text-[11.5px] text-ink-3">
        Empty = unknown (<Num value={null} />
        ). Type <span className="num">0</span> only when the label says zero.
      </p>

      {check && check.atwaterKcal !== null && check.energyKcal !== null ? (
        <p className={cx('mt-3 rounded-xl border border-dashed px-3 py-2 text-[12px] leading-snug', check.infoBadge || check.zeroDenominatorMismatch ? 'border-attn/60 text-attn' : 'border-line-strong text-ink-2')}>
          Energy check (4·P + 4·C + 9·F): <span className="num">{fmt(check.atwaterKcal)}</span> kcal vs label <span className="num">{fmt(check.energyKcal)}</span> kcal per 100 g
          {check.energy_discrepancy_pct !== null ? (
            <>
              {' '}
              — <span className="num">{fmt(check.energy_discrepancy_pct, 1)}%</span> apart{check.infoBadge ? '. Worth a second look at the label; it will still save as typed.' : '.'}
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
        {busy ? <Loader2 size={15} className="animate-spin" /> : null} Save custom food · <span className="num">{filled}</span>/<span className="num">{LABEL_FIELDS.length}</span> values
      </button>
    </section>
  );
}
