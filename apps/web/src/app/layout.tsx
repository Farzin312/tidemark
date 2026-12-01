import type { Metadata, Viewport } from 'next';
import { Barlow_Condensed, Geist, Geist_Mono } from 'next/font/google';
import { ShellFrame } from '../components/shell/ShellFrame';
import { PREFS_BOOT_SCRIPT } from '../lib/client/prefs';
import './globals.css';

/** Sans + display: one crisp upright grotesque for headings, navigation, forms and dense UI. */
const geist = Geist({ subsets: ['latin'], variable: '--font-geist', display: 'swap' });

/** Mono: tabular numerals for every kcal, gram, kg/lb, e1RM, pace, bpm, token and cost. */
const geistMono = Geist_Mono({ subsets: ['latin'], variable: '--font-geist-mono', display: 'swap' });

/** Kinetic: condensed display for the rest countdown, plate loads and PR bursts. */
const barlow = Barlow_Condensed({ subsets: ['latin'], weight: ['600', '700'], variable: '--font-barlow', display: 'swap' });

export const metadata: Metadata = {
  title: { default: 'Tidemark', template: '%s · Tidemark' },
  description: 'Self-hosted AI fitness instrument for nutrition, training, and body trends.',
  applicationName: 'Tidemark',
  manifest: '/manifest.json',
  appleWebApp: { capable: true, statusBarStyle: 'default', title: 'Tidemark' },
  icons: {
    icon: [
      { url: '/icon.svg', type: 'image/svg+xml' },
      { url: '/icon-192.png', sizes: '192x192', type: 'image/png' },
    ],
    apple: [{ url: '/apple-touch-icon.png', sizes: '180x180', type: 'image/png' }],
  },
  formatDetection: { telephone: false },
};

export const viewport: Viewport = {
  width: 'device-width',
  initialScale: 1,
  viewportFit: 'cover',
  /* Media-aware so the browser chrome matches before JS runs; the boot script then pins it to the saved theme. */
  themeColor: [
    { media: '(prefers-color-scheme: light)', color: '#f7f5f0' },
    { media: '(prefers-color-scheme: dark)', color: '#141311' },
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
