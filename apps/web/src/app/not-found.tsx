import type { Metadata } from 'next';
import Link from 'next/link';
import { TidemarkMark } from '../components/ui/CadenceIcons';

export const metadata: Metadata = { title: 'Off the trail' };

const JUMPS = [
  { href: '/nutrition', label: 'Nutrition' },
  { href: '/training', label: 'Training' },
  { href: '/progress', label: 'Progress' },
  { href: '/coach', label: 'Coach' },
] as const;

/**
 * 404. Unknown paths render outside the app chrome (`ShellFrame` passes them through bare), so this is a full
 * canvas: the brand link, Tide with a compass and trail map, a condensed Electric Cobalt `404` over a tangerine
 * rule, one primary way home and four quick jumps.
 */
export default function NotFound() {
  return (
    <div className="safe-t safe-x flex min-h-dvh flex-col bg-bg text-ink">
      <header className="mx-auto flex w-full max-w-[1080px] items-center px-4 pt-5 md:px-6 lg:px-10">
        <Link href="/" aria-label="Tidemark — Today" className="inline-flex min-h-[44px] items-center gap-2 rounded-lg">
          <TidemarkMark size={26} className="shrink-0 text-ink" />
          <span className="display text-[21px] leading-none text-ink" style={{ letterSpacing: '-0.045em', fontWeight: 700 }}>
            Tidemark
          </span>
        </Link>
      </header>

      <main id="main" className="mx-auto grid w-full max-w-[920px] flex-1 grid-cols-[minmax(0,1fr)] content-center items-center gap-6 px-4 py-10 md:grid-cols-[minmax(0,1fr)_minmax(0,1.1fr)] md:gap-12 md:px-6">
        <div className="flex justify-center md:justify-end">
          <span className="tide-float inline-block">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src="/mascot/tide-lost.png" width={300} height={300} alt="Tide, your training companion, studying a trail map with a compass" draggable={false} decoding="async" className="tide-art h-auto w-[200px] sm:w-[250px] md:w-[300px]" />
          </span>
        </div>

        <div className="text-center md:text-left">
          <p className="num kin text-[104px] leading-[0.85] text-accent sm:text-[128px]" aria-hidden>
            404
          </p>
          <span aria-hidden className="mx-auto mt-3 block h-[6px] w-20 rounded-[3px] bg-coral md:mx-0" />
          <h1 className="mt-5 text-[30px] font-semibold leading-[1.05] tracking-[-0.035em] text-ink sm:text-[36px]">Off the trail</h1>
          <p className="mx-auto mt-2.5 max-w-[40ch] text-[15px] leading-snug text-ink-2 md:mx-0">Tide checked the map twice — this route doesn&apos;t exist.</p>

          <div className="mt-6 flex justify-center md:justify-start">
            <Link href="/" className="btn btn-primary btn-lg">
              Back to Today
            </Link>
          </div>

          <nav aria-label="Jump to" className="mt-6">
            <p className="eyebrow mb-2">Or jump to</p>
            <ul className="flex flex-wrap justify-center gap-2 md:justify-start">
              {JUMPS.map((jump) => (
                <li key={jump.href} className="shrink-0">
                  <Link href={jump.href} className="pill bg-elevated hover:border-accent hover:text-accent-ink">
                    {jump.label}
                  </Link>
                </li>
              ))}
            </ul>
          </nav>
        </div>
      </main>
    </div>
  );
}
