'use client';

import { MASCOT_COSTUMES, type MascotCostume, MASCOT_STAGES, type MascotMood, type MascotStage, type TrainingStance } from '@cadence/domain';
import { useEffect, useId, useRef, useState, type CSSProperties, type PointerEvent } from 'react';
import type { SettingsView } from '../../lib/client/api';
import { playSound } from '../../lib/client/sound';
import { useSharedSettings } from '../../lib/client/units';

export type TideGender = 'boy' | 'girl';
export const TIDE_ASSET_VERSION = 'v3';
export type TideCostume = MascotCostume;
export type TidePose = 'standing' | 'idle' | 'training' | 'running' | 'fueling' | 'coaching' | 'celebrating' | 'flex';
type ArtPose = TidePose | 'lost' | 'avatar';
const KITS = ['cobalt', 'tangerine', 'obsidian', 'gold', 'platinum', 'crimson'] as const;
const ACCESSORIES = ['none', 'headband', 'wristbands', 'shades', 'laurel', 'crown'] as const;
const AURAS = ['none', 'cobalt_ring', 'tangerine_burst', 'gold_halo', 'apex_stars'] as const;
type Accessory = typeof ACCESSORIES[number];
type Aura = typeof AURAS[number];

interface AppearanceProps {
  costume?: TideCostume;
  gender?: TideGender;
  kit?: typeof KITS[number];
  accessory?: Accessory;
  aura?: Aura;
  hideShadow?: boolean;
}

export interface TideMascotProps extends AppearanceProps {
  stage: MascotStage;
  mood?: MascotMood;
  stance?: TrainingStance;
  pose?: ArtPose;
  animated?: boolean;
  size?: number;
  interactive?: boolean;
  badgeMedals?: string[];
  className?: string;
  ariaLabel?: string;
}

export function tideArtPath(pose: ArtPose, gender: TideGender = 'boy', animated = true, costume?: TideCostume) {
  const art = costume && costume !== 'training' && pose === 'standing' ? `costume-${costume}` : pose;
  return `/mascot/${gender}-${art}.${animated ? 'webp' : 'png'}?v=${TIDE_ASSET_VERSION.slice(1)}`;
}

export function tideCostumeThumbPath(costume: TideCostume, gender: TideGender = 'boy') {
  return tideArtPath('standing', gender, false, costume);
}

export function tideAvatarPath(gender: TideGender = 'boy', animated = false) {
  return tideArtPath('avatar', gender, animated);
}

export const TIDE_ART = {
  standing: tideArtPath('standing'), running: tideArtPath('running'), coaching: tideArtPath('coaching'),
  idle: tideArtPath('idle'), training: tideArtPath('training'), fueling: tideArtPath('fueling'),
  flex: tideArtPath('flex'), celebrating: tideArtPath('celebrating'), lost: tideArtPath('lost'), avatar: tideAvatarPath(),
};

function preference<T extends string>(value: unknown, choices: readonly T[], fallback: T): T {
  return choices.find((choice) => choice === value) ?? fallback;
}

export function tideAppearance(settings?: SettingsView | null, overrides?: Record<string, string | null>) {
  const prefs = overrides ? { ...settings?.preferences, ...overrides } : settings?.preferences;
  const identity = preference(prefs?.['mascot.gender'], ['auto', 'boy', 'girl'] as const, 'auto');
  const profileGender: TideGender = settings?.profile?.sex_for_energy_equations === 'female' ? 'girl' : 'boy';
  const title = prefs?.['mascot.title'];
  return {
    identity, gender: identity === 'auto' ? profileGender : identity,
    costume: preference(prefs?.['mascot.costume'], MASCOT_COSTUMES, 'training'),
    kit: preference(prefs?.['mascot.kit'], KITS, 'cobalt'),
    accessory: preference(prefs?.['mascot.accessory'], ACCESSORIES, 'none'),
    aura: preference(prefs?.['mascot.aura'], AURAS, 'none'),
    title: typeof title === 'string' ? title.trim() : '',
  };
}

