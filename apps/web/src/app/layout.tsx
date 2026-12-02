import type { Metadata, Viewport } from 'next';
import { Barlow_Condensed, Geist, Geist_Mono } from 'next/font/google';
import { ShellFrame } from '../components/shell/ShellFrame';
import { PREFS_BOOT_SCRIPT } from '../lib/client/prefs';
import './globals.css';

/** Sans + display: one crisp upright grotesque for headings, navigation, forms and dense UI. */
const geist = Geist({ subsets: ['latin'], variable: '--font-geist', display: 'swap' });

/** Mono: tabular numerals (`.num`, plain zero) for dense tables, timestamps, tokens, costs and metadata. */
const geistMono = Geist_Mono({ subsets: ['latin'], variable: '--font-geist-mono', display: 'swap' });

/**
 * Condensed athletic readouts (`.kin`): Today's hero dial numeral, the rest countdown, the elapsed clock and PR
 * callouts. The dial puts it to work on `/`, so the face is loaded with the first screen rather than sitting unused.
 */
const barlow = Barlow_Condensed({ subsets: ['latin'], weight: ['600', '700'], variable: '--font-barlow', display: 'swap' });

const DESCRIPTION = 'Fuel, train and rise with the tide. Tidemark is a self-hosted, AI-native fitness instrument for nutrition, training and body trends, with Tide, your training companion, keeping you company.';
const OG_IMAGE = { url: '/og-image.png', width: 1200, height: 630, type: 'image/png', alt: 'Tide, your training companion: an athletic cartoon fox curling a dumbbell beside the Tidemark wordmark and the line: Fuel. Train. Rise with the tide.' };

/**
 * Absolute origin for OpenGraph and Twitter image URLs, from the deployment's `CADENCE_PUBLIC_URL`. Only a
 * well-formed http(s) origin is accepted; anything else leaves `metadataBase` unset rather than emitting a
 * broken or unexpected host. Path, query and credentials are dropped.
 */
function publicBase(): URL | undefined {
  const raw = process.env.CADENCE_PUBLIC_URL?.trim();
  if (!raw) return undefined;
  try {
    const url = new URL(raw);
    if (url.protocol !== 'https:' && url.protocol !== 'http:') return undefined;
    return new URL(url.origin);
  } catch {
    return undefined;
  }
}

export const metadata: Metadata = {
  metadataBase: publicBase(),
  title: { default: 'Tidemark', template: '%s · Tidemark' },
  description: DESCRIPTION,
  applicationName: 'Tidemark',
  category: 'fitness',
  keywords: ['fitness', 'nutrition tracking', 'strength training', 'macro tracking', 'self-hosted', 'open source', 'AI coach'],
  manifest: '/manifest.json',
  appleWebApp: { capable: true, statusBarStyle: 'default', title: 'Tidemark' },
  icons: {
    icon: [
      { url: '/favicon.ico', sizes: '48x48' },
      { url: '/icon.svg', type: 'image/svg+xml', sizes: 'any' },
      { url: '/favicon-32x32.png', sizes: '32x32', type: 'image/png' },
      { url: '/icon-192.png', sizes: '192x192', type: 'image/png' },
    ],
    shortcut: [{ url: '/favicon.ico' }],
    apple: [{ url: '/apple-touch-icon.png', sizes: '180x180', type: 'image/png' }],
  },
  openGraph: {
    type: 'website',
    siteName: 'Tidemark',
    title: 'Tidemark — Fuel. Train. Rise with the tide.',
    description: DESCRIPTION,
    url: '/',
    locale: 'en_US',
    images: [OG_IMAGE],
  },
  twitter: {
    card: 'summary_large_image',
    title: 'Tidemark — Fuel. Train. Rise with the tide.',
    description: DESCRIPTION,
    images: [OG_IMAGE],
  },
  formatDetection: { telephone: false },
};

export const viewport: Viewport = {
  width: 'device-width',
  initialScale: 1,
  viewportFit: 'cover',
  /* Media-aware so the browser chrome matches before JS runs; the boot script then pins it to the saved theme. */
  themeColor: [
    { media: '(prefers-color-scheme: light)', color: '#F5F7FC' },
    { media: '(prefers-color-scheme: dark)', color: '#0B0E18' },
  ],
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html
      lang="en"
      data-theme="light"
      data-shell="atelier"
      suppressHydrationWarning
      className={`${geist.variable} ${geistMono.variable} ${barlow.variable}`}
    >
      <head>
        <script dangerouslySetInnerHTML={{ __html: PREFS_BOOT_SCRIPT }} />
      </head>
      <body>
        <a href="#main" className="sr-only focus:not-sr-only focus:fixed focus:left-3 focus:top-3 focus:z-[100] focus:rounded-full focus:bg-ink focus:px-4 focus:py-2 focus:text-bg">
          Skip to content
        </a>
        <ShellFrame>{children}</ShellFrame>
      </body>
    </html>
  );
}
