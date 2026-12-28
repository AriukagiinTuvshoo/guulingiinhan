'use client';

import type { LucideIcon } from 'lucide-react';
import {
  Archive,
  Bell,
  BookOpen,
  CalendarDays,
  GitFork,
  Globe2,
  Newspaper,
  Home,
  LogOut,
  Menu,
  MessageSquare,
  Settings,
  Search,
  ShieldCheck,
  TreeDeciduous,
  UserRound,
  Users,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react';
import Link from 'next/link';
import { createContext, ReactNode, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { ApiError, api, AuthBootstrap, Family, invalidateApiCache, primeApiCache, User, PersonProfile } from '../lib/api';
import ProfilePhoto from './profile-photo';
import { PHOTO_CHANGED_EVENT, type PhotoChange } from '../lib/image-upload';
import { needsExplicitFamily, resolveFamilyScope } from '../lib/family-scope';
import { isDashboardRoute, isShellRoute } from '../lib/shell-routes';
import { FamilyContext } from './family-context';
import { useDialogFocus } from './use-dialog-focus';
import SharedDonationBanner from './shared-donation-banner';
import { InstallAppButton } from './install-app';
import { ThemePicker } from './theme-picker';
import { FamilyChatDrawer } from './family-chat-drawer';

type NavItem = {
  key: 'dashboard' | 'community' | 'news' | 'tree' | 'people' | 'stories' | 'memories' | 'archives' | 'activities' | 'chat' | 'settings' | 'search' | 'relationships';
  label: string;
  description: string;
  icon: LucideIcon;
  path: string;
  needsFamily: boolean;
};

const NAV_ITEMS: NavItem[] = [
  { key: 'dashboard', label: 'Нүүр', description: 'Гэр бүлийн тойм', icon: Home, path: '/dashboard', needsFamily: false },
  { key: 'community', label: 'Түүх ба Өв', description: 'Түүх, дурсамж, архив нэг дор', icon: BookOpen, path: '/community', needsFamily: false },
  { key: 'news', label: 'Мэдээ', description: 'Гуулингийнхны мэдэгдэл', icon: Bell, path: '/news', needsFamily: false },
  { key: 'tree', label: 'Удмын мод', description: 'Үндсэн удам · Манай гэр бүл', icon: GitFork, path: '/tree', needsFamily: false },
  { key: 'people', label: 'Гишүүд', description: 'Урилга ба миний бүртгэл', icon: Users, path: '/people', needsFamily: true },
  { key: 'search', label: 'Хайлт', description: 'Гэр бүлийн сангаас хайх', icon: Search, path: '/search', needsFamily: true },
  { key: 'relationships', label: 'Хамаарал', description: 'Хоёр хүний холбооны зам', icon: GitFork, path: '/relationships', needsFamily: true },
  { key: 'stories', label: 'Манай түүх', description: 'Түүх, үйл явдлууд', icon: BookOpen, path: '/stories', needsFamily: true },
  { key: 'memories', label: 'Дурсамж', description: 'Хадгалсан дурсамж', icon: Globe2, path: '/memories', needsFamily: true },
  { key: 'archives', label: 'Архив', description: 'Гэр бүлийн баримт', icon: Archive, path: '/archives', needsFamily: true },
  { key: 'activities', label: 'Сан ба уулзалт', description: 'Хандив, арга хэмжээ', icon: CalendarDays, path: '/activities', needsFamily: true },
  { key: 'chat', label: 'Зурвас', description: 'Гэр бүлийн яриа', icon: MessageSquare, path: '/chat', needsFamily: true },
  { key: 'settings', label: 'Тохиргоо', description: 'Аккаунт ба аюулгүй байдал', icon: Settings, path: '/settings', needsFamily: false },
];

const NAV_GROUPS: { label: string; keys: NavItem['key'][] }[] = [
  { label: 'УДАМ', keys: ['dashboard', 'tree', 'people', 'relationships'] },
  { label: 'ГЭР БҮЛ', keys: ['community', 'news', 'activities', 'chat'] },
  { label: 'АККАУНТ', keys: ['settings'] },
];

function activeKey(pathname: string): NavItem['key'] | null {
  if (pathname === '/search') return 'search';
  if (pathname === '/relationships') return 'relationships';
  if (isDashboardRoute(pathname)) return 'dashboard';
  if (pathname === '/tree' || pathname.startsWith('/tree/')) return 'tree';
  if (pathname === '/community' || pathname.startsWith('/community/')) return 'community';
  if (pathname === '/news') return 'news';
  if (pathname === '/people' || pathname.startsWith('/people/')) return 'people';
  if (pathname === '/stories' || pathname.startsWith('/stories/')) return 'stories';
  if (pathname === '/memories' || pathname.startsWith('/memories/')) return 'memories';
  if (pathname === '/archives' || pathname.startsWith('/archives/')) return 'archives';
  if (pathname === '/activities' || pathname.startsWith('/activities/')) return 'activities';
  if (pathname === '/chat' || pathname.startsWith('/chat/')) return 'chat';
  if (
    pathname === '/settings' ||
    pathname.startsWith('/settings/') ||
    pathname === '/account/security'
  ) {
    return 'settings';
  }
  return null;
}

function familyHref(path: string, familyId: string | null) {
  if (!familyId) return path;
  return path + '?family=' + encodeURIComponent(familyId);
}

export type AppShellContextValue = {
  user: User | null;
  families: Family[];
  familyId: string;
  currentFamily: Family | null;
  contextLoading: boolean;
  contextLoaded: boolean;
  contextError: string;
};

const AppShellContext = createContext<AppShellContextValue | null>(null);

type PublishedNotice = { id: string; title: string; body: string };

function playNotificationChime(context: AudioContext) {
  const start = context.currentTime;
  [784, 988].forEach((frequency, index) => {
    const oscillator = context.createOscillator();
    const gain = context.createGain();
    const noteStart = start + index * 0.12;
    oscillator.type = 'sine';
    oscillator.frequency.value = frequency;
    gain.gain.setValueAtTime(0.0001, noteStart);
    gain.gain.exponentialRampToValueAtTime(0.08, noteStart + 0.025);
    gain.gain.exponentialRampToValueAtTime(0.0001, noteStart + 0.28);
    oscillator.connect(gain);
    gain.connect(context.destination);
    oscillator.start(noteStart);
    oscillator.stop(noteStart + 0.3);
  });
}

function NotificationBell({ userId, closeSignal, onOpen }: { userId: string; closeSignal: boolean; onOpen(): void }) {
  const [notices, setNotices] = useState<PublishedNotice[]>([]);
  const [readIds, setReadIds] = useState<Set<string>>(new Set());
  const [open, setOpen] = useState(false);
  const [soundEnabled, setSoundEnabled] = useState(false);
  const [loadError, setLoadError] = useState(false);
  const latestId = useRef<string | null>(null);
  const initialized = useRef(false);
  const audioContext = useRef<AudioContext | null>(null);
  const soundEnabledRef = useRef(false);
  const panelRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => () => {
    const context = audioContext.current;
    audioContext.current = null;
    if (context && context.state !== 'closed') {
      void context.close().catch(() => undefined);
    }
  }, [userId]);

  useEffect(() => {
    let active = true;
    initialized.current = false;
    latestId.current = null;
    soundEnabledRef.current = false;
    setOpen(false);
    setNotices([]);
    setLoadError(false);
    try {
      const storedRead = window.localStorage.getItem(`announcement-read:${userId}`);
      const parsed = storedRead ? JSON.parse(storedRead) : [];
      setReadIds(new Set(Array.isArray(parsed) ? parsed.filter((id): id is string => typeof id === 'string') : []));
      setSoundEnabled(window.localStorage.getItem(`announcement-sound:${userId}`) === '1');
      soundEnabledRef.current = window.localStorage.getItem(`announcement-sound:${userId}`) === '1';
    } catch {
      setReadIds(new Set());
      setSoundEnabled(false);
    }

    const load = async () => {
      try {
        const rows = await api<PublishedNotice[]>('/announcements?limit=8');
        if (!active) return;
        const newLatestId = rows[0]?.id ?? null;
        if (initialized.current && newLatestId && newLatestId !== latestId.current && soundEnabledRef.current && audioContext.current) {
          const context = audioContext.current;
          void context.resume().then(() => {
            if (active && audioContext.current === context) playNotificationChime(context);
          }).catch(() => undefined);
        }
        latestId.current = newLatestId;
        initialized.current = true;
        setNotices(rows);
        setLoadError(false);
      } catch {
        if (active) setLoadError(true);
      }
    };

    void load();
    const interval = window.setInterval(() => {
      if (document.visibilityState === 'visible') void load();
    }, 60_000);
    return () => { active = false; window.clearInterval(interval); };
  }, [userId]);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: MouseEvent) => {
      if (!panelRef.current?.contains(event.target as Node)) setOpen(false);
    };
    const onKeyDown = (event: KeyboardEvent) => { if (event.key === 'Escape') setOpen(false); };
    document.addEventListener('mousedown', onPointerDown);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('mousedown', onPointerDown);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [open]);

  useEffect(() => { if (closeSignal) setOpen(false); }, [closeSignal]);
  const unreadCount = notices.filter((notice) => !readIds.has(notice.id)).length;

  function markVisibleRead() {
    const next = new Set([...readIds, ...notices.map((notice) => notice.id)]);
    setReadIds(next);
    try { window.localStorage.setItem(`announcement-read:${userId}`, JSON.stringify([...next].slice(-50))); } catch { /* storage is optional */ }
  }

  function toggleSound() {
    const next = !soundEnabled;
    setSoundEnabled(next);
    soundEnabledRef.current = next;
    try { window.localStorage.setItem(`announcement-sound:${userId}`, next ? '1' : '0'); } catch { /* storage is optional */ }
    if (!next) return;
    try {
      const context = audioContext.current ?? new AudioContext();
      audioContext.current = context;
      void context.resume().then(() => playNotificationChime(context)).catch(() => undefined);
    } catch { /* Web Audio may be unavailable */ }
  }

  return <div className="app-shell__notifications" ref={panelRef}>
    <button
      type="button"
      className="app-shell__notification-button"
      aria-label={unreadCount ? `Мэдэгдэл, уншаагүй ${unreadCount}` : 'Мэдэгдэл'}
      aria-expanded={open}
      aria-controls="app-shell-notification-panel"
      onClick={() => {
        const next = !open;
        setOpen(next);
        if (next) { onOpen(); markVisibleRead(); }
        if (soundEnabledRef.current) {
          try {
            const context = audioContext.current ?? new AudioContext();
            audioContext.current = context;
            void context.resume().catch(() => undefined);
          } catch { /* Web Audio may be unavailable */ }
        }
      }}
    >
      <Bell size={18} aria-hidden="true" />
      {unreadCount > 0 && <span className="app-shell__notification-count" aria-hidden="true">{unreadCount > 9 ? '9+' : unreadCount}</span>}
    </button>
    {open && <section id="app-shell-notification-panel" className="app-shell__notification-panel" role="dialog" aria-label="Мэдэгдлийн төв">
      <header><div><strong>Мэдэгдэл</strong><small>{unreadCount ? `${unreadCount} уншаагүй` : notices.length ? 'Бүх мэдээг уншсан' : 'Шинэ мэдээ алга'}</small></div><button type="button" aria-label={`Хонхны дууг ${soundEnabled ? 'унтраах' : 'асаах'}`} onClick={toggleSound}>{soundEnabled ? <Volume2 size={16} /> : <VolumeX size={16} />}</button><button type="button" aria-label="Мэдэгдлийг хаах" onClick={() => setOpen(false)}><X size={18} /></button></header>
      {loadError && <p className="app-shell__notification-state" role="status">Мэдээг түр ачаалж чадсангүй. <button type="button" onClick={() => window.location.reload()}>Дахин ачаалах</button></p>}
      {!loadError && notices.length === 0 && <p className="app-shell__notification-state">Одоогоор шинэ мэдээ алга.</p>}
      <ul>{notices.map((notice) => <li key={notice.id}>
        <Link href="/news" onClick={() => { markVisibleRead(); setOpen(false); }}>
          <strong>{notice.title}</strong><span>{notice.body}</span>
        </Link>
      </li>)}</ul>
      <Link className="app-shell__notification-all" href="/news" onClick={() => setOpen(false)}>Бүх мэдээ харах →</Link>
    </section>}
  </div>;
}

