export function isShellRoute(pathname: string) {
  return (
    pathname === '/families' ||
    pathname.startsWith('/families/') ||
    pathname === '/search' || pathname === '/relationships' ||
    pathname === '/people' ||
    pathname.startsWith('/people/') ||
    pathname === '/tree' ||
    pathname.startsWith('/tree/') ||
    pathname === '/community' ||
    pathname.startsWith('/community/') ||
    pathname === '/news' ||
    pathname === '/stories' ||
    pathname.startsWith('/stories/') ||
    pathname === '/memories' ||
    pathname.startsWith('/memories/') ||
    pathname === '/archives' ||
    pathname.startsWith('/archives/') ||
    pathname === '/activities' ||
    pathname.startsWith('/activities/') ||
    pathname === '/chat' ||
    pathname.startsWith('/chat/') ||
    pathname === '/settings' ||
    pathname.startsWith('/settings/') ||
    pathname === '/account/security' ||
    pathname === '/profile' ||
    pathname.startsWith('/profile/')
  );
}

export function isDashboardRoute(pathname: string) {
  return pathname === '/dashboard' || pathname.startsWith('/dashboard/');
}
