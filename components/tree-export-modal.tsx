'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import { Download, Printer, Copy, Check, X, ZoomIn, ZoomOut, FileSpreadsheet } from 'lucide-react';
import './kin-studio.css';
import { PRINT_EXPORT_COLORS as P } from '../lib/theme-tokens';
import { Family, TreeData, TreePerson, personName } from '../lib/api';
import { AdvancedTreeLayout } from '../lib/tree-layout';
import { exportToGedcom } from '../lib/gedcom';
import { useFocusTrap } from '../lib/use-focus-trap';

export interface TreeExportModalProps {
  isOpen: boolean;
  onClose: () => void;
  family: Family | null;
  tree: TreeData | null;
  layout: AdvancedTreeLayout;
}

type PaperSize = 'A0' | 'A1' | 'A2' | 'A3' | 'A4';
type FrameStyle = 'ornate' | 'traditional' | 'minimal';
type ExportTheme = 'parchment' | 'dark' | 'royal-blue';

const dimensions = { A0:[841,1189], A1:[594,841], A2:[420,594], A3:[297,420], A4:[210,297] };

function escapeXml(str: string): string {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function initials(person: Pick<TreePerson, 'first_name' | 'last_name'>) {
  return [person.last_name, person.first_name]
    .filter(Boolean)
    .map((value) => value.slice(0, 1))
    .join('')
    .slice(0, 2)
    .toUpperCase() || '?';
}

function lifeSummary(person: TreePerson) {
  const birth = person.birth_date?.slice(0, 4);
  const death = !person.is_alive ? person.death_date?.slice(0, 4) : null;
  if (birth && death) return `${birth} – ${death}`;
  if (birth) return person.is_alive ? `${birth} – одоо` : `${birth} – ?`;
  return 'Огноо тодорхойгүй';
}

export function TreeExportModal({
  isOpen,
  onClose,
  family,
  tree,
  layout,
}: TreeExportModalProps) {
  const [paperSize, setPaperSize] = useState<PaperSize>('A1');
  const [frameStyle, setFrameStyle] = useState<FrameStyle>('ornate');
  const [exportTheme, setExportTheme] = useState<ExportTheme>('parchment');
  const [includeTamga, setIncludeTamga] = useState(true);
  const [includeCalligraphy, setIncludeCalligraphy] = useState(true);
  const [copied, setCopied] = useState(false);
  const dialogRef = useRef<HTMLDivElement>(null);

  useFocusTrap(isOpen, dialogRef, { onEscape: onClose });

  const [notice, setNotice] = useState('');
  const [expanded, setExpanded] = useState(false);
  const wide = layout.width > layout.height + 160;
  const [short,long] = dimensions[paperSize];
  const [paperWidth,paperHeight] = wide ? [long,short] : [short,long];
  // Generate self-contained, publication-ready vector SVG string
  const svgString = useMemo(() => {
    if (!isOpen || !family || !tree || !layout.nodes.length) return '';

    const totalW = wide ? 1480 : 1060;
    const totalH = totalW * paperHeight / paperWidth;
    const left = Math.min(...layout.nodes.map(n => n.x));
    const right = Math.max(...layout.nodes.map(n => n.x + n.width));
    const top = Math.min(...layout.nodes.map(n => n.y));
    const bottom = Math.max(...layout.nodes.map(n => n.y + n.height));
    // Keep the generation legend outside the nodes, even on very small trees.
    const legend = layout.hasConfirmedRoot ? 88 : 0;
    const graphW = right - left + legend;
    const graphH = bottom - top;
    const headerHeight = 214;
    const freeHeight = totalH - headerHeight - 128;
    const scale = Math.min((totalW - 152) / graphW, freeHeight / graphH, 1.85);
    const offsetX = (totalW - graphW * scale) / 2 + (legend - left) * scale;
    const offsetY = headerHeight + (freeHeight - graphH * scale) / 2 - top * scale;
    const isDark = exportTheme === 'dark';
    const isRoyal = exportTheme === 'royal-blue';

    const bgColor = isDark ? P.darkBg : isRoyal ? P.royalBg : P.parchmentBg;
    const textColor = isDark || isRoyal ? P.darkText : P.forestInk;
    const mutedColor = isDark || isRoyal ? P.darkMuted : P.mutedInk;
    const goldColor = P.gold;
    const frameBorderColor = isDark || isRoyal ? P.goldBright : P.goldDark;
    const cardBg = isDark ? P.darkSurface : isRoyal ? P.royalSurface : P.parchmentCard;
    const cardBorder = isDark ? P.darkBorder : isRoyal ? P.royalBorder : P.parchmentBorder;

    const formattedDate = new Date().toLocaleDateString('mn-MN', {
      year: 'numeric',
      month: 'long',
      day: 'numeric',
    });

    let s = `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${totalW} ${totalH}" width="${paperWidth}mm" height="${paperHeight}mm">
  <defs>
    <style>
      .t-title { font-family: Georgia, 'Times New Roman', serif; font-weight: 700; fill: ${textColor}; }
      .t-calligraphy { font-family: 'Mongolian Bitiig', 'Segoe UI Historic', 'Noto Sans Mongolian', Georgia, serif; fill: ${goldColor}; letter-spacing: 2px; }
      .t-subtitle { font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; font-size: 14px; fill: ${mutedColor}; }
      .t-name { font-family: Georgia, serif; font-size: 14px; font-weight: 700; fill: ${textColor}; }
      .t-dates { font-family: sans-serif; font-size: 12px; fill: ${mutedColor}; }
      .t-meta { font-family: sans-serif; font-size: 9.5px; fill: ${mutedColor}; }
      .t-gen-lbl { font-family: Georgia, serif; font-size: 12px; font-weight: 700; fill: ${frameBorderColor}; }
      .c-parent { stroke: ${goldColor}; stroke-width: 2.2; fill: none; stroke-linecap: round; }
      .c-spouse { stroke: ${P.gold}; stroke-width: 2.2; fill: none; stroke-linecap: round; }
      .c-history { stroke: ${P.historyStroke}; stroke-width: 2; stroke-dasharray: 6 5; fill: none; }
      .m-dot { fill: ${P.goldBright}; stroke: ${cardBg}; stroke-width: 2.5; }
    </style>
    <filter id="card-shadow" x="-5%" y="-5%" width="110%" height="115%">
      <feDropShadow dx="0" dy="4" stdDeviation="6" flood-color="${P.black}" flood-opacity="${isDark ? '0.35' : '0.08'}"/>
    </filter>
  </defs>

  <!-- Background Canvas -->
  <rect width="${totalW}" height="${totalH}" fill="${bgColor}" />
`;

    // Ornate Mongolian Ornamental Borders (Алхан хээ ба Хүрээ)
    if (frameStyle === 'ornate' || frameStyle === 'traditional') {
      const bPad = 28;
      s += `
  <!-- Outer Ornate Frame -->
  <rect x="${bPad}" y="${bPad}" width="${totalW - bPad * 2}" height="${totalH - bPad * 2}" fill="none" stroke="${goldColor}" stroke-width="3" rx="8" />
  <rect x="${bPad + 10}" y="${bPad + 10}" width="${totalW - (bPad + 10) * 2}" height="${totalH - (bPad + 10) * 2}" fill="none" stroke="${frameBorderColor}" stroke-width="1.2" stroke-dasharray="10 5" rx="6" />

  <!-- Corner Ornamental Motifs -->
  <g fill="${goldColor}">
    <rect x="${bPad + 14}" y="${bPad + 14}" width="16" height="16" />
    <rect x="${totalW - bPad - 30}" y="${bPad + 14}" width="16" height="16" />
    <rect x="${bPad + 14}" y="${totalH - bPad - 30}" width="16" height="16" />
    <rect x="${totalW - bPad - 30}" y="${totalH - bPad - 30}" width="16" height="16" />
  </g>
`;
    } else {
      s += `
  <rect x="30" y="30" width="${totalW - 60}" height="${totalH - 60}" fill="none" stroke="${cardBorder}" stroke-width="1.5" rx="8" />
`;
    }

    if (frameStyle === 'ornate') {
      for (const [x,y,sx,sy] of [[48,48,1,1],[totalW-48,48,-1,1],[48,totalH-48,1,-1],[totalW-48,totalH-48,-1,-1]]) {
        s += `<g transform="translate(${x} ${y}) scale(${sx} ${sy})" stroke="${goldColor}" stroke-width="3" fill="none">
          <path d="M0 92V0H92M12 68V12H68M24 48V24H48V36H36V48H58V25H80"/>
          <path d="M30 58H12M58 30V12M0 75H21L29 83L21 91L13 83L21 75M75 0V21L83 29L91 21L83 13L75 21"/>
        </g>`;
      }
    }
    // Header Calligraphy & Title Section
    const centerX = totalW / 2;
    s += `
  <!-- Header Section -->
  <g transform="translate(${centerX}, 80)">
`;

    if (includeCalligraphy) {
      s += `
    <!-- Mongolian Traditional Script Urgiin Bichig -->
    <text x="0" y="24" text-anchor="middle" font-size="28" class="t-calligraphy">ᠮᠣᠩᠭᠣᠯ ᠤᠷᠤᠭ ᠤᠨ ᠪᠢᠴᠢᠭ</text>
`;
    }

    s += `
    <text x="0" y="${includeCalligraphy ? 75 : 45}" text-anchor="middle" font-size="34" class="t-title" ${family.name.length > 14 ? `textLength="${totalW-450}" lengthAdjust="spacingAndGlyphs"` : ''}>${escapeXml(family.name)} · Ургийн бичиг</text>
    <text x="0" y="${includeCalligraphy ? 105 : 75}" text-anchor="middle" class="t-subtitle">Нийт ${tree.persons.length} хүн · ${tree.marriages.length} гэрлэлт${layout.hasConfirmedRoot ? ` · ${layout.generationsCount} үе` : ""}</text>
    <line x1="-160" y1="${includeCalligraphy ? 122 : 92}" x2="160" y2="${includeCalligraphy ? 122 : 92}" stroke="${goldColor}" stroke-width="1.5" />
    <circle cx="0" cy="${includeCalligraphy ? 122 : 92}" r="4" fill="${goldColor}" />
  </g>
`;

    // Red Seal Stamp (Төрийн тамга маягийн Монгол улаан тамга)
    if (includeTamga) {
      const sealX = totalW - 186;
      const sealY = 88;
      s += `
  <!-- Red Seal Stamp (Тамга) -->
  <g transform="translate(${sealX}, ${sealY})">
    <rect x="0" y="0" width="86" height="86" fill="${P.sealRedTint}" stroke="${P.sealRed}" stroke-width="2.5" rx="4" />
    <rect x="4" y="4" width="78" height="78" fill="none" stroke="${P.sealRed}" stroke-width="1.2" rx="2" />
    <text x="43" y="28" text-anchor="middle" font-family="Georgia, serif" font-weight="700" font-size="12" fill="${P.sealRed}" letter-spacing="1">УРГИЙН</text>
    <text x="43" y="48" text-anchor="middle" font-family="Georgia, serif" font-weight="700" font-size="12" fill="${P.sealRed}" letter-spacing="1">БИЧИГ</text>
    <text x="43" y="68" text-anchor="middle" font-family="Georgia, serif" font-weight="700" font-size="11" fill="${P.sealRed}" letter-spacing="1">◇</text>
  </g>
`;
    }

    // Stage translation group
    s += `
  <!-- Family Tree Layout Stage -->
  <g transform="translate(${offsetX}, ${offsetY}) scale(${scale})">
`;

    // Generation Dividers
    if (legend) {
      for (const hdr of layout.generationHeaders) {
        s += `<text x="${left - 20}" y="${hdr.y + 64}" text-anchor="end" class="t-gen-lbl">${escapeXml(hdr.label)}</text>`;
      }
    }
    for (const edge of layout.secondaryEdges) {
      s += `<line x1="${edge.x1}" y1="${edge.y1}" x2="${edge.x2}" y2="${edge.y2}" class="c-history"/>`;
    }

    // Connectors: Sibling buses
    for (const bus of layout.buses) {
      s += `
    <g class="connector-bus">
      <line x1="${bus.sourceX}" y1="${bus.sourceY}" x2="${bus.sourceX}" y2="${bus.busY}" class="c-parent" />
      <line x1="${bus.minChildX}" y1="${bus.busY}" x2="${bus.maxChildX}" y2="${bus.busY}" class="c-parent" />
`;
      for (const ch of bus.children) {
        s += `      <line x1="${ch.x}" y1="${bus.busY}" x2="${ch.x}" y2="${ch.y}" class="c-parent" />\n`;
      }
      s += `    </g>\n`;
    }

    // Single Parent direct curves
    for (const edge of layout.singleParentEdges) {
      s += `    <path d="${edge.path}" class="c-parent" />\n`;
    }

    // Unions & Marriage Dots
    for (const union of layout.unions) {
      const p1 = layout.nodeById.get(union.person1Id);
      const p2 = layout.nodeById.get(union.person2Id);
      if (!p1 || !p2) continue;
      const x1 = p1.x + p1.width;
      const x2 = p2.x;
      const y = union.y;
      const isHistory = union.status !== 'married';

      s += `
    <g class="union">
      <line x1="${x1}" y1="${y}" x2="${x2}" y2="${y}" class="${isHistory ? 'c-history' : 'c-spouse'}" />
      <circle cx="${union.x}" cy="${union.y}" r="6.5" class="m-dot" />
    </g>
`;
    }

    // Person Node Cards
    for (const node of layout.nodes) {
      const person = node.person;
      const isMale = person.gender === 'male';
      const isFemale = person.gender === 'female';
      const genderTopColor = isMale ? P.maleAccent : isFemale ? P.femaleAccent : P.gold;
      const avatarGrad = isMale ? P.forestInk : isFemale ? P.goldDark : P.gold;

      const mid = node.width / 2;
      const name = personName(person) || 'Нэргүй';
      const split = name.length > 16 && name.includes(' ');
      const lines = split ? [name.slice(0, name.lastIndexOf(' ')), name.slice(name.lastIndexOf(' ') + 1)] : [name];
      const fit = (line: string, size: number) =>
        line.length * size * 0.75 > node.width - 16 ? `textLength="${node.width-16}" lengthAdjust="spacingAndGlyphs"` : '';
      s += `
    <g transform="translate(${node.x}, ${node.y})">
      <rect width="${node.width}" height="${node.height}" rx="10" fill="${cardBg}" stroke="${cardBorder}" stroke-width="1.5" filter="url(#card-shadow)" />
      <path d="M12 1H${node.width-12}" stroke="${genderTopColor}" stroke-width="3"/>
      <g text-anchor="middle" transform="translate(${mid} 0)">
        <circle cy="29" r="19" fill="${avatarGrad}" stroke="${goldColor}" stroke-width="1.8" />
        <text y="34" fill="${P.white}" font-family="Georgia, serif" font-weight="700" font-size="14">${escapeXml(initials(person))}</text>
        ${lines.map((line,i) => `<text y="${(split ? 65 : 74)+i*16}" ${fit(line,14)} class="t-name">${escapeXml(line)}</text>`).join('')}
        <text y="100" class="t-dates">${escapeXml(lifeSummary(person))}</text>
        ${person.lineage_name ? `<text y="116" ${fit(person.lineage_name,10)} class="t-meta">${escapeXml(person.lineage_name)}</text>` : ''}
      </g>
    </g>`;
    }
    s += `  </g>\n`; // close stage group

    // Footer section
    const footY = totalH - 98;
    s += `
  <!-- Footer Note & Traditional Ulzii Ornament -->
  <g transform="translate(${centerX}, ${footY})">
    <text x="0" y="0" text-anchor="middle" font-size="18" fill="${goldColor}">ᠦᠯᠵᠡᠢ · ☸ · ᠥᠯᠵᠡᠢ</text>
    <text x="0" y="24" text-anchor="middle" class="t-subtitle">Гуулингийнхан · ${formattedDate}</text>
  </g>
</svg>
`;

    return s;
  }, [isOpen, paperWidth, paperHeight, family, tree, layout, exportTheme, frameStyle, includeCalligraphy, includeTamga]);

  const [previewUrl, setPreviewUrl] = useState('');

  useEffect(() => {
    if (!isOpen || !svgString) {
      setPreviewUrl('');
      setNotice('');
      setExpanded(false);
      return;
    }
    const blob = new Blob([svgString], { type: 'image/svg+xml;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    setPreviewUrl(url);
    return () => URL.revokeObjectURL(url);
  }, [isOpen, svgString]);

  if (!isOpen) return null;

  const handleDownloadSvg = () => {
    if (!svgString || !family) return;
    const blob = new Blob([svgString], { type: 'image/svg+xml;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    const safeFamilyName = family.name.replace(/[\s/\\:*?"<>|]+/g, '_');
    link.href = url;
    link.download = `${safeFamilyName}-Urgiin-Bichig-${paperSize}.svg`;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
  };

  const handleCopySvg = async () => {
    if (!svgString) return;
    try {
      await navigator.clipboard.writeText(svgString);
      setCopied(true);
      setTimeout(() => setCopied(false), 2400);
    } catch {
      setNotice('Хуулах боломжгүй байна. SVG файлыг татаж авна уу.');
    }
  };

  const handlePrint = () => {
    if (!svgString) return;
    const printWindow = window.open('', '_blank');
    if (!printWindow) {
      setNotice('Хэвлэх цонх нээгдсэнгүй. Шинэ цонх нээхийг зөвшөөрнө үү.');
      return;
    }
    printWindow.document.write(`<!doctype html><html lang="mn"><head>
      <title>${escapeXml(family?.name ?? 'Ургийн бичиг')}</title>
      <style>
        @page {size: ${paperWidth}mm ${paperHeight}mm; margin:0}
        body {margin:0; print-color-adjust:exact; -webkit-print-color-adjust:exact}
        svg {width:100%; height:auto; display:block}
        @media print {svg {width:100%;height:99.8vh;break-inside:avoid}}
      </style></head><body>${svgString.replace(/^<\?xml[^>]*>/,'')}</body></html>`);
    printWindow.document.close();
    printWindow.onafterprint = () => printWindow.close();
    void printWindow.document.fonts.ready.then(() => {
      if (!printWindow.closed) printWindow.print();
    });
  };

  return (
    <div className="kin-studio" onClick={e => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="kin-panel kin-poster" role="dialog" aria-modal="true"
        aria-labelledby="export-modal-title" ref={dialogRef} tabIndex={-1}>
        <header className="kin-header">
          <div><span>Ургийн бичиг</span><h2 id="export-modal-title">Ханын зураг</h2></div>
          <button type="button" aria-label="Хаах" onClick={onClose}><X size={20}/></button>
        </header>
        <div className="kin-poster-body">
          <section className="kin-preview" aria-label="Хэвлэхийн өмнөх харагдац">
            <button type="button" onClick={() => setExpanded(!expanded)} aria-pressed={expanded}>
              {expanded ? <ZoomOut size={17}/> : <ZoomIn size={17}/>}
              {expanded ? 'Багтаах' : 'Томруулах'}
            </button>
            <div className={expanded ? 'kin-proof enlarged' : 'kin-proof'}>
              {previewUrl ? <img src={previewUrl} alt={`${family?.name} · Ургийн бичиг`}/> : <span>Хэвлэх мод алга</span>}
            </div>
          </section>
          <section className="kin-options" aria-label="Зургийн тохиргоо">
            <div>
              <strong>Цаасны хэмжээ</strong>
              <p>{paperWidth} × {paperHeight} мм · {wide ? 'Хөндлөн' : 'Босоо'}</p>
              <div className="kin-choices">
                {(Object.keys(dimensions) as PaperSize[]).map(size =>
                  <button key={size} type="button" aria-pressed={size === paperSize} onClick={() => setPaperSize(size)}>{size}</button>)}
              </div>
            </div>
            <div>
              <strong>Хүрээ</strong>
              <div className="kin-choices">
                {([['ornate', 'Алхан хээ'], ['traditional','Давхар'], ['minimal','Энгийн']] as const).map(([key,label]) =>
                  <button key={key} type="button" aria-pressed={frameStyle === key} onClick={() => setFrameStyle(key)}>{label}</button>)}
              </div>
            </div>
            <div>
              <strong>Өнгө</strong>
              <div className="kin-choices">
                {([['parchment','Зааны яс',P.parchmentBg],['dark','Хаш хар',P.darkBg],['royal-blue','Хөх торго',P.royalBg]] as const).map(([key,label,bg]) =>
                  <button key={key} type="button" aria-pressed={exportTheme === key} onClick={() => setExportTheme(key)}>
                    <span className="kin-swatch" style={{ backgroundColor: bg }}/>{label}
                  </button>)}
              </div>
            </div>
            <div>
              <label className="kin-check"><input type="checkbox" checked={includeCalligraphy} onChange={e => setIncludeCalligraphy(e.target.checked)}/>Монгол бичгийн гарчиг</label>
              <label className="kin-check"><input type="checkbox" checked={includeTamga} onChange={e => setIncludeTamga(e.target.checked)}/>Ургийн тамга</label>
            </div>
            <div className="kin-choices">
              <button type="button" disabled={!svgString} onClick={() => {
                if (!family || !tree) return;
                const ged = exportToGedcom(family.name, tree.persons, tree.parent_child_relationships, tree.marriages);
                const url = URL.createObjectURL(new Blob([ged], {type:'text/plain;charset=utf-8'}));
                const link = document.createElement('a');
                link.href = url;
                link.download = `${family.name.replace(/\s+/g, '_')}_uragiin_bichig.ged`;
                link.click();
                setTimeout(() => URL.revokeObjectURL(url), 1000);
              }}><FileSpreadsheet size={16}/>GEDCOM</button>
              <button type="button" disabled={!svgString} onClick={handleCopySvg}>
                {copied ? <Check size={16}/> : <Copy size={16}/>}{copied ? 'Хууллаа' : 'SVG хуулах'}
              </button>
            </div>
          </section>
        </div>
        {notice && <p className="kin-error" role="alert">{notice}</p>}
        <footer className="kin-footer">
          <button type="button" disabled={!svgString} onClick={handleDownloadSvg}><Download size={16}/>SVG татах</button>
          <button type="button" disabled={!svgString} className="kin-primary" onClick={handlePrint}><Printer size={17}/>Хэвлэх / PDF</button>
        </footer>
      </div>
    </div>
  );
}
