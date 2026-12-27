'use client';

import { useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Award, Check, Printer, X, ZoomIn, ZoomOut } from 'lucide-react';
import type { Family, FamilyStats, Person } from '../lib/api';
import { useFocusTrap } from '../lib/use-focus-trap';
import './pedigree-certificate.css';

export interface PedigreeCertificateModalProps {
  isOpen: boolean;
  onClose: () => void;
  family: Family | null;
  stats?: FamilyStats | null;
  people?: Person[];
  relationships?: Array<{ parent_id: string; child_id: string }>;
  founderName?: string;
}

const papers = { jade: 'Хаш', ivory: 'Зааны яс', blue: 'Хөх торго' };
const dedication = 'Үе залгамжлагчдадаа';
const emptyPeople: Person[] = [];
const emptyEdges: NonNullable<PedigreeCertificateModalProps['relationships']> = [];

// Use the deepest recorded parent-child line. Unknown parents outside the
// loaded tree and partners without descendants cannot extend the line.
function describeLineage(people: Person[], edges: typeof emptyEdges) {
  const graph = new Map(people.map(person => [person.id, {
    person, parents: 0, children: new Set<string>(), depth: 1,
  }]));
  for (const { parent_id, child_id } of edges) {
    const parent = graph.get(parent_id);
    const child = graph.get(child_id);
    if (!child || !parent || parent.children.has(child_id)) continue;
    parent.children.add(child_id);
    child.parents++;
  }
  const queue = [...graph.values()].filter(node => !node.parents);
  const roots = queue.filter(node => node.children.size).map(({ person }) => person.first_name).filter(Boolean);
  let depth = 0;
  for (const node of queue) {
    depth = Math.max(depth, node.depth);
    for (const id of node.children) {
      const child = graph.get(id)!;
      child.depth = Math.max(child.depth, node.depth + 1);
      if (--child.parents === 0) queue.push(child);
    }
  }
  return queue.length === graph.size ? { depth, roots } : { depth: 0, roots: [] };
}

function Frame() {
  return <svg className="ped-frame" aria-hidden="true" viewBox="0 0 840 1188" fill="none">
    <rect x="31" y="31" width="778" height="1126" stroke="var(--ped-ink)" strokeWidth="3" />
    <rect x="39" y="39" width="762" height="1110" stroke="currentColor" strokeWidth="1.5" />
    <rect x="65" y="65" width="710" height="1058" stroke="currentColor" />
    {['', 'translate(840 0) scale(-1 1)', 'translate(0 1188) scale(1 -1)', 'translate(840 1188) scale(-1 -1)'].map(transform =>
      <g key={transform} transform={transform}>
        <path d="M44 44H168V72H112V112H72V168H44Z" fill="var(--ped-paper)" />
        {[0, 1].map(axis => <g key={axis} transform={axis ? 'matrix(0 1 1 0 0 0)' : ''}>
          <path d="M64 48H157V65H166M48 48V97H98V65H80V81H64V48" stroke="currentColor" strokeWidth="3" />
          <path d="M106 49V73H126V57H116V65M127 57H146V75H135V66" stroke="var(--ped-ink)" strokeWidth="3" />
        </g>)}
        <path d="M87 87h19v19H87z" fill="var(--ped-paper)" stroke="currentColor" strokeWidth="2" />
        <path d="M96 89l7 7-7 7-7-7z" fill="var(--ped-ink)" />
      </g>
    )}
    {[52, 1136].map(y => <g key={y} transform={`translate(420 ${y})`} fill="currentColor">
      <path d="M-252 0L-32 -1.5V1.5ZM252 0L32 -1.5V1.5ZM-21 0L-16 -5L-11 0L-16 5ZM21 0L16 -5L11 0L16 5Z" />
      <path d="M0 -9L9 0L0 9L-9 0Z" />
    </g>)}
    <g transform="translate(420 155)">
      <circle r="67" stroke="currentColor" strokeWidth="1.8" />
      <circle r="61" fill="var(--ped-ink)" />
      <circle cy="-36" r="9" fill="var(--ped-light)" />
      {[1, -1].map(side => <g key={side} transform={`scale(${side} 1)`}>
        <path d="M0 -20 Q0 20 4 29Q8 37 32 40 M0 22Q9 4 27 3Q47 2 43 -10Q39 -17 34 -11Q31 -6 37 -6 M0 9Q22 -5 18 -23Q17 -32 26 -29Q34 -25 26 -21 M0 27Q26 15 44 16 M0 -3L11 -14 M0 30L14 48" stroke="var(--ped-light)" strokeWidth="3.5" strokeLinecap="round" />
        <path d="M10 18Q46 25 46 3Q38 14 10 18M29 0Q22 -16 45 -20Q44 -9 29 0M0 4Q-2 -14 11 -24Q15 -8 0 4" fill="var(--ped-light)" />
      </g>)}
    </g>
    <g stroke="currentColor" strokeWidth="2">
      <path d="M185 355H392M448 355H655M405 355L420 345L435 355L420 365Z"/>
      <path d="M415 355L420 351L425 355L420 359Z" fill="currentColor"/>
    </g>
  </svg>;
}

