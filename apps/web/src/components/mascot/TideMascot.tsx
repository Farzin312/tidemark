'use client';

/**
 * Tide: Tidemark's athletic Fox/Shiba training companion, drawn as studio-illustrated poses in
 * `public/mascot/` (512 × 512 PNGs on a transparent canvas).
 *
 * The pose follows Tide's mood first, then the stage: strong training stances flex, celebrations cheer, training
 * moods lift, fueling moods drink, and everything else is the friendly idle wave. Interactive Tide hops on a tap
 * and throws flat cobalt / gold / tangerine 4-point stars. All motion is CSS under
 * `prefers-reduced-motion: no-preference` (see `globals.css`), so reduced-motion visitors see a still Tide.
 */
import type { MascotMood, MascotStage, TrainingStance } from '@cadence/domain';
import { useEffect, useRef, useState, type CSSProperties, type JSX } from 'react';
import { playSound } from '../../lib/client/sound';

export interface TideMascotProps {
  stage: MascotStage;
  mood?: MascotMood;
  stance?: TrainingStance;
  size?: number;
  interactive?: boolean;
  /** Accepted for older call sites; the illustrated poses carry no medal pins. */
  badgeMedals?: string[];
  className?: string;
  ariaLabel?: string;
}

export type TidePose = 'idle' | 'flex' | 'celebrating' | 'training' | 'fueling';

const POSE_SRC: Record<TidePose | 'lost' | 'avatar', string> = {
  idle: '/mascot/tide-idle.png',
  flex: '/mascot/tide-flex.png',
  celebrating: '/mascot/tide-celebrating.png',
  training: '/mascot/tide-training.png',
  fueling: '/mascot/tide-fueling.png',
  lost: '/mascot/tide-lost.png',
  avatar: '/mascot/tide-avatar.png',
};

/** Public paths of Tide's artwork, for route screens (loading, not-found, error) that place a pose directly. */
export const TIDE_ART = POSE_SRC;

const STAGE_NAME: Record<MascotStage, string> = {
  rookie: 'Tide Rookie',
  steady: 'Steady Tide',
  forged: 'Iron Forged',
  vanguard: 'Tide Vanguard',
  titan: 'Tide Titan',
  apex: 'Apex Tide',
};

const MOOD_NAME: Record<MascotMood, string> = {
  idle: 'ready',
  celebrating: 'celebrating',
  training: 'training',
  fueling: 'fueling up',
  encouraging: 'cheering you on',
  strong_bulk: 'flexing',
};

const COMPANION = 'Tide, your training companion';

/** Picks the illustrated pose for a stage, mood and stance. A live cheer always celebrates. */
export function tidePose(stage: MascotStage, mood: MascotMood = 'idle', stance: TrainingStance = 'balanced', cheering = false): TidePose {
  if (cheering) return 'celebrating';
  if (mood === 'strong_bulk' || stance === 'lean_mass' || (stage === 'titan' && mood === 'idle')) return 'flex';
  if (mood === 'celebrating' || (stage === 'apex' && mood === 'idle')) return 'celebrating';
  if (mood === 'training' || (mood === 'idle' && (stage === 'forged' || stage === 'vanguard'))) return 'training';
  if (mood === 'fueling') return 'fueling';
  return 'idle';
}

/** Older call sites still pass the retired species name in their labels; Tide is a Fox/Shiba, so it is rewritten. */
const RETIRED_SPECIES = /\b(?:Tide the )?ot{2}er\b/gi;
function companionLabel(label: string): string {
  return label.replace(RETIRED_SPECIES, COMPANION);
}

/** Flat 4-point star on a 24 × 24 grid. */
const STAR = 'M12 1.5 L14.6 9.4 L22.5 12 L14.6 14.6 L12 22.5 L9.4 14.6 L1.5 12 L9.4 9.4 Z';

/** Where each cheer sparkle sits (percent of Tide's box) and which way it flies. */
const SPARKS: readonly { x: number; y: number; dx: number; dy: number; s: number; fill: string }[] = [
  { x: 14, y: 22, dx: -14, dy: -16, s: 0.15, fill: 'var(--accent)' },
  { x: 80, y: 16, dx: 14, dy: -18, s: 0.13, fill: 'var(--gold-bright)' },
  { x: 6, y: 52, dx: -18, dy: -4, s: 0.1, fill: 'var(--coral)' },
  { x: 88, y: 48, dx: 18, dy: -6, s: 0.12, fill: 'var(--accent)' },
  { x: 30, y: 6, dx: -6, dy: -18, s: 0.09, fill: 'var(--coral)' },
  { x: 64, y: 4, dx: 8, dy: -20, s: 0.11, fill: 'var(--gold-bright)' },
];