export function tidePose(stage: MascotStage, mood: MascotMood = 'idle', stance: TrainingStance = 'balanced', cheering = false): TidePose {
  if (cheering) return 'celebrating';
  if (mood === 'celebrating' || (stage === 'apex' && mood === 'idle')) return 'celebrating';
  if (mood === 'strong_bulk' || stance === 'lean_mass') return 'flex';
  if (mood === 'training') return 'training';
  if (mood === 'encouraging') return 'coaching';
  if (stance === 'endurance' && mood === 'idle') return 'running';
  if (mood === 'fueling') return 'fueling';
  return 'standing';
}

const STAR = 'M0 -6 1.6 -1.6 6 0 1.6 1.6 0 6 -1.6 1.6 -6 0 -1.6 -1.6Z';

export function AuraArt({ aura, className }: { aura: string; className?: string }) {
  return <svg viewBox="0 0 100 100" aria-hidden className={className} fill="none">
    {aura === 'cobalt_ring' && <g stroke="var(--accent)" strokeWidth="2">
      <circle cx="50" cy="48" r="39" strokeDasharray="20 5 2 5" />
      {[0, 90, 180, 270].map((angle) => <path key={angle} d="M50 4v9" transform={`rotate(${angle} 50 48)`} />)}
    </g>}
    {aura === 'tangerine_burst' && <g fill="var(--coral)">
      {Array.from({ length: 12 }, (_, i) => <path key={i} d="M47 19 50 2 53 16 51 24Z" transform={`rotate(${i * 30} 50 48)`} />)}
    </g>}
    {aura === 'gold_halo' && <g stroke="var(--gold)" strokeWidth="2">
      <path d="M8 52a42 42 0 0 1 84 0M15 52a35 35 0 0 1 70 0" />
      <path d={STAR} transform="translate(9 59)" fill="var(--gold)" /><path d={STAR} transform="translate(91 59)" fill="var(--gold)" />
    </g>}
    {aura === 'apex_stars' && <g className="tide-constellation">
      <path d="m9 53 13-29 39-16 26 23 4 34-18 19" stroke="var(--accent)" strokeDasharray="2 5" />
      {([[9,53,'accent'],[22,24,'gold'],[61,8,'coral'],[87,31,'accent'],[91,65,'gold'],[73,84,'coral']] as const).map(([x,y,color]) =>
        <path key={x} d={STAR} transform={`translate(${x} ${y})`} fill={`var(--${color})`} />)}
    </g>}
  </svg>;
}

const EMBLEM: Record<Exclude<Accessory, 'none'>, string> = {
  crown: 'M2 6l5 4 5-7 5 7 5-4-2 12H4ZM5 21h14',
  laurel: 'M10 21Q2 16 3 7l4 4-1-7 4 6M14 21q8-5 7-14l-4 4 1-7-4 6',
  shades: 'M2 8h8l1 2h2l1-2h8l-2 8h-5l-2-4h-2l-2 4H4Z',
  headband: 'M2 8l17-3 1 6-17 3Zm15 5 4 4-4 2-2-5',
  wristbands: 'm3 6 6-2 3 12-6 2Zm10 2 6-2 3 12-6 2Z',
};
export function AccessoryArt({ accessory, className }: { accessory: string; className?: string }) {
  const item = preference(accessory, ACCESSORIES, 'none');
  return <svg aria-hidden viewBox="0 0 24 24" className={className} fill="none" stroke="currentColor" strokeWidth="2" strokeLinejoin="round">
    {item === 'none' ? <path d="M5 12h14" /> : <path d={EMBLEM[item]} />}
  </svg>;
}

const KIT_RGB = {
  tangerine: [1, 0.31, 0.16], obsidian: [0.22, 0.28, 0.42], gold: [0.96, 0.65, 0.05],
  platinum: [0.78, 0.84, 0.96], crimson: [0.88, 0.11, 0.28],
} as const;

