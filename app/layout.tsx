import { Suspense } from 'react';
import type { Metadata, Viewport } from 'next';
import { Noto_Serif, Philosopher } from 'next/font/google';
import './tokens.css';
import './globals.css';
import './turshilt-design.css';
import './typography.css';
import './mvp.css';
import './profile/profile.css';
import './tree-3d.css';
import './family-map.css';
import './mobile-polish.css';
import './discovery.css';
import './mobile-shell.css';
import './editorial-polish.css';
import './mongol-heritage-theme.css';
import AppShellRouter from '../components/app-shell-router';
import { BackendWakingBanner } from '../components/backend-waking-banner';
import { InstallAppProvider } from '../components/install-app';
import { BRAND_THEME_COLOR } from '../lib/theme-tokens';

const philosopher = Philosopher({
  subsets: ['cyrillic', 'latin'],
  weight: ['400', '700'],
  variable: '--font-philosopher',
  display: 'swap',
  preload: false,
});

const notoSerif = Noto_Serif({
  subsets: ['cyrillic', 'latin'],
  weight: ['400', '700'],
  variable: '--font-noto-serif',
  display: 'swap',
  preload: false,
});

const THEME_INIT_SCRIPT = `(function(){try{var valid={mn:1,blue:1,ger:1,dark:1,paper:1};var raw=localStorage.getItem('gth')||localStorage.getItem('guulin-theme')||'mn';var th=valid[raw]?raw:(raw==='dark'||raw==='obsidian'||raw==='deep-purple'||raw==='khush'?'dark':'mn');document.documentElement.dataset.th=th;document.documentElement.setAttribute('data-theme',th==='dark'?'dark':'light');}catch(e){document.documentElement.dataset.th='mn';document.documentElement.setAttribute('data-theme','light');}})();`;

function resolveMetadataBase(): URL {
  const raw = process.env.NEXT_PUBLIC_SITE_URL?.trim();
  if (raw) {
    try {
      return new URL(raw);
    } catch {
      // Fall back to default staging host when malformed.
    }
  }
  return new URL('https://guulingiinhan.bid');
}

export const metadata: Metadata = {
  metadataBase: resolveMetadataBase(),
  title: 'ГУУЛИНГИЙНХАН — Ургийн мод',
  description: 'Эцэг өвгөдийнхөө уг гарвал, ургийн мод, намтар, түүх болон гэр бүлийн дурсамжаа үеийн үед хадгалах хувийн өвийн сан.',
  manifest: '/manifest.webmanifest',
  appleWebApp: { capable: true, statusBarStyle: 'default', title: 'Гуулингийнхан' },
  icons: {
    icon: [
      { url: '/guulingiinhan-forest.svg', type: 'image/svg+xml' },
      { url: '/icons/app-192.png', sizes: '192x192', type: 'image/png' },
    ],
    apple: '/icons/apple-touch-icon.png',
  },
  openGraph: {
    type: 'website',
    locale: 'mn_MN',
    siteName: 'ГУУЛИНГИЙНХАН',
    title: 'ГУУЛИНГИЙНХАН — Монгол ургийн мод ба өвийн сан',
    description: 'Эцэг өвгөдийнхөө уг гарвал, ургийн мод, намтар, түүх болон гэр бүлийн нандин дурсамжаа үеийн үед хадгалъя.',
    images: [
      {
        url: '/heritage-steppe.webp',
        width: 1200,
        height: 630,
        alt: 'ГУУЛИНГИЙНХАН — Ургийн мод',
      },
    ],
  },
  twitter: {
    card: 'summary_large_image',
    title: 'ГУУЛИНГИЙНХАН — Монгол ургийн мод ба өвийн сан',
    description: 'Эцэг өвгөдийнхөө уг гарвал, ургийн мод, намтар, түүх болон гэр бүлийн нандин дурсамжаа үеийн үед хадгалъя.',
    images: ['/heritage-steppe.webp'],
  },
};

export const viewport: Viewport = {
  width: 'device-width',
  initialScale: 1,
  viewportFit: 'cover',
  themeColor: BRAND_THEME_COLOR,
};

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return (
    <html
      lang="mn"
      className={`${philosopher.variable} ${notoSerif.variable}`}
      suppressHydrationWarning
    >
      <head>
        <script dangerouslySetInnerHTML={{ __html: THEME_INIT_SCRIPT }} />
      </head>
      <body>
        <BackendWakingBanner />
        <Suspense
          fallback={
            <div
              role="status"
              style={{
                minHeight: '100dvh',
                display: 'grid',
                placeItems: 'center',
                background: 'var(--bg)',
                color: 'var(--gt)',
                fontSize: 14,
              }}
            >
              Уншиж байна…
            </div>
          }
        >
          <InstallAppProvider><AppShellRouter>{children}</AppShellRouter></InstallAppProvider>
        </Suspense>
      </body>
    </html>
  );
}
