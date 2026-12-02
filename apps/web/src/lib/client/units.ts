'use client';

/**
 * One place for the user's units. `useUnits()` answers "which unit does this person read?" for body weight,
 * barbell loads, lengths, distances, energy and fluids; the pure helpers below convert and format the stored
 * metric values (kg, cm, metres, ml, kcal) for display, and convert typed values back for a write.
 *
 * The app shell mounts one `UnitsProvider`, which makes the single `GET /settings` read for the whole app
 * (`useApi('settings', …)`, so it refreshes whenever a surface announces a write). While that read is in flight
 * `useUnits()` answers with the units this device last saw, falling back to metric, and `ready` is false.
 * Outside a provider (auth pages, tests) it answers metric.
 */
import { createContext, createElement, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { api, type SettingsView } from './api';
import { fmt, fmtTrim, pad2 } from './format';
import { useApi, type ApiState } from './hooks';

// ─────────────────────────────────────────────────────────────── types

export type UnitSystem = 'metric' | 'imperial';
export type BodyWeightUnit = 'kg' | 'lb' | 'st';
export type LoadUnit = 'kg' | 'lb';
export type LengthUnit = 'cm' | 'in';
export type DistanceUnit = 'km' | 'mi';
export type EnergyUnit = 'kcal' | 'kJ';
export type FluidUnit = 'ml' | 'fl oz';

export interface Units {
  unit_system: UnitSystem;
  body_weight_unit: BodyWeightUnit;
  load_unit: LoadUnit;
  length_unit: LengthUnit;
  distance_unit: DistanceUnit;
  energy_unit: EnergyUnit;
  /** Follows `unit_system` unless the `units.fluid_unit` preference says otherwise. */
  fluid_unit: FluidUnit;
  /** Shorthand for `unit_system === 'imperial'`. */
  imperial: boolean;
  /**
   * False only while the app's first settings read is still in flight (the units shown are the ones this
   * device last saw, or metric). True once settings answered, or failed and the fallback is final. Gate a
   * skeleton on it where a metric-then-imperial flash would be misleading.
   */
  ready: boolean;
}

export const METRIC_UNITS: Units = {
  unit_system: 'metric',
  body_weight_unit: 'kg',
  load_unit: 'kg',
  length_unit: 'cm',
  distance_unit: 'km',
  energy_unit: 'kcal',
  fluid_unit: 'ml',
  imperial: false,
  ready: true,
};

export const IMPERIAL_UNITS: Units = {
  unit_system: 'imperial',
  body_weight_unit: 'lb',
  load_unit: 'lb',
  length_unit: 'in',
  distance_unit: 'mi',
  energy_unit: 'kcal',
  fluid_unit: 'fl oz',
  imperial: true,
  ready: true,
};

/** What `useUnits()` answers when nothing is known (no provider, no settings, nothing cached). */
export const DEFAULT_UNITS: Units = METRIC_UNITS;

/**
 * Optional preference that overrides the fluid unit (`'ml'` or `'fl oz'`). The settings API accepts any
 * `namespace.key` preference, so storing it needs no schema change. Absent, fluids follow `unit_system`.
 */
export const FLUID_UNIT_PREF = 'units.fluid_unit';

// ─────────────────────────────────────────────────────────────── conversion factors

export const KG_PER_LB = 0.45359237;
export const LB_PER_KG = 1 / KG_PER_LB;
export const LB_PER_ST = 14;
export const CM_PER_IN = 2.54;
export const M_PER_KM = 1000;
export const M_PER_MI = 1609.344;
export const ML_PER_FL_OZ = 29.5735295625;
export const KJ_PER_KCAL = 4.184;

// ─────────────────────────────────────────────────────────────── settings → units

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function oneOf<T extends string>(value: unknown, allowed: readonly T[], fallback: T): T {
  return typeof value === 'string' && (allowed as readonly string[]).includes(value) ? (value as T) : fallback;
}

function readFluidUnit(value: unknown): FluidUnit | null {
  if (typeof value !== 'string') return null;
  const v = value.trim().toLowerCase().replace(/[\s_.-]/g, '');
  if (v === 'ml' || v === 'metric') return 'ml';
  if (v === 'floz' || v === 'oz' || v === 'imperial') return 'fl oz';
  return null;
}

/**
 * Derives the units from a settings payload. Tolerant on purpose: a missing or unexpected field takes the
 * default for the user's `unit_system`, so an older or newer server can never break a screen.
 */
export function unitsFromSettings(settings: Pick<SettingsView, 'profile' | 'preferences'> | null | undefined): Units {
  const profile: Record<string, unknown> | null = settings && isRecord(settings.profile) ? settings.profile : null;
  if (!profile) return DEFAULT_UNITS;
  const system: UnitSystem = profile.unit_system === 'imperial' ? 'imperial' : 'metric';
  const base = system === 'imperial' ? IMPERIAL_UNITS : METRIC_UNITS;
  const prefs = settings && isRecord(settings.preferences) ? settings.preferences : {};
  return {
    unit_system: system,
    body_weight_unit: oneOf<BodyWeightUnit>(profile.body_weight_unit, ['kg', 'lb', 'st'], base.body_weight_unit),
    load_unit: oneOf<LoadUnit>(profile.load_unit, ['kg', 'lb'], base.load_unit),
    length_unit: oneOf<LengthUnit>(profile.length_unit, ['cm', 'in'], base.length_unit),
    distance_unit: oneOf<DistanceUnit>(profile.distance_unit, ['km', 'mi'], base.distance_unit),
    energy_unit: oneOf<EnergyUnit>(profile.energy_unit, ['kcal', 'kJ'], base.energy_unit),
    fluid_unit: readFluidUnit(profile.fluid_unit) ?? readFluidUnit(prefs[FLUID_UNIT_PREF]) ?? base.fluid_unit,
    imperial: system === 'imperial',
    ready: true,
  };
}

// ─────────────────────────────────────────────────────────────── device cache (last-known units)

const CACHE_KEY = 'cadence.units.v1';

function readCachedUnits(): Units | null {
  try {
    const raw = window.localStorage.getItem(CACHE_KEY);
    if (!raw) return null;
    const parsed: unknown = JSON.parse(raw);
    if (!isRecord(parsed)) return null;
    // Re-validated field by field, exactly like a live payload.
    return unitsFromSettings({ profile: parsed as unknown as SettingsView['profile'], preferences: {} });
  } catch {
    return null;
  }
}

function writeCachedUnits(units: Units): void {
  try {
    const { ready: _ready, imperial: _imperial, ...stored } = units;
    window.localStorage.setItem(CACHE_KEY, JSON.stringify(stored));
  } catch {
    /* blocked or full storage: the units still apply for this visit */
  }
}

/** Forget the device's last-known units (call on sign-out so the next account never inherits them). */
export function clearCachedUnits(): void {
  try {
    window.localStorage.removeItem(CACHE_KEY);
  } catch {
    /* nothing to clear */
  }
}

// ─────────────────────────────────────────────────────────────── provider + hooks

interface UnitsContextValue {
  units: Units;
  settings: ApiState<SettingsView>;
}

const UnitsContext = createContext<UnitsContextValue | null>(null);

/**
 * Makes the app's one settings read and shares it. Mounted once by the app shell; nesting a second provider
 * is harmless but costs a second request.
 */
export function UnitsProvider({ children }: { children: ReactNode }) {
  const settings = useApi('settings', (signal) => api.settings.get(signal));
  const [cached, setCached] = useState<Units | null>(null);

  // Read after mount: the server render and the first client render must agree.
  useEffect(() => {
    setCached(readCachedUnits());
  }, []);

  const live = useMemo(() => (settings.data ? unitsFromSettings(settings.data) : null), [settings.data]);
  useEffect(() => {
    if (live) writeCachedUnits(live);
  }, [live]);

  // Until the first read settles the answer is a guess (`ready: false`); if it fails, the guess is final.
  const pending = settings.initial;
  const units = useMemo(() => live ?? { ...(cached ?? DEFAULT_UNITS), ready: !pending }, [live, cached, pending]);
  // `useApi` hands back a fresh object each render; rebuild the context value only when a field changes.
  const { data, error, loading, initial, reload, setData } = settings;
  const value = useMemo<UnitsContextValue>(() => ({ units, settings: { data, error, loading, initial, reload, setData } }), [units, data, error, loading, initial, reload, setData]);
  return createElement(UnitsContext.Provider, { value }, children);
}

/**
 * The user's units. Pass a settings payload you already hold to derive from it directly (it wins over the
 * shared read); otherwise the app-wide provider answers. Never throws and never returns `null`.
 */
export function useUnits(settings?: Pick<SettingsView, 'profile' | 'preferences'> | null): Units {
  const shared = useContext(UnitsContext);
  const own = useMemo(() => (settings ? unitsFromSettings(settings) : null), [settings]);
  return own ?? shared?.units ?? DEFAULT_UNITS;
}

/**
 * The shell's settings reader (`data`, `error`, `initial`, `reload`, `setData`), for a page that needs more
 * than units. `null` outside a `UnitsProvider`: fall back to your own `useApi('settings', …)` there.
 */
export function useSharedSettings(): ApiState<SettingsView> | null {
  return useContext(UnitsContext)?.settings ?? null;
}

// ─────────────────────────────────────────────────────────────── body weight (stored: kg)

export function kgToLb(kg: number): number {
  return kg * LB_PER_KG;
}

export function lbToKg(lb: number): number {
  return lb * KG_PER_LB;
}

/** Kilograms in the display unit. Stone comes back as decimal stone; use `formatWeight` for `12 st 6 lb`. */
export function kgToDisplay(kg: number, unit: BodyWeightUnit | LoadUnit): number {
  return unit === 'kg' ? kg : unit === 'lb' ? kg * LB_PER_KG : (kg * LB_PER_KG) / LB_PER_ST;
}

export function displayToKg(value: number, unit: BodyWeightUnit | LoadUnit): number {
  return unit === 'kg' ? value : unit === 'lb' ? value * KG_PER_LB : value * LB_PER_ST * KG_PER_LB;
}

/** Null-safe `kgToDisplay` for `<Num value={…} />`: unknown stays unknown. */
export function weightValue(kg: number | null | undefined, units: Units): number | null {
  return kg === null || kg === undefined || !Number.isFinite(kg) ? null : kgToDisplay(kg, units.body_weight_unit);
}

export interface FormatOptions {
  /** Fraction digits. Each formatter has a sensible default for its quantity. */
  decimals?: number;
  /** Append the unit label (default true). */
  unit?: boolean;
}

function withUnit(body: string, label: string, opts: FormatOptions | undefined): string {
  return opts?.unit === false ? body : `${body} ${label}`;
}

/** `78.9 kg` · `173.6 lb` · `12 st 6.0 lb`. Body weight keeps one decimal by default. */
export function formatWeight(kg: number, units: Units, opts?: FormatOptions): string {
  const decimals = opts?.decimals ?? 1;
  if (units.body_weight_unit === 'st') {
    const totalLb = kg * LB_PER_KG;
    const sign = totalLb < 0 ? '−' : '';
    let stone = Math.floor(Math.abs(totalLb) / LB_PER_ST);
    let pounds = Number((Math.abs(totalLb) - stone * LB_PER_ST).toFixed(decimals));
    if (pounds >= LB_PER_ST) {
      stone += 1;
      pounds = 0;
    }
    return `${sign}${stone} st ${fmt(pounds, decimals)} lb`;
  }
  return withUnit(fmt(kgToDisplay(kg, units.body_weight_unit), decimals), units.body_weight_unit, opts);
}

/**
 * A weight *difference* (a weekly rate, a delta): `−0.30 kg` · `−0.66 lb`. Stone users read differences in
 * pounds, because `−0.05 st` means nothing to anyone.
 */
export function weightDeltaUnit(units: Units): 'kg' | 'lb' {
  return units.body_weight_unit === 'kg' ? 'kg' : 'lb';
}

export function weightDeltaValue(kg: number | null | undefined, units: Units): number | null {
  return kg === null || kg === undefined || !Number.isFinite(kg) ? null : kgToDisplay(kg, weightDeltaUnit(units));
}

// ─────────────────────────────────────────────────────────────── barbell & plate loads (stored: kg)

export function loadValue(kg: number | null | undefined, units: Units): number | null {
  return kg === null || kg === undefined || !Number.isFinite(kg) ? null : kgToDisplay(kg, units.load_unit);
}

/** `82.5 kg` · `185 lb`. Trailing zeros are trimmed; pounds keep at most one decimal. */
export function formatLoad(kg: number, units: Units, opts?: FormatOptions): string {
  const decimals = opts?.decimals ?? (units.load_unit === 'lb' ? 1 : 2);
  return withUnit(fmtTrim(kgToDisplay(kg, units.load_unit), decimals), units.load_unit, opts);
}

/** Session or weekly volume: whole units with separators, `3,420 lb` · `12,480 kg`. */
export function formatVolume(kg: number, units: Units, opts?: FormatOptions): string {
  return withUnit(fmt(kgToDisplay(kg, units.load_unit), opts?.decimals ?? 0), units.load_unit, opts);
}

/** Progressive-overload steps in the user's load unit: `+2.5 / +5 kg` or `+5 / +10 lb`. */
export function loadIncrements(unit: LoadUnit): { small: number; large: number; unit: LoadUnit } {
  return unit === 'lb' ? { small: 5, large: 10, unit } : { small: 2.5, large: 5, unit };
}

// ─────────────────────────────────────────────────────────────── length (stored: cm)

export function cmToDisplay(cm: number, unit: LengthUnit): number {
  return unit === 'cm' ? cm : cm / CM_PER_IN;
}

export function displayToCm(value: number, unit: LengthUnit): number {
  return unit === 'cm' ? value : value * CM_PER_IN;
}

/** `81.5 cm` · `32.1 in`. */
export function formatLength(cm: number, units: Units, opts?: FormatOptions): string {
  return withUnit(fmt(cmToDisplay(cm, units.length_unit), opts?.decimals ?? 1), units.length_unit, opts);
}

/** Standing height: `178 cm` · `5′10″`. */
export function formatHeight(cm: number, units: Units): string {
  if (units.length_unit === 'cm') return `${fmt(cm)} cm`;
  const totalIn = Math.round(cm / CM_PER_IN);
  return `${Math.floor(totalIn / 12)}′${totalIn % 12}″`;
}

// ─────────────────────────────────────────────────────────────── distance, pace, speed (stored: metres, s/km)

export function kmToDisplay(km: number, unit: DistanceUnit): number {
  return unit === 'km' ? km : (km * M_PER_KM) / M_PER_MI;
}

export function metersToDisplay(meters: number, unit: DistanceUnit): number {
  return meters / (unit === 'km' ? M_PER_KM : M_PER_MI);
}

export function displayToMeters(value: number, unit: DistanceUnit): number {
  return value * (unit === 'km' ? M_PER_KM : M_PER_MI);
}

/** Null-safe `metersToDisplay` for `<Num value={…} />`. */
export function distanceValue(meters: number | null | undefined, units: Units): number | null {
  return meters === null || meters === undefined || !Number.isFinite(meters) ? null : metersToDisplay(meters, units.distance_unit);
}

/** Metres → `5.02 km` · `3.12 mi`. */
export function formatDistance(meters: number, units: Units, opts?: FormatOptions): string {
  return withUnit(fmt(metersToDisplay(meters, units.distance_unit), opts?.decimals ?? 2), units.distance_unit, opts);
}

/** Seconds per kilometre → seconds per the display unit. */
export function paceToDisplay(secondsPerKm: number, unit: DistanceUnit): number {
  return unit === 'km' ? secondsPerKm : (secondsPerKm * M_PER_MI) / M_PER_KM;
}

/** `/km` · `/mi`. */
export function paceUnit(units: Units): string {
  return `/${units.distance_unit}`;
}

/**
 * Seconds per kilometre → `5:12 /km` · `8:22 /mi`. An unknown, zero or negative pace is `null`, so the caller
 * can draw the unknown glyph instead of a made-up number.
 */
export function formatPace(secondsPerKm: number | null | undefined, units: Units, opts?: Pick<FormatOptions, 'unit'>): string | null {
  if (secondsPerKm === null || secondsPerKm === undefined || !Number.isFinite(secondsPerKm) || secondsPerKm <= 0) return null;
  const s = Math.round(paceToDisplay(secondsPerKm, units.distance_unit));
  const body = `${Math.floor(s / 60)}:${pad2(s % 60)}`;
  return opts?.unit === false ? body : `${body} ${paceUnit(units)}`;
}

export function speedUnit(units: Units): 'km/h' | 'mph' {
  return units.distance_unit === 'km' ? 'km/h' : 'mph';
}

/** Kilometres per hour → `12.4 km/h` · `7.7 mph`. */
export function formatSpeed(kmh: number, units: Units, opts?: FormatOptions): string {
  return withUnit(fmt(kmToDisplay(kmh, units.distance_unit), opts?.decimals ?? 1), speedUnit(units), opts);
}

// ─────────────────────────────────────────────────────────────── energy (stored: kcal)

export function kcalToDisplay(kcal: number, unit: EnergyUnit): number {
  return unit === 'kcal' ? kcal : kcal * KJ_PER_KCAL;
}

export function displayToKcal(value: number, unit: EnergyUnit): number {
  return unit === 'kcal' ? value : value / KJ_PER_KCAL;
}

export function energyValue(kcal: number | null | undefined, units: Units): number | null {
  return kcal === null || kcal === undefined || !Number.isFinite(kcal) ? null : kcalToDisplay(kcal, units.energy_unit);
}

/** `2,450 kcal` · `10,251 kJ`. */
export function formatEnergy(kcal: number, units: Units, opts?: FormatOptions): string {
  return withUnit(fmt(kcalToDisplay(kcal, units.energy_unit), opts?.decimals ?? 0), units.energy_unit, opts);
}

// ─────────────────────────────────────────────────────────────── fluids (stored: ml)

export function fluidMlToDisplay(ml: number, unit: FluidUnit): number {
  return unit === 'ml' ? ml : ml / ML_PER_FL_OZ;
}

/** A typed amount back to whole millilitres, which is what the hydration API stores. */
export function fluidDisplayToMl(value: number, unit: FluidUnit): number {
  return Math.round(unit === 'ml' ? value : value * ML_PER_FL_OZ);
}

/** The short label beside a fluid amount: `ml` or `oz`. */
export function fluidLabel(units: Units): 'ml' | 'oz' {
  return units.fluid_unit === 'ml' ? 'ml' : 'oz';
}

/** The spoken name, for `aria-label`s: `millilitres` or `fluid ounces`. */
export function fluidName(units: Units): string {
  return units.fluid_unit === 'ml' ? 'millilitres' : 'fluid ounces';
}

export function fluidValue(ml: number | null | undefined, units: Units): number | null {
  return ml === null || ml === undefined || !Number.isFinite(ml) ? null : fluidMlToDisplay(ml, units.fluid_unit);
}

/** `500 ml` · `17 oz`. Whole numbers by default: nobody pours 16.9 oz. */
export function formatFluid(ml: number, units: Units, opts?: FormatOptions): string {
  return withUnit(fmt(fluidMlToDisplay(ml, units.fluid_unit), opts?.decimals ?? 0), fluidLabel(units), opts);
}

export interface FluidPour {
  /** What is written: whole millilitres. */
  ml: number;
  /** The amount in the user's unit: 250 (ml) or 8 (oz). */
  amount: number;
  /** `+250 ml` · `+8 oz`. */
  label: string;
}

const POUR_AMOUNTS: Record<FluidUnit, readonly number[]> = { ml: [250, 500, 750], 'fl oz': [8, 16, 24] };

/**
 * One-tap pours in the user's unit, smallest first: `+250 / +500 / +750 ml` or `+8 / +16 / +24 oz`. Imperial
 * pours are whole fluid ounces, stored as the nearest millilitre.
 */
export function fluidPours(units: Units, count = 3): FluidPour[] {
  const label = fluidLabel(units);
  return POUR_AMOUNTS[units.fluid_unit].slice(0, count).map((amount) => ({ ml: fluidDisplayToMl(amount, units.fluid_unit), amount, label: `+${amount} ${label}` }));
}
