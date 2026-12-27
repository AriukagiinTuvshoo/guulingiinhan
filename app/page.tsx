import Link from 'next/link';
import { ArrowRight, ArrowUpRight, BookOpen, Images, Network, TreeDeciduous } from 'lucide-react';
import { ThemePicker } from '../components/theme-picker';
import { LandingAuthButton } from '../components/landing-auth-button';
import FamilyPreview from '../components/family-preview';
import './heritage-home.css';

const sections = [
  { href: '/tree', title: 'Ургийн мод', text: 'Үе удмынхаа холбоог нэг дороос харах', icon: Network },
  { href: '/stories', title: 'Гэр бүлийн түүх', text: 'Ахмад үеийнхээ яриаг бичиж үлдээх', icon: BookOpen },
  { href: '/archives', title: 'Дурсамжийн сан', text: 'Гэрэл зураг, баримтаа эмхэлж хадгалах', icon: Images },
];

export default function HomePage() {
  return (
    <main className="heritage-home">
      <div className="heritage-view">
        <header>
          <Link href="/" className="heritage-brand"><TreeDeciduous />Гуулингийнхан</Link>
          <nav aria-label="Үндсэн цэс">
            {sections.map(({ href, title }) => <Link key={href} href={href}>{title}</Link>)}
          </nav>
          <LandingAuthButton />
        </header>
        <section className="heritage-lead">
          <p className="heritage-kicker">Монгол ургийн бичиг</p>
          <h1>Удам нэгтэй.<br /><em>Түүх нэгтэй.</em></h1>
          <p className="heritage-intro">Өвөг дээдсийнхээ түүх, хайртай хүмүүсийнхээ зураг, дурсамжийг ургийн модондоо холбож, үр хойчдоо үлдээгээрэй.</p>
          <div className="heritage-start">
            <Link href="/register">Ургийн модоо эхлүүлэх <ArrowRight size={19} /></Link>
            <FamilyPreview />
          </div>
        </section>
      </div>
      <section className="heritage-index" aria-label="Гэр бүлийн сан">
        {sections.map(({ href, icon: Icon, title, text }) => (
          <Link key={href} href={href}>
            <Icon size={32} strokeWidth={1.35} />
            <div><h2>{title}</h2><p>{text}</p></div>
            <ArrowUpRight size={18} />
          </Link>
        ))}
      </section>
      <footer>Гуулингийнхан <ThemePicker variant="compact" showLabel={false} /></footer>
    </main>
  );
}
