'use client';

import { lazy, type ReactNode } from 'react';
import { usePathname } from 'next/navigation';
import { isDashboardRoute, isShellRoute } from '../lib/shell-routes';

const AppShell = lazy(() => import('./app-shell'));

export default function AppShellRouter({ children }: { children: ReactNode }) {
  const pathname = usePathname();
  return isDashboardRoute(pathname) || isShellRoute(pathname)
    ? <AppShell>{children}</AppShell>
    : <>{children}</>;
}