export function useAppShellContext() {
  const context = useContext(AppShellContext);
  if (!context) throw new Error('useAppShellContext must be used inside AppShell');
  return context;
}

export default function AppShell({ children }: { children: ReactNode }) {
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const router = useRouter();
  const shouldRenderShell = isDashboardRoute(pathname) || isShellRoute(pathname);
  const requestedFamilyId = searchParams.get('family') ?? '';

  const [user, setUser] = useState<User | null>(null);
  const [isGlobalAdmin, setIsGlobalAdmin] = useState(false);
  const [families, setFamilies] = useState<Family[]>([]);
  const [familyId, setFamilyId] = useState('');
  const [contextLoading, setContextLoading] = useState(false);
  const [contextLoaded, setContextLoaded] = useState(false);
  const [contextError, setContextError] = useState('');
  const [mobileOpen, setMobileOpen] = useState(false);
  const [accountOpen, setAccountOpen] = useState(false);
  const [logoutBusy, setLogoutBusy] = useState(false);
  const [familySwitching, setFamilySwitching] = useState(false);

  const menuButtonRef = useRef<HTMLButtonElement | null>(null);
  const firstNavRef = useRef<HTMLAnchorElement | null>(null);
  const accountRef = useRef<HTMLDivElement | null>(null);
  const contextRequestRef = useRef(0);
  const scopedFamilyId = contextLoaded && !contextLoading
    ? resolveFamilyScope(families, requestedFamilyId, needsExplicitFamily(pathname, searchParams.has('person'))).id
    : '';

  const currentFamily = useMemo(
    () => families.find((family) => family.id === scopedFamilyId) ?? null,
    [families, scopedFamilyId],
  );

  const [delegatedFamily, setDelegatedFamily] = useState('');
  const activeId = currentFamily?.id;
  const isOwner = currentFamily?.role === 'owner';
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    setDelegatedFamily('');
    if (activeId && !isGlobalAdmin && !isOwner) {
      void api<{ scopes: string[] }>(`/families/${encodeURIComponent(activeId)}/admin-access`, { signal })
        .then(({ scopes }) => { if (!signal.aborted && scopes.length) setDelegatedFamily(activeId); })
        .catch(() => { /* Leave privileged navigation hidden when access is unknown. */ });
    }
    return () => controller.abort();
  }, [activeId, isGlobalAdmin, isOwner]);
  const canManage = isGlobalAdmin || isOwner || Boolean(activeId && delegatedFamily === activeId);

  // The signed-in person's portrait is their visible identity throughout the app.
  // A profile being viewed or edited by an admin must never become their avatar.
  const portraitIdentity = user?.person_id && currentFamily
    ? `/families/${currentFamily.id}/persons/${user.person_id}` : '';
  const portraitScope = `${user?.id ?? ''}:${portraitIdentity}`;
  const [ownPortrait, setOwnPortrait] = useState<{ identity: string; url: string | null } | null>(null);
  useEffect(() => {
    if (!shouldRenderShell || !portraitIdentity) return;
    let active = true;
    let controller: AbortController;
    const refresh = () => {
      controller?.abort();
      controller = new AbortController();
      const signal = controller.signal;
      void api<PersonProfile>(portraitIdentity, { signal })
        .then(person => {
          if (active && !signal.aborted) setOwnPortrait({ identity: portraitScope, url: person.profile_photo_url ?? null });
        })
        .catch(() => {
          if (active && !signal.aborted) setOwnPortrait({ identity: portraitScope, url: null });
        });
    };
    const changed = (event: Event) => {
      const detail = (event as CustomEvent<PhotoChange>).detail;
      if (detail?.endpoint === `${portraitIdentity}/profile-photo`) {
        setOwnPortrait({
          identity: portraitScope,
          url: detail.hasPhoto ? (detail.url || `${detail.endpoint}?v=${Date.now()}`) : null,
        });
      }
    };
    refresh();
    window.addEventListener(PHOTO_CHANGED_EVENT, changed);
    return () => { active = false; controller?.abort(); window.removeEventListener(PHOTO_CHANGED_EVENT, changed); };
  }, [shouldRenderShell, portraitIdentity, portraitScope]);
  const headerPhoto = ownPortrait?.identity === portraitScope && ownPortrait.url
    ? ownPortrait.url : user?.profile_photo_url;

  const retryContext = useCallback(async () => {
    const requestId = ++contextRequestRef.current;
    setContextLoading(true);
    setContextLoaded(false);
    setContextError('');
    setUser(null);
    setIsGlobalAdmin(false);
    setFamilies([]);
    setFamilyId('');
    try {
      const boot = await api<AuthBootstrap>('/auth/bootstrap').catch((err: unknown) => {
        if (err instanceof ApiError && err.status === 404) return null;
        throw err;
      });
      if (boot) {
        if (requestId !== contextRequestRef.current) return;
        primeApiCache('/auth/me', boot.user);
        primeApiCache('/families', boot.families);
        for (const fam of boot.families) {
          primeApiCache('/families/' + encodeURIComponent(fam.id), fam);
        }
        setUser(boot.user);
        setFamilies(boot.families);
        setIsGlobalAdmin(Boolean(boot.is_global_admin));
        setContextLoaded(true);
      } else {
        const [me, familyData] = await Promise.all([
          api<User>('/auth/me'),
          api<Family[]>('/families'),
        ]);
        if (requestId !== contextRequestRef.current) return;
        setUser(me);
        setFamilies(familyData);
        setContextLoaded(true);
        void api('/admin/me')
          .then(() => {
            if (requestId === contextRequestRef.current) setIsGlobalAdmin(true);
          })
          .catch(() => {
            if (requestId === contextRequestRef.current) setIsGlobalAdmin(false);
          });
      }
    } catch (cause) {
      if (cause instanceof ApiError && cause.status === 401) {
        setUser(null);
        setFamilies([]);
        setFamilyId('');
        setContextLoaded(true);
        if (typeof window !== 'undefined') {
          window.location.replace('/login');
        } else {
          router.replace('/login');
        }
        return;
      }
      if (requestId !== contextRequestRef.current) return;
      setContextError(
        cause instanceof Error ? cause.message : 'Гэр бүлийн орчныг ачаалж чадсангүй.',
      );
      setIsGlobalAdmin(false);
      setContextLoaded(true);
    } finally {
      if (requestId === contextRequestRef.current) setContextLoading(false);
    }
  }, [router]);

  useEffect(() => {
    if (!shouldRenderShell || !user?.id) return;
    let active = true;
    const refreshPhoto = (event: Event) => {
      const detail = (event as CustomEvent<PhotoChange>).detail;
      if (!detail?.endpoint) return;
      if (detail.endpoint === '/auth/me/photo') {
        invalidateApiCache('/auth/');
        if (active) {
          setUser((prev) =>
            prev
              ? {
                  ...prev,
                  profile_photo_url: detail.hasPhoto ? (detail.url || `/auth/me/photo?v=${Date.now()}`) : null,
                }
              : prev,
          );
        }
        return;
      }
      if (detail.endpoint.includes('/profile-photo') && !user?.person_id) {
        invalidateApiCache('/auth/');
        void api<User>('/auth/me').then((current) => {
          if (active) setUser(current);
        }).catch(() => undefined);
      }
    };
    const refreshUser = (event: Event) => {
      const updated = (event as CustomEvent<User>).detail;
      invalidateApiCache('/auth/');
      if (updated && typeof updated.display_name === 'string') {
        if (active) setUser((prev) => (prev ? { ...prev, ...updated } : updated));
      } else {
        void api<User>('/auth/me').then(current => { if (active) setUser(current); }).catch(() => undefined);
      }
    };
    window.addEventListener('guulingiinhan:photo-changed', refreshPhoto);
    window.addEventListener('guulingiinhan:user-updated', refreshUser);
    return () => {
      active = false;
      window.removeEventListener('guulingiinhan:photo-changed', refreshPhoto);
      window.removeEventListener('guulingiinhan:user-updated', refreshUser);
    };
  }, [shouldRenderShell, user?.id]);

  useEffect(() => {
    if (!shouldRenderShell) {
      setContextLoading(false);
      setContextLoaded(false);
      setContextError('');
      setUser(null);
      setIsGlobalAdmin(false);
      setFamilies([]);
      setFamilyId('');
      setMobileOpen(false);
      setAccountOpen(false);
      return;
    }

    if (contextLoaded || contextLoading) return;
    void retryContext();
  }, [contextLoaded, contextLoading, retryContext, shouldRenderShell]);

  useEffect(() => {
    // An unresolved session/family list cannot establish a denial. Keep the
    // private scope empty until the authenticated context is available.
    if (!shouldRenderShell || contextLoading || !contextLoaded || !user) return;
    if (families.length === 0 && !isGlobalAdmin && !pathname.startsWith('/settings') && !pathname.startsWith('/account')) {
      setFamilyId('');
      setFamilySwitching(false);
      setContextError('');
      router.replace('/onboarding');
      return;
    }
    const scope = resolveFamilyScope(families, requestedFamilyId, needsExplicitFamily(pathname, searchParams.has('person')));
    if (!scope.id) {
      setFamilyId('');
      setFamilySwitching(false);
      setContextError(scope.error);
      return;
    }
    const nextFamily = scope.id;
    setContextError('');
    setFamilyId((current) => (current === nextFamily ? current : nextFamily));
    if (requestedFamilyId === nextFamily) setFamilySwitching(false);

    if (
      nextFamily &&
      requestedFamilyId !== nextFamily &&
      pathname !== '/profile' &&
      !pathname.startsWith('/profile/')
    ) {
      const params = new URLSearchParams(searchParams.toString());
      params.set('family', nextFamily);
      router.replace(pathname + '?' + params.toString());
    } else if (nextFamily && requestedFamilyId !== nextFamily && pathname.startsWith('/profile')) {
      const params = new URLSearchParams(searchParams.toString());
      params.set('family', nextFamily);
      router.replace(pathname + '?' + params.toString());
    }
  }, [contextLoaded, contextLoading, families, pathname, requestedFamilyId, router, searchParams, shouldRenderShell, user]);

  useEffect(() => {
    setMobileOpen(false);
    setAccountOpen(false);
  }, [pathname]);

  useDialogFocus(mobileOpen, '#app-shell-navigation', () => setMobileOpen(false));

  useEffect(() => {
    if (!accountOpen) return;

    const handlePointerDown = (event: MouseEvent) => {
      if (!accountRef.current?.contains(event.target as Node)) setAccountOpen(false);
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setAccountOpen(false);
    };

    document.addEventListener('mousedown', handlePointerDown);
    window.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('mousedown', handlePointerDown);
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [accountOpen]);

  async function logout() {
    if (logoutBusy) return;
    setLogoutBusy(true);
    setContextError('');
    // Immediately clear private family state so no private DOM remains visible during logout
    contextRequestRef.current += 1;
    setUser(null);
    setFamilies([]);
    setFamilyId('');
    setMobileOpen(false);
    setAccountOpen(false);
    try {
      await api<void>('/auth/logout', { method: 'POST' });
    } catch {
      // Even if network fails after cookie clear, force clean reload to /login
    }
    if (typeof window !== 'undefined') {
      window.location.replace('/login');
    } else {
      router.replace('/login');
    }
  }

  function switchFamily(nextId: string) {
    if (familySwitching || logoutBusy || !families.some((family) => family.id === nextId)) return;
    if (nextId === familyId) return;
    contextRequestRef.current += 1;
    setContextError('');
    setFamilySwitching(true);
    setFamilyId(nextId);
    const params = new URLSearchParams(searchParams.toString());
    params.set('family', nextId);
    router.replace(pathname + '?' + params.toString());
  }

  const shellContext = useMemo<AppShellContextValue>(
    () => ({ user, families, familyId: scopedFamilyId, currentFamily, contextLoading, contextLoaded, contextError }),
    [user, families, scopedFamilyId, currentFamily, contextLoading, contextLoaded, contextError],
  );

  if (!shouldRenderShell) {
    return <>{children}</>;
  }

  const active = activeKey(pathname);

  return (
    <AppShellContext.Provider value={shellContext}>
      <div className={'app-shell' + (pathname === '/tree' ? ' app-shell--tree' : '')}>
      <header className="app-shell__header">
        <button
          ref={menuButtonRef}
          type="button"
          className="app-shell__menu-button"
          aria-label={mobileOpen ? 'Навигаци хаах' : 'Навигаци нээх'}
          aria-expanded={mobileOpen}
          aria-controls="app-shell-navigation"
          onClick={() => setMobileOpen((value) => !value)}
        >
          {mobileOpen ? <X size={20} /> : <Menu size={20} />}
        </button>

        <Link className="app-shell__brand" href={familyHref('/dashboard', currentFamily?.id ?? null)}>
          <span className="app-shell__brand-mark" aria-hidden="true">
            <TreeDeciduous size={21} />
          </span>
          <span>
            <strong>ГУУЛИНГИЙНХАН</strong>
            <small>Миний удам · Манай түүх</small>
          </span>
        </Link>

        <div className="app-shell__context" aria-label="Одоогийн гэр бүлийн орчин">
          {contextLoading ? (
            <span className="app-shell__context-skeleton" aria-hidden="true" />
          ) : (families.length > 1 || (families.length > 0 && !currentFamily)) ? (
            <>
              <label htmlFor="app-shell-family">Гэр бүл</label>
              <select
                id="app-shell-family"
                value={currentFamily?.id ?? ''}
                onChange={(event) => switchFamily(event.target.value)}
                aria-label="Гэр бүлийн орчин сонгох"
                aria-busy={familySwitching}
                disabled={contextLoading || familySwitching}
              >
                <option value="">Гэр бүл сонгох</option>
                {families.map((family) => (
                  <option key={family.id} value={family.id}>
                    {family.name}
                  </option>
                ))}
              </select>
            </>
          ) : currentFamily ? (
            <span className="app-shell__context-pill">
              <TreeDeciduous size={15} aria-hidden="true" />
              <strong>{currentFamily.name}</strong>
              <small>
                {currentFamily.role === 'owner'
                  ? 'Эзэмшигч'
                  : currentFamily.role === 'editor'
                    ? 'Засагч'
                    : currentFamily.role === 'member' || currentFamily.role === 'viewer'
                      ? 'Гишүүн'
                      : currentFamily.role}
              </small>
            </span>
          ) : (
            <Link className="app-shell__context-empty" href="/families">
              Гэр бүлүүд
            </Link>
          )}
        </div>

        <div className="app-shell__account" ref={accountRef}>
          {user &&
            currentFamily &&
            !pathname.startsWith('/chat') &&
            !pathname.startsWith('/tree') &&
            !pathname.endsWith('/new') &&
            !pathname.endsWith('/edit') && (
              <FamilyChatDrawer familyId={currentFamily.id} currentUserId={user.id} />
            )}
          {user && <NotificationBell userId={user.id} closeSignal={accountOpen || mobileOpen} onOpen={() => { setAccountOpen(false); setMobileOpen(false); }} />}
          {user && (
            <button
              type="button"
              className="app-shell__account-button"
              aria-haspopup="menu"
              aria-label="Миний бүртгэлийн цэс"
              aria-expanded={accountOpen}
              onClick={() => { setMobileOpen(false); setAccountOpen((value) => !value); }}
            >
              <ProfilePhoto
                url={headerPhoto}
                endpoint={portraitIdentity ? `${portraitIdentity}/profile-photo` : '/auth/me/photo'}
                className="app-shell__avatar"
                name={user.display_name || 'Гишүүн'}
                fallback={(user.display_name?.trim().slice(0, 1) || 'Г').toUpperCase()}
              />
              <span className="app-shell__account-name">{user.display_name || 'Гишүүн'}</span>
            </button>
          )}

          {accountOpen && user && (
            <div className="app-shell__account-menu" role="menu" aria-label="Хэрэглэгчийн цэс">
              <div className="app-shell__account-heading">
                <strong>{user.display_name || 'Гишүүн'}</strong>
                <small>Таны бүртгэл</small>
              </div>
              {user?.person_id && currentFamily ? (
                <Link
                  role="menuitem"
                  href={'/profile?family=' + encodeURIComponent(currentFamily.id) + '&person=' + encodeURIComponent(user.person_id)}
                  onClick={() => setAccountOpen(false)}
                >
                  Миний профайл
                </Link>
              ) : null}
              {canManage ? (
                <Link
                  role="menuitem"
                  className="app-shell__account-admin-link"
                  href={currentFamily ? familyHref('/admin', currentFamily.id) : '/admin'}
                  onClick={() => setAccountOpen(false)}
                >
                  <ShieldCheck size={14} aria-hidden="true" />
                  Админы удирдлага
                </Link>
              ) : null}
              <Link role="menuitem" href="/families" onClick={() => setAccountOpen(false)}>
                Гэр бүлүүд
              </Link>
              <Link
                role="menuitem"
                href={familyHref('/settings', currentFamily?.id ?? null)}
                onClick={() => setAccountOpen(false)}
              >
                Тохиргоо
              </Link>
              <div
                style={{
                  padding: '8px 12px',
                  borderTop: '1px solid var(--ui-border, var(--border))',
                  borderBottom: '1px solid var(--ui-border, var(--border))',
                  margin: '4px 0',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: 8,
                }}
              >
                <span style={{ fontSize: 12, fontWeight: 600, color: 'var(--ui-text-muted, var(--muted))' }}>Өнгөний загвар</span>
                <ThemePicker variant="compact" showLabel={false} />
              </div>
              <button
                type="button"
                role="menuitem"
                className="app-shell__account-menu-button"
                disabled={logoutBusy}
                onClick={() => void logout()}
              >
                <LogOut size={14} aria-hidden="true" />
                {logoutBusy ? 'Гарч байна…' : 'Гарах'}
              </button>
              <InstallAppButton menuItem />
            </div>
          )}
        </div>
      </header>

      {contextError && (
        <div className="app-shell__context-alert" role="alert">
          <span>{contextError}</span>
          <button type="button" onClick={() => void retryContext()} disabled={contextLoading}>
            {contextLoading ? 'Шалгаж байна…' : 'Дахин оролдох'}
          </button>
        </div>
      )}

      {user && <SharedDonationBanner userId={user.id} compact={pathname === '/tree'} />}

      <div className="app-shell__body">
        <button
          type="button"
          className={'app-shell__overlay ' + (mobileOpen ? 'is-open' : '')}
          aria-label="Навигацийг хаах"
          tabIndex={mobileOpen ? 0 : -1}
          onClick={() => setMobileOpen(false)}
        />

        <aside
          id="app-shell-navigation"
          className={'app-shell__sidebar ' + (mobileOpen ? 'is-open' : '')}
          aria-label="Үндсэн цэс"
          role={mobileOpen ? 'dialog' : undefined}
          aria-modal={mobileOpen ? true : undefined}
        >
          <div className="app-shell__sidebar-inner">
            {mobileOpen && <button className="app-shell__drawer-close" type="button" onClick={() => setMobileOpen(false)} aria-label="Цэсийг хаах"><X size={20} aria-hidden="true" /></button>}
            <nav aria-label="Үндсэн навигаци">
              {NAV_GROUPS.map((group) => <div className="app-shell__nav-group" key={group.label}>
                <span className="app-shell__nav-group-label">{group.label}</span>
                {group.keys.map((key) => {
                const item = NAV_ITEMS.find((candidate) => candidate.key === key)!;
                const index = NAV_ITEMS.indexOf(item);
                const Icon = item.icon;
                const itemActive = active === item.key;
                const disabled = item.needsFamily && !currentFamily;

                if (disabled) {
                  return (
                    <span
                      key={item.key}
                      className="app-shell__nav-link is-disabled"
                      aria-disabled="true"
                      title="Гэр бүлийн орчин сонгогдоогүй байна."
                    >
                      <Icon size={18} aria-hidden="true" />
                      <span>
                        <strong>{item.label}</strong>
                      </span>
                    </span>
                  );
                }

                const href = familyHref(item.path, currentFamily?.id ?? null);

                return (
                  <Link
                    ref={index === 0 ? firstNavRef : undefined}
                    key={item.key}
                    className={'app-shell__nav-link ' + (itemActive ? 'is-active' : '')}
                    href={href}
                    title={item.description}
                    aria-current={itemActive ? 'page' : undefined}
                    onClick={() => setMobileOpen(false)}
                  >
                    <Icon size={18} aria-hidden="true" />
                    <span>
                      <strong>{item.label}</strong>
                    </span>
                  </Link>
                );
              })}
              </div>)}
            </nav>

            <div className="app-shell__drawer-theme" aria-label="Өнгөний сэдэв">
              <span className="app-shell__drawer-theme-label">Өнгөний сэдэв</span>
              <ThemePicker variant="compact" showLabel={false} />
            </div>

            <div className="app-shell__sidebar-footer">
              {canManage && (
                <Link href={familyHref('/admin', currentFamily?.id ?? null)} onClick={() => setMobileOpen(false)}>
                  <ShieldCheck size={16} /> Удирдлагын төв
                </Link>
              )}
              <Link href={familyHref('/families', null)} onClick={() => setMobileOpen(false)}>
                Гэр бүлүүд →
              </Link>
            </div>
          </div>
        </aside>

        <div className="app-shell__content" aria-busy={contextLoading || familySwitching || logoutBusy}>
          {logoutBusy || (contextLoaded && !user && !contextError) ? (
            <div style={{ maxWidth: 420, margin: '64px auto', textAlign: 'center', color: 'var(--muted)' }} role="status">
              {logoutBusy ? 'Системээс гарч байна…' : 'Нэвтрэх хуудас руу шилжиж байна…'}
            </div>
          ) : !families.length && !contextLoading && contextLoaded && user && !isGlobalAdmin && !pathname.startsWith('/settings') && !pathname.startsWith('/account') ? (
            <div style={{ maxWidth: 520, margin: '48px auto', padding: '32px 24px', textAlign: 'center', background: 'var(--card)', border: '1px solid var(--border)', borderRadius: 20 }}>
              <ShieldCheck size={36} style={{ color: 'var(--gold)', margin: '0 auto 12px' }} />
              <h2 style={{ fontFamily: 'var(--font-serif)', fontSize: 22, marginBottom: 8 }}>Удмаа баталгаажуулна уу</h2>
              <p style={{ color: 'var(--muted)', fontSize: 14, lineHeight: 1.6, marginBottom: 20 }}>
                Аюулгүй байдлын үүднээс Гуулингийнхны удмын мод болон гишүүдийн мэдээлэл зөвхөн баталгаажсан гишүүдэд харагдана.
              </p>
              <Link href="/onboarding" className="btn btn-primary" style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
                Удмаа баталгаажуулах асуумж бөглөх →
              </Link>
            </div>
          ) : (
            <>
              {!families.length && !contextLoading ? (
                <div className="app-shell__no-family" role="status">
                  <Users size={18} aria-hidden="true" />
                  <span>Танд одоогоор харагдах гэр бүлийн орчин алга.</span>
                  <Link href="/onboarding">Удмаа баталгаажуулах →</Link>
                </div>
              ) : null}
              <div key={requestedFamilyId || familyId || 'no-family-context'}>
                <FamilyContext.Provider value={{
                  family: currentFamily,
                  user,
                  loading: contextLoading || !contextLoaded || familySwitching,
                  error: contextError,
                  retry: retryContext,
                }}>
                  {children}
                </FamilyContext.Provider>
              </div>
            </>
          )}
        </div>
      </div>

      {/* Native-feel Mobile Bottom Navigation Bar (<= 768px) */}
      <nav className="app-shell__bottom-nav" aria-label="Гар утасны үндсэн цэс">
        <Link
          href={familyHref('/tree', currentFamily?.id ?? null)}
          className={'app-shell__bottom-item' + (active === 'tree' ? ' is-active' : '')}
          aria-current={active === 'tree' ? 'page' : undefined}
        >
          <GitFork size={20} aria-hidden="true" />
          <span>Мод</span>
        </Link>
        <Link
          href={familyHref('/community', currentFamily?.id ?? null)}
          className={'app-shell__bottom-item' + (active === 'community' || active === 'stories' || active === 'memories' || active === 'archives' ? ' is-active' : '')}
          aria-current={active === 'community' ? 'page' : undefined}
        >
          <BookOpen size={20} aria-hidden="true" />
          <span>Түүх</span>
        </Link>
        <Link
          href={familyHref('/news', currentFamily?.id ?? null)}
          className={'app-shell__bottom-item' + (active === 'news' ? ' is-active' : '')}
          aria-current={active === 'news' ? 'page' : undefined}
        >
          <Bell size={20} aria-hidden="true" />
          <span>Мэдээ</span>
        </Link>
        <Link
          href={familyHref('/chat', currentFamily?.id ?? null)}
          className={'app-shell__bottom-item' + (active === 'chat' ? ' is-active' : '')}
          aria-current={active === 'chat' ? 'page' : undefined}
        >
          <MessageSquare size={20} aria-hidden="true" />
          <span>Зурвас</span>
        </Link>
        <button
          type="button"
          className={'app-shell__bottom-item' + (mobileOpen ? ' is-active' : '')}
          onClick={() => { setAccountOpen(false); setMobileOpen((value) => !value); }}
          aria-expanded={mobileOpen}
          aria-label="Бүх цэс нээх"
        >
          {mobileOpen ? <X size={20} aria-hidden="true" /> : <Menu size={20} aria-hidden="true" />}
          <span>Цэс</span>
        </button>
      </nav>
      </div>
    </AppShellContext.Provider>
  );
}
