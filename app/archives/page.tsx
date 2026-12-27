'use client';

import Link from 'next/link';
import '../stories/collection.css';
import { Suspense, useCallback, useEffect, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import { useRouter } from 'next/navigation';
import { ApiError, api, ArchiveListPage } from '../../lib/api';
import { useAppShellContext } from '../../components/app-shell';
import { MongolianOrnamentBand } from '../../components/mongolian-ornament-band';

const PAGE_SIZE = 12;

function formatDate(value: string | null) {
  if (!value) return 'Огноогүй';
  const parts = value.split('-');
  if (parts.length !== 3) return value;
  return `${parts[0]}.${parts[1]}.${parts[2]}`;
}

function formatDateTime(value: string) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  return new Intl.DateTimeFormat('mn-MN', {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
  }).format(date);
}

function visibilityLabel(value: string) {
  if (value === 'private') return 'Зөвхөн би';
  if (value === 'public') return 'Нийтийн';
  return 'Гэр бүлийнхэн';
}

function ArchivesPageContent() {
  const router = useRouter();
  const { families, currentFamily, familyId, contextError, contextLoading, contextLoaded, user } = useAppShellContext();
  const [archives, setArchives] = useState<ArchiveListPage | null>(null);
  const [query, setQuery] = useState('');
  const [documentDate, setDocumentDate] = useState('');
  const [year, setYear] = useState('');
  const [mediaType, setMediaType] = useState('all');
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const searchTimer = useRef<number | undefined>(undefined);
  const archiveRequestRef = useRef(0);
  const archiveAbortRef = useRef<AbortController | null>(null);

  const loadArchives = useCallback(async (
    fid: string,
    page = 1,
    q = query,
    dateValue = documentDate,
    yearValue = year,
    typeValue = mediaType,
  ) => {
    if (!fid) return;
    const requestId = ++archiveRequestRef.current;
    archiveAbortRef.current?.abort();
    const controller = new AbortController();
    archiveAbortRef.current = controller;
    setBusy(true);
    setError('');
    try {
      const params = new URLSearchParams({
        page: String(page),
        page_size: String(PAGE_SIZE),
      });
      const safeQuery = q.replace(/\s+/g, ' ').trim();
      if (safeQuery) params.set('q', safeQuery);
      if (dateValue) params.set('document_date', dateValue);
      if (yearValue) params.set('year', yearValue);
      if (typeValue !== 'all') params.set('media_type', typeValue);
      const result = await api<ArchiveListPage>(`/families/${fid}/archives?${params.toString()}`, { signal: controller.signal });
      if (requestId !== archiveRequestRef.current) return;
      setArchives(result);
    } catch (cause) {
      if (controller.signal.aborted || requestId !== archiveRequestRef.current) return;
      if (cause instanceof ApiError && cause.status === 401) {
        router.replace('/login');
        return;
      }
      setError('Архивийг ачааллахад алдаа гарлаа. Дахин оролдоно уу.');
    } finally {
      if (requestId === archiveRequestRef.current) {
        setLoading(false);
        setBusy(false);
      }
    }
  }, [router, query, documentDate, year, mediaType]);

  useEffect(() => {
    archiveAbortRef.current?.abort();
    archiveRequestRef.current += 1;
    setArchives(null);
    setError('');
  }, [familyId]);

  useEffect(() => {
    if (contextLoading || !contextLoaded) return;
    if (!user) {
      setLoading(false);
      if (typeof window !== 'undefined') window.location.replace('/login');
      else router.replace('/login');
      return;
    }
    if (!familyId) {
      setLoading(false);
      return;
    }
    searchTimer.current = window.setTimeout(() => void loadArchives(familyId, 1), 250);
    return () => window.clearTimeout(searchTimer.current);
  }, [contextLoading, contextLoaded, user, familyId, loadArchives, router]);

  function chooseFamily(next: string) {
    if (!families.some((item) => item.id === next) || next === familyId) return;
    archiveAbortRef.current?.abort();
    archiveRequestRef.current += 1;
    setArchives(null);
    setError('');
    router.replace(`/archives?family=${encodeURIComponent(next)}`);
  }

  function search(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!familyId) return;
    window.clearTimeout(searchTimer.current);
    void loadArchives(familyId, 1, query, documentDate);
  }

  function resetFilters() {
    setQuery('');
    setDocumentDate('');
    setYear('');
    setMediaType('all');
  }

  const page = archives?.page ?? 1;
  const pageCount = archives ? Math.max(1, Math.ceil(archives.total / PAGE_SIZE)) : 1;
  const family = currentFamily;
  const canCreate = family?.role === 'owner' || family?.role === 'editor';

  return (
    <main className="archive-page family-collection">
      <section className="archive-shell">
        <nav className="archive-breadcrumb" aria-label="Замын мөр">
          <Link href={family ? `/tree?family=${encodeURIComponent(family.id)}` : '/tree'}>← Удмын мод</Link>
        </nav>

        <header className="archive-hero">
          <div>
            <p className="archive-eyebrow">{family?.name ?? 'Гуулингийнхан'}</p>
            <h1>Гэр бүлийн архив</h1>
            <p>Гэрчилгээ, захидал, тэмдэглэлээ он сар, төрлөөр нь шүүж олоорой.</p>
          </div>
          <div className="archive-hero-actions">
            {families.length > 1 && (
              <label className="archive-family-picker">
                <span>Гэр бүл</span>
                <select value={familyId} onChange={(event) => chooseFamily(event.target.value)} aria-label="Гэр бүл сонгох">
                  {families.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
                </select>
              </label>
            )}
            {familyId && canCreate && (
              <Link
                className="archive-primary"
                href={`/archives/new?family=${encodeURIComponent(familyId)}`}
              >
                + Баримт нэмэх
              </Link>
            )}
          </div>
        </header>
        <MongolianOrnamentBand />

        <section className="archive-kpi-strip" aria-label="Архивын хураангуй">
          <div className="archive-kpi-card">
            <strong>{archives?.total ?? 0}</strong>
            <span>Олдсон баримт</span>
          </div>
          <div className="archive-kpi-card">
            <strong>{archives?.items.filter((a) => (a.related_people_count ?? 0) > 0).length ?? 0}</strong>
            <span>Энэ хуудсанд · Хүнтэй холбосон</span>
          </div>
          <div className="archive-kpi-card">
            <strong>{archives?.items.filter((a) => (a.related_people_count ?? 0) === 0).length ?? 0}</strong>
            <span>Энэ хуудсанд · Хүн заагаагүй</span>
          </div>
          <div className="archive-kpi-card">
            <strong>{archives?.items.filter((a) => Boolean(a.document_date)).length ?? 0}</strong>
            <span>Энэ хуудсанд · Огноотой</span>
          </div>
        </section>

        <section className="archive-provenance-banner" aria-label="Эх сурвалжийн ангилал ба экспорт">
          <details>
            <summary>Эх сурвалжийн ангилал</summary>
            <p>
              <b>Анхдагч</b> — эх хувь, тухайн үеийн гэрчилгээ · <b>Хоёрдогч</b> — хуулбар, тэмдэглэл · <b>Аман</b> — ахмад настны ярилцлага.
            </p>
          </details>
          {familyId && (
            <div className="archive-export-links">
              <Link href={`/tree?family=${encodeURIComponent(familyId)}`} className="hush-chip-btn">
                Ургийн ном, тооно плакат →
              </Link>
            </div>
          )}
        </section>

        {contextError && <div className="archive-alert" role="alert"><span>{contextError}</span><button type="button" onClick={() => window.location.reload()}>Дахин ачаалах</button></div>}
        {error && (
          <div className="archive-alert" role="alert">
            <span>{error}</span>
            <div className="archive-alert-actions">
              <button type="button" onClick={() => window.location.reload()}>Гэр бүлийн орчныг дахин ачаалах</button>
              {familyId && <button type="button" onClick={() => void loadArchives(familyId, page, query, documentDate)} disabled={busy}>Архивийг дахин ачаалах</button>}
            </div>
          </div>
        )}

        <form className="archive-filters" onSubmit={search} aria-label="Архив хайх">
          <label>
            <span>Гарчиг эсвэл тайлбар</span>
            <input
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              type="search"
              placeholder="Гэрчилгээ, захидал…"
            />
          </label>
          <label>
            <span>Баримтын огноо</span>
            <input
              type="date"
              value={documentDate}
              onChange={(event) => setDocumentDate(event.target.value)}
            />
          </label>
          <label><span>Он</span><input type="number" min={1} max={9998} value={year} onChange={(event) => setYear(event.target.value)} placeholder="1978" /></label>
          <label><span>Төрөл</span><select value={mediaType} onChange={(event) => setMediaType(event.target.value)}><option value="all">Бүгд</option><option value="image">Зурагтай</option><option value="text">Бичвэр</option></select></label>
          <div className="archive-filter-actions">
            <button type="submit" className="archive-primary" disabled={!familyId || busy}>Хайх</button>
            {(query || documentDate || year || mediaType !== 'all') && (
              <button type="button" className="archive-secondary" onClick={resetFilters} disabled={busy}>Цэвэрлэх</button>
            )}
          </div>
        </form>

        {loading && !archives ? (
          <section className="archive-state" aria-live="polite">
            <span className="archive-state-mark" aria-hidden="true" />
            <p className="archive-eyebrow">ГЭР БҮЛИЙН АРХИВ</p>
            <h2>Баримтуудыг нээж байна…</h2>
            <p>Таны одоогийн гэр бүлийн орчинд хандах боломжтой материалуудыг ачаалж байна.</p>
          </section>
        ) : !families.length ? (
          <section className="archive-state">
            <p className="archive-eyebrow">ГЭР БҮЛИЙН ОРОН ЗАЙ</p>
            <h2>Хандах боломжтой гэр бүл алга.</h2>
            <p>Архив харахын өмнө гэр бүлийн орчинд гишүүнээрээ хандах шаардлагатай.</p>
            <Link className="archive-secondary archive-link-button" href="/families">Гэр бүлүүд рүү очих</Link>
          </section>
        ) : archives && archives.items.length === 0 ? (
          <section className="archive-state">
            <p className="archive-eyebrow">АРХИВ · ХООСОН</p>
            <h2>Одоогоор архивын материал олдсонгүй.</h2>
            <p>{query || documentDate || year || mediaType !== 'all' ? 'Таны хайлтын нөхцөлд тохирох материал байхгүй байна.' : 'Гэр бүлийн баримт, эх сурвалжаа энд бүртгэж эхлээрэй.'}</p>
            {query || documentDate || year || mediaType !== 'all' ? (
              <button type="button" className="archive-secondary" onClick={resetFilters}>Бүх материалыг харах</button>
            ) : canCreate ? (
              <Link className="archive-primary archive-link-button" href={`/archives/new?family=${encodeURIComponent(familyId)}`}>Анхны баримт нэмэх</Link>
            ) : null}
          </section>
        ) : (
          <>
            <div className="archive-results-heading">
              <div>
                <p className="archive-eyebrow">{family?.name ?? 'Гэр бүл'}</p>
                <h2>Баримт, эх сурвалж</h2>
              </div>
              <span>{archives?.total ?? 0} материал{busy ? ' · шинэчилж байна…' : ''}</span>
            </div>

            <section className="archive-grid" aria-busy={busy} aria-label="Архивын материалууд">
              {archives?.items.map((archive) => (
                <article className="archive-card" key={archive.id}>
                  <div className="archive-paper">
                    <span className="archive-paper-label">АРХИВ</span>
                    <span className="archive-paper-rule" aria-hidden="true" />
                    <strong>{archive.title.slice(0, 1).toUpperCase()}</strong>
                  </div>
                  <div className="archive-card-body">
                    <div className="archive-card-meta">
                      <time dateTime={archive.document_date ?? undefined}>{formatDate(archive.document_date)}</time>
                      <span>{visibilityLabel(archive.visibility)}</span>
                    </div>
                    <h3>{archive.title}</h3>
                    <p>{archive.description || 'Тайлбар оруулаагүй байна.'}</p>
                    <dl className="archive-card-facts">
                      <div><dt>Байршил</dt><dd>{archive.place || 'Бүртгэгдээгүй'}</dd></div>
                      <div><dt>Хадгалсан</dt><dd>{archive.author_name}</dd></div>
                      <div><dt>Холбоотой хүн</dt><dd>{archive.related_people_count}</dd></div>
                    </dl>
                    <div className="archive-card-footer">
                      <small>Шинэчилсэн {formatDateTime(archive.updated_at)}</small>
                      <Link href={`/archives/${archive.id}?family=${encodeURIComponent(familyId)}`}>Дэлгэрэнгүй →</Link>
                    </div>
                  </div>
                </article>
              ))}
            </section>

            {archives && archives.total > PAGE_SIZE && (
              <nav className="archive-pagination" aria-label="Архивын хуудаслалт">
                <button type="button" disabled={page <= 1 || busy} onClick={() => void loadArchives(familyId, page - 1, query, documentDate)}>← Өмнөх</button>
                <span>{page} / {pageCount}</span>
                <button type="button" disabled={!archives.has_next || busy} onClick={() => void loadArchives(familyId, page + 1, query, documentDate)}>Дараагийн →</button>
              </nav>
            )}
          </>
        )}
      </section>
    </main>
  );
}


export default function ArchivesPage() {
  return (
    <Suspense fallback={<main className="archive-page"><section className="archive-shell archive-state" aria-live="polite"><p className="archive-eyebrow">ГЭР БҮЛИЙН АРХИВ</p><h1>Архивийг нээж байна…</h1></section></main>}>
      <ArchivesPageContent />
    </Suspense>
  );
}
