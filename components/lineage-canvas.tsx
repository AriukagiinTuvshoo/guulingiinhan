'use client';

import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { Minus, Plus, Scan } from 'lucide-react';

const MIN_SCALE = 0.45;
const MAX_SCALE = 3.2;

export function LineageCanvas({ children, focus }: { children: ReactNode; focus: string }) {
  const host = useRef<HTMLDivElement>(null);
  const [scale, setScale] = useState(1);
  const scaleRef = useRef(1);
  const dragRef = useRef<{ active: boolean; x: number; y: number }>({ active: false, x: 0, y: 0 });
  const pinchRef = useRef<{
    active: boolean;
    startDist: number;
    startScale: number;
  }>({ active: false, startDist: 0, startScale: 1 });

  useEffect(() => {
    scaleRef.current = scale;
  }, [scale]);

  const applyScaleAtPoint = useCallback((nextRaw: number, clientX?: number, clientY?: number) => {
    const el = host.current;
    const prev = scaleRef.current;
    const next = Math.max(MIN_SCALE, Math.min(MAX_SCALE, Math.round(nextRaw * 100) / 100));
    if (!el || Math.abs(next - prev) < 0.005) return;
    const rect = el.getBoundingClientRect();
    const cx = clientX !== undefined ? clientX - rect.left : el.clientWidth / 2;
    const cy = clientY !== undefined ? clientY - rect.top : el.clientHeight / 2;
    const ratio = next / prev;
    const nextLeft = (el.scrollLeft + cx) * ratio - cx;
    const nextTop = (el.scrollTop + cy) * ratio - cy;
    scaleRef.current = next;
    setScale(next);
    requestAnimationFrame(() => {
      el.scrollLeft = Math.max(0, nextLeft);
      el.scrollTop = Math.max(0, nextTop);
    });
  }, []);

  useLayoutEffect(() => {
    const el = host.current;
    if (!el) return;
    const selected = el.querySelector('.hush-node.is-sel')?.getBoundingClientRect();
    const bounds = el.getBoundingClientRect();
    el.scrollLeft = selected
      ? el.scrollLeft + selected.left + selected.width / 2 - bounds.left - el.clientWidth / 2
      : (el.scrollWidth - el.clientWidth) / 2;
    el.scrollTop = selected
      ? el.scrollTop + selected.top + selected.height / 2 - bounds.top - el.clientHeight / 2
      : (el.scrollHeight - el.clientHeight) / 2;
  }, [focus]);

  // 2-finger pinch-to-zoom on mobile + Ctrl/trackpad wheel zoom on desktop
  useEffect(() => {
    const el = host.current;
    if (!el) return;

    const onTouchStart = (e: TouchEvent) => {
      if (e.touches.length === 2) {
        const dx = e.touches[1].clientX - e.touches[0].clientX;
        const dy = e.touches[1].clientY - e.touches[0].clientY;
        pinchRef.current = {
          active: true,
          startDist: Math.hypot(dx, dy) || 1,
          startScale: scaleRef.current,
        };
      }
    };

    const onTouchMove = (e: TouchEvent) => {
      if (e.touches.length === 2 && pinchRef.current.active) {
        e.preventDefault();
        const dx = e.touches[1].clientX - e.touches[0].clientX;
        const dy = e.touches[1].clientY - e.touches[0].clientY;
        const dist = Math.hypot(dx, dy) || 1;
        const midX = (e.touches[0].clientX + e.touches[1].clientX) / 2;
        const midY = (e.touches[0].clientY + e.touches[1].clientY) / 2;
        const factor = dist / pinchRef.current.startDist;
        applyScaleAtPoint(pinchRef.current.startScale * factor, midX, midY);
      }
    };

    const onTouchEnd = (e: TouchEvent) => {
      if (e.touches.length < 2) {
        pinchRef.current.active = false;
      }
    };

    const onWheel = (e: WheelEvent) => {
      if (!e.ctrlKey && !e.metaKey) return;
      e.preventDefault();
      const delta = e.deltaY < 0 ? 0.14 : -0.14;
      applyScaleAtPoint(scaleRef.current + delta, e.clientX, e.clientY);
    };

    el.addEventListener('touchstart', onTouchStart, { passive: true });
    el.addEventListener('touchmove', onTouchMove, { passive: false });
    el.addEventListener('touchend', onTouchEnd, { passive: true });
    el.addEventListener('touchcancel', onTouchEnd, { passive: true });
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => {
      el.removeEventListener('touchstart', onTouchStart);
      el.removeEventListener('touchmove', onTouchMove);
      el.removeEventListener('touchend', onTouchEnd);
      el.removeEventListener('touchcancel', onTouchEnd);
      el.removeEventListener('wheel', onWheel);
    };
  }, [applyScaleAtPoint]);

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.pointerType !== 'mouse' || (e.target as HTMLElement).closest('button, a, g[role="button"]')) return;
    dragRef.current = { active: true, x: e.clientX, y: e.clientY };
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!dragRef.current.active) return;
    e.currentTarget.scrollBy(dragRef.current.x - e.clientX, dragRef.current.y - e.clientY);
    dragRef.current.x = e.clientX;
    dragRef.current.y = e.clientY;
  };

  const handlePointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!dragRef.current.active) return;
    dragRef.current.active = false;
    try {
      (e.currentTarget as HTMLElement).releasePointerCapture(e.pointerId);
    } catch {
      // Ignore if pointer capture already released.
    }
  };

  return (
    <div className="atlas-canvas">
      <div
        className="hush-canvas"
        ref={host}
        data-zoomed={scale > 1.01 ? 'true' : undefined}
        style={{ touchAction: 'pan-x pan-y', cursor: 'grab' }}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerCancel={handlePointerUp}
        onKeyDown={(event) => {
          if (event.defaultPrevented || !['Enter', ' '].includes(event.key)) return;
          const node = (event.target as Element).closest('g[role=button]');
          if (node) {
            event.preventDefault();
            node.dispatchEvent(new MouseEvent('click', { bubbles: true }));
          }
        }}
      >
        <div style={{ width: `${Math.round(scale * 100)}%`, margin: '0 auto' }}>
          {children}
        </div>
      </div>
      <div className="atlas-scale" role="group" aria-label="Зургийн хэмжээ">
        <button
          type="button"
          aria-label="Жижигрүүлэх"
          disabled={scale <= MIN_SCALE}
          onClick={() => applyScaleAtPoint(scale - 0.25)}
        >
          <Minus size={17} />
        </button>
        <button
          type="button"
          onClick={() => applyScaleAtPoint(1)}
          aria-label="Анхны хэмжээ"
        >
          <Scan size={16} /> {Math.round(scale * 100)}%
        </button>
        <button
          type="button"
          aria-label="Томруулах"
          disabled={scale >= MAX_SCALE}
          onClick={() => applyScaleAtPoint(scale + 0.25)}
        >
          <Plus size={17} />
        </button>
      </div>
    </div>
  );
}
