'use client';

import { useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { Minus, Plus, Scan } from 'lucide-react';

export function LineageCanvas({ children, focus }: { children: ReactNode; focus: string }) {
  const host = useRef<HTMLDivElement>(null);
  const [scale, setScale] = useState(1);
  useLayoutEffect(() => {
    const el = host.current;
    if (!el) return;
    const selected = el.querySelector('.hush-node.is-sel')?.getBoundingClientRect();
    const bounds = el.getBoundingClientRect();
    el.scrollLeft = selected ? el.scrollLeft + selected.left + selected.width / 2 - bounds.left - el.clientWidth / 2 : (el.scrollWidth - el.clientWidth) / 2;
    el.scrollTop = selected ? el.scrollTop + selected.top + selected.height / 2 - bounds.top - el.clientHeight / 2 : (el.scrollHeight - el.clientHeight) / 2;
  }, [scale, focus]);
  return (
    <div className="atlas-canvas">
      <div className="hush-canvas" ref={host} onKeyDown={event => {
        if (event.defaultPrevented || !['Enter',' '].includes(event.key)) return;
        const node = (event.target as Element).closest('g[role=button]');
        if (node) {
          event.preventDefault();
          node.dispatchEvent(new MouseEvent('click', { bubbles: true }));
        }
      }}>
        <div style={{ width: scale * 100 + '%' }}>{children}</div>
      </div>
      <div className="atlas-scale" role="group" aria-label="Зургийн хэмжээ">
        <button type="button" aria-label="Жижигрүүлэх" disabled={scale === 1} onClick={() => setScale(scale - 0.5)}><Minus size={17}/></button>
        <button type="button" onClick={() => setScale(1)} aria-label="Анхны хэмжээ"><Scan size={16}/>{scale * 100}%</button>
        <button type="button" aria-label="Томруулах" disabled={scale === 4} onClick={() => setScale(scale + 0.5)}><Plus size={17}/></button>
      </div>
    </div>
  );
}
