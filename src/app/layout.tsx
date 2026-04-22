import type { Metadata } from 'next';
import './globals.css';

export const metadata: Metadata = {
  title: 'APEX HUNTER — Futures Scanner',
  description: 'Quantitative scanner for Binance USDT-M perpetual futures.',
  manifest: '/manifest.webmanifest',
  themeColor: '#06b6d4',
  icons: {
    icon: '/icon.svg',
    apple: '/icon.svg',
  },
  appleWebApp: {
    capable: true,
    title: 'Apex Hunter',
    statusBarStyle: 'black-translucent',
  },
};

// Inline script: resolve the theme before first paint so there's no FOUC
// and dark/light doesn't flip visibly on hydration.
const themeBootstrap = `
(function() {
  try {
    var saved = localStorage.getItem('apex.theme');
    var t = (saved === 'light' || saved === 'dark')
      ? saved
      : (window.matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark');
    document.documentElement.setAttribute('data-theme', t);
  } catch (e) {
    document.documentElement.setAttribute('data-theme', 'dark');
  }
})();
`;

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" dir="ltr" data-theme="dark" suppressHydrationWarning>
      <head>
        <link rel="preconnect" href="https://fonts.googleapis.com" />
        <link rel="preconnect" href="https://fonts.gstatic.com" crossOrigin="anonymous" />
        <link
          href="https://fonts.googleapis.com/css2?family=Manrope:wght@400;500;600;700;800&family=IBM+Plex+Sans+Arabic:wght@400;500;600;700&family=JetBrains+Mono:wght@400;500;600;700&display=swap"
          rel="stylesheet"
        />
        <script dangerouslySetInnerHTML={{ __html: themeBootstrap }} />
      </head>
      <body>{children}</body>
    </html>
  );
}
