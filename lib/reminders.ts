export interface ReminderPersonLike {
  id: string;
  first_name: string;
  last_name?: string | null;
  birth_date?: string | null;
  death_date?: string | null;
  is_alive?: boolean;
  profile_photo_url?: string | null;
}

export type ReminderKind = 'birthday' | 'memorial';

export interface FamilyReminder {
  id: string;
  kind: ReminderKind;
  personId: string;
  fullName: string;
  month: number;
  day: number;
  originYear: number;
  yearsCount: number;
  daysUntil: number;
  nextOccurrence: string;
  profilePhotoUrl: string | null;
}

const MS_PER_DAY = 24 * 60 * 60 * 1000;

function parseIsoYmd(raw: string | null | undefined): { year: number; month: number; day: number } | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(trimmed);
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (!Number.isFinite(year) || month < 1 || month > 12 || day < 1 || day > 31) return null;
  return { year, month, day };
}

function isLeapYear(year: number): boolean {
  return (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
}

function utcDayTimestamp(year: number, month: number, day: number): number {
  const safeDay = month === 2 && day === 29 && !isLeapYear(year) ? 28 : day;
  return Date.UTC(year, month - 1, safeDay);
}

function formatIsoUtc(year: number, month: number, day: number): string {
  const safeDay = month === 2 && day === 29 && !isLeapYear(year) ? 28 : day;
  return `${year}-${String(month).padStart(2, '0')}-${String(safeDay).padStart(2, '0')}`;
}

export function formatReminderName(person: Pick<ReminderPersonLike, 'first_name' | 'last_name'>): string {
  return [person.last_name, person.first_name].filter((part) => Boolean(part && part.trim())).join(' ').trim() || 'Нэргүй';
}

export function formatDaysUntilMn(daysUntil: number): string {
  if (daysUntil <= 0) return 'Өнөөдөр!';
  if (daysUntil === 1) return 'Маргааш';
  return `${daysUntil} хоногийн дараа`;
}

export function formatMonthDayMn(month: number, day: number): string {
  return `${month}-р сарын ${day}`;
}

export function computeUpcomingReminders(
  persons: readonly ReminderPersonLike[],
  options?: { now?: Date; windowDays?: number; limit?: number },
): FamilyReminder[] {
  const now = options?.now ?? new Date();
  const windowDays = options?.windowDays ?? 45;
  const limit = options?.limit ?? 12;

  const todayYear = now.getFullYear();
  const todayMonth = now.getMonth() + 1;
  const todayDay = now.getDate();
  const todayTs = Date.UTC(todayYear, todayMonth - 1, todayDay);

  const results: FamilyReminder[] = [];

  for (const person of persons) {
    const alive = person.is_alive !== false;
    const kind: ReminderKind = alive ? 'birthday' : 'memorial';
    const rawDate = alive ? person.birth_date : person.death_date;
    const parsed = parseIsoYmd(rawDate);
    if (!parsed) continue;

    let targetYear = todayYear;
    let targetTs = utcDayTimestamp(targetYear, parsed.month, parsed.day);
    if (targetTs < todayTs) {
      targetYear = todayYear + 1;
      targetTs = utcDayTimestamp(targetYear, parsed.month, parsed.day);
    }

    const daysUntil = Math.round((targetTs - todayTs) / MS_PER_DAY);
    if (daysUntil < 0 || daysUntil > windowDays) continue;

    const yearsCount = Math.max(0, targetYear - parsed.year);
    results.push({
      id: `${kind}:${person.id}`,
      kind,
      personId: person.id,
      fullName: formatReminderName(person),
      month: parsed.month,
      day: parsed.day,
      originYear: parsed.year,
      yearsCount,
      daysUntil,
      nextOccurrence: formatIsoUtc(targetYear, parsed.month, parsed.day),
      profilePhotoUrl: person.profile_photo_url ?? null,
    });
  }

  results.sort((a, b) => {
    if (a.daysUntil !== b.daysUntil) return a.daysUntil - b.daysUntil;
    if (a.kind !== b.kind) return a.kind === 'birthday' ? -1 : 1;
    return a.fullName.localeCompare(b.fullName, 'mn');
  });

  return limit > 0 ? results.slice(0, limit) : results;
}