function TideKitFilter({ id, kit }: { id: string; kit: keyof typeof KIT_RGB }) {
  const [r, g, b] = KIT_RGB[kit];
  return <svg width="0" height="0" style={{ position: 'absolute', pointerEvents: 'none' }} aria-hidden focusable="false">
    <defs>
      <filter id={id} x="-5%" y="-5%" width="110%" height="110%" colorInterpolationFilters="sRGB">
        <feColorMatrix in="SourceGraphic" type="matrix" result="rawMask"
          values="0 0 0 0 0  0 0 0 0 0  0 0 0 0 0  -1.8 -1.8 3.6 -0.35 0" />
        <feComponentTransfer in="rawMask" result="mask">
          <feFuncA type="gamma" amplitude="1.5" exponent="0.8" offset="0" />
        </feComponentTransfer>
        <feColorMatrix in="SourceGraphic" type="matrix" result="tinted"
          values={`0 0 ${r * 1.08} 0 0  0 0 ${g * 1.08} 0 0  0 0 ${b * 1.08} 0 0  0 0 0 1 0`} />
        <feComposite in="tinted" in2="mask" operator="in" result="maskedTinted" />
        <feMerge>
          <feMergeNode in="SourceGraphic" /><feMergeNode in="maskedTinted" />
        </feMerge>
      </filter>
    </defs>
  </svg>;
}

/** Use the versioned public PNG directly, just like the reduced-motion source in TidePicture. */
export function TideThumbnail({ src, size, className }: { src: string; size: number; className?: string }) {
  // eslint-disable-next-line @next/next/no-img-element
  return <img src={src} width={size} height={size} alt="" decoding="async" className={className} />;
}

export function TidePicture({ pose, gender = 'boy', costume, size, alt, animated = true, loading = 'eager', className = 'tide-art', filterId }: {
  pose: ArtPose; gender?: TideGender; costume?: TideCostume; size: number; alt: string; animated?: boolean; loading?: 'eager' | 'lazy'; className?: string; filterId?: string;
}) {
  const [failedSrc, setFailedSrc] = useState('');
  const png = pose === 'avatar' ? tideAvatarPath(gender, false) : tideArtPath(pose, gender, false, costume);
  const preferred = animated ? (pose === 'avatar' ? tideAvatarPath(gender, true) : tideArtPath(pose, gender, true, costume)) : png;
  return <picture>
    <source media="(prefers-reduced-motion: reduce)" srcSet={png} />
    <img src={preferred === failedSrc ? png : preferred} alt={alt} width={size} height={size} className={className}
      style={filterId ? { filter: `url(#${filterId})` } : undefined}
      loading={loading} draggable={false} decoding="async" data-pose={pose} onError={preferred === png ? undefined : () => setFailedSrc(preferred)} />
  </picture>;
}

const TAP_POSES: readonly TidePose[] = ['celebrating', 'flex', 'training', 'running'];
const COSTUME_TAP_POSES: readonly TidePose[] = ['celebrating', 'flex'];

