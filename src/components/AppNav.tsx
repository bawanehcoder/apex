'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';

/**
 * Top-level route switch between the Futures and Alpha scanners.
 * Rendered on both pages so users can toggle without losing state
 * (each page owns its own scanner instance + localStorage scope).
 */
export function AppNav() {
  const pathname = usePathname();
  const isAlpha = pathname?.startsWith('/alpha');

  return (
    <nav className="app-nav">
      <Link
        href="/"
        className={`app-nav-tab${!isAlpha ? ' active' : ''}`}
        prefetch={false}
      >
        <span className="app-nav-icon">◈</span>
        <span>Futures</span>
      </Link>
      <Link
        href="/alpha"
        className={`app-nav-tab${isAlpha ? ' active' : ''}`}
        prefetch={false}
      >
        <span className="app-nav-icon">✦</span>
        <span>Alpha Spot</span>
      </Link>
      <Link
        href="/stats"
        className={`app-nav-tab${pathname?.startsWith('/stats') ? ' active' : ''}`}
        prefetch={false}
      >
        <span className="app-nav-icon">∑</span>
        <span>Edge Report</span>
      </Link>
      <Link
        href="/backtest"
        className={`app-nav-tab${pathname?.startsWith('/backtest') ? ' active' : ''}`}
        prefetch={false}
      >
        <span className="app-nav-icon">⟳</span>
        <span>Backtest</span>
      </Link>
    </nav>
  );
}
