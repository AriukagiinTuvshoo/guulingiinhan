'use client';

import { useState } from 'react';
import { api } from '../lib/api';

export default function GoogleLinkButton({ className, children }: { className: string; children: string }) {
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);

  async function linkAccount() {
    setBusy(true);
    setFailed(false);
    try {
      const result = await api<{ authorization_url: string }>('/auth/me/google/start', {
        method: 'POST',
        headers: { Accept: 'application/json' },
        redirect: 'error',
      });
      const destination = new URL(result.authorization_url);
      if (destination.origin !== 'https://accounts.google.com' || destination.pathname !== '/o/oauth2/v2/auth') {
        throw new Error('Unexpected Google authorization URL');
      }
      window.location.assign(destination.href);
    } catch {
      setFailed(true);
      setBusy(false);
    }
  }

  return (
    <div>
      <button type="button" className={className} disabled={busy} onClick={linkAccount}>
        {busy ? 'Холбож байна…' : children}
      </button>
      {failed && <p role="alert">Google аккаунт холбож чадсангүй. Дахин оролдоно уу.</p>}
    </div>
  );
}
