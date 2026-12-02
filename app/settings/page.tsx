'use client';

import AccountPhoto from '../../components/account-photo';
import OnboardingQuizCard from '../../components/onboarding-quiz-card';
import PhoneVerification from '../../components/phone-verification';
import SmartDateInput from '../../components/smart-date-input';
import { VoiceDictateButton } from '../../components/voice-dictate-button';
import { MongolianOrnamentBand } from '../../components/mongolian-ornament-band';
import { AppTheme, THEME_OPTIONS } from '../../components/theme-picker';

import Link from 'next/link';
import { FormEvent, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import {
  AlertCircle,
  Check,
  Globe2,
  KeyRound,
  Laptop,
  LogOut,
  Mail,
  Palette,
  Pencil,
  Phone,
  RefreshCw,
  ShieldCheck,
  UserRound,
  UsersRound,
} from 'lucide-react';
import { API_BASE, ApiError, api, Family, Person, personName, User } from '../../lib/api';

type Identity = {
  id: string;
  provider: string;
  display_identifier: string | null;
  verified: boolean;
  created_at: string;
};

type ActiveSession = {
  id: string;
  created_at: string;
  expires_at: string;
  is_current: boolean;
};

type Notice = { kind: 'success' | 'error'; text: string };
type SettingsTab = 'account' | 'appearance' | 'family' | 'security';

function friendlyError(cause: unknown, fallback: string) {
  if (cause instanceof ApiError) {
    if (cause.status === 401) return 'Нэвтрэх хугацаа дууссан байна. Дахин нэвтэрнэ үү.';
    if (cause.status === 403) return 'Энэ үйлдлийг хийх эрхгүй байна.';
    if (cause.status === 409) return 'Энэ үйлдлийг одоогоор гүйцэтгэх боломжгүй байна.';
    if (cause.status === 422) return 'Оруулсан мэдээллээ шалгаад дахин оролдоно уу.';
    if (cause.status === 429) return 'Хэт олон оролдлого байна. Түр хүлээгээд дахин оролдоно уу.';
    if (cause.status === 0) return 'Холболтод асуудал гарлаа. Дахин оролдоно уу.';
  }
  return fallback;
}

function SettingsContent() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const requestedFamilyId = searchParams.get('family')?.trim() ?? '';

  const [tab, setTab] = useState<SettingsTab>('account');
  const [activeTheme, setActiveTheme] = useState<AppTheme>('mn');
  const [user, setUser] = useState<User | null>(null);
  const [identities, setIdentities] = useState<Identity[]>([]);
  const [families, setFamilies] = useState<Family[]>([]);
  const [familyId, setFamilyId] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState<Notice | null>(null);
  const [securityBusy, setSecurityBusy] = useState(false);
  const [logoutBusy, setLogoutBusy] = useState(false);
  const [accountBusy, setAccountBusy] = useState(false);
  const [googleEnabled, setGoogleEnabled] = useState(false);
  const [profileForm, setProfileForm] = useState({
    last_name: '',
    first_name: '',
    gender: 'unknown',
    birth_date: '',
    birth_place: '',
    short_description: '',
  });
  const [profileLoaded, setProfileLoaded] = useState(false);
  const [profileBusy, setProfileBusy] = useState(false);
  const [familyPeople, setFamilyPeople] = useState<Person[]>([]);
  const [reparentMode, setReparentMode] = useState<'existing' | 'insert'>('existing');
  const [newParentId, setNewParentId] = useState('');
  const [insertParentLast, setInsertParentLast] = useState('');
  const [insertParentFirst, setInsertParentFirst] = useState('');
  const [insertParentGender, setInsertParentGender] = useState<'male' | 'female' | 'unknown'>('unknown');
  const [reparentBusy, setReparentBusy] = useState(false);

  // My created relatives quick-editor state
  const [editingRelId, setEditingRelId] = useState<string | null>(null);
  const [relBusy, setRelBusy] = useState(false);
  const [sessions, setSessions] = useState<ActiveSession[]>([]);
  const [sessionsBusy, setSessionsBusy] = useState(false);
  const [relForm, setRelForm] = useState({
    last_name: '',
    first_name: '',
    gender: 'unknown',
    is_alive: true,
    birth_date: '',
    death_date: '',
    birth_place: '',
    short_description: '',
  });

  const loadSequence = useRef(0);
  const loadAbortRef = useRef<AbortController | null>(null);
  const mutationSequence = useRef(0);

  const selectedFamily = useMemo(
    () => families.find((family) => family.id === familyId) ?? families[0] ?? null,
    [families, familyId],
  );

  // Load family members list for parent selection & "My created relatives" quick-editor
  useEffect(() => {
    if (!selectedFamily?.id) {
      setFamilyPeople([]);
      return;
    }
    let active = true;
    api<Person[]>(`/families/${encodeURIComponent(selectedFamily.id)}/persons`)
      .then((rows) => {
        if (active) setFamilyPeople(Array.isArray(rows) ? rows : []);
      })
      .catch(() => {
        if (active) setFamilyPeople([]);
      });
    return () => {
      active = false;
    };
  }, [selectedFamily?.id]);

  const myCreatedRelatives = useMemo(
    () =>
      familyPeople.filter(
        (p) => Boolean(user?.id) && p.created_by === user?.id && p.id !== user?.person_id,
      ),
    [familyPeople, user?.id, user?.person_id],
  );

  // Load active sessions when security tab is opened
  useEffect(() => {
    if (tab !== 'security' || !user?.id) return;
    let active = true;
    api<ActiveSession[]>('/auth/sessions')
      .then((rows) => {
        if (active) setSessions(Array.isArray(rows) ? rows : []);
      })
      .catch(() => {
        if (active) setSessions([]);
      });
    return () => {
      active = false;
    };
  }, [tab, user?.id]);

  async function revokeSingleSession(sessionId: string) {
    if (sessionsBusy) return;
    setSessionsBusy(true);
    setNotice(null);
    try {
      await api(`/auth/sessions/${encodeURIComponent(sessionId)}`, { method: 'DELETE' });
      setSessions((prev) => prev.filter((s) => s.id !== sessionId));
      setNotice({ kind: 'success', text: 'Сонгосон төхөөрөмжийн нэвтрэлтийг амжилттай гаргалаа.' });
    } catch (cause) {
      setNotice({ kind: 'error', text: friendlyError(cause, 'Төхөөрөмжийг гаргахад алдаа гарлаа.') });
    } finally {
      setSessionsBusy(false);
    }
  }

  async function revokeAllOtherSessions() {
    if (sessionsBusy) return;
    setSessionsBusy(true);
    setNotice(null);
    try {
      const res = await api<{ revoked_count: number }>('/auth/sessions/revoke-others', { method: 'POST' });
      setSessions((prev) => prev.filter((s) => s.is_current));
      setNotice({
        kind: 'success',
        text:
          res.revoked_count > 0
            ? `Бусад ${res.revoked_count} төхөөрөмжөөс амжилттай гарлаа.`
            : 'Бусад идэвхтэй төхөөрөмж алга байна.',
      });
    } catch (cause) {
      setNotice({ kind: 'error', text: friendlyError(cause, 'Бусад төхөөрөмжөөс гарахад алдаа гарлаа.') });
    } finally {
      setSessionsBusy(false);
    }
  }

  function startEditRelative(person: Person) {
    setEditingRelId(person.id);
    setRelForm({
      last_name: person.last_name || '',
      first_name: person.first_name || '',
      gender: person.gender || 'unknown',
      is_alive: person.is_alive !== false,
      birth_date: person.birth_date || '',
      death_date: person.death_date || '',
      birth_place: person.birth_place || '',
      short_description: person.short_description || '',
    });
  }

  async function saveCreatedRelative(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!selectedFamily?.id || !editingRelId || relBusy) return;
    if (!relForm.first_name.trim()) {
      setNotice({ kind: 'error', text: 'Төрлийнхөө нэрийг оруулна уу.' });
      return;
    }
    setRelBusy(true);
    setNotice(null);
    try {
      const updated = await api<Person>(
        `/families/${encodeURIComponent(selectedFamily.id)}/persons/${encodeURIComponent(editingRelId)}`,
        {
          method: 'PATCH',
          body: JSON.stringify({
            first_name: relForm.first_name.trim(),
            last_name: relForm.last_name.trim(),
            gender: relForm.gender,
            is_alive: relForm.is_alive,
            birth_date: relForm.birth_date || null,
            death_date: relForm.is_alive ? null : relForm.death_date || null,
            birth_place: relForm.birth_place.trim() || null,
            short_description: relForm.short_description.trim() || null,
          }),
        },
      );
      setFamilyPeople((prev) => prev.map((p) => (p.id === updated.id ? { ...p, ...updated } : p)));
      setEditingRelId(null);
      setNotice({ kind: 'success', text: `${personName(updated)} — мэдээлэл амжилттай шинэчлэгдлээ.` });
    } catch (cause) {
      setNotice({ kind: 'error', text: friendlyError(cause, 'Төрлийн мэдээллийг хадгалж чадсангүй.') });
    } finally {
      setRelBusy(false);
    }
  }

  // Load linked person's full details so the user can edit any info they entered during onboarding
  useEffect(() => {
    if (!selectedFamily?.id || !user?.person_id) {
      setProfileLoaded(false);
      return;
    }
    let active = true;
    api<{
      first_name: string;
      last_name: string;
      gender: string;
      birth_date?: string | null;
      birth_place?: string | null;
      short_description?: string | null;
    }>(`/families/${encodeURIComponent(selectedFamily.id)}/persons/${encodeURIComponent(user.person_id)}`)
      .then((p) => {
        if (!active) return;
        setProfileForm({
          last_name: p.last_name || '',
          first_name: p.first_name || '',
          gender: p.gender || 'unknown',
          birth_date: p.birth_date || '',
          birth_place: p.birth_place || '',
          short_description: p.short_description || '',
        });
        setProfileLoaded(true);
      })
      .catch(() => {
        if (active) setProfileLoaded(false);
      });
    return () => {
      active = false;
    };
  }, [selectedFamily?.id, user?.person_id]);

  async function saveGenerationParent(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!selectedFamily?.id || !user?.person_id || reparentBusy) return;
    setReparentBusy(true);
    setNotice(null);
    try {
      if (reparentMode === 'insert') {
        if (!insertParentFirst.trim()) {
          setNotice({ kind: 'error', text: 'Дунд үеийн эцэг/эхийн нэрийг оруулна уу.' });
          setReparentBusy(false);
          return;
        }
        await api(`/families/${encodeURIComponent(selectedFamily.id)}/persons/${encodeURIComponent(user.person_id)}/parent`, {
          method: 'PUT',
          body: JSON.stringify({
            insert_parent_first_name: insertParentFirst.trim(),
            insert_parent_last_name: insertParentLast.trim(),
            insert_parent_gender: insertParentGender,
          }),
        });
        setInsertParentFirst('');
        setInsertParentLast('');
        setNotice({ kind: 'success', text: 'Дунд үеийн эцэг/эх нэмэгдэж, таны үе автоматаар +1 үе шилжлээ!' });
      } else {
        if (!newParentId) {
          setNotice({ kind: 'error', text: 'Шинэ эцэг/эхээ сонгоно уу.' });
          setReparentBusy(false);
          return;
        }
        await api(`/families/${encodeURIComponent(selectedFamily.id)}/persons/${encodeURIComponent(user.person_id)}/parent`, {
          method: 'PUT',
          body: JSON.stringify({ parent_id: newParentId }),
        });
        setNewParentId('');
        setNotice({ kind: 'success', text: 'Эцэг/эхийн холбоо болон таны үе амжилттай шинэчлэгдлээ!' });
      }
    } catch (cause) {
      setNotice({ kind: 'error', text: friendlyError(cause, 'Үе солиход алдаа гарлаа.') });
    } finally {
      setReparentBusy(false);
    }
  }

  async function savePersonalProfile(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!selectedFamily?.id || !user?.person_id || profileBusy) return;
    if (!profileForm.first_name.trim()) {
      setNotice({ kind: 'error', text: 'Өөрийн нэрээ оруулна уу.' });
      return;
    }
    setProfileBusy(true);
    setNotice(null);
    try {
      await api(`/families/${encodeURIComponent(selectedFamily.id)}/persons/${encodeURIComponent(user.person_id)}`, {
        method: 'PATCH',
        body: JSON.stringify({
          first_name: profileForm.first_name.trim(),
          last_name: profileForm.last_name.trim(),
          gender: profileForm.gender,
          birth_date: profileForm.birth_date || null,
          birth_place: profileForm.birth_place.trim() || null,
          short_description: profileForm.short_description.trim() || null,
        }),
      });
      setNotice({ kind: 'success', text: 'Удам дахь таны хувийн мэдээлэл амжилттай шинэчлэгдлээ.' });
    } catch (cause) {
      setNotice({ kind: 'error', text: friendlyError(cause, 'Хувийн мэдээллийг хадгалж чадсангүй.') });
    } finally {
      setProfileBusy(false);
    }
  }

  useEffect(() => {
    try {
      const saved = (localStorage.getItem('gth') as AppTheme | null) || 'mn';
      if (THEME_OPTIONS.some((t) => t.id === saved)) setActiveTheme(saved);
    } catch {
      // ignore
    }
    const onSync = (event: Event) => {
      const detail = (event as CustomEvent<AppTheme>).detail;
      if (detail) setActiveTheme(detail);
    };
    window.addEventListener('guulin-theme-change', onSync);
    return () => window.removeEventListener('guulin-theme-change', onSync);
  }, []);

  function selectTheme(next: AppTheme) {
    setActiveTheme(next);
    document.documentElement.dataset.th = next;
    document.documentElement.setAttribute('data-theme', next === 'dark' ? 'dark' : 'light');
    try {
      localStorage.setItem('gth', next);
      localStorage.setItem('guulin-theme', next === 'dark' ? 'dark' : 'light');
    } catch {
      // ignore
    }
    window.dispatchEvent(new CustomEvent<AppTheme>('guulin-theme-change', { detail: next }));
    setNotice({ kind: 'success', text: `«${THEME_OPTIONS.find((t) => t.id === next)?.name ?? next}» өнгөний сэдэв идэвхжлээ.` });
  }

  const load = useCallback(async () => {
    const requestId = ++loadSequence.current;
    loadAbortRef.current?.abort();
    const controller = new AbortController();
    loadAbortRef.current = controller;
    setLoading(true);
    setError('');
    setNotice(null);
    try {
      const [me, identityData, familyData, googleConfig] = await Promise.all([
        api<User>('/auth/me', { signal: controller.signal }),
        api<Identity[]>('/auth/me/identities', { signal: controller.signal }),
        api<Family[]>('/families', { signal: controller.signal }),
        api<{ enabled: boolean }>('/auth/google/config', { signal: controller.signal }),
      ]);

      if (requestId !== loadSequence.current || controller.signal.aborted) return;
      setUser(me);
      setIdentities(identityData);
      setFamilies(familyData);
      setGoogleEnabled(googleConfig.enabled);

      const resolvedFamily =
        familyData.find((f) => f.id === requestedFamilyId)?.id ?? familyData[0]?.id ?? '';
      setFamilyId(resolvedFamily);
      if (requestedFamilyId && !familyData.some((f) => f.id === requestedFamilyId)) {
        setError('Энэ гэр бүлийн орчинд таны хандах эрх олдсонгүй.');
        return;
      }
    } catch (cause) {
      if (controller.signal.aborted || requestId !== loadSequence.current) return;
      if (cause instanceof ApiError && cause.status === 401) {
        router.replace('/login');
        return;
      }
      setError(friendlyError(cause, 'Тохиргоог ачаалж чадсангүй.'));
    } finally {
      if (requestId === loadSequence.current && !controller.signal.aborted) setLoading(false);
    }
  }, [requestedFamilyId, router]);

  useEffect(() => {
    void load();
  }, [load]);

  async function saveDisplayName(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (accountBusy) return;
    const displayName = String(new FormData(event.currentTarget).get('display_name') ?? '').trim();
    if (!displayName) {
      setNotice({ kind: 'error', text: 'Дэлгэцийн нэр шаардлагатай.' });
      return;
    }
    setAccountBusy(true);
    setNotice(null);
    try {
      const updated = await api<User>('/auth/me', {
        method: 'PATCH',
        body: JSON.stringify({ display_name: displayName }),
      });
      setUser(updated);
      window.dispatchEvent(new CustomEvent('guulingiinhan:user-updated', { detail: updated }));
      setNotice({ kind: 'success', text: 'Дэлгэцийн нэр амжилттай хадгалагдлаа.' });
    } catch (cause) {
      setNotice({ kind: 'error', text: friendlyError(cause, 'Дэлгэцийн нэрийг хадгалж чадсангүй.') });
    } finally {
      setAccountBusy(false);
    }
  }

  function switchFamily(nextId: string) {
    if (!families.some((family) => family.id === nextId) || nextId === familyId) return;
    setFamilyId(nextId);
    router.replace('/settings?family=' + encodeURIComponent(nextId));
  }

  async function requestEmailVerification() {
    const email = identities.find((item) => item.provider === 'email')?.display_identifier;
    if (!email || securityBusy) return;
    const mutationId = ++mutationSequence.current;
    setSecurityBusy(true);
    setNotice(null);
    try {
      const result = await api<{ message: string }>('/auth/email/verification/request', {
        method: 'POST',
        body: JSON.stringify({ email }),
      });
      if (mutationId !== mutationSequence.current) return;
      setNotice({ kind: 'success', text: result.message });
    } catch (cause) {
      if (mutationId !== mutationSequence.current) return;
      setNotice({ kind: 'error', text: friendlyError(cause, 'Баталгаажуулах холбоос илгээж чадсангүй.') });
    } finally {
      if (mutationId !== mutationSequence.current) return;
      setSecurityBusy(false);
    }
  }

  async function logout() {
    if (logoutBusy) return;
    setLogoutBusy(true);
    setNotice(null);
    try {
      await api<void>('/auth/logout', { method: 'POST' });
      router.replace('/login');
    } catch (cause) {
      setLogoutBusy(false);
      setNotice({ kind: 'error', text: friendlyError(cause, 'Гарах үед алдаа гарлаа.') });
    }
  }

  const emailIdentity = identities.find((item) => item.provider === 'email');
  const phoneIdentity = identities.find((item) => item.provider === 'phone');
  const googleIdentity = identities.find((item) => item.provider === 'google' && item.verified);

  if (loading) {
    return (
      <main className="settings-v2-page">
        <div className="settings-v2-shell">
          <div className="hush-empty">Тохиргоог ачаалж байна…</div>
        </div>
      </main>
    );
  }

  if (error) {
    return (
      <main className="settings-v2-page">
        <div className="settings-v2-shell">
          <div className="hush-empty" role="alert">
            <AlertCircle size={24} />
            <h2 style={{ marginTop: 8 }}>Тохиргоог ачаалж чадсангүй</h2>
            <p>{error}</p>
            <button type="button" className="dash-tree-showcase__open" onClick={() => void load()}>
              <RefreshCw size={15} /> Дахин оролдох
            </button>
          </div>
        </div>
      </main>
    );
  }

  return (
    <main className="settings-v2-page">
      <div className="settings-v2-shell">
        <header className="settings-v2-header">
          <div>
            <Link
              className="settings-v2-back"
              href={selectedFamily ? '/tree?family=' + encodeURIComponent(selectedFamily.id) : '/tree'}
            >
              ← Удмын мод
            </Link>
            <h1>Тохиргоо</h1>
          </div>
        </header>

        <MongolianOrnamentBand />

        {/* Clean 4-Tab Horizontal Navigation */}
        <nav className="settings-v2-tabs" role="tablist" aria-label="Тохиргооны бүлгүүд">
          {(
            [
              ['account', 'Бүртгэл', UserRound],
              ['appearance', 'Харагдац', Palette],
              ['family', 'Гэр бүл', UsersRound],
              ['security', 'Аюулгүй байдал', ShieldCheck],
            ] as [SettingsTab, string, typeof UserRound][]
          ).map(([id, label, Icon]) => (
            <button
              key={id}
              type="button"
              role="tab"
              aria-selected={tab === id}
              className={`settings-v2-tab ${tab === id ? 'is-active' : ''}`}
              onClick={() => setTab(id)}
            >
              <Icon size={16} aria-hidden="true" />
              <span>{label}</span>
            </button>
          ))}
        </nav>

        {notice && (
          <div
            className={`settings-v2-notice ${notice.kind === 'error' ? 'is-error' : 'is-success'}`}
            role={notice.kind === 'error' ? 'alert' : 'status'}
          >
            {notice.kind === 'success' ? <Check size={16} /> : <AlertCircle size={16} />}
            <span>{notice.text}</span>
          </div>
        )}

        {/* TAB 1: ACCOUNT (Comprehensive: Photo + Name + Email + Phone + Google + Password) */}
        {tab === 'account' && (
          <section className="settings-v2-stack" aria-label="Бүртгэлийн мэдээлэл">
            <article className="settings-v2-card settings-v2-profile-card">
              <div className="settings-v2-photo-col">
                <AccountPhoto
                  hasPhoto={Boolean(user?.profile_photo_url)}
                  linkedFamilyId={selectedFamily?.id ?? null}
                  linkedPersonId={user?.person_id ?? null}
                  onChanged={() => {
                    void api<User>('/auth/me')
                      .then(setUser)
                      .catch(() => setNotice({ kind: 'error', text: 'Профайлын зургийг шинэчилж чадсангүй.' }));
                  }}
                />
              </div>

              <div className="settings-v2-form-col">
                <div className="settings-v2-card-head">
                  <h2>{user?.display_name || 'Хэрэглэгч'}</h2>
                </div>

                <form className="settings-v2-name-form" onSubmit={saveDisplayName}>
                  <label htmlFor="account-display-name">Дэлгэцийн нэр</label>
                  <div className="settings-v2-inline-row">
                    <input
                      id="account-display-name"
                      name="display_name"
                      defaultValue={user?.display_name ?? ''}
                      maxLength={120}
                      required
                      disabled={accountBusy}
                    />
                    <button type="submit" className="dash-tree-showcase__open" disabled={accountBusy}>
                      {accountBusy ? 'Хадгалж байна…' : 'Хадгалах'}
                    </button>
                  </div>
                </form>

                <div className="settings-v2-footer-links">
                  {user?.person_id && selectedFamily ? (
                    <Link
                      className="hush-chip-btn"
                      href={'/profile?family=' + encodeURIComponent(selectedFamily.id) + '&person=' + encodeURIComponent(user.person_id)}
                    >
                      Удам дахь миний профайл →
                    </Link>
                  ) : (
                    <Link
                      className="hush-chip-btn"
                      href={selectedFamily ? '/tree?family=' + encodeURIComponent(selectedFamily.id) : '/tree'}
                    >
                      Удмын модноос өөрийгөө холбох →
                    </Link>
                  )}
                </div>
              </div>
            </article>

            {user?.person_id && selectedFamily && profileLoaded && (
              <article className="settings-v2-card">
                <div className="settings-v2-icon-title" style={{ marginBottom: 14 }}>
                  <UserRound size={18} />
                  <div>
                    <h3>Удам дахь миний хувийн мэдээлэл</h3>
                    <small>Анх бүртгүүлэхдээ оруулсан овог, нэр, хүйс, төрсөн огноо, нутаг болон намтраа эндээс шууд засах боломжтой.</small>
                  </div>
                </div>
                <form onSubmit={savePersonalProfile} style={{ display: 'grid', gap: 14 }}>
                  <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(190px, 1fr))', gap: 12 }}>
                    <label style={{ display: 'grid', gap: 5, fontSize: 13, fontWeight: 600 }}>
                      Эцгийн нэр (Овог)
                      <input
                        value={profileForm.last_name}
                        onChange={(e) => setProfileForm({ ...profileForm, last_name: e.target.value })}
                        maxLength={120}
                        disabled={profileBusy}
                        placeholder="Овог"
                        style={{ minHeight: 42, padding: '8px 12px', borderRadius: 10, border: '1.5px solid var(--goldl)', background: 'var(--bg)', color: 'var(--hd)', font: 'inherit' }}
                      />
                    </label>
                    <label style={{ display: 'grid', gap: 5, fontSize: 13, fontWeight: 600 }}>
                      Өөрийн нэр *
                      <input
                        value={profileForm.first_name}
                        onChange={(e) => setProfileForm({ ...profileForm, first_name: e.target.value })}
                        required
                        maxLength={120}
                        disabled={profileBusy}
                        placeholder="Нэр"
                        style={{ minHeight: 42, padding: '8px 12px', borderRadius: 10, border: '1.5px solid var(--goldl)', background: 'var(--bg)', color: 'var(--hd)', font: 'inherit' }}
                      />
                    </label>
                    <label style={{ display: 'grid', gap: 5, fontSize: 13, fontWeight: 600 }}>
                      Хүйс
                      <select
                        value={profileForm.gender}
                        onChange={(e) => setProfileForm({ ...profileForm, gender: e.target.value })}
                        disabled={profileBusy}
                        style={{ minHeight: 42, padding: '8px 12px', borderRadius: 10, border: '1.5px solid var(--goldl)', background: 'var(--bg)', color: 'var(--hd)', font: 'inherit' }}
                      >
                        <option value="male">Эрэгтэй</option>
                        <option value="female">Эмэгтэй</option>
                        <option value="unknown">Тодорхойгүй</option>
                      </select>
                    </label>
                    <label style={{ display: 'grid', gap: 5, fontSize: 13, fontWeight: 600 }}>
                      Төрсөн газар / Нутаг
                      <input
                        value={profileForm.birth_place}
                        onChange={(e) => setProfileForm({ ...profileForm, birth_place: e.target.value })}
                        maxLength={240}
                        disabled={profileBusy}
                        placeholder="Жишээ: Улаанбаатар"
                        style={{ minHeight: 42, padding: '8px 12px', borderRadius: 10, border: '1.5px solid var(--goldl)', background: 'var(--bg)', color: 'var(--hd)', font: 'inherit' }}
                      />
                    </label>
                  </div>

                  <div style={{ display: 'grid', gap: 5 }}>
                    <span style={{ fontSize: 13, fontWeight: 600 }}>Төрсөн огноо (Он эсвэл Он-Сар-Өдөр)</span>
                    <SmartDateInput
                      value={profileForm.birth_date}
                      onChange={(val: string) => setProfileForm({ ...profileForm, birth_date: val })}
                      disabled={profileBusy}
                    />
                  </div>

                  <label style={{ display: 'grid', gap: 5, fontSize: 13, fontWeight: 600 }}>
                    <span style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                      <span>Товч намтар</span>
                      <VoiceDictateButton
                        disabled={profileBusy}
                        label="Дуугаар бичих"
                        onTranscript={(chunk) =>
                          setProfileForm((prev) => ({
                            ...prev,
                            short_description: prev.short_description.trim()
                              ? `${prev.short_description.trim()} ${chunk}`
                              : chunk,
                          }))
                        }
                      />
                    </span>
                    <textarea
                      rows={3}
                      value={profileForm.short_description}
                      onChange={(e) => setProfileForm({ ...profileForm, short_description: e.target.value })}
                      maxLength={1000}
                      disabled={profileBusy}
                      placeholder="Өөрийн тухай товч мэдээлэл..."
                      style={{ padding: '10px 12px', borderRadius: 10, border: '1.5px solid var(--goldl)', background: 'var(--bg)', color: 'var(--hd)', font: 'inherit', resize: 'vertical' }}
                    />
                  </label>

                  <div>
                    <button type="submit" className="dash-tree-showcase__open" disabled={profileBusy}>
                      {profileBusy ? 'Хадгалж байна…' : 'Хувийн мэдээлэл хадгалах'}
                    </button>
                  </div>
                </form>

                <hr style={{ border: 0, borderTop: '1px solid var(--goldl)', margin: '20px 0 16px' }} />
                <form onSubmit={saveGenerationParent} style={{ display: 'grid', gap: 12 }}>
                  <div>
                    <h4 style={{ margin: '0 0 4px', fontSize: 15 }}>⬆ Удмын үе &amp; Эцэг/эх солих</h4>
                    <small style={{ color: 'var(--gt)' }}>
                      Хэрэв таны үе буруу байрласан бол эцэг/эхээ өөр хүн рүү шилжүүлэх эсвэл дунд үеийн дутуу эцэг/эх нэмснээр мод дээрх үе автоматаар засагдана.
                    </small>
                  </div>
                  <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                    <button
                      type="button"
                      className="hush-chip-btn"
                      style={reparentMode === 'existing' ? { background: 'var(--pr)', color: 'var(--pt)', borderColor: 'var(--pr)' } : undefined}
                      onClick={() => setReparentMode('existing')}
                    >
                      Өөр эцэг/эх сонгож солих
                    </button>
                    <button
                      type="button"
                      className="hush-chip-btn"
                      style={reparentMode === 'insert' ? { background: 'var(--pr)', color: 'var(--pt)', borderColor: 'var(--pr)' } : undefined}
                      onClick={() => setReparentMode('insert')}
                    >
                      + Дунд үеийн эцэг/эх нэмэх (+1 үе)
                    </button>
                  </div>

                  {reparentMode === 'existing' ? (
                    <label style={{ display: 'grid', gap: 5, fontSize: 13, fontWeight: 600 }}>
                      Миний төрсөн эцэг эсвэл эх:
                      <select
                        value={newParentId}
                        onChange={(e) => setNewParentId(e.target.value)}
                        disabled={reparentBusy}
                        style={{ minHeight: 42, padding: '8px 12px', borderRadius: 10, border: '1.5px solid var(--goldl)', background: 'var(--bg)', color: 'var(--hd)', font: 'inherit' }}
                      >
                        <option value="">Эцэг/эх сонгох…</option>
                        {familyPeople
                          .filter((p) => p.id !== user.person_id)
                          .map((p) => (
                            <option key={p.id} value={p.id}>
                              {personName(p)}
                            </option>
                          ))}
                      </select>
                    </label>
                  ) : (
                    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(170px, 1fr))', gap: 10 }}>
                      <input
                        placeholder="Дунд үеийн эцэг/эхийн овог"
                        value={insertParentLast}
                        onChange={(e) => setInsertParentLast(e.target.value)}
                        disabled={reparentBusy}
                        style={{ minHeight: 42, padding: '8px 12px', borderRadius: 10, border: '1.5px solid var(--goldl)', background: 'var(--bg)', color: 'var(--hd)', font: 'inherit' }}
                      />
                      <input
                        required
                        placeholder="Дунд үеийн эцэг/эхийн нэр *"
                        value={insertParentFirst}
                        onChange={(e) => setInsertParentFirst(e.target.value)}
                        disabled={reparentBusy}
                        style={{ minHeight: 42, padding: '8px 12px', borderRadius: 10, border: '1.5px solid var(--goldl)', background: 'var(--bg)', color: 'var(--hd)', font: 'inherit' }}
                      />
                      <select
                        value={insertParentGender}
                        onChange={(e) => setInsertParentGender(e.target.value as 'male' | 'female' | 'unknown')}
                        disabled={reparentBusy}
                        style={{ minHeight: 42, padding: '8px 12px', borderRadius: 10, border: '1.5px solid var(--goldl)', background: 'var(--bg)', color: 'var(--hd)', font: 'inherit' }}
                      >
                        <option value="male">Эрэгтэй</option>
                        <option value="female">Эмэгтэй</option>
                        <option value="unknown">Тодорхойгүй</option>
                      </select>
                    </div>
                  )}
                  <div>
                    <button type="submit" className="hush-chip-btn" disabled={reparentBusy}>
                      {reparentBusy ? 'Шинэчилж байна…' : 'Үе болон эцэг/эхийн холбоо хадгалах'}
                    </button>
                  </div>
                </form>
              </article>
            )}

            {selectedFamily && myCreatedRelatives.length > 0 && (
              <article className="settings-v2-card">
                <div className="settings-v2-icon-title" style={{ marginBottom: 14 }}>
                  <UsersRound size={18} />
                  <div>
                    <h3>Миний нэмсэн ойрын төрлүүд ({myCreatedRelatives.length})</h3>
                    <small>Таны өөрөө бүртгэсэн төрөл саднуудын мэдээллийг эндээс нэг дороос шууд засах боломжтой.</small>
                  </div>
                </div>
                <div style={{ display: 'grid', gap: 10 }}>
                  {myCreatedRelatives.map((rel) => {
                    const isEditing = editingRelId === rel.id;
                    const lifeMeta = [
                      rel.birth_date ? `${rel.birth_date.slice(0, 4)} он` : null,
                      rel.is_alive === false ? 'Нас барсан' : 'Амьд сэрүүн',
                      rel.birth_place || null,
                    ]
                      .filter(Boolean)
                      .join(' · ');

                    return (
                      <div
                        key={rel.id}
                        style={{
                          padding: '12px 14px',
                          borderRadius: 12,
                          border: isEditing ? '1.5px solid var(--pr)' : '1px solid var(--goldl)',
                          background: 'var(--bg)',
                        }}
                      >
                        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
                          <div>
                            <strong style={{ fontSize: 14.5, color: 'var(--hd)' }}>{personName(rel)}</strong>
                            <div style={{ fontSize: 12.5, color: 'var(--gt)', marginTop: 2 }}>{lifeMeta}</div>
                          </div>
                          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                            <button
                              type="button"
                              className="hush-chip-btn"
                              onClick={() => (isEditing ? setEditingRelId(null) : startEditRelative(rel))}
                              style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}
                            >
                              <Pencil size={13} aria-hidden="true" />
                              {isEditing ? 'Болих' : 'Засах'}
                            </button>
                            <Link
                              className="hush-chip-btn"
                              href={`/tree?family=${encodeURIComponent(selectedFamily.id)}&person=${encodeURIComponent(rel.id)}`}
                            >
                              Модонд харах
                            </Link>
                            <Link
                              className="hush-chip-btn"
                              href={`/profile?family=${encodeURIComponent(selectedFamily.id)}&person=${encodeURIComponent(rel.id)}`}
                            >
                              Профайл →
                            </Link>
                          </div>
                        </div>

                        {isEditing && (
                          <form onSubmit={saveCreatedRelative} style={{ display: 'grid', gap: 12, marginTop: 14, paddingTop: 12, borderTop: '1px solid var(--goldl)' }}>
                            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: 10 }}>
                              <label style={{ display: 'grid', gap: 4, fontSize: 12.5, fontWeight: 600 }}>
                                Овог
                                <input
                                  value={relForm.last_name}
                                  onChange={(e) => setRelForm({ ...relForm, last_name: e.target.value })}
                                  maxLength={120}
                                  disabled={relBusy}
                                  style={{ minHeight: 40, padding: '7px 10px', borderRadius: 10, border: '1.5px solid var(--goldl)', background: 'var(--card, var(--bg))', color: 'var(--hd)', font: 'inherit' }}
                                />
                              </label>
                              <label style={{ display: 'grid', gap: 4, fontSize: 12.5, fontWeight: 600 }}>
                                Нэр *
                                <input
                                  required
                                  value={relForm.first_name}
                                  onChange={(e) => setRelForm({ ...relForm, first_name: e.target.value })}
                                  maxLength={120}
                                  disabled={relBusy}
                                  style={{ minHeight: 40, padding: '7px 10px', borderRadius: 10, border: '1.5px solid var(--goldl)', background: 'var(--card, var(--bg))', color: 'var(--hd)', font: 'inherit' }}
                                />
                              </label>
                              <label style={{ display: 'grid', gap: 4, fontSize: 12.5, fontWeight: 600 }}>
                                Хүйс
                                <select
                                  value={relForm.gender}
                                  onChange={(e) => setRelForm({ ...relForm, gender: e.target.value })}
                                  disabled={relBusy}
                                  style={{ minHeight: 40, padding: '7px 10px', borderRadius: 10, border: '1.5px solid var(--goldl)', background: 'var(--card, var(--bg))', color: 'var(--hd)', font: 'inherit' }}
                                >
                                  <option value="male">Эрэгтэй</option>
                                  <option value="female">Эмэгтэй</option>
                                  <option value="unknown">Тодорхойгүй</option>
                                </select>
                              </label>
                              <label style={{ display: 'grid', gap: 4, fontSize: 12.5, fontWeight: 600 }}>
                                Төлөв
                                <select
                                  value={relForm.is_alive ? 'alive' : 'deceased'}
                                  onChange={(e) => setRelForm({ ...relForm, is_alive: e.target.value === 'alive' })}
                                  disabled={relBusy}
                                  style={{ minHeight: 40, padding: '7px 10px', borderRadius: 10, border: '1.5px solid var(--goldl)', background: 'var(--card, var(--bg))', color: 'var(--hd)', font: 'inherit' }}
                                >
                                  <option value="alive">Амьд сэрүүн</option>
                                  <option value="deceased">Нас барсан</option>
                                </select>
                              </label>
                            </div>

                            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: 10 }}>
                              <div style={{ display: 'grid', gap: 4 }}>
                                <span style={{ fontSize: 12.5, fontWeight: 600 }}>Төрсөн огноо</span>
                                <SmartDateInput
                                  value={relForm.birth_date}
                                  onChange={(val: string) => setRelForm({ ...relForm, birth_date: val })}
                                  disabled={relBusy}
                                />
                              </div>
                              {!relForm.is_alive && (
                                <div style={{ display: 'grid', gap: 4 }}>
                                  <span style={{ fontSize: 12.5, fontWeight: 600 }}>Нас барсан огноо</span>
                                  <SmartDateInput
                                    value={relForm.death_date}
                                    onChange={(val: string) => setRelForm({ ...relForm, death_date: val })}
                                    disabled={relBusy}
                                  />
                                </div>
                              )}
                            </div>

                            <label style={{ display: 'grid', gap: 4, fontSize: 12.5, fontWeight: 600 }}>
                              Төрсөн газар / Нутаг
                              <input
                                value={relForm.birth_place}
                                onChange={(e) => setRelForm({ ...relForm, birth_place: e.target.value })}
                                maxLength={240}
                                disabled={relBusy}
                                style={{ minHeight: 40, padding: '7px 10px', borderRadius: 10, border: '1.5px solid var(--goldl)', background: 'var(--card, var(--bg))', color: 'var(--hd)', font: 'inherit' }}
                              />
                            </label>

                            <label style={{ display: 'grid', gap: 4, fontSize: 12.5, fontWeight: 600 }}>
                              Товч намтар
                              <textarea
                                rows={2}
                                value={relForm.short_description}
                                onChange={(e) => setRelForm({ ...relForm, short_description: e.target.value })}
                                maxLength={1000}
                                disabled={relBusy}
                                style={{ padding: '8px 10px', borderRadius: 10, border: '1.5px solid var(--goldl)', background: 'var(--card, var(--bg))', color: 'var(--hd)', font: 'inherit', resize: 'vertical' }}
                              />
                            </label>

                            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                              <button type="submit" className="dash-tree-showcase__open" disabled={relBusy}>
                                {relBusy ? 'Хадгалж байна…' : 'Өөрчлөлт хадгалах'}
                              </button>
                              <button type="button" className="hush-chip-btn" disabled={relBusy} onClick={() => setEditingRelId(null)}>
                                Болих
                              </button>
                            </div>
                          </form>
                        )}
                      </div>
                    );
                  })}
                </div>
              </article>
            )}

            <div className="settings-v2-two-col">
              <article className="settings-v2-card">
                <div className="settings-v2-row-between">
                  <div className="settings-v2-icon-title">
                    <Mail size={18} />
                    <div>
                      <h3>Имэйл</h3>
                      <small>{emailIdentity?.display_identifier || user?.email || 'Холбогдоогүй'}</small>
                    </div>
                  </div>
                  {emailIdentity?.verified ? (
                    <span className="settings-v2-badge is-ok"><Check size={13} /> Баталгаажсан</span>
                  ) : emailIdentity ? (
                    <button type="button" className="hush-chip-btn" disabled={securityBusy} onClick={() => void requestEmailVerification()}>
                      {securityBusy ? 'Илгээж байна…' : 'Баталгаажуулах'}
                    </button>
                  ) : null}
                </div>
              </article>

              <article className="settings-v2-card">
                <div className="settings-v2-row-between">
                  <div className="settings-v2-icon-title">
                    <Globe2 size={18} />
                    <div>
                      <h3>Google</h3>
                      <small>{googleIdentity?.display_identifier || 'Google бүртгэл холбоогүй'}</small>
                    </div>
                  </div>
                  {googleIdentity ? (
                    <span className="settings-v2-badge is-ok"><Check size={13} /> Холбогдсон</span>
                  ) : googleEnabled && API_BASE ? (
                    <form method="post" action={API_BASE + '/auth/me/google/start'}>
                      <button type="submit" className="hush-chip-btn">Холбох</button>
                    </form>
                  ) : (
                    <span className="settings-v2-badge">Холбогдоогүй</span>
                  )}
                </div>
              </article>
            </div>

            <article className="settings-v2-card">
              <div className="settings-v2-icon-title" style={{ marginBottom: 10 }}>
                <Phone size={18} />
                <div>
                  <h3>Утасны дугаар</h3>
                  <small>
                    {phoneIdentity?.display_identifier || 'Бүртгэгдээгүй'}
                    {phoneIdentity?.verified ? ' · Баталгаажсан' : ''}
                  </small>
                </div>
              </div>
              <PhoneVerification
                purpose="account"
                currentPhone={phoneIdentity?.verified ? '' : phoneIdentity?.display_identifier ?? ''}
                onVerified={() => {
                  void api<Identity[]>('/auth/me/identities').then(setIdentities);
                  setNotice({ kind: 'success', text: 'Утасны дугаар хадгалагдлаа.' });
                }}
              />
            </article>
          </section>
        )}

        {/* TAB 2: APPEARANCE (Zero fluff!) */}
        {tab === 'appearance' && (
          <section className="settings-v2-card" aria-label="Харагдац">
            <div className="settings-v2-theme-grid">
              {THEME_OPTIONS.map((opt) => {
                const isSelected = opt.id === activeTheme;
                return (
                  <button
                    key={opt.id}
                    type="button"
                    className={`settings-v2-theme-card ${isSelected ? 'is-selected' : ''}`}
                    onClick={() => selectTheme(opt.id)}
                  >
                    <div className="settings-v2-theme-preview" style={{ background: opt.bg, borderColor: opt.accent }}>
                      <span className="settings-v2-theme-sb" style={{ background: opt.sb }} />
                      <div className="settings-v2-theme-body">
                        <span className="settings-v2-theme-bar" style={{ background: opt.primary }} />
                        <span className="settings-v2-theme-line" style={{ background: opt.accent }} />
                      </div>
                    </div>
                    <div className="settings-v2-theme-meta">
                      <strong>
                        {opt.name} {isSelected && <Check size={14} />}
                      </strong>
                    </div>
                  </button>
                );
              })}
            </div>
          </section>
        )}

        {/* TAB 3: FAMILY & LINEAGE */}
        {tab === 'family' && (
          <section className="settings-v2-stack" aria-label="Гэр бүл ба удам">
            <article className="settings-v2-card">
              <div className="settings-v2-card-head">
                <h2>Одоогийн гэр бүлийн орчин</h2>
                <p>Таны хандах эрхтэй гэр бүл, нууцлал болон удмын модны тохиргоо.</p>
              </div>

              {families.length === 0 ? (
                <div className="hush-empty">
                  <p>Одоогоор гишүүнчлэлтэй гэр бүл алга.</p>
                  <Link className="dash-tree-showcase__open" href="/invite" style={{ marginTop: 10 }}>
                    Урилга хүлээн авах
                  </Link>
                </div>
              ) : (
                <div className="settings-v2-family-row">
                  {families.length > 1 ? (
                    <label style={{ flex: 1 }}>
                      <span style={{ display: 'block', fontSize: 12.5, fontWeight: 700, marginBottom: 4 }}>Гэр бүл сонгох</span>
                      <select
                        value={selectedFamily?.id ?? ''}
                        onChange={(e) => switchFamily(e.target.value)}
                      >
                        {families.map((f) => (
                          <option key={f.id} value={f.id}>
                            {f.name} ({f.role})
                          </option>
                        ))}
                      </select>
                    </label>
                  ) : (
                    <div>
                      <strong style={{ fontSize: 20, fontFamily: 'var(--font-philosopher), Philosopher, serif' }}>
                        {selectedFamily?.name}
                      </strong>
                      <span className="settings-v2-pill" style={{ marginLeft: 10 }}>
                        {selectedFamily?.role === 'owner'
                          ? 'Эзэмшигч'
                          : selectedFamily?.role === 'editor'
                            ? 'Засварлагч'
                            : 'Гишүүн'}
                      </span>
                    </div>
                  )}

                  {selectedFamily && (
                    <Link className="dash-tree-showcase__open" href={'/tree?family=' + encodeURIComponent(selectedFamily.id)}>
                      Удмын мод нээх →
                    </Link>
                  )}
                </div>
              )}
            </article>

            <OnboardingQuizCard onNotice={setNotice} />
          </section>
        )}

        {/* TAB 4: SECURITY & SIGN OUT */}
        {tab === 'security' && (
          <section className="settings-v2-stack" aria-label="Аюулгүй байдал">
            <div className="settings-v2-two-col">
              <article className="settings-v2-card">
                <div className="settings-v2-row-between">
                  <div className="settings-v2-icon-title">
                    <Mail size={18} />
                    <div>
                      <h3>Имэйл баталгаажуулалт</h3>
                      <small>{emailIdentity?.display_identifier || 'Имэйл холбогдоогүй'}</small>
                    </div>
                  </div>
                  {emailIdentity?.verified ? (
                    <span className="settings-v2-badge is-ok"><Check size={13} /> Баталгаажсан</span>
                  ) : emailIdentity ? (
                    <button type="button" className="hush-chip-btn" disabled={securityBusy} onClick={() => void requestEmailVerification()}>
                      {securityBusy ? 'Илгээж байна…' : 'Баталгаажуулах'}
                    </button>
                  ) : null}
                </div>
              </article>

              <article className="settings-v2-card">
                <div className="settings-v2-row-between">
                  <div className="settings-v2-icon-title">
                    <Globe2 size={18} />
                    <div>
                      <h3>Google аккаунт</h3>
                      <small>{googleIdentity?.display_identifier || 'Холбогдоогүй'}</small>
                    </div>
                  </div>
                  {googleIdentity ? (
                    <span className="settings-v2-badge is-ok"><Check size={13} /> Холбогдсон</span>
                  ) : googleEnabled && API_BASE ? (
                    <form method="post" action={API_BASE + '/auth/me/google/start'}>
                      <button type="submit" className="hush-chip-btn">Холбох</button>
                    </form>
                  ) : (
                    <span className="settings-v2-badge">Боломжгүй</span>
                  )}
                </div>
              </article>
            </div>

            <article className="settings-v2-card">
              <div className="settings-v2-icon-title" style={{ marginBottom: 10 }}>
                <Phone size={18} />
                <div>
                  <h3>Утасны дугаар</h3>
                  <small>
                    {phoneIdentity?.display_identifier || 'Утас холбогдоогүй'} ·{' '}
                    {phoneIdentity?.verified ? 'Баталгаажсан' : 'Баталгаажаагүй'}
                  </small>
                </div>
              </div>
              <PhoneVerification
                purpose="account"
                currentPhone={phoneIdentity?.verified ? '' : phoneIdentity?.display_identifier ?? ''}
                onVerified={() => {
                  void api<Identity[]>('/auth/me/identities').then(setIdentities);
                  setNotice({ kind: 'success', text: 'Утасны дугаар баталгаажиж хадгалагдлаа.' });
                }}
              />
            </article>

            <article className="settings-v2-card">
              <div className="settings-v2-row-between" style={{ marginBottom: 12, flexWrap: 'wrap', gap: 10 }}>
                <div className="settings-v2-icon-title">
                  <Laptop size={18} />
                  <div>
                    <h3>Идэвхтэй нэвтэрсэн төхөөрөмжүүд ({sessions.length})</h3>
                    <small>Таны аккаунт руу нэвтэрсэн байгаа идэвхтэй сессүүдийг хянаж, танихгүй төхөөрөмжийг гаргах боломжтой.</small>
                  </div>
                </div>
                {sessions.some((s) => !s.is_current) && (
                  <button
                    type="button"
                    className="hush-chip-btn"
                    disabled={sessionsBusy}
                    onClick={() => void revokeAllOtherSessions()}
                  >
                    {sessionsBusy ? 'Гаргаж байна…' : 'Бусад бүх төхөөрөмжөөс гарах'}
                  </button>
                )}
              </div>
              {sessions.length === 0 ? (
                <p style={{ margin: 0, fontSize: 13, color: 'var(--gt)' }}>Идэвхтэй нэвтрэлт ачаалж байна эсвэл алга байна.</p>
              ) : (
                <div style={{ display: 'grid', gap: 8 }}>
                  {sessions.map((s) => (
                    <div
                      key={s.id}
                      style={{
                        display: 'flex',
                        justifyContent: 'space-between',
                        alignItems: 'center',
                        gap: 10,
                        flexWrap: 'wrap',
                        padding: '10px 12px',
                        borderRadius: 12,
                        border: s.is_current ? '1.5px solid var(--pr)' : '1px solid var(--goldl)',
                        background: 'var(--bg)',
                      }}
                    >
                      <div>
                        <strong style={{ fontSize: 13.5, color: 'var(--hd)' }}>
                          {s.is_current ? 'Энэ төхөөрөмж (Одоо ашиглаж буй)' : 'Өөр төхөөрөмж / Хөтөч'}
                        </strong>
                        <div style={{ fontSize: 12, color: 'var(--gt)', marginTop: 2 }}>
                          Нэвтэрсэн: {new Date(s.created_at).toLocaleString('mn-MN')} · Дуусах: {new Date(s.expires_at).toLocaleDateString('mn-MN')}
                        </div>
                      </div>
                      {s.is_current ? (
                        <span className="settings-v2-badge is-ok"><Check size={13} /> Идэвхтэй</span>
                      ) : (
                        <button
                          type="button"
                          className="hush-chip-btn"
                          disabled={sessionsBusy}
                          onClick={() => void revokeSingleSession(s.id)}
                        >
                          Гаргах
                        </button>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </article>

            <div className="settings-v2-two-col">
              <article className="settings-v2-card">
                <div className="settings-v2-icon-title" style={{ marginBottom: 10 }}>
                  <KeyRound size={18} />
                  <div>
                    <h3>Нууц үг солих</h3>
                    <small>Шинэчилсний дараа бүх төхөөрөмжөөс гарна.</small>
                  </div>
                </div>
                <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                  <Link className="hush-chip-btn" href="/account/security#password">Нууц үг өөрчлөх</Link>
                  <Link className="hush-chip-btn" href="/password-reset">Нууц үг сэргээх</Link>
                </div>
              </article>

              <article className="settings-v2-card settings-v2-logout">
                <div className="settings-v2-row-between">
                  <div>
                    <h3>Системээс гарах</h3>
                    <small>Энэ төхөөрөмж дээрх нэвтрэлтийг дуусгана.</small>
                  </div>
                  <button
                    type="button"
                    className="oral-btn oral-btn--stop"
                    disabled={logoutBusy}
                    onClick={() => void logout()}
                  >
                    <LogOut size={15} /> {logoutBusy ? 'Гарч байна…' : 'Гарах'}
                  </button>
                </div>
              </article>
            </div>
          </section>
        )}
      </div>
    </main>
  );
}

export default function SettingsPage() {
  return (
    <Suspense
      fallback={
        <main className="settings-v2-page">
          <div className="settings-v2-shell">
            <div className="hush-empty">Тохиргоог ачаалж байна…</div>
          </div>
        </main>
      }
    >
      <SettingsContent />
    </Suspense>
  );
}
