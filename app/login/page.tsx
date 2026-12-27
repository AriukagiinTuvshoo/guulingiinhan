'use client';

import Link from 'next/link';
import { FormEvent, useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { ArrowRight, Eye, EyeOff, Mail, Smartphone } from 'lucide-react';
import { API_BASE, ApiError, api, AuthBootstrap, Family, primeApiCache, User, warmCsrfToken } from '../../lib/api';
import LivingTreeAuthPortal from '../../components/living-tree-auth-portal';


function authError(cause: unknown) {
  if (cause instanceof ApiError) {
    if (cause.status === 401) return 'Нэвтрэх мэдээлэл буруу байна.';
    if (cause.status === 403) {
      return cause.validationMessage || cause.message || 'Энэ нэвтрэх үйлдлийг одоогоор хийх боломжгүй байна.';
    }
    if (cause.status === 422) return 'Оруулсан мэдээллээ шалгаад дахин оролдоно уу.';
    if (cause.status === 429) return 'Хэт олон оролдлого байна. Түр хүлээгээд дахин оролдоно уу.';
    if (cause.status === 502 || cause.status === 503 || cause.status === 504 || cause.code === 'BACKEND_WAKING' || cause.code === 'DATABASE_UNAVAILABLE') {
      return 'Сервер амарсан горимоос дөнгөж асаж байна. 10 секундийн дараа дахин «Нэвтрэх» дарна уу.';
    }
    if (cause.status >= 500) return 'Нэвтрэх серверийн алдаа гарлаа. Дахин оролдоно уу.';
    if (cause.status === 0) return 'Холболтод асуудал гарлаа. Дахин оролдоно уу.';
  }
  return 'Нэвтэрч чадсангүй. Дахин оролдоно уу.';
}

export default function LoginPage() {
  const router = useRouter();
  const [phoneMode, setPhoneMode] = useState(false);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [googleEnabled, setGoogleEnabled] = useState(false);
  const [showPassword, setShowPassword] = useState(false);
  const [unverifiedEmail, setUnverifiedEmail] = useState('');
  const [resendBusy, setResendBusy] = useState(false);
  const [pendingInvite, setPendingInvite] = useState('');

  const [ready, setReady] = useState(false);

  useEffect(() => {
    setReady(true);
    const hashInvite = new URLSearchParams(window.location.hash.slice(1)).get('invite') || '';
    if (hashInvite) {
      setPendingInvite(hashInvite);
      try { window.sessionStorage.setItem('guulin_pending_invite', hashInvite); } catch { /* ignore */ }
    } else {
      try {
        const stored = window.sessionStorage.getItem('guulin_pending_invite') || '';
        if (stored) setPendingInvite(stored);
      } catch {
        // ignore
      }
    }
    api<{ enabled: boolean }>('/auth/google/config').then((result) => setGoogleEnabled(result.enabled)).catch(() => setGoogleEnabled(false));
    if (new URLSearchParams(window.location.search).get('google') === 'failed') {
      setError('Google-ээр нэвтрэх боломжгүй боллоо. Өмнөх нэвтрэх аргаа ашиглаарай.');
    }
  }, []);

  async function moveToApp(loggedInUser?: User) {
    let invite = new URLSearchParams(window.location.hash.slice(1)).get('invite') || pendingInvite;
    if (!invite) {
      try { invite = window.sessionStorage.getItem('guulin_pending_invite') || ''; } catch { /* ignore */ }
    }
    if (invite) {
      try { window.sessionStorage.removeItem('guulin_pending_invite'); } catch { /* ignore */ }
      router.replace(`/invite#token=${encodeURIComponent(invite)}`);
      return;
    }
    const status = await api<{
      is_admin?: boolean;
      admin_role?: string | null;
      approved: boolean;
      clan_family_id: string | null;
      user?: User;
      families?: Family[];
    }>('/clan/onboarding/status').catch(() => null);

    const resolvedUser = status?.user ?? loggedInUser ?? null;
    if (resolvedUser) {
      primeApiCache('/auth/me', resolvedUser);
    }
    if (Array.isArray(status?.families)) {
      primeApiCache('/families', status.families);
      for (const fam of status.families) {
        primeApiCache('/families/' + encodeURIComponent(fam.id), fam);
      }
    }
    if (resolvedUser && Array.isArray(status?.families) && typeof status?.is_admin === 'boolean') {
      const bootPayload: AuthBootstrap = {
        user: resolvedUser,
        families: status.families,
        is_global_admin: status.is_admin,
        admin_role: status.admin_role ?? null,
        onboarding_approved: status.approved,
        clan_family_id: status.clan_family_id,
      };
      primeApiCache('/auth/bootstrap', bootPayload);
    }

    // Older or unavailable status handlers may omit the admin flag.
    const isAdmin = status?.is_admin ?? await api('/admin/me').then(() => true, () => false);
    if (isAdmin) {
      if (resolvedUser && status?.admin_role) {
        primeApiCache('/admin/me', {
          id: resolvedUser.id,
          email: resolvedUser.email,
          role: status.admin_role,
        });
      }
      router.replace('/admin');
      return;
    }

    if (status) {
      if (status.approved && status.clan_family_id) {
        router.replace(`/tree?family=${encodeURIComponent(status.clan_family_id)}`);
        return;
      }
      if (!status.approved) {
        router.replace('/onboarding');
        return;
      }
    }
    router.replace('/dashboard');
  }

  async function submitLogin(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError('');
    setNotice('');
    setUnverifiedEmail('');
    const values = new FormData(event.currentTarget);
    let identifier = String(values.get('identifier') || '').trim();
    if (phoneMode) {
      const local = identifier.replace(/[\s()-]/g, '').replace(/^\+?976(?=\d{8}$)/, '');
      if (!/^[6-9]\d{7}$/.test(local)) {
        setError('Монголын 8 оронтой утасны дугаараа оруулна уу.');
        return;
      }
      identifier = '+976' + local;
    }
    setBusy(true);
    const wakeTimer = window.setTimeout(() => {
      setNotice('Нэвтрэх хүсэлт үргэлжилж байна. Түр хүлээнэ үү…');
    }, 4000);
    try {
      const loggedInUser = await api<User>('/auth/login', { method: 'POST', body: JSON.stringify({ identifier, password: values.get('password') }) });
      primeApiCache('/auth/me', loggedInUser);
      window.clearTimeout(wakeTimer);
      setNotice('');
      await moveToApp(loggedInUser);
    } catch (cause) {
      window.clearTimeout(wakeTimer);
      setNotice('');
      setError(authError(cause));
      const detailText = cause instanceof ApiError ? (cause.validationMessage || cause.message || '') : '';
      if (
        cause instanceof ApiError &&
        cause.status === 403 &&
        identifier.includes('@') &&
        /имэйл|баталгаажуул|email|verif/i.test(detailText)
      ) {
        setUnverifiedEmail(identifier);
      }
    } finally {
      setBusy(false);
    }
  }

  async function resendVerification() {
    if (!unverifiedEmail || resendBusy) return;
    setResendBusy(true);
    setError('');
    setNotice('');
    try {
      await api('/auth/email/verification/request', {
        method: 'POST',
        body: JSON.stringify({ email: unverifiedEmail }),
      });
      setNotice(`Баталгаажуулах холбоосыг ${unverifiedEmail} хаяг руу дахин илгээлээ. Имэйл (болон Spam хавтас)-аа шалгана уу.`);
    } catch (cause) {
      setError(authError(cause));
    } finally {
      setResendBusy(false);
    }
  }

  return (
    <LivingTreeAuthPortal
      mode="login"
      regionLabel="ГУУЛИНГИЙНХАН нэвтрэх"
      headline="Манай гэр бүлийн түүх"
      subcopy="Алтан мөчир дээр дарж удмын гэрлээ асааж, гэр бүлийнхээ хүмүүс, дурсамж, түүхээ үргэлжлүүлэн хадгалаарай."
    >
      <div className="authv2-heading">
        <h2>{phoneMode ? 'Утсаар нэвтрэх' : 'Тавтай морилно уу'}</h2>
        <p>{phoneMode ? 'Бүртгэлдээ баталгаажуулсан дугаараа ашиглана уу.' : 'Гэр бүлийнхээ санд нэвтэрнэ үү.'}</p>
      </div>

      {notice && <div className="authv2-message authv2-message--success" role="status">{notice}</div>}
      {error && (
        <div id="login-error" className="authv2-message authv2-message--error" role="alert">
          <div>{error}</div>
          {unverifiedEmail && (
            <div style={{ marginTop: 10, display: 'flex', flexWrap: 'wrap', gap: 10, alignItems: 'center' }}>
              <button
                type="button"
                onClick={() => void resendVerification()}
                disabled={resendBusy}
                style={{
                  padding: '6px 12px',
                  borderRadius: 8,
                  border: '1px solid currentColor',
                  background: 'transparent',
                  color: 'inherit',
                  fontSize: 12.5,
                  fontWeight: 700,
                  cursor: 'pointer',
                }}
              >
                {resendBusy ? 'Илгээж байна…' : 'Баталгаажуулах имэйл дахин илгээх'}
              </button>
              <Link prefetch={false} href="/email-verification" style={{ fontSize: 12.5, textDecoration: 'underline', color: 'inherit' }}>
                Баталгаажуулах хуудас →
              </Link>
            </div>
          )}
        </div>
      )}

      <form method="post" className="authv2-form" onSubmit={submitLogin} onFocus={warmCsrfToken}>
        <div className="login-method">
          <label htmlFor="login-email">{phoneMode ? 'Утасны дугаар' : 'Имэйл эсвэл утасны дугаар'}</label>
          <button type="button" disabled={busy} onClick={() => {
            setPhoneMode(!phoneMode);
            setError('');
            setUnverifiedEmail('');
            setNotice('');
          }}>
            {phoneMode ? <><Mail size={16} /> Имэйл</> : <><Smartphone size={16} /> Утас</>}
          </button>
        </div>
        <div className={phoneMode ? 'login-phone' : undefined}>
          {phoneMode && <span>+976</span>}
          <input key={String(phoneMode)} id="login-email" name="identifier"
            type={phoneMode ? 'tel' : 'text'} autoComplete="username" required
            placeholder={phoneMode ? '9911 2233' : 'name@example.com'}
            maxLength={phoneMode ? 20 : 320}
            onChange={() => { setError(''); setUnverifiedEmail(''); }}
            aria-invalid={Boolean(error)} aria-describedby={error ? 'login-error' : undefined} />
        </div>
        <label htmlFor="login-password">Нууц үг</label>
        <div className="authv2-password">
          <input id="login-password" name="password" onFocus={() => {
            warmCsrfToken();
            void import('../../components/app-shell').catch(() => undefined);
            void import('../tree/page').catch(() => undefined);
            void import('../admin/page').catch(() => undefined);
          }} type={showPassword ? 'text' : 'password'} autoComplete="current-password" required maxLength={128} aria-invalid={Boolean(error)} aria-describedby={error ? 'login-error' : undefined} />
          <button type="button" onClick={() => setShowPassword((value) => !value)} aria-label={showPassword ? 'Нууц үгийг нуух' : 'Нууц үгийг харуулах'}>
            {showPassword ? <EyeOff size={17} /> : <Eye size={17} />}
          </button>
        </div>
        <div className="authv2-forgot-row"><Link prefetch={false} href="/password-reset">Нууц үгээ мартсан уу?</Link></div>
        <button className="authv2-submit" type="submit" disabled={!ready || busy}>{busy ? 'Нэвтэрч байна…' : 'Нэвтрэх'} <ArrowRight size={16} /></button>
        {googleEnabled && (
          <>
            <div className="authv2-divider"><span>эсвэл</span></div>
            <button type="button" className="authv2-google" onClick={() => window.location.assign(API_BASE + '/auth/google/start')}>Google-ээр нэвтрэх</button>
          </>
        )}
      </form>

      <p className="authv2-switch">
        Бүртгэлгүй юу?{' '}
        <Link prefetch={false} href={pendingInvite ? `/register#invite=${encodeURIComponent(pendingInvite)}` : '/register'}>
          Бүртгэл үүсгэх
        </Link>
      </p>
    </LivingTreeAuthPortal>
  );
}
