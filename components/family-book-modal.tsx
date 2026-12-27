'use client';

import { BOOK_PALETTES, BOOK_PRINT, type BookTheme } from '../lib/theme-tokens';
import { useEffect, useMemo, useRef, useState } from 'react';
import { BookOpen, Check, Eye, Printer, X } from 'lucide-react';
import {
  api,
  Family,
  MemoryListItem,
  personName,
  StoryListItem,
  TreeData,
} from '../lib/api';
import styles from './family-book.module.css';
import { useFocusTrap } from '../lib/use-focus-trap';
import { computeMongolianZodiac, getMotherGloryMedal, toTraditionalMongolianScript } from '../lib/mongolian-zodiac';

export interface FamilyBookModalProps {
  isOpen: boolean;
  onClose: () => void;
  family: Family | null;
  tree: TreeData | null;
}

function escapeHtml(raw: string): string {
  return raw
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function lifeRange(birth?: string | null, death?: string | null, isAlive?: boolean): string {
  const b = birth?.slice(0, 4);
  const d = !isAlive ? death?.slice(0, 4) : null;
  if (b && d) return `${b} – ${d}`;
  if (b) return isAlive ? `${b} – одоо` : `${b} – ?`;
  return 'Огноо тодорхойгүй';
}

// A four-branched tree in a traditional circular roof frame, shared by the jacket and the print.
const crest = `<svg aria-hidden="true" viewBox="0 0 160 160" fill="none" stroke="currentColor">
  <circle cx="80" cy="80" r="73"/><circle cx="80" cy="80" r="68" stroke-width="3"/>
  ${Array.from({ length: 64 }, (_, i) => `<path d="M80 12v${i % 8 === 0 ? 11 : 5}" transform="rotate(${i * 5.625} 80 80)"/>`).join('')}
  <path d="M80 34l8 10-8 10-8-10z" stroke-width="2"/>
  <path d="M80 55v58m0-25Q46 86 45 64m35 24q34-2 35-24M80 74Q64 70 65 55m15 19q16-4 15-19M80 92Q75 127 42 109M80 92q5 35 38 17m-38-4q0 15-16 19m16-19q0 15 16 19" stroke-width="3" stroke-linecap="round"/>
  <g fill="currentColor"><circle cx="45" cy="60" r="5"/><circle cx="115" cy="60" r="5"/>
  <circle cx="65" cy="52" r="4"/><circle cx="95" cy="52" r="4"/>
  <path d="M58 98Q43 97 38 84q19 2 20 14m44 0q15-1 20-14-19 2-20 14M80 115l5 8-5 8-5-8z"/></g>
</svg>`;

type Chapters = { stories: StoryListItem[]; memories: MemoryListItem[] };

async function readChapter<T extends { id: string }>(url: string, signal: AbortSignal) {
  const items = new Map<string, T>();
  for (let page = 1; ; page++) {
    const result = await api<{ items: T[]; has_next: boolean }>(`${url}?page=${page}&page_size=50`, { signal });
    const previous = items.size;
    for (const item of result.items) items.set(item.id, item);
    if (!result.has_next) return [...items.values()];
    if (previous === items.size) throw new Error('Incomplete book chapter');
  }
}

export function FamilyBookModal(props: FamilyBookModalProps) {
  if (!props.family) return null;
  return <BookEditor key={props.family.id} {...props} family={props.family} />;
}

function BookEditor({ isOpen, onClose, family, tree }: FamilyBookModalProps & { family: Family }) {
  const [bookTitle, setBookTitle] = useState('');
  const [dedication, setDedication] = useState(
    'Өвөг дээдсийнхээ нэр алдар, амьдралын түүх, гэр бүлийн нандин дурсамжийг хойч үедээ өвлүүлэн үлдээв.',
  );
  const [theme, setTheme] = useState<BookTheme>('emerald');
  const [includeMongolianScript, setIncludeMongolianScript] = useState(true);
  const [includeTreeDiagram, setIncludeTreeDiagram] = useState(true);
  const [includeDirectory, setIncludeDirectory] = useState(true);
  const [includeStories, setIncludeStories] = useState(true);
  const [includeMemories, setIncludeMemories] = useState(true);
  const [includeTimelineAndSign, setIncludeTimelineAndSign] = useState(true);
  const [chapters, setChapters] = useState<Chapters>();
  const [loadFailed, setLoadFailed] = useState(false);
  const [retry, setRetry] = useState(0);
  const [popupBlocked, setPopupBlocked] = useState(false);
  const dialogRef = useRef<HTMLDivElement>(null);
  useFocusTrap(isOpen, dialogRef, { onEscape: onClose });

  const needsLibrary = includeStories || includeMemories;
  useEffect(() => {
    if (!isOpen || !needsLibrary) return;
    const controller = new AbortController();
    const { signal } = controller;
    const root = `/families/${encodeURIComponent(family.id)}`;
    setLoadFailed(false);
    setChapters(undefined);
    Promise.all([
      readChapter<StoryListItem>(root + '/stories', signal),
      readChapter<MemoryListItem>(root + '/memories', signal),
    ]).then(([stories, memories]) => {
      if (!signal.aborted) setChapters({ stories, memories });
    }).catch(() => {
      if (!signal.aborted) setLoadFailed(true);
    });
    return () => controller.abort();
  }, [isOpen, family.id, needsLibrary, retry]);

  const stories = chapters?.stories ?? [];
  const memories = chapters?.memories ?? [];
  const waiting = needsLibrary && !chapters;
  const effectiveTitle = bookTitle.trim() || `${family.name} — Ургийн ном`;
  const verticalFamilyScript = toTraditionalMongolianScript(family.name);

  const directoryGroups = useMemo(() => {
    const persons = tree?.persons ?? [];
    const personById = new Map(persons.map((p) => [p.id, p]));
    const parentsByChild = new Map<string, string[]>();
    const spousesByPerson = new Map<string, string[]>();

    for (const rel of tree?.parent_child_relationships ?? []) {
      const list = parentsByChild.get(rel.child_id) ?? [];
      list.push(rel.parent_id);
      parentsByChild.set(rel.child_id, list);
    }
    for (const m of tree?.marriages ?? []) {
      const a = spousesByPerson.get(m.person_1_id) ?? [];
      a.push(m.person_2_id);
      spousesByPerson.set(m.person_1_id, a);
      const b = spousesByPerson.get(m.person_2_id) ?? [];
      b.push(m.person_1_id);
      spousesByPerson.set(m.person_2_id, b);
    }

    return [...persons]
      .sort((a, b) => (a.birth_date ?? '9999').localeCompare(b.birth_date ?? '9999'))
      .map((person) => {
        const parentNames = (parentsByChild.get(person.id) ?? [])
          .map((pid) => personById.get(pid))
          .filter(Boolean)
          .map((p) => personName(p!));
        const spouseNames = (spousesByPerson.get(person.id) ?? [])
          .map((sid) => personById.get(sid))
          .filter(Boolean)
          .map((p) => personName(p!));
        const zodiac = computeMongolianZodiac(person.birth_date, person.gender);
        return {
          id: person.id,
          fullName: personName(person),
          mongolScript: toTraditionalMongolianScript(person.first_name || personName(person)),
          life: lifeRange(person.birth_date, person.death_date, person.is_alive),
          zodiac: zodiac ? zodiac.zodiacFull : '',
          suudal: zodiac ? zodiac.suudal : '',
          lineage: [person.lineage_name, person.branch_name].filter(Boolean).join(' · '),
          parents: parentNames.join(', '),
          spouses: spouseNames.join(', '),
          isAlive: person.is_alive,
        };
      });
  }, [tree]);

  if (!isOpen || !family) return null;

  const palette = BOOK_PALETTES[theme];
  const peopleCount = tree?.persons.length ?? 0;
  const marriageCount = tree?.marriages.length ?? 0;
  const livingCount = (tree?.persons ?? []).filter((p) => p.is_alive).length;
  const todayStr = new Date().toLocaleDateString('mn-MN', {
    year: 'numeric',
    month: 'long',
    day: 'numeric',
  });

  function buildToonoVectorSvg(): string {
    const persons = tree?.persons ?? [];
    if (!persons.length) return '';
    const byId = new Map(persons.map((p) => [p.id, p]));
    const parentsOf = new Map<string, string[]>();
    const childrenOf = new Map<string, string[]>();
    for (const r of tree?.parent_child_relationships ?? []) {
      if (!byId.has(r.parent_id) || !byId.has(r.child_id)) continue;
      parentsOf.set(r.child_id, [...(parentsOf.get(r.child_id) ?? []), r.parent_id]);
      childrenOf.set(r.parent_id, [...(childrenOf.get(r.parent_id) ?? []), r.child_id]);
    }
    const spousesOf = new Map<string, string[]>();
    for (const m of tree?.marriages ?? []) {
      if (!byId.has(m.person_1_id) || !byId.has(m.person_2_id)) continue;
      spousesOf.set(m.person_1_id, [...(spousesOf.get(m.person_1_id) ?? []), m.person_2_id]);
      spousesOf.set(m.person_2_id, [...(spousesOf.get(m.person_2_id) ?? []), m.person_1_id]);
    }
    const roots = persons.filter((p) => (parentsOf.get(p.id)?.length ?? 0) === 0);
    const rootPerson =
      roots.sort((a, b) => (childrenOf.get(b.id)?.length ?? 0) - (childrenOf.get(a.id)?.length ?? 0))[0] ?? persons[0];

    type U = { p: (typeof persons)[0]; sp: (typeof persons)[0] | null; par: U | null; k: U[]; g: number; lv: number; a: number };
    const seen = new Set<string>();
    const all: U[] = [];
    const build = (p: (typeof persons)[0], par: U | null, g: number): U => {
      seen.add(p.id);
      const spId = (spousesOf.get(p.id) ?? []).find((id) => !seen.has(id));
      const sp = spId ? byId.get(spId) ?? null : null;
      if (sp) seen.add(sp.id);
      const u: U = { p, sp, par, k: [], g, lv: 1, a: 0 };
      all.push(u);
      const kids = new Set<string>([...(childrenOf.get(p.id) ?? []), ...(sp ? childrenOf.get(sp.id) ?? [] : [])]);
      kids.forEach((cid) => {
        if (!seen.has(cid) && byId.has(cid) && g < 5) u.k.push(build(byId.get(cid)!, u, g + 1));
      });
      u.lv = u.k.length ? u.k.reduce((acc, c) => acc + c.lv, 0) : 1;
      return u;
    };
    const root = build(rootPerson, null, 0);
    const outer: U[] = [];
    const place = (u: U, a0: number, a1: number) => {
      u.a = (a0 + a1) / 2;
      if (u.g > 0) outer.push(u);
      const tot = u.k.reduce((s, c) => s + c.lv, 0);
      let cur = a0;
      u.k.forEach((c) => {
        const w = ((a1 - a0) * c.lv) / Math.max(1, tot);
        place(c, cur, cur + w);
        cur += w;
      });
    };
    place(root, -180, 180);

    const maxG = Math.max(1, ...all.map((u) => u.g));
    const rad = (g: number) => (g === 0 ? 0 : 126 + (g - 1) * 96);
    const S = 2 * (rad(maxG) + 64);
    const C = S / 2;
    const xy = (u: U): [number, number] => {
      const r = rad(u.g);
      const q = (u.a * Math.PI) / 180;
      return [C + r * Math.cos(q), C + r * Math.sin(q)];
    };

    let svg = `<svg viewBox="0 0 ${S} ${S}" style="width:100%;max-width:560px;height:auto;display:block;margin:8px auto">`;
    for (let g = maxG; g >= 1; g--) {
      svg += `<circle cx="${C}" cy="${C}" r="${rad(g)}" fill="none" stroke="${palette.border}" stroke-width="${g === 1 ? 1.8 : 1.1}" stroke-dasharray="${g === 1 ? '' : '4 6'}" opacity="0.75"/>`;
    }
    for (let i = 0; i < 64; i++) {
      const q = (i * 5.625 * Math.PI) / 180;
      const r2 = rad(maxG) + 34;
      svg += `<line x1="${C + 74 * Math.cos(q)}" y1="${C + 74 * Math.sin(q)}" x2="${C + r2 * Math.cos(q)}" y2="${C + r2 * Math.sin(q)}" stroke="${palette.border}" stroke-width="0.8" opacity="0.25"/>`;
    }
    outer.forEach((u) => {
      const [x, y] = xy(u);
      const [px, py] = u.par && u.par.g > 0 ? xy(u.par) : [C, C];
      svg += `<line x1="${px}" y1="${py}" x2="${x}" y2="${y}" stroke="${palette.border}" stroke-width="2" opacity="0.85"/>`;
    });
    svg += `<circle cx="${C}" cy="${C}" r="72" fill="${palette.pageCard}" stroke="${palette.border}" stroke-width="2.6"/>`;
    const rootLabel = root.sp ? `${root.p.first_name} ⚭ ${root.sp.first_name}` : root.p.first_name;
    svg += `<text x="${C}" y="${C - 4}" text-anchor="middle" font-family="Philosopher,serif" font-weight="700" font-size="13" fill="${palette.ink}">${escapeHtml(rootLabel)}</text>`;
    svg += `<text x="${C}" y="${C + 16}" text-anchor="middle" font-size="9.5" font-weight="700" fill="${palette.muted}">ҮНДЭС · I ҮЕ</text>`;
    outer.forEach((u) => {
      const [x, y] = xy(u);
      const r = u.g === 1 ? 22 : 17;
      const nm = u.p.first_name || '?';
      const w = Math.max(48, nm.length * 6.5 + 14);
      svg += `<circle cx="${x}" cy="${y}" r="${r}" fill="${u.p.gender === 'male' ? palette.border : palette.bg}" stroke="${palette.border}" stroke-width="1.8"/>`;
      svg += `<text x="${x}" y="${y + 5}" text-anchor="middle" font-family="Philosopher,serif" font-weight="700" font-size="${u.g === 1 ? 15 : 12}" fill="${u.p.gender === 'male' ? BOOK_PRINT.contrast : palette.ink}">${escapeHtml(nm[0].toUpperCase())}</text>`;
      svg += `<rect x="${x - w / 2}" y="${y + r - 2}" width="${w}" height="17" rx="8.5" fill="${palette.pageCard}" stroke="${palette.border}" stroke-width="1.1"/>`;
      svg += `<text x="${x}" y="${y + r + 10}" text-anchor="middle" font-family="Philosopher,serif" font-weight="700" font-size="10" fill="${palette.ink}">${escapeHtml(nm)}</text>`;
    });
    return svg + '</svg>';
  }

  function buildBookHtml(autoPrint: boolean) {
    const alkhanBand = `<svg class="alkhan-band" width="100%" height="16" aria-hidden="true"><defs><pattern id="bk-alk" width="32" height="16" patternUnits="userSpaceOnUse"><path d="M2 14V2h26v10H10V6h10" fill="none" stroke="${palette.accent}" stroke-width="1.6"/></pattern></defs><rect width="100%" height="16" fill="url(#bk-alk)"/></svg>`;
    let chapterIndex = 0;
    const numberChapters = (html: string) => html.replace(/<span class="chapter-num">БҮЛЭГ [IV]+/g, () => `<span class="chapter-num">БҮЛЭГ ${++chapterIndex}`);
    const treeChapterHtml = includeTreeDiagram && peopleCount > 0
      ? `
        <section class="book-chapter">
          <div class="chapter-head">
            <span class="chapter-num">УРГИЙН МОДНЫ ЗУРАГЛАЛ · ТООНО НАРХАН</span>
            <h2>${escapeHtml(family?.name ?? '')} — Удмын хүрд</h2>
            ${alkhanBand}
          </div>
          <div class="tree-folio-box">
            ${buildToonoVectorSvg()}
            <p style="text-align:center;font-size:12px;color:${palette.muted};margin:8px 0 0">Үндсэн салааны эхний зургаан үеийг тоононы төвөөс гадагш дүрслэв.</p>
          </div>
        </section>`
      : '';

    const timelineEvents: { year: string; label: string; kind: string }[] = [];
    for (const p of tree?.persons ?? []) {
      if (p.birth_date) {
        timelineEvents.push({ year: p.birth_date.slice(0, 4), label: `${personName(p)} мэндэлсэн`, kind: 'Төрсөн' });
      }
    }
    for (const m of tree?.marriages ?? []) {
      if (m.start_date) {
        const p1 = tree?.persons.find((x) => x.id === m.person_1_id);
        const p2 = tree?.persons.find((x) => x.id === m.person_2_id);
        if (p1 && p2) {
          timelineEvents.push({ year: m.start_date.slice(0, 4), label: `${p1.first_name} ⚭ ${p2.first_name} гал голомтоо бадраасан`, kind: 'Гэрлэлт' });
        }
      }
    }
    timelineEvents.sort((a, b) => a.year.localeCompare(b.year));

    const honoredMothers = (tree?.persons ?? [])
      .map((p) => {
        const kids = (tree?.parent_child_relationships ?? []).filter((r) => r.parent_id === p.id).length;
        const medal = getMotherGloryMedal(p.gender, kids);
        return medal ? { name: personName(p), medal } : null;
      })
      .filter(Boolean) as { name: string; medal: { title: string; subtitle: string } }[];

    const timelineAndSignHtml = includeTimelineAndSign
      ? `
        <section class="book-chapter">
          <div class="chapter-head">
            <span class="chapter-num">БҮЛЭГ IV · УДМЫН ОН ЦАГИЙН ХЭЛХЭЭ</span>
            <h2>Гэр бүлийн түүхэн он дараалал</h2>
            ${alkhanBand}
          </div>
          ${honoredMothers.length > 0 ? `<div class="honor-box"><strong>★ Алдарт эхчүүдийн хүндэтгэл:</strong> ${honoredMothers.map((h) => `${escapeHtml(h.name)} (${escapeHtml(h.medal.title)})`).join(' · ')}</div>` : ''}
          <div class="timeline-list">
            ${timelineEvents.map((ev) => `<div class="tl-row"><b>${escapeHtml(ev.year)}</b><span class="tl-kind">${escapeHtml(ev.kind)}</span><span>${escapeHtml(ev.label)}</span></div>`).join('')}
          </div>
        </section>
        <section class="book-chapter sign-page">
          <div class="chapter-head">
            <span class="chapter-num">ТӨГСГӨЛИЙН ХУУДАС · ӨВӨГ ДЭЭДСИЙН ЗАХИАС</span>
            <h2>Хойч үедээ үлдээх захиас ба гарын үсэг</h2>
            ${alkhanBand}
          </div>
          <p style="font-size:13.5px;color:${palette.muted}">Энэхүү номыг хэвлэсний дараа гэр бүлийн ахмадууд болон гишүүд өөрийн гараар ерөөл, захиас бичиж гарын үсгээ үлдээнэ.</p>
          <div class="sign-lines">
            ${Array.from({ length: 8 }, () => '<div class="sign-line"></div>').join('')}
          </div>
          <div class="sign-boxes">
            <div><span>Өрхийн тэргүүн / Ахмадын гарын үсэг</span></div>
            <div><span>Огноо, нутаг ус</span></div>
          </div>
        </section>`
      : '';

    const directoryHtml = includeDirectory
      ? `
        <section class="book-chapter">
          <div class="chapter-head">
            <span class="chapter-num">БҮЛЭГ I · УРГИЙН ШАСТИР</span>
            <h2>Удмын гишүүдийн лавлах (${peopleCount} хүн)</h2>
            ${alkhanBand}
          </div>
          <div class="directory-grid">
            ${directoryGroups
              .map(
                (item, idx) => `
              <article class="person-entry">
                <div class="entry-top">
                  <span class="entry-index">${idx + 1}</span>
                  <div class="entry-main">
                    <strong>${escapeHtml(item.fullName)}</strong>
                    <div class="entry-life">${escapeHtml(item.life)}${item.zodiac ? ` · ${escapeHtml(item.zodiac)}` : ''}</div>
                    ${item.lineage ? `<div class="entry-lineage">${escapeHtml(item.lineage)}</div>` : ''}
                  </div>
                  ${includeMongolianScript ? `<div class="entry-mgl-script" lang="mn-Mong">${escapeHtml(item.mongolScript)}</div>` : ''}
                </div>
                ${item.parents ? `<div class="entry-meta"><span>Эцэг, эх:</span> ${escapeHtml(item.parents)}</div>` : ''}
                ${item.spouses ? `<div class="entry-meta"><span>Хань ижил:</span> ${escapeHtml(item.spouses)}</div>` : ''}
              </article>`,
              )
              .join('')}
          </div>
        </section>`
      : '';

    const storiesHtml =
      includeStories && stories.length > 0
        ? `
        <section class="book-chapter">
          <div class="chapter-head">
            <span class="chapter-num">БҮЛЭГ II · АМАН ТҮҮХ &amp; НАМТАР</span>
            <h2>Түүх, хууч ярианы хэсгүүд (${stories.length})</h2>
            ${alkhanBand}
          </div>
          ${stories
            .map(
              (story) => `
            <article class="story-entry">
              <h3>${escapeHtml(story.title)}</h3>
              <div class="entry-meta">${escapeHtml(story.author_name)}${story.event_date ? ` · ${escapeHtml(story.event_date)}` : ''}${story.place ? ` · ${escapeHtml(story.place)}` : ''}</div>
              <p>${escapeHtml(story.excerpt)}</p>
            </article>`,
            )
            .join('')}
        </section>`
        : '';

    const memoriesHtml =
      includeMemories && memories.length > 0
        ? `
        <section class="book-chapter">
          <div class="chapter-head">
            <span class="chapter-num">БҮЛЭГ III · НАНДИН ЦОМОГ</span>
            <h2>Гэр бүлийн дурсамжуудын товчоон (${memories.length})</h2>
            ${alkhanBand}
          </div>
          <div class="directory-grid">
            ${memories
              .map(
                (mem) => `
              <article class="person-entry">
                <strong>${escapeHtml(mem.title)}</strong>
                ${mem.memory_date ? `<div class="entry-life">${escapeHtml(mem.memory_date)}</div>` : ''}
                ${mem.description ? `<p class="entry-desc">${escapeHtml(mem.description)}</p>` : ''}
              </article>`,
              )
              .join('')}
          </div>
        </section>`
        : '';

    return `<!DOCTYPE html>
<html lang="mn">
<head>
  <meta charset="utf-8" />
  <title>${escapeHtml(effectiveTitle)}</title>
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <style>
    @page { size: A4 portrait; margin: 14mm; }
    * { box-sizing: border-box; }
    body {
      margin: 0;
      font-family: "Noto Serif", Georgia, serif;
      background: ${palette.bg};
      color: ${palette.ink};
      line-height: 1.65;
      -webkit-print-color-adjust: exact;
      print-color-adjust: exact;
    }
    h1, h2, h3, .cover-title { font-family: "Philosopher", Georgia, serif; }
    .cover-page {
      min-height: 258mm;
      overflow-wrap: anywhere;
      background: ${palette.coverBg};
      color: ${palette.coverInk};
      border: 4px double ${palette.accent};
      border-radius: 12px;
      padding: 11mm 12mm;
      display: flex;
      flex-direction: column;
      justify-content: space-between;
      text-align: center;
      position: relative;
      break-inside: avoid;
      box-shadow: inset 0 0 0 10px ${BOOK_PRINT.goldInset};
    }
    .cover-eyebrow {
      font-size: 11px;
      letter-spacing: 0.24em;
      color: ${palette.accent};
      font-weight: 700;
      margin-top: 10px;
    }
    .cover-vertical-script {
      writing-mode: vertical-lr;
      text-orientation: sideways;
      margin: 14px auto;
      font-size: 28px;
      letter-spacing: 2px;
      color: ${palette.accent};
      max-height: 110px;
      max-width: 100%;
      display: inline-block;
    }
    .cover-title {
      font-size: ${effectiveTitle.length > 55 ? 24 : 36}px;
      line-height: 1.15;
      margin: 10px 0 14px;
      color: ${palette.coverInk};
    }
    .cover-dedication {
      max-width: 460px;
      margin: 0 auto 18px;
      font-size: ${dedication.length > 180 ? 13 : 15}px;
      opacity: 0.9;
      font-style: italic;
    }
    .cover-stats {
      display: inline-grid;
      grid-template-columns: repeat(3, 1fr);
      gap: 22px;
      padding: 14px 26px;
      border-top: 1px solid ${BOOK_PRINT.goldRule};
      border-bottom: 1px solid ${BOOK_PRINT.goldRule};
    }
    .cover-stats strong {
      display: block;
      font-family: "Philosopher", serif;
      font-size: 26px;
      color: ${palette.accent};
    }
    .cover-stats span { font-size: 11px; letter-spacing: 0.1em; opacity: 0.85; }
    .tamga-seal {
      display: inline-block;
      padding: 6px 16px;
      border: 2px solid ${palette.sealBg};
      background: ${palette.sealBg};
      color: ${BOOK_PRINT.paper};
      font-size: 11px;
      font-weight: 700;
      letter-spacing: 0.16em;
      border-radius: 4px;
      margin-bottom: 10px;
    }
    .cover-date { font-size: 12px; opacity: 0.78; }
    .crest { width: 34mm; margin: 0 auto; color: ${palette.accent}; }
    .crest svg { display: block; }
    .book-chapter { padding: 7mm 4mm; break-before: page; overflow-wrap: anywhere; }
    .tl-row, .chapter-head { break-inside: avoid; }
    .chapter-head { break-after: avoid; }
    .entry-desc, .cover-dedication { white-space: pre-line; }
    @media screen {
      body { max-width: 210mm; margin: auto; padding: 12px; }
      .book-chapter { margin-top: 24px; }
    }
    @media screen and (max-width: 540px) {
      .cover-page { padding: 24px 12px; min-height: 0; gap: 18px; }
      .cover-title { font-size: 23px; }
      .cover-stats { padding: 8px; gap: 8px; }
      .book-chapter .directory-grid { grid-template-columns: 1fr; }
      .book-chapter .tl-row { grid-template-columns: 45px 64px 1fr; gap: 4px; }
    }
    .chapter-head { margin-bottom: 16px; }
    .chapter-num { font-size: 11px; letter-spacing: 0.16em; color: ${palette.muted}; font-weight: 700; }
    .chapter-head h2 { margin: 4px 0 8px; font-size: 26px; color: ${palette.ink}; }
    .directory-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 12px; }
    .person-entry {
      background: ${palette.pageCard};
      border: 1.5px solid ${palette.border};
      border-radius: 10px;
      padding: 12px 14px;
      break-inside: avoid;
    }
    .entry-top { display: flex; align-items: flex-start; gap: 10px; }
    .entry-main { flex: 1; }
    .entry-index {
      width: 24px; height: 24px; border-radius: 50%;
      background: ${palette.border}; color: ${BOOK_PRINT.contrast};
      font-family: "Philosopher", serif; font-size: 12px; font-weight: 700;
      display: grid; place-items: center; flex: none;
    }
    .entry-life { font-size: 12px; color: ${palette.muted}; font-weight: 600; margin-top: 2px; }
    .entry-lineage { font-size: 11px; color: ${palette.muted}; }
    .entry-mgl-script {
      writing-mode: vertical-lr;
      font-size: 16px;
      color: ${palette.border};
      max-height: 68px;
      line-height: 1;
    }
    .entry-meta { font-size: 12px; margin-top: 6px; color: ${palette.ink}; }
    .entry-meta span { font-weight: 700; color: ${palette.muted}; }
    .entry-desc { font-size: 12.5px; margin: 6px 0 0; }
    .story-entry {
      background: ${palette.pageCard};
      border: 1.5px solid ${palette.border};
      border-radius: 12px;
      padding: 16px 18px;
      margin-bottom: 14px;
      break-inside: avoid;
    }
    .story-entry h3 { margin: 0 0 6px; font-size: 21px; color: ${palette.ink}; }
    .story-entry p:first-of-type::first-letter {
      font-family: "Philosopher", Georgia, serif;
      font-size: 46px;
      float: left;
      line-height: 0.88;
      padding: 4px 8px 0 0;
      color: ${palette.sealBg};
      font-weight: 700;
    }
    .alkhan-band { display: block; opacity: 0.88; }
    .tree-folio-box { background: ${palette.pageCard}; border: 2px solid ${palette.border}; border-radius: 14px; padding: 14px; }
    .honor-box { background: ${palette.pageCard}; border-left: 4px solid ${palette.border}; padding: 10px 14px; border-radius: 8px; margin-bottom: 14px; font-size: 13px; }
    .timeline-list { display: grid; gap: 6px; }
    .tl-row { display: grid; grid-template-columns: 60px 76px 1fr; gap: 10px; align-items: center; padding: 7px 10px; background: ${palette.pageCard}; border: 1px solid ${palette.border}; border-radius: 8px; font-size: 13px; }
    .tl-row b { font-family: "Philosopher", serif; font-size: 15px; color: ${palette.border}; }
    .tl-kind { font-size: 10.5px; font-weight: 700; text-transform: uppercase; color: ${palette.muted}; }
    .sign-lines { margin: 22px 0 36px; display: grid; gap: 28px; }
    .sign-line { border-bottom: 1px dashed ${palette.border}; height: 1px; }
    .sign-boxes { display: grid; grid-template-columns: 1fr 1fr; gap: 32px; margin-top: 40px; }
    .sign-boxes div { border-top: 1.5px solid ${palette.border}; padding-top: 8px; font-size: 12px; color: ${palette.muted}; text-align: center; }
  </style>
</head>
<body>
  <section class="cover-page">
    <div>
      ${alkhanBand}
      <div class="cover-eyebrow">МОНГОЛ УРГИЙН ШАСТИР</div>
    </div>
    <div>
      <div class="crest">${crest}</div>
      ${includeMongolianScript ? `<div class="cover-vertical-script" lang="mn-Mong">${escapeHtml(verticalFamilyScript)}</div>` : ''}
      <h1 class="cover-title">${escapeHtml(effectiveTitle)}</h1>
      <p class="cover-dedication">${escapeHtml(dedication)}</p>
      <div class="cover-stats">
        <div><strong>${peopleCount}</strong><span>Удмын хүн</span></div>
        <div><strong>${marriageCount}</strong><span>Гэрлэлт</span></div>
        <div><strong>${livingCount}</strong><span>Энх тунх</span></div>
      </div>
    </div>
    <div>
      <div class="tamga-seal">УРГИЙН ТАМГА</div>
      <div class="cover-date">Хэвлэсэн огноо: ${escapeHtml(todayStr)}</div>
      ${alkhanBand}
    </div>
  </section>
  ${treeChapterHtml}
  ${numberChapters(directoryHtml + storiesHtml + memoriesHtml + timelineAndSignHtml)}
  ${autoPrint ? `<script>window.addEventListener('load',function(){document.fonts.ready.then(function(){window.print();});});</script>` : ''}
</body>
</html>`;
  }

  function openBookWindow(autoPrint: boolean) {
    const win = window.open('', '_blank');
    setPopupBlocked(!win);
    if (!win) return;
    win.opener = null;
    win.document.open();
    win.document.write(buildBookHtml(autoPrint));
    win.document.close();
  }

  const sections = [
    { label: 'Монгол бичиг', detail: 'Хавтас ба нэрс', checked: includeMongolianScript, set: setIncludeMongolianScript },
    { label: 'Удмын хүрд', detail: 'Тоонон зураг', checked: includeTreeDiagram, set: setIncludeTreeDiagram },
    { label: 'Гишүүдийн лавлах', detail: `${peopleCount} хүн`, checked: includeDirectory, set: setIncludeDirectory },
    { label: 'Түүхийн хэсгүүд', detail: chapters ? `${stories.length} түүх` : '', checked: includeStories, set: setIncludeStories },
    { label: 'Дурсамжийн товчоон', detail: chapters ? `${memories.length} дурсамж` : '', checked: includeMemories, set: setIncludeMemories },
    { label: 'Он дараалал', detail: 'Захиас, гарын үсэг', checked: includeTimelineAndSign, set: setIncludeTimelineAndSign },
  ];

  return (
    <div className={styles.backdrop} onClick={event => { if (event.target === event.currentTarget) onClose(); }}>
      <div className={styles.editor} role="dialog" aria-modal="true" aria-labelledby="family-book-modal-title" ref={dialogRef} tabIndex={-1}>
        <header className={styles.top}>
          <BookOpen aria-hidden="true" size={24} />
          <div>
            <small>ХЭВЛЭЛИЙН ЭХ · A4</small>
            <h2 id="family-book-modal-title">Ургийн ном</h2>
          </div>
          <button type="button" onClick={onClose} aria-label="Цонх хаах"><X size={20} /></button>
        </header>
        <div className={styles.body}>
          <aside className={styles.stage} aria-label="Номын хавтас">
            <div className={styles.jacket} style={{ background: palette.coverBg, color: palette.coverInk, borderColor: palette.accent }}>
              <small style={{ color: palette.accent }}>УРГИЙН ШАСТИР</small>
              <div className={styles.crest} style={{ color: palette.accent }} dangerouslySetInnerHTML={{ __html: crest }} />
              <strong>{effectiveTitle}</strong>
              {includeMongolianScript && <span lang="mn-Mong" className={styles.script} style={{ color: palette.accent }}>{verticalFamilyScript}</span>}
              <small>{new Date().getFullYear()}</small>
            </div>
            <p>{peopleCount} хүн <span>◆</span> {marriageCount} гэрлэлт</p>
          </aside>
          <div className={styles.fields}>
            <fieldset>
              <legend>Хавтасны загвар</legend>
              <div className={styles.swatches}>
                {(Object.keys(BOOK_PALETTES) as BookTheme[]).map(key => (
                  <button type="button" key={key} aria-pressed={theme === key} onClick={() => setTheme(key)}>
                    <span style={{ background: BOOK_PALETTES[key].coverBg, color: BOOK_PALETTES[key].accent }}>
                      {theme === key && <Check size={15} />}
                    </span>
                    {BOOK_PALETTES[key].label.split(' ').slice(1).join(' ')}
                  </button>
                ))}
              </div>
            </fieldset>
            <label className={styles.field}>Номын гарчиг
              <input type="text" value={bookTitle} onChange={e => setBookTitle(e.target.value)} placeholder={family.name + ' — Ургийн ном'} maxLength={140} />
            </label>
            <label className={styles.field}>Хойч үедээ үлдээх захиас
              <textarea rows={3} value={dedication} onChange={e => setDedication(e.target.value)} maxLength={400} />
            </label>
            <fieldset>
              <legend>Номд оруулах хэсгүүд</legend>
              <div className={styles.sections}>
                {sections.map(item => (
                  <label key={item.label}>
                    <input type="checkbox" checked={item.checked} onChange={e => item.set(e.target.checked)} />
                    <span>{item.label}<small>{item.detail}</small></span>
                  </label>
                ))}
              </div>
            </fieldset>
            {tree?.meta?.truncated && <p role="status">Модны зөвхөн ачаалсан {peopleCount} гишүүн номд орно.</p>}
          </div>
        </div>
        <footer className={styles.foot}>
          {popupBlocked && <p role="alert">Шинэ цонх нээхийг зөвшөөрөөд дахин оролдоно уу.</p>}
          {waiting && (loadFailed ? <p role="alert">Түүх, дурсамжийг татаж чадсангүй. <button type="button" onClick={() => setRetry(retry + 1)}>Дахин татах</button></p>
            : <p role="status">Түүх, дурсамжийг бэлтгэж байна…</p>)}
          <button type="button" disabled={waiting} onClick={() => openBookWindow(false)}><Eye size={18} /> Урьдчилан харах</button>
          <button className={styles.print} type="button" disabled={waiting} onClick={() => openBookWindow(true)}><Printer size={18} /> Хэвлэх / PDF</button>
        </footer>
      </div>
    </div>
  );
}
