'use client';

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import {
  BookOpen,
  Compass,
  FileBadge,
  Maximize2,
  Minimize2,
  Minus,
  Plus,
  Printer,
  RotateCcw,
  Scan,
} from 'lucide-react';
import { personName, TreePerson } from '../lib/api';
import { AdvancedTreeLayout } from '../lib/tree-layout';
import ProfilePhoto from './profile-photo';
import { UlziiKnot } from './mongolian-ornament-band';
import '../app/golden-tree.css';

interface GoldenHeritageTreeProps {
  layout: AdvancedTreeLayout;
  selectedId: string;
  onSelect: (personId: string) => void;
  onToggleCollapse?: (unitId: string, focalPersonId: string, isFrontier: boolean) => void;
  loadingUnitId?: string | null;
  bloodlineMode: string;
  activeBloodlineIds: Set<string>;
  timeTravelOpen: boolean;
  timeYear: number;
  currentYear: number;
  isFullscreen: boolean;
  onToggleFullscreen: () => void;
  canPrint?: boolean;
  onOpenKinship: () => void;
  onOpenCertificate: () => void;
  onOpenBook: () => void;
  onOpenExport: () => void;
}

function initials(person: Pick<TreePerson, 'first_name' | 'last_name'>) {
  const parts = [person.last_name, person.first_name].filter(Boolean) as string[];
  if (parts.length >= 2) {
    return `${parts[0].slice(0, 1)}${parts[1].slice(0, 1)}`.toUpperCase();
  }
  if (parts.length === 1) {
    return parts[0].trim().slice(0, 2).toUpperCase() || '?';
  }
  return '?';
}

function yearsText(person: TreePerson) {
  const b = person.birth_date?.slice(0, 4);
  const d = !person.is_alive ? person.death_date?.slice(0, 4) : null;
  if (b && d) return `${b}–${d}`;
  if (b) return person.is_alive ? `${b}–одоо` : `${b}–…`;
  return person.is_alive ? 'Амьд сэрүүн' : 'Нас барсан';
}