export function PedigreeCertificateModal({
  isOpen, onClose, family, stats, people = emptyPeople, relationships = emptyEdges, founderName,
}: PedigreeCertificateModalProps) {
  const [recipient, setRecipient] = useState(dedication);
  const [theme, setTheme] = useState<keyof typeof papers>('jade');
  const [showSeal, setShowSeal] = useState(true);
  const [zoom, setZoom] = useState(false);
  const [note, setNote] = useState('Өвгөдийн минь түүх үрсийн минь дурсамжид мөнх оршиг.');
  const dialogRef = useRef<HTMLDivElement>(null);
  useFocusTrap(isOpen && Boolean(family), dialogRef, { onEscape: onClose });
  const lineage = useMemo(() => isOpen ? describeLineage(people, relationships) : null, [isOpen, people, relationships]);
  if (!family || !lineage || typeof document === 'undefined') return null;

  const now = new Date();
  const issued = `${now.getFullYear()} оны ${now.getMonth() + 1}-р сарын ${now.getDate()}`;
  const roots = founderName || lineage.roots.join(' · ');
  const generations = stats?.generation_depth || lineage.depth;
  const displayRecipient = recipient.trim() || dedication;

  return createPortal(
    <div className="pedigree-certificate-overlay" role="dialog" aria-modal="true"
      aria-labelledby="certificate-modal-title" onClick={event => { if (event.target === event.currentTarget) onClose(); }}>
      <div className="ped-studio" ref={dialogRef} tabIndex={-1}>
        <div className="ped-heading">
          <Award aria-hidden="true" />
          <h2 id="certificate-modal-title">Ургийн батламж</h2>
          <button type="button" aria-label="Хаах" onClick={onClose}><X size={21} /></button>
        </div>
        <div className="ped-workspace">
          <div className="ped-preview">
            <div className="ped-preview-bar">
              <span>А4 · Босоо · 1 хуудас</span>
              <button type="button" aria-pressed={zoom} onClick={() => setZoom(!zoom)}>
                {zoom ? <ZoomOut size={17} /> : <ZoomIn size={17} />}{zoom ? 'Бүтнээр' : 'Томруулах'}
              </button>
            </div>
            <div className={zoom ? 'ped-viewport is-zoomed' : 'ped-viewport'} tabIndex={zoom ? 0 : undefined}>
              <div className="ped-paper" id="pedigree-certificate-sheet" data-paper={theme}>
                <Frame />
                <div className="ped-kicker">УРГИЙН БИЧГИЙН ДУРСГАЛ</div>
                <div className="ped-title">УРГИЙН БАТЛАМЖ</div>
                <div className="ped-family" data-long={family.name.length > 44}>{family.name}</div>
                <div className="ped-recipient" data-long={displayRecipient.length > 32}>{displayRecipient}</div>
                <div className="ped-copy">Өвөг дээдсийнхээ нэр, түүхийг нандигнан хадгалж, ураг төрлийнхөө холбоог үеийн үед уламжлуулахаар энэхүү батламжийг дурсгав.</div>
                <div className="ped-record">
                  <span>Ургийн модонд</span>
                  <strong>{stats?.total_persons ?? people.length} гишүүн{generations > 0 && ` · ${generations} үе`}</strong>
                  {roots && roots.length <= 78 && <span>Эхний үе · {roots}</span>}
                </div>
                {note.trim() && <div className="ped-quote" data-long={note.trim().length > 74}>“{note.trim()}”</div>}
                <div className="ped-sign"><span>Гарын үсэг</span></div>
                <div className="ped-date">{issued}<span>Олгосон огноо</span></div>
                {showSeal && <div className="ped-seal"><b>УДМЫН</b>
                  <svg aria-hidden="true" viewBox="0 0 60 34" fill="none" stroke="currentColor" strokeWidth="3">
                    <path d="M4 18L20 2L40 22L46 16L30 1L14 16L30 33L46 17L40 11L20 31L4 18ZM56 18L40 2L20 22L14 16M56 18L40 31L20 11L14 17" />
                  </svg>
                  <b>ТАМГА</b></div>}
              </div>
            </div>
          </div>
          <div className="ped-settings">
            <label>Хэнд зориулах вэ?
              <input maxLength={54} value={recipient} placeholder={dedication} onChange={e => setRecipient(e.target.value)} />
            </label>
            <label>Ерөөлийн үг
              <textarea rows={3} maxLength={112} value={note} placeholder="Ерөөл бичих" onChange={e => setNote(e.target.value)} />
            </label>
            <fieldset>
              <legend>Өнгөний сонголт</legend>
              {(Object.keys(papers) as (keyof typeof papers)[]).map(key =>
                <button type="button" key={key} data-paper={key} aria-pressed={theme === key} onClick={() => setTheme(key)}>
                  <span />{papers[key]}{theme === key && <Check size={18} />}
                </button>
              )}
            </fieldset>
            <label className="ped-stamp-option"><input type="checkbox" checked={showSeal} onChange={e => setShowSeal(e.target.checked)} />Удмын тамга оруулах</label>
          </div>
        </div>
        <div className="ped-actions">
          <span>PDF авахдаа хэвлэх цонхноос «Save as PDF» сонгоно уу.</span>
          <button type="button" onClick={() => window.print()}><Printer size={18} /> Хэвлэх / PDF хадгалах</button>
        </div>
      </div>
    </div>, document.body,
  );
}