export function TideMascot({ stage, mood = 'idle', stance, pose: preview, animated = true, size = 160, interactive = false,
  gender, costume, kit, accessory, aura, hideShadow = false, className = '', ariaLabel }: TideMascotProps) {
  const saved = tideAppearance(useSharedSettings()?.data);
  const filterId = `tide-kit-${useId().replace(/[^a-zA-Z0-9_-]/g, '')}`;
  const [cheer, setCheer] = useState(0);
  const timer = useRef<number | undefined>(undefined);
  const stageRef = useRef<HTMLButtonElement | null>(null);
  useEffect(() => () => window.clearTimeout(timer.current), []);

  const gear = accessory ?? saved.accessory;
  const resolvedKit = kit ?? saved.kit;
  const resolvedCostume = costume ?? saved.costume;
  const customCostume = resolvedCostume !== 'training';
  const tapSequence = customCostume ? COSTUME_TAP_POSES : TAP_POSES;
  const basePose = preview ?? tidePose(stage, mood, stance);
  const pose = cheer > 0 ? (tapSequence[(cheer - 1) % tapSequence.length] ?? 'celebrating') : basePose;
  const tinted = resolvedKit !== 'cobalt' && pose !== 'avatar' && resolvedCostume === 'training';
  const frame = aura ?? saved.aura;
  const label = ariaLabel ?? `Tide, your training companion, ${MASCOT_STAGES.find((s) => s.stage === stage)?.rank_title}, ${pose}`;
  const style = { '--tide-size': `${size}px` } as CSSProperties;
  const classes = `tide-stage tide-kit-${resolvedKit} ${className}`;
  const isAvatar = pose === 'avatar';
  const motionClass = !animated ? '' : isAvatar ? 'tide-live-avatar' : 'tide-live-body';
  const figureClass = `tide-figure ${motionClass} ${cheer > 0 ? 'tide-tap-cheer' : ''}`.trim();

  const onPointerMove = (e: PointerEvent<HTMLButtonElement>) => {
    if (e.pointerType !== 'mouse' || !stageRef.current) return;
    const rect = stageRef.current.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    const nx = Math.max(-1, Math.min(1, ((e.clientX - rect.left) / rect.width - 0.5) * 2));
    stageRef.current.style.setProperty('--tide-tilt-x', `${(nx * 4).toFixed(2)}px`);
    stageRef.current.style.setProperty('--tide-tilt-rot', `${(nx * 2.4).toFixed(2)}deg`);
  };
  const onPointerLeave = () => {
    if (!stageRef.current) return;
    stageRef.current.style.setProperty('--tide-tilt-x', '0px');
    stageRef.current.style.setProperty('--tide-tilt-rot', '0deg');
  };

  const art = <>
    {tinted && <TideKitFilter id={filterId} kit={resolvedKit} />}
    {frame !== 'none' && <AuraArt aura={frame} className="tide-aura" />}
    {!hideShadow && <span aria-hidden className={`tide-shadow tide-contact-shadow ${animated && !isAvatar ? 'tide-shadow-live' : ''}`.trim()} />}
    {isAvatar && <span aria-hidden className="tide-portrait-rim" />}
    <span className={interactive ? 'tide-tilt-wrap' : undefined}>
      <span key={cheer} className={figureClass}>
        <TidePicture costume={resolvedCostume} pose={pose} gender={gender ?? saved.gender} animated={animated} size={size} filterId={tinted ? filterId : undefined} alt={interactive ? '' : label} />
      </span>
    </span>
    {(gear === 'crown' || gear === 'laurel') && resolvedCostume !== 'apex_champion' && <AccessoryArt accessory={gear} className="tide-emblem tide-emblem-top" />}
    {cheer > 0 && <svg key={`spark-${cheer}`} aria-hidden className="tide-cheer-stars" viewBox="0 0 100 100">
      <path d={STAR} transform="translate(20 18)" fill="var(--accent)" /><path d={STAR} transform="translate(81 13)" fill="var(--gold)" />
      <path d={STAR} transform="translate(91 38) scale(.7)" fill="var(--coral)" />
    </svg>}
  </>;

  if (!interactive) return <span className={classes} style={style} data-stage={stage}>{art}</span>;
  return <button ref={stageRef} type="button" className={`tide-mascot-btn ${classes}`} style={style}
    aria-label={`${label}. Tap for a cheer.`}
    onPointerMove={onPointerMove} onPointerLeave={onPointerLeave} onPointerCancel={onPointerLeave}
    onClick={() => {
      playSound('tap');
      setCheer((n) => n + 1);
      window.clearTimeout(timer.current);
      timer.current = window.setTimeout(() => setCheer(0), 1600);
    }}>{art}</button>;
}

export function TideAvatar({ stage = 'rookie', mood = 'idle', size = 36, hideShadow = true, animated = true, ...props }: AppearanceProps & {
  stage?: MascotStage; mood?: MascotMood; size?: number; animated?: boolean; className?: string;
}) {
  return <TideMascot {...props} animated={animated} size={size} stage={stage} mood={mood} hideShadow={hideShadow} ariaLabel="" pose={mood === 'celebrating' ? mood : 'avatar'} />;
}
