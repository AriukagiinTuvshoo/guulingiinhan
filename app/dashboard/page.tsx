'use client';

import Link from 'next/link';
import { ArrowRight, ArrowUpRight, BookOpen, ChevronRight, Images, Plus, TreeDeciduous, Users } from 'lucide-react';
import { useEffect, useState } from 'react';
import { useFamilyContext } from '../../components/family-context';
import ProfilePhoto from '../../components/profile-photo';
import { api, personName, type Family, type MemoryListPage, type PersonDirectoryPage, type StoryListPage } from '../../lib/api';
import styles from './dashboard.module.css';

function usePreview<T>(path: string) {
  const [page, setPage] = useState<T | null>();
  useEffect(() => {
    const controller = new AbortController();
    api<T>(path, { signal: controller.signal })
      .then(data => { if (!controller.signal.aborted) setPage(data); })
      .catch(() => { if (!controller.signal.aborted) setPage(null); });
    return () => controller.abort();
  }, [path]);
  return page;
}

function FamilyOverview({ family }: { family: Family }) {
  const id = encodeURIComponent(family.id);
  const root = '/families/' + id;
  const scope = '?family=' + id;
  const people = usePreview<PersonDirectoryPage>(root + '/people?page=1&page_size=5');
  const memories = usePreview<MemoryListPage>(root + '/memories?page=1&page_size=3');
  const stories = usePreview<StoryListPage>(root + '/stories?page=1&page_size=3');
  const [showStories, setShowStories] = useState(false);
  const collection = showStories ? 'stories' : 'memories';
  const entries = showStories ? stories : memories;
  const canCreate = !showStories || family.role === 'owner' || family.role === 'editor';
  const sections = [
    { path: 'people', label: 'Хүмүүс', icon: Users, data: people },
    { path: 'memories', label: 'Дурсамж', icon: Images, data: memories },
    { path: 'stories', label: 'Түүх', icon: BookOpen, data: stories },
  ];

  return (
    <main className={styles.overview}>
      <header className={styles.hero}>
        <p>Гэр бүлийн сан</p>
        <h1>{family.name}</h1>
        <div>
          <Link href={'/tree' + scope}><TreeDeciduous size={19} />Ургийн мод</Link>
          <Link href={'/memories/new' + scope}><Plus size={18} />Дурсамж нэмэх</Link>
        </div>
      </header>
      <nav className={styles.totals} aria-label="Гэр бүлийн сангийн тойм">
        {sections.map(({ label, icon: Icon, path, data }) => (
          <Link key={path} href={'/' + path + scope}>
            <Icon size={22} />
            <span><strong>{data?.total ?? (data === null ? '—' : '…')}</strong>{label}</span>
            <ArrowUpRight size={17} />
          </Link>
        ))}
      </nav>
      {sections.some(section => section.data === null) && (
        <p className={styles.notice} role="alert">
          {sections.filter(section => section.data === null).map(section => section.label).join(', ')} хэсгийг ачаалж чадсангүй.
          <button onClick={() => window.location.reload()}>Дахин оролдох</button>
        </p>
      )}
      <div className={styles.columns}>
        <section className={styles.panel}>
          <div className={styles.bar}>
            <div className={styles.switcher} role="group" aria-label="Сан сонгох">
              <button aria-pressed={!showStories} onClick={() => setShowStories(false)}>Дурсамж</button>
              <button aria-pressed={showStories} onClick={() => setShowStories(true)}>Түүх</button>
            </div>
            <Link href={'/' + collection + scope}>Бүгд <ArrowRight size={15} /></Link>
          </div>
          {entries === undefined && <p role="status">Ачаалж байна…</p>}
          {entries?.items.length === 0 && (
            <div className={styles.empty}>
              {showStories ? <BookOpen size={30} /> : <Images size={30} />}
              <h2>{showStories ? 'Одоогоор түүх алга' : 'Одоогоор дурсамж алга'}</h2>
              {canCreate && <Link href={'/' + collection + '/new' + scope}>
                <Plus size={16} />{showStories ? 'Түүх бичих' : 'Дурсамж нэмэх'}
              </Link>}
            </div>
          )}
          {entries?.items.map(item => {
            const isStory = 'excerpt' in item;
            const photo = !isStory && item.photos?.[0]?.thumbnail_url;
            const date = (isStory ? item.event_date : item.memory_date) || item.created_at;
            return (
              <Link key={item.id} className={styles.entry} href={'/' + collection + '/' + encodeURIComponent(item.id) + scope}>
                {photo ? <ProfilePhoto url={photo} name={item.title} fallback="◇" className={styles.thumbnail} /> :
                  <span className={styles.thumbnail}>{isStory ? <BookOpen /> : <Images />}</span>}
                <span className={styles.caption}>
                  <strong>{item.title}</strong>
                  <span>{isStory ? item.excerpt : item.description}</span>
                  <small>{[date?.slice(0, 10).replaceAll('-', '.'), item.author_name].filter(Boolean).join(' · ')}</small>
                </span>
                <ChevronRight size={16} />
              </Link>
            );
          })}
        </section>
        <section className={styles.panel}>
          <div className={styles.bar}>
            <h2>Гэр бүлийнхэн</h2>
            <Link href={'/people' + scope}>Бүгд <ArrowRight size={15} /></Link>
          </div>
          {people === undefined && <p role="status">Ачаалж байна…</p>}
          {people?.items.length === 0 && <div className={styles.empty}>
            <Users size={30} />
            <h2>Хүн бүртгээгүй байна</h2>
            <Link href={'/tree' + scope}>Ургийн мод нээх <ArrowRight size={16} /></Link>
          </div>}
          {people?.items.map(person => {
            const name = personName(person) || 'Нэргүй';
            return (
              <Link key={person.id} className={styles.person} href={'/profile' + scope + '&person=' + encodeURIComponent(person.id)}>
                <ProfilePhoto url={person.profile_photo_url} name={name} fallback={name[0]} className={styles.portrait} />
                <span className={styles.caption}>
                  <strong>{name}</strong>
                  <small>{[person.lineage_name, person.branch_name].filter(Boolean).join(' · ')}</small>
                </span>
                <ChevronRight size={16} />
              </Link>
            );
          })}
        </section>
      </div>
    </main>
  );
}

export default function DashboardPage() {
  const { loading, error, family, retry } = useFamilyContext();
  if (error) return <div className={styles.notice} role="alert">{error}<button onClick={retry}>Дахин оролдох</button></div>;
  if (loading) return <p className={styles.notice} role="status">Гэр бүлийн санг нээж байна…</p>;
  return family ? <FamilyOverview key={family.id} family={family} /> : null;
}
