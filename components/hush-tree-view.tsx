'use client';

import { useMemo, useState } from 'react';
import { ArrowUpDown, Plus } from 'lucide-react';
import { personName, TreeData, TreePerson } from '../lib/api';
import { LineageCanvas } from './lineage-canvas';
import type { RelativeRole } from './pedigree-wizard-modal';

interface HushTreeViewProps {
  tree: TreeData;
  selectedId: string;
  onSelect: (personId: string) => void;
  canEdit?: boolean;
  onQuickAdd?: (anchorPersonId: string, role: RelativeRole) => void;
  timeTravelOpen?: boolean;
  timeYear?: number;
}

interface HushUnit {
  id: string;
  person: TreePerson;
  spouse: TreePerson | null;
  parent: HushUnit | null;
  children: HushUnit[];
  gen: number;
  leaves: number;
  cx: number;
  cy: number;
}

function shortName(p: TreePerson) {
  return p.first_name || p.last_name || '?';
}

function initialChar(p: TreePerson) {
  const parts = [p.last_name, p.first_name].filter(Boolean) as string[];
  if (parts.length >= 2) {
    return `${parts[0].slice(0, 1)}${parts[1].slice(0, 1)}`.toUpperCase();
  }
  return shortName(p).slice(0, 2).toUpperCase();
}

function isMale(p: TreePerson) {
  return p.gender === 'male';
}

function yearsLabel(p: TreePerson) {
  const b = p.birth_date?.slice(0, 4);
  const d = !p.is_alive ? p.death_date?.slice(0, 4) : null;
  if (b && d) return `${b}–${d}`;
  if (b) return p.is_alive ? `${b}–одоо` : `${b}–…`;
  return p.is_alive ? 'Амьд' : 'Бурхан болсон';
}

function isAliveInYear(p: TreePerson, year: number): boolean {
  const b = p.birth_date ? Number(p.birth_date.slice(0, 4)) : NaN;
  const d = !p.is_alive && p.death_date ? Number(p.death_date.slice(0, 4)) : NaN;
  if (!Number.isNaN(b) && b > year) return false;
  if (!Number.isNaN(d) && d < year) return false;
  return true;
}

