'use client';

import Link from 'next/link';
import './collection.css';
import { Suspense, useCallback, useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { ApiError, api, StoryListPage } from '../../lib/api';
import { useAppShellContext } from '../../components/app-shell';
import { MongolianOrnamentBand } from '../../components/mongolian-ornament-band';

function friendlyError(cause: unknown, fallback: string) {
  if (cause instanceof ApiError) {
    if (cause.status === 401) return 'Нэвтрэх шаардлагатай.';
    if (cause.status === 403) return 'Энэ гэр бүлийн түүхийг харах эрхгүй байна.';
    if (cause.status === 404) return 'Гэр бүлийн түүх олдсонгүй.';
    if (cause.status === 0) return 'Холболтод асуудал гарлаа. Холболтоо шалгаад дахин оролдоно уу.';
  }
  return fallback;
}

const PAGE_SIZE = 12;

function StoriesPageContent() {
  const { families, currentFamily, familyId, contextLoading, contextLoaded, contextError } = useAppShellContext();
  const [stories, setStories] = useState<StoryListPage | null>(null);
  const [query, setQuery] = useState('');
  const [year, setYear] = useState('');
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const searchTimer = useRef<number | undefined>(undefined);
  const storyRequestRef = useRef(0);
  const storyAbortRef = useRef<AbortController | null>(null);
  const router = useRouter();

  const loadStories = useCallback(async (fid: string, page = 1, q = query) => {
    if (!fid) return;
    const requestId = ++storyRequestRef.current;
    storyAbortRef.current?.abort();
    const controller = new AbortController();
    storyAbortRef.current = controller;
    setBusy(true);
    setError('');
    try {
      const params = new URLSearchParams({ page: String(page), page_size: String(PAGE_SIZE) });
      const safeQuery = q.replace(/\s+/g, ' ').trim();
      if (safeQuery) params.set('q', safeQuery);
      if (year) params.set('year', year);
      const result = await api<StoryListPage>('/families/' + fid + '/stories?' + params.toString(), { signal: controller.signal });
      if (requestId !== storyRequestRef.current) return;
      setStories(result);
    } catch (cause) {
      if (requestId !== storyRequestRef.current) return;
      if (cause instanceof ApiError && cause.status === 401) {
        router.replace('/login');
        return;
      }
      setError(friendlyError(cause, 'Түүхийг ачааллахад алдаа гарлаа. Дахин оролдоно уу.'));
    } finally {
      if (requestId === storyRequestRef.current) {
        setLoading(false);
        setBusy(false);
      }
    }
  }, [query, year, router]);

  useEffect(() => {
    storyAbortRef.current?.abort();
    storyRequestRef.current += 1;
    setStories(null);
    setError('');
  }, [familyId]);

  useEffect(() => {
    if (!familyId) return;
    searchTimer.current = window.setTimeout(() => void loadStories(familyId, 1), 250);
    return () => window.clearTimeout(searchTimer.current);
  }, [familyId, loadStories]);

  function chooseFamily(next: string) {
    if (!families.some((item) => item.id === next) || next === familyId) return;
    storyAbortRef.current?.abort();
    storyRequestRef.current += 1;
    setStories(null);
    setError('');
    router.replace('/stories?family=' + encodeURIComponent(next));
  }

  useEffect(() => () => storyAbortRef.current?.abort(), []);

  const hasFilters = Boolean(query.trim() || year);
  const page = stories?.page ?? 1;
  const family = currentFamily;
  const canCreate = family?.role === 'owner' || family?.role === 'editor';

  return (
    <main className="stories-page family-collection">
      <section className="stories-shell">
        <nav className="collection-back" aria-label="Замын мөр">
          <Link href={family ? '/tree?family=' + encodeURIComponent(family.id) : '/tree'}>← Удмын мод</Link>
        </nav>
        <header className="stories-heading">
          <div>
            <p className="eyebrow">{family?.name ?? 'Гуулингийнхан'}</p>
            <h1>Манай түүх</h1>
            <p className="stories-lede">Ахмадуудын хууч яриа, гэр бүлийн онцгой үйл явдлуудыг он дарааллаар нь уншаарай.</p>
          </div>
          <div className="stories-actions">
            {families.length > 1 && (
              <label className="stories-family">
                <span>Гэр бүл</span>
                <select value={familyId} onChange={(event) => chooseFamily(event.target.value)} aria-label="Гэр бүл сонгох">
                  {families.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
                </select>
              </label>
            )}
            {familyId && canCreate && (
              <Link className="button primary" href={'/stories/new?family=' + encodeURIComponent(familyId)}>+ Түүх нэмэх</Link>
            )}
          </div>
        </header>
        <MongolianOrnamentBand />

        {contextError && <div className="error stories-error" role="alert"><span>{contextError}</span><button type="button" onClick={() => window.location.reload()}>Дахин ачаалах</button></div>}
        {error && (
          <div className="error stories-error" role="alert">
            <span>{error}</span>
            <div className="stories-error-actions">
              <button type="button" onClick={() => window.location.reload()}>Дахин оролдох</button>
              {familyId && <button type="button" onClick={() => void loadStories(familyId, page)} disabled={busy}>Түүх дахин ачаалах</button>}
            </div>
          </div>
        )}

        <form className="stories-toolbar card" aria-label="Түүх хайх" onSubmit={(event) => { event.preventDefault(); window.clearTimeout(searchTimer.current); void loadStories(familyId, 1); }}>
          <label htmlFor="story-search">
            Түүх хайх
            <input
              id="story-search" value={query} onChange={(event) => setQuery(event.target.value)} type="search" placeholder="Гарчиг эсвэл агуулгаар хайх…" />
          </label>
          <label>Он<input type="number" min={1} max={9998} value={year} onChange={(event) => setYear(event.target.value)} placeholder="1978" /></label>
          <div className="collection-search-actions">
            <button type="submit" disabled={!familyId || busy}>Хайх</button>
            {hasFilters && (
              <button type="button" onClick={() => { setQuery(''); setYear(''); }}>Цэвэрлэх</button>
            )}
          </div>
        </form>

        {contextLoading || !contextLoaded || (familyId && loading && !stories) ? (
          <section className="stories-state card" aria-live="polite"><span className="people-spinner" aria-hidden="true" /><p>Гэр бүлийн түүхийг ачаалж байна…</p></section>
        ) : !families.length ? (
          <section className="stories-state card"><h2>Гэр бүл олдсонгүй.</h2><p>Танд одоогоор хандах боломжтой гэр бүл алга.</p><Link className="button" href="/families">Гэр бүлүүд</Link></section>
        ) : stories && !stories.items.length && hasFilters ? (
          <section className="stories-state card" role="status">
            <h2>Хайлтад тохирох түүх олдсонгүй.</h2>
            <button type="button" onClick={() => { setQuery(''); setYear(''); }}>Бүх түүхийг харах</button>
          </section>
        ) : stories && stories.items.length === 0 ? (
          <section className="stories-state card">
            <h2>Одоогоор гэр бүлийн түүх нэмэгдээгүй байна.</h2>
            {canCreate && <p>Ахмадынхаа ярианаас санаанд үлдсэн нэг үйл явдлаар эхлээрэй.</p>}
            {canCreate && <Link className="button primary" href={'/stories/new?family=' + encodeURIComponent(familyId)}>Анхны түүх нэмэх</Link>}
          </section>
        ) : (
          <>
            <div className="stories-results-head"><strong>{stories?.total ?? 0} түүх</strong>{busy && <span role="status">Шинэчилж байна…</span>}</div>
            <div className="story-grid story-timeline" aria-busy={busy}>
              {stories?.items.map((story) => (
                <article className="card story-card" key={story.id}>
                  <div className="story-card-timeline-date"><strong>{story.event_date ? story.event_date.slice(0, 4) : '—'}</strong><time dateTime={story.event_date ?? undefined}>{story.event_date ?? 'Огноогүй'}</time></div><div className="story-card-meta">{story.place && <span>{story.place}</span>}<span>{story.visibility === 'private' ? 'Зөвхөн би' : story.visibility === 'family' ? 'Гэр бүлийнхэн' : 'Нээлттэй'}</span></div>
                  <h2>{story.title}</h2>
                  <p>{story.excerpt}</p>
                  <div className="story-card-footer"><span>{story.author_name}</span><span>{story.related_people_count} холбоотой хүн</span></div>
                  <Link className="button story-open" href={'/stories/' + story.id + '?family=' + encodeURIComponent(familyId)}>Түүхийг унших →</Link>
                </article>
              ))}
            </div>
            {stories && stories.total > PAGE_SIZE && (
              <nav className="stories-pagination" aria-label="Түүхийн хуудаслалт">
                <button type="button" disabled={page <= 1 || busy} onClick={() => void loadStories(familyId, page - 1)}>← Өмнөх</button>
                <span>{page} / {Math.max(1, Math.ceil(stories.total / PAGE_SIZE))}</span>
                <button type="button" disabled={!stories.has_next || busy} onClick={() => void loadStories(familyId, page + 1)}>Дараагийн →</button>
              </nav>
            )}
          </>
        )}
      </section>
    </main>
  );
}


export default function StoriesPage() {
  return (
    <Suspense fallback={<main className="stories-page"><section className="stories-shell stories-state" aria-live="polite"><span className="people-spinner" aria-hidden="true" /><p>Гэр бүлийн түүхийг ачаалж байна…</p></section></main>}>
      <StoriesPageContent />
    </Suspense>
  );
}
