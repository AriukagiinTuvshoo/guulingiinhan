'use client';

import { useEffect, useState } from 'react';

export function BackendWakingBanner() {
  const [waking, setWaking] = useState(false);

  useEffect(() => {
    const onWaking = (event: Event) => {
      const detail = (event as CustomEvent<{ waking?: boolean }>).detail;
      setWaking(Boolean(detail?.waking));
    };
    window.addEventListener('guulingiinhan:backend-waking', onWaking);
    return () => window.removeEventListener('guulingiinhan:backend-waking', onWaking);
  }, []);

  if (!waking) return null;

  return (
    <div
      role="status"
      aria-live="polite"
      style={{
        position: 'fixed',
        top: 12,
        left: '50%',
        transform: 'translateX(-50%)',
        zIndex: 9999,
        display: 'inline-flex',
        alignItems: 'center',
        gap: 10,
        padding: '10px 18px',
        borderRadius: 999,
        background: 'var(--card, #fffdf8)',
        color: 'var(--hd, #24190d)',
        border: '1.5px solid var(--gold, #c9962b)',
        boxShadow: '0 10px 30px rgba(0, 0, 0, 0.18)',
        fontSize: 13,
        fontWeight: 600,
        maxWidth: 'calc(100vw - 24px)',
      }}
    >
      <span aria-hidden="true">⏳</span>
      <span>Сервер амарч байгаад сэрж байна (~15–25 сек хүлээнэ үү)…</span>
    </div>
  );
}