export default function GoldenHeritageTree({
  layout,
  selectedId,
  onSelect,
  onToggleCollapse,
  loadingUnitId,
  bloodlineMode,
  activeBloodlineIds,
  timeTravelOpen,
  timeYear,
  currentYear,
  isFullscreen,
  onToggleFullscreen,
  canPrint = false,
  onOpenKinship,
  onOpenCertificate,
  onOpenBook,
  onOpenExport,
}: GoldenHeritageTreeProps) {
  const [zoom, setZoom] = useState(0.88);
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const [dragging, setDragging] = useState(false);
  const scrollRef = useRef<HTMLDivElement>(null);
  const dragStart = useRef({ x: 0, y: 0 });
  const zoomRef = useRef(zoom);
  const panRef = useRef(pan);
  const pinchRef = useRef<{ active: boolean; startDist: number; startZoom: number }>({
    active: false,
    startDist: 0,
    startZoom: 0.88,
  });
  const anchorRef = useRef<{ personId: string; prevX: number; prevY: number } | null>(null);
  const selected = useRef(selectedId);

  useEffect(() => {
    zoomRef.current = zoom;
    panRef.current = pan;
  }, [zoom, pan]);
  useLayoutEffect(() => {
    selected.current = selectedId;
    const node = layout.nodeById.get(selectedId);
    const el = scrollRef.current;
    if (!node || !el) return;
    const card = document.getElementById('tree-person-' + selectedId)?.getBoundingClientRect();
    if (!card) return;
    const view = el.getBoundingClientRect();
    if (card.left < view.left || card.right > view.right || card.top < view.top || card.bottom > view.bottom - 74) {
      el.scrollBy({ left: card.left + card.width / 2 - view.left - view.width / 2,
        top: card.top + card.height / 2 - view.top - (view.height - 74) / 2, behavior: 'instant' });
    }
  }, [selectedId, layout]);

  const frame = useCallback((fit: boolean, reset = false) => {
    const el = scrollRef.current;
    if (!el || !layout.nodes.length || !el.clientWidth) return;
    const w = el.clientWidth;
    const h = el.clientHeight - 74;
    const ratio = Math.min((w - 24) / layout.width, h / layout.height, 1);
    const isNarrow = w < 680;
    const minDefault = fit || isNarrow ? 0.25 : 0.78;
    const scale = reset ? 1 : Math.max(fit ? 0.06 : minDefault, Math.floor(ratio * 100) / 100);
    const node = layout.nodeById.get(selected.current) ?? layout.nodes[0];
    const x = Math.max(0, (w - layout.width * scale) / 2);
    const y = Math.max(0, (h - layout.height * scale) / 2);
    setZoom(scale);
    setPan({ x, y });
    requestAnimationFrame(() => {
      el.scrollLeft = (node.x + node.width / 2) * scale + x - w / 2;
      el.scrollTop = (node.y + node.height / 2) * scale + y - h / 2;
    });
  }, [layout]);

  const applyZoomAtPoint = useCallback((nextRaw: number, clientX?: number, clientY?: number) => {
    const el = scrollRef.current;
    if (!el) return;
    const prevZoom = zoomRef.current;
    const prevPan = panRef.current;
    const next = Math.max(0.18, Math.min(2.2, Math.round(nextRaw * 100) / 100));
    if (Math.abs(next - prevZoom) < 0.005) return;
    const rect = el.getBoundingClientRect();
    const cx = clientX !== undefined ? clientX - rect.left : el.clientWidth / 2;
    const cy = clientY !== undefined ? clientY - rect.top : (el.clientHeight - 74) / 2;
    const x = Math.max(0, el.clientWidth / 2 - (layout.width * next) / 2);
    const y = Math.max(0, (el.clientHeight - 74) / 2 - (layout.height * next) / 2);
    const left = ((el.scrollLeft + cx - prevPan.x) * next) / prevZoom - cx + x;
    const top = ((el.scrollTop + cy - prevPan.y) * next) / prevZoom - cy + y;
    zoomRef.current = next;
    panRef.current = { x, y };
    setPan({ x, y });
    setZoom(next);
    requestAnimationFrame(() => el.scrollTo({ left: Math.max(0, left), top: Math.max(0, top) }));
  }, [layout.height, layout.width]);

  // Native 2-finger pinch-to-zoom on mobile + Ctrl/trackpad wheel zoom
  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;

    const onTouchStart = (e: TouchEvent) => {
      if (e.touches.length === 2) {
        const dx = e.touches[1].clientX - e.touches[0].clientX;
        const dy = e.touches[1].clientY - e.touches[0].clientY;
        pinchRef.current = {
          active: true,
          startDist: Math.hypot(dx, dy) || 1,
          startZoom: zoomRef.current,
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
        applyZoomAtPoint(pinchRef.current.startZoom * factor, midX, midY);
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
      const delta = e.deltaY < 0 ? 0.12 : -0.12;
      applyZoomAtPoint(zoomRef.current + delta, e.clientX, e.clientY);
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
  }, [applyZoomAtPoint]);

  useLayoutEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const resize = new ResizeObserver(() => frame(false));
    resize.observe(el);
    return () => resize.disconnect();
  }, [frame]);

  function zoomBy(delta: number) {
    const el = scrollRef.current;
    if (!el) return;
    const next = Math.max(0.06, Math.min(1.8, Number((zoom + delta).toFixed(2))));
    const cx = el.clientWidth / 2;
    const cy = (el.clientHeight - 74) / 2;
    const x = Math.max(0, cx - layout.width * next / 2);
    const y = Math.max(0, cy - layout.height * next / 2);
    const left = (el.scrollLeft + cx - pan.x) * next / zoom - cx + x;
    const top = (el.scrollTop + cy - pan.y) * next / zoom - cy + y;
    setPan({ x, y });
    setZoom(next);
    requestAnimationFrame(() => el.scrollTo({ left, top }));
  }

  // Preserve the clicked node's exact screen position after collapse/expand relayout.
  useLayoutEffect(() => {
    const anchor = anchorRef.current;
    if (!anchor) return;
    const nextNode = layout.nodeById.get(anchor.personId);
    anchorRef.current = null;
    if (!nextNode) return;
    const dx = (nextNode.x - anchor.prevX) * zoom;
    const dy = (nextNode.y - anchor.prevY) * zoom;
    if (Math.abs(dx) > 0.5 || Math.abs(dy) > 0.5) {
      const scroller = scrollRef.current;
      if (scroller) {
        scroller.scrollLeft = Math.max(0, scroller.scrollLeft + dx);
        scroller.scrollTop = Math.max(0, scroller.scrollTop + dy);
      } else {
        setPan((prev) => ({ x: Math.round(prev.x - dx), y: Math.round(prev.y - dy) }));
      }
    }
  }, [layout, zoom]);

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.pointerType !== 'mouse' || (e.target as HTMLElement).closest('button, a')) return;
    setDragging(true);
    dragStart.current = { x: e.clientX, y: e.clientY };

    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!dragging) return;
    e.currentTarget.scrollBy(dragStart.current.x - e.clientX, dragStart.current.y - e.clientY);
    dragStart.current = { x: e.clientX, y: e.clientY };
  };

  const handlePointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!dragging) return;
    setDragging(false);
    try {
      (e.currentTarget as HTMLElement).releasePointerCapture(e.pointerId);
    } catch {
      // ignore
    }
  };

  return (
    <div className={`golden-tree-viewport${isFullscreen ? ' is-fullscreen' : ''}`}>
      <div
        ref={scrollRef}
        className={`golden-tree-scroll${dragging ? ' is-dragging' : ''}`}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerCancel={handlePointerUp}
        aria-label="Алтан удмын модны интерактив талбар"
      >
        <div
          style={{
            width: layout.width * zoom + pan.x * 2,
            height: layout.height * zoom + pan.y * 2 + 74,
            overflow: 'clip',
            position: 'relative',
          }}
        >
          <div
            className="golden-tree-stage"
            style={{
              width: layout.width,
              height: layout.height,
              transform: `translate(${pan.x}px, ${pan.y}px) scale(${zoom})`,
              transition: 'none',
            }}
          >
            {/* Root-anchored Generation Labels (1-р үе … 9-р үе, or ? when root not loaded) */}
            {layout.generationHeaders.map((header) => (
              <div
                key={`gen-${header.generation}`}
                className="golden-gen-badge"
                style={{ top: header.y - 32 }}
                aria-label={`${header.label} (${header.count} хүн)`}
              >
                <span>{header.label}</span>
                <small>({header.count})</small>
              </div>
            ))}

            {/* Calligraphic Burnished-Gold Curved Bezier Connectors */}
            <svg
              className="golden-tree-svg"
              width={layout.width}
              height={layout.height}
              viewBox={`0 0 ${layout.width} ${layout.height}`}
              aria-hidden="true"
            >
              <defs>
                <linearGradient
                  id="guulin-gold-stroke"
                  gradientUnits="userSpaceOnUse"
                  x1="0"
                  y1="0"
                  x2="0"
                  y2={Math.max(layout.height, 1)}
                >
                  <stop offset="0%" stopColor="var(--foil-light)" />
                  <stop offset="45%" stopColor="var(--foil-mid)" />
                  <stop offset="100%" stopColor="var(--foil-dark)" />
                </linearGradient>
              </defs>

              {/* Marriage bridges inside couple units */}
              {layout.unions.map((u) => {
                const n1 = layout.nodeById.get(u.person1Id);
                const n2 = layout.nodeById.get(u.person2Id);
                if (!n1 || !n2) return null;
                const left = n1.x <= n2.x ? n1 : n2;
                const right = n1.x <= n2.x ? n2 : n1;
                const x1 = left.x + left.width;
                const x2 = right.x;
                return (
                  <g key={u.id}>
                    <line
                      x1={x1}
                      y1={u.y}
                      x2={x2}
                      y2={u.y}
                      className={`golden-marriage-line${u.status === 'divorced' ? ' is-divorced' : ''}`}
                    />
                    <UlziiKnot x={u.x} y={u.y} scale={0.55} />
                  </g>
                );
              })}

              {/* Smooth S-curve Bezier parent -> child branches */}
              {layout.buses.map((bus) => {
                const parentActive =
                  bloodlineMode !== 'none' && bus.parents.some((pid) => activeBloodlineIds.has(pid));
                return bus.children.map((child) => {
                  const childActive = bloodlineMode !== 'none' && activeBloodlineIds.has(child.id);
                  const isActive = parentActive && childActive;
                  const isDimmed = bloodlineMode !== 'none' && !isActive;
                  const midY = Math.round((bus.sourceY + child.y) / 2);
                  const d = `M ${bus.sourceX} ${bus.sourceY} C ${bus.sourceX} ${midY}, ${child.x} ${midY}, ${child.x} ${child.y}`;
                  return (
                    <path
                      key={`${bus.id}-${child.id}`}
                      d={d}
                      className={`golden-bezier-path${isActive ? ' is-active' : isDimmed ? ' is-dimmed' : ''}`}
                    />
                  );
                });
              })}

              {/* Non-tree secondary lineage parent dashed edges */}
              {layout.secondaryEdges.map((edge) => {
                const midY = Math.round((edge.y1 + edge.y2) / 2);
                const d = `M ${edge.x1} ${edge.y1} C ${edge.x1} ${midY}, ${edge.x2} ${midY}, ${edge.x2} ${edge.y2}`;
                return (
                  <path
                    key={edge.id}
                    d={d}
                    className="golden-bezier-path is-secondary"
                  />
                );
              })}
            </svg>

            {/* Compact Obsidian Portrait Cards (Photo, Name, Years only) */}
            {layout.nodes.map((node) => {
              const person = node.person;
              const selected = person.id === selectedId;
              const isHighlighted = bloodlineMode !== 'none' && activeBloodlineIds.has(person.id);
              const isDimmed = bloodlineMode !== 'none' && !isHighlighted;

              let timeClass = '';
              let ageAtYear: number | null = null;
              if (timeTravelOpen) {
                const bYear = person.birth_date ? Number.parseInt(person.birth_date.slice(0, 4), 10) : Number.NaN;
                const dYear = person.death_date ? Number.parseInt(person.death_date.slice(0, 4), 10) : Number.NaN;
                if (!Number.isNaN(bYear)) {
                  if (timeYear < bYear) timeClass = ' is-time-unborn';
                  else if (!person.is_alive && !Number.isNaN(dYear) && timeYear > dYear) timeClass = ' is-time-passed';
                  else {
                    timeClass = ' is-time-alive';
                    ageAtYear = timeYear - bYear;
                  }
                } else if (person.is_alive && timeYear >= currentYear - 35) {
                  timeClass = ' is-time-alive';
                } else {
                  timeClass = ' is-time-unborn';
                }
              }

              return (
                <article
                  key={person.id}
                  id={`tree-person-${person.id}`}
                  className={`golden-node-card ${person.gender === 'female' ? 'is-female' : 'is-male'}${selected ? ' is-selected' : ''}${isDimmed ? ' is-dimmed' : ''}${timeClass}`}
                  style={{
                    left: node.x,
                    top: node.y,
                    width: node.width,
                    height: node.height,
                  }}
                >
                  {timeTravelOpen && ageAtYear !== null && (
                    <span className="tree-time-age-pill">{ageAtYear} нас</span>
                  )}
                  <button
                    type="button"
                    className="golden-node-btn"
                    aria-pressed={selected}
                    aria-label={`${personName(person)} хүнийг сонгох`}
                    onClick={() => onSelect(person.id)}
                  >
                    <span className="golden-node-avatar" aria-hidden="true">
                      <ProfilePhoto
                        url={person.profile_photo_url}
                        name={personName(person) || 'Хүн'}
                        fallback={initials(person)}
                        className="golden-node-photo"
                      />
                    </span>
                    <strong className="golden-node-name">{personName(person) || 'Нэргүй хүн'}</strong>
                    <span className="golden-node-years">{yearsText(person)}</span>
                  </button>
                </article>
              );
            })}

            {/* Per-unit Collapse / Expand Pills with Descendant Count */}
            {onToggleCollapse &&
              layout.unitControls.map((ctrl) => {
                const isLoading = loadingUnitId === ctrl.unitId;
                const labelText = isLoading
                  ? '…'
                  : ctrl.isCollapsed
                    ? ctrl.hiddenDescendantCount > 0
                      ? `+${ctrl.hiddenDescendantCount}`
                      : '+…'
                    : '−';
                return (
                  <button
                    key={`ctrl-${ctrl.unitId}`}
                    type="button"
                    className={`golden-dock-btn golden-unit-toggle${ctrl.isCollapsed ? ' is-active' : ''}`}
                    style={{ left: ctrl.x, top: ctrl.y }}
                    disabled={isLoading}
                    aria-expanded={!ctrl.isCollapsed}
                    aria-label={
                      ctrl.isCollapsed
                        ? `Салбар нээх (${ctrl.hiddenDescendantCount} үр хойч)`
                        : 'Салбар хураах'
                    }
                    onClick={() => {
                      const focalNode = layout.nodeById.get(ctrl.focalPersonId);
                      if (focalNode) {
                        anchorRef.current = {
                          personId: ctrl.focalPersonId,
                          prevX: focalNode.x,
                          prevY: focalNode.y,
                        };
                      }
                      onToggleCollapse(ctrl.unitId, ctrl.focalPersonId, ctrl.isFrontier);
                    }}
                  >
                    {labelText}
                  </button>
                );
              })}
          </div>
        </div>
      </div>

      {/* Floating Bottom-Center Glassmorphic Dock */}
      <div className="golden-tree-dock" role="toolbar" aria-label="Удмын модны удирдлага">
        <button
          type="button"
          className="golden-dock-btn"
          onClick={() => zoomBy(-0.1)}
          aria-label="Жижигрүүлэх"
        >
          <Minus size={14} />
        </button>
        <span className="golden-dock-zoom-readout">{Math.round(zoom * 100)}%</span>
        <button
          type="button"
          className="golden-dock-btn"
          onClick={() => zoomBy(0.1)}
          aria-label="Томруулах"
        >
          <Plus size={14} />
        </button>
        <button
          type="button"
          className="golden-dock-btn"
          onClick={() => frame(true)}
          aria-label="Дэлгэцэд багтаах"
          title="Дэлгэцэд багтаах"
        >
          <Scan size={13} /> Багтаах
        </button>
        <button
          type="button"
          className="golden-dock-btn"
          onClick={() => frame(false, true)}
          aria-label="Тэгшлэх"
          title="Тэгшлэх"
        >
          <RotateCcw size={14} />
        </button>
        <button
          type="button"
          className="golden-dock-btn"
          onClick={onToggleFullscreen}
          aria-label={isFullscreen ? 'Бүтэн дэлгэцээс гарах' : 'Бүтэн дэлгэц'}
        >
          {isFullscreen ? <Minimize2 size={13} /> : <Maximize2 size={13} />}
        </button>
      </div>
    </div>
  );
}