export default function HushTreeView({
  tree,
  selectedId,
  onSelect,
  canEdit = false,
  onQuickAdd,
  timeTravelOpen = false,
  timeYear = new Date().getFullYear(),
}: HushTreeViewProps) {
  // false = upward-growing cedar (1st gen at bottom roots, descendants grow up into canopy)
  const [topDown, setTopDown] = useState(false);

  const built = useMemo(() => {
    if (!tree.persons.length) return null;

    const byId = new Map<string, TreePerson>();
    tree.persons.forEach((p) => byId.set(p.id, p));

    const parentsOf = new Map<string, string[]>();
    const childrenOf = new Map<string, string[]>();
    tree.parent_child_relationships.forEach((rel) => {
      if (!byId.has(rel.parent_id) || !byId.has(rel.child_id)) return;
      const pList = parentsOf.get(rel.child_id) ?? [];
      if (!pList.includes(rel.parent_id)) pList.push(rel.parent_id);
      parentsOf.set(rel.child_id, pList);

      const cList = childrenOf.get(rel.parent_id) ?? [];
      if (!cList.includes(rel.child_id)) cList.push(rel.child_id);
      childrenOf.set(rel.parent_id, cList);
    });

    const spousesOf = new Map<string, string[]>();
    tree.marriages.forEach((m) => {
      if (!byId.has(m.person_1_id) || !byId.has(m.person_2_id)) return;
      const a = spousesOf.get(m.person_1_id) ?? [];
      if (!a.includes(m.person_2_id)) a.push(m.person_2_id);
      spousesOf.set(m.person_1_id, a);

      const b = spousesOf.get(m.person_2_id) ?? [];
      if (!b.includes(m.person_1_id)) b.push(m.person_1_id);
      spousesOf.set(m.person_2_id, b);
    });

    // Pick founding root ancestor (preferring lineage root or top-most ancestor with most children)
    const roots = tree.persons.filter((p) => (parentsOf.get(p.id)?.length ?? 0) === 0);
    const preferredRoot =
      (tree.lineage_root_person_id && byId.get(tree.lineage_root_person_id)) ||
      roots.sort((a, b) => {
        const diff = (childrenOf.get(b.id)?.length ?? 0) - (childrenOf.get(a.id)?.length ?? 0);
        if (diff !== 0) return diff;
        return (isMale(b) ? 1 : 0) - (isMale(a) ? 1 : 0);
      })[0] ||
      tree.persons[0];

    const visited = new Set<string>();
    const unitByPerson = new Map<string, HushUnit>();
    const allUnits: HushUnit[] = [];

    function buildUnit(p: TreePerson, parent: HushUnit | null, gen: number): HushUnit {
      visited.add(p.id);
      const spId = (spousesOf.get(p.id) ?? []).find((id) => !visited.has(id));
      const sp = spId ? byId.get(spId) ?? null : null;
      if (sp) visited.add(sp.id);

      const unit: HushUnit = {
        id: p.id,
        person: p,
        spouse: sp,
        parent,
        children: [],
        gen,
        leaves: 1,
        cx: 0,
        cy: 0,
      };
      allUnits.push(unit);
      unitByPerson.set(p.id, unit);
      if (sp) unitByPerson.set(sp.id, unit);

      const kidIds = new Set<string>(childrenOf.get(p.id) ?? []);
      if (sp) (childrenOf.get(sp.id) ?? []).forEach((cid) => kidIds.add(cid));

      const sortedKids = Array.from(kidIds)
        .filter((cid) => !visited.has(cid) && byId.has(cid))
        .map((cid) => byId.get(cid)!)
        .sort((a, b) => (a.birth_date || '9999').localeCompare(b.birth_date || '9999'));

      for (const kid of sortedKids) {
        if (!visited.has(kid.id) && gen < 10) {
          unit.children.push(buildUnit(kid, unit, gen + 1));
        }
      }

      const ownWidthUnits = sp ? 1.55 : 1;
      unit.leaves = unit.children.length
        ? Math.max(ownWidthUnits, unit.children.reduce((sum, c) => sum + c.leaves, 0))
        : ownWidthUnits;
      return unit;
    }

    const root = buildUnit(preferredRoot, null, 0);

    // Compute clean tidy coordinates
    const SLOT_W = 190;
    const LEVEL_H = 164;
    const PAD_X = 110;
    const PAD_TOP = 90;
    const PAD_BOTTOM = 110;

    const maxGen = Math.max(0, ...allUnits.map((u) => u.gen));
    const totalLeaves = Math.max(2, root.leaves);
    const width = Math.max(820, Math.round(totalLeaves * SLOT_W + PAD_X * 2));
    const height = Math.max(540, (maxGen + 1) * LEVEL_H + PAD_TOP + PAD_BOTTOM);

    function assignCoords(unit: HushUnit, x0: number, x1: number) {
      unit.cx = (x0 + x1) / 2;
      const rowY = topDown
        ? PAD_TOP + unit.gen * LEVEL_H + 40
        : height - PAD_BOTTOM - unit.gen * LEVEL_H - 40;
      unit.cy = rowY;

      if (!unit.children.length) return;
      const totalChildLeaves = unit.children.reduce((sum, c) => sum + c.leaves, 0);
      const neededW = totalChildLeaves * SLOT_W;
      const spanW = Math.max(x1 - x0, neededW);
      let cursor = unit.cx - spanW / 2;
      for (const child of unit.children) {
        const w = (spanW * child.leaves) / Math.max(1, totalChildLeaves);
        assignCoords(child, cursor, cursor + w);
        cursor += w;
      }
    }

    assignCoords(root, PAD_X, width - PAD_X);

    // Highlight direct ancestor chain of selected person
    const selectedUnit = unitByPerson.get(selectedId) ?? root;
    const highlightUnits = new Set<HushUnit>();
    for (let u: HushUnit | null = selectedUnit; u; u = u.parent) {
      highlightUnits.add(u);
    }

    // Build ancestor path label
    const chain: string[] = [];
    for (let u: HushUnit | null = selectedUnit; u; u = u.parent) {
      chain.unshift(u.spouse ? `${shortName(u.person)} ⚭ ${shortName(u.spouse)}` : shortName(u.person));
    }

    return {
      root,
      allUnits,
      maxGen,
      width,
      height,
      selectedUnit,
      highlightUnits,
      chain,
      levelY: (g: number) =>
        topDown ? PAD_TOP + g * LEVEL_H + 40 : height - PAD_BOTTOM - g * LEVEL_H - 40,
    };
  }, [tree, selectedId, topDown]);

  if (!built) {
    return (
      <div className="hush-empty">
        Хуш модонд харуулах хүн одоогоор алга байна.
      </div>
    );
  }

  const { allUnits, maxGen, width, height, selectedUnit, highlightUnits, chain, levelY } = built;
  const COUPLE_OFFSET = 76;

  function renderPersonNode(p: TreePerson, x: number, y: number, isHighlighted: boolean) {
    const isSel = p.id === selectedId;
    const dimmed = timeTravelOpen && !isAliveInYear(p, timeYear);
    const male = isMale(p);
    const fullLabel = personName(p) || shortName(p);
    const displayLabel = fullLabel.length > 20 ? `${fullLabel.slice(0, 19)}…` : fullLabel;

    return (
      <g
        key={p.id}
        className={`hush-node ${isSel ? 'is-sel' : ''}`}
        transform={`translate(${x}, ${y})`}
        onClick={() => onSelect(p.id)}
        style={{ cursor: 'pointer', opacity: dimmed ? 0.25 : 1 }}
        role="button"
        tabIndex={0}
        aria-label={`${fullLabel}${isSel ? ' (сонгогдсон)' : ''}`}
      >
        {isSel && (
          <circle
            r={41}
            fill="none"
            stroke="var(--gold)"
            strokeWidth={2.5}
            strokeDasharray="5 3"
          />
        )}
        <circle
          r={33}
          fill={male ? 'var(--pr)' : 'var(--gold-soft)'}
          stroke={isSel || isHighlighted ? 'var(--gold)' : 'var(--hd)'}
          strokeWidth={isSel ? 3 : 2}
        />
        <text
          y={7}
          textAnchor="middle"
          fontSize={19}
          fontWeight={700}
          fill={male ? 'var(--pt)' : 'var(--hd)'}
          style={{ fontFamily: 'var(--font-serif)', pointerEvents: 'none' }}
        >
          {initialChar(p)}
        </text>

        {/* Name & Years Pill */}
        <rect
          x={-72}
          y={38}
          width={144}
          height={42}
          rx={12}
          fill="var(--card)"
          stroke={isSel ? 'var(--gold)' : 'var(--goldl)'}
          strokeWidth={isSel ? 2 : 1.2}
        />
        <text
          y={55}
          textAnchor="middle"
          fontSize={12}
          fontWeight={700}
          fill="var(--hd)"
          style={{ pointerEvents: 'none' }}
        >
          {displayLabel}
        </text>
        <text
          y={71}
          textAnchor="middle"
          fontSize={10.5}
          fill="var(--gt)"
          style={{ pointerEvents: 'none' }}
        >
          {yearsLabel(p)}
        </text>
      </g>
    );
  }

  return (
    <div className="hush-wrap">
      <div className="hush-bar">
        <button
          type="button"
          className="hush-toggle"
          onClick={() => setTopDown((v) => !v)}
          title="Хуш модны ургалтын чиглэл солих"
        >
          <ArrowUpDown size={14} />
          {topDown ? 'Дээрээс доош' : 'Үндсээс дээш (Хуш)'}
        </button>

        <div className="hush-chain" aria-label="Өвөг дээдсийн зам">
          <span>Өвөг дээдсийн зам:</span>
          <strong>{chain.join(' → ')}</strong>
        </div>

        {canEdit && onQuickAdd && selectedUnit && (
          <button
            type="button"
            className="hush-toggle"
            onClick={() => onQuickAdd(selectedId || selectedUnit.person.id, 'son')}
            title="Сонгосон хүнд хүүхэд нэмэх"
          >
            <Plus size={14} /> Хүүхэд нэмэх
          </button>
        )}
      </div>

      <LineageCanvas focus={selectedId}>
        <svg
          className="hush-svg"
          viewBox={`0 0 ${width} ${height}`}
          role="img"
          aria-label="Монгол Хуш мод — бүрэн удмын зураглал"
        >
          <defs>
            <linearGradient id="hushCanopyGrad" x1="0" y1="1" x2="0" y2="0">
              <stop offset="0%" stopColor="var(--pr)" stopOpacity="0.06" />
              <stop offset="55%" stopColor="var(--gold)" stopOpacity="0.04" />
              <stop offset="100%" stopColor="var(--pr)" stopOpacity="0.02" />
            </linearGradient>
          </defs>

          {/* Subtle stylized cedar canopy silhouette */}
          <ellipse
            cx={width / 2}
            cy={height / 2}
            rx={width * 0.44}
            ry={height * 0.43}
            fill="url(#hushCanopyGrad)"
          />

          {/* Generation band labels */}
          {Array.from({ length: maxGen + 1 }, (_, g) => {
            const y = levelY(g);
            return (
              <g key={`gen-${g}`}>
                <line
                  x1={24}
                  y1={y}
                  x2={width - 24}
                  y2={y}
                  stroke="var(--goldl)"
                  strokeWidth={1}
                  strokeDasharray="4 6"
                  opacity={0.45}
                />
                <rect
                  x={18}
                  y={y - 13}
                  width={62}
                  height={24}
                  rx={12}
                  fill="var(--card)"
                  stroke="var(--goldl)"
                  strokeWidth={1}
                />
                <text
                  x={49}
                  y={y + 3}
                  textAnchor="middle"
                  fontSize={11}
                  fontWeight={700}
                  fill="var(--gt)"
                >
                  {g + 1}-р үе
                </text>
              </g>
            );
          })}

          {/* Organic curved branches connecting parents to children */}
          {allUnits.map((unit) =>
            unit.children.map((child) => {
              const isActiveBranch = highlightUnits.has(unit) && highlightUnits.has(child);
              const startX = unit.cx;
              const startY = topDown ? unit.cy + 44 : unit.cy - 34;
              const endX = child.cx;
              const endY = topDown ? child.cy - 34 : child.cy + 80;
              const midY = (startY + endY) / 2;
              return (
                <path
                  key={`branch-${unit.id}-${child.id}`}
                  d={`M ${startX} ${startY} C ${startX} ${midY}, ${endX} ${midY}, ${endX} ${endY}`}
                  fill="none"
                  stroke={isActiveBranch ? 'var(--gold)' : 'var(--pr)'}
                  strokeWidth={isActiveBranch ? 3.2 : 2.1}
                  strokeOpacity={isActiveBranch ? 0.95 : 0.45}
                  strokeLinecap="round"
                />
              );
            }),
          )}

          {/* Render all family units (couples & single nodes) */}
          {allUnits.map((unit) => {
            const highlighted = highlightUnits.has(unit);
            if (unit.spouse) {
              const leftX = unit.cx - COUPLE_OFFSET;
              const rightX = unit.cx + COUPLE_OFFSET;
              return (
                <g key={`unit-${unit.id}`}>
                  <line
                    x1={leftX + 33}
                    y1={unit.cy}
                    x2={rightX - 33}
                    y2={unit.cy}
                    stroke="var(--gold)"
                    strokeWidth={2.2}
                  />
                  <polygon
                    points={`${unit.cx},${unit.cy - 8} ${unit.cx + 8},${unit.cy} ${unit.cx},${unit.cy + 8} ${unit.cx - 8},${unit.cy}`}
                    fill="var(--card)"
                    stroke="var(--gold)"
                    strokeWidth={1.8}
                  />
                  <circle cx={unit.cx} cy={unit.cy} r={2.5} fill="var(--gold)" />
                  {renderPersonNode(unit.person, leftX, unit.cy, highlighted)}
                  {renderPersonNode(unit.spouse, rightX, unit.cy, highlighted)}
                </g>
              );
            }
            return (
              <g key={`unit-${unit.id}`}>
                {renderPersonNode(unit.person, unit.cx, unit.cy, highlighted)}
              </g>
            );
          })}
        </svg>
      </LineageCanvas>
    </div>
  );
}