export function TideMascot({ stage, mood = 'idle', stance = 'balanced', size = 160, interactive = false, className, ariaLabel }: TideMascotProps): JSX.Element {
  const [cheer, setCheer] = useState(0);
  const [cheering, setCheering] = useState(false);
  const timer = useRef<number | null>(null);
  useEffect(
    () => () => {
      if (timer.current !== null) window.clearTimeout(timer.current);
    },
    [],
  );

  const pose = tidePose(stage, mood, stance, cheering);
  const label = ariaLabel ? companionLabel(ariaLabel) : `${COMPANION}, ${STAGE_NAME[stage]}, ${MOOD_NAME[mood]}`;
  const large = size >= 96;

  const img = (
    // eslint-disable-next-line @next/next/no-img-element
    <img
      src={POSE_SRC[pose]}
      width={size}
      height={size}
      alt={interactive ? '' : label}
      draggable={false}
      decoding="async"
      data-pose={pose}
      className={['tide-art', !interactive && !large && className].filter(Boolean).join(' ')}
      style={interactive ? { width: size, height: size } : undefined}
    />
  );

  if (!interactive) {
    // Large displays float gently; the caller's sizing classes go on the floating frame.
    return large ? <span className={['tide-float inline-block', className].filter(Boolean).join(' ')}>{img}</span> : img;
  }

  const onCheer = () => {
    playSound('tap');
    setCheer((n) => n + 1);
    setCheering(true);
    if (timer.current !== null) window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => setCheering(false), 900);
  };

  return (
    <button
      type="button"
      onClick={onCheer}
      aria-label={`${label}. Tap for a cheer.`}
      className={`tide-mascot-btn tide-stage${className ? ` ${className}` : ''}`}
      style={{ width: size, height: size }}
    >
      <span className={large && !cheering ? 'tide-float block' : 'block'}>
        <span key={cheer} className={cheer > 0 ? 'tide-hop-once block' : 'block'}>
          {img}
        </span>
      </span>
      {SPARKS.map((spark, i) => {
        const px = Math.max(10, Math.round(size * spark.s));
        const style = {
          left: `${spark.x}%`,
          top: `${spark.y}%`,
          width: px,
          height: px,
          '--dx': `${spark.dx}px`,
          '--dy': `${spark.dy}px`,
        } as CSSProperties;
        return (
          <svg key={`${cheer}-${i}`} viewBox="0 0 24 24" aria-hidden focusable="false" className="tide-spark" data-on={cheering} style={style}>
            <path d={STAR} fill={spark.fill} />
          </svg>
        );
      })}
    </button>
  );
}

/**
 * Tide's round portrait for navigation, cards and list rows. `tide-avatar.png` already carries its cobalt disc
 * and tangerine ring, so it is drawn bare (no second border). A celebrating Tide swaps to the cheering pose on a
 * cobalt disc with a gold spark.
 */
export function TideAvatar({ stage = 'rookie', mood = 'idle', size = 36, className }: { stage?: MascotStage; mood?: MascotMood; size?: number; className?: string }): JSX.Element {
  if (mood === 'celebrating') {
    const spark = Math.max(9, Math.round(size * 0.32));
    return (
      <span aria-hidden data-stage={stage} className={['relative inline-block shrink-0', className].filter(Boolean).join(' ')} style={{ width: size, height: size }}>
        <span className="block h-full w-full overflow-hidden rounded-full" style={{ background: 'var(--accent)', boxShadow: 'inset 0 0 0 2px var(--coral)' }}>
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={POSE_SRC.celebrating} width={size} height={size} alt="" draggable={false} decoding="async" className="tide-art h-full w-full scale-[1.18] object-cover object-top" />
        </span>
        <svg viewBox="0 0 24 24" focusable="false" className="absolute" style={{ right: -spark * 0.2, top: -spark * 0.2, width: spark, height: spark }}>
          <path d={STAR} fill="var(--gold-bright)" />
        </svg>
      </span>
    );
  }
  return (
    // eslint-disable-next-line @next/next/no-img-element
    <img
      src={POSE_SRC.avatar}
      width={size}
      height={size}
      alt=""
      aria-hidden
      draggable={false}
      decoding="async"
      data-stage={stage}
      className={['tide-art shrink-0 rounded-full', className].filter(Boolean).join(' ')}
      style={{ width: size, height: size }}
    />
  );
}
