'use client';

import Link from 'next/link';
import { useMemo, useState } from 'react';
import { Cake, ChevronDown, ChevronUp, Flame } from 'lucide-react';
import {
  computeUpcomingReminders,
  formatDaysUntilMn,
  formatMonthDayMn,
  type ReminderPersonLike,
} from '../lib/reminders';

interface FamilyRemindersCardProps {
  persons: readonly ReminderPersonLike[];
  familyId: string;
  compact?: boolean;
  windowDays?: number;
  onSelectPerson?: (personId: string) => void;
}

export function FamilyRemindersCard({
  persons,
  familyId,
  compact = false,
  windowDays = 45,
  onSelectPerson,
}: FamilyRemindersCardProps) {
  const [expanded, setExpanded] = useState(!compact);

  const reminders = useMemo(
    () => computeUpcomingReminders(persons, { windowDays, limit: compact ? 8 : 12 }),
    [persons, windowDays, compact],
  );

  if (reminders.length === 0) return null;

  const birthdayCount = reminders.filter((r) => r.kind === 'birthday').length;
  const memorialCount = reminders.filter((r) => r.kind === 'memorial').length;
  const todayCount = reminders.filter((r) => r.daysUntil === 0).length;

  return (
    <section
      aria-label="Төрсөн өдөр болон дурсгалын өдрийн сануулагч"
      style={{
        borderRadius: 16,
        border: '1px solid var(--goldl)',
        background: 'var(--card, var(--bg))',
        padding: compact ? '10px 14px' : '16px 18px',
        marginBottom: compact ? 12 : 20,
        boxShadow: '0 4px 16px var(--shadow-black-04)',
      }}
    >
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 10,
          flexWrap: 'wrap',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
          <strong style={{ fontSize: compact ? 13.5 : 15, color: 'var(--hd)', display: 'inline-flex', alignItems: 'center', gap: 6 }}>
            <Cake size={16} aria-hidden="true" style={{ color: 'var(--pr)' }} />
            Ойрын төрсөн өдөр &amp; Дурсгалын өдөр
          </strong>
          <span
            style={{
              fontSize: 12,
              fontWeight: 700,
              padding: '2px 9px',
              borderRadius: 999,
              background: todayCount > 0 ? 'var(--pr)' : 'var(--bg)',
              color: todayCount > 0 ? 'var(--pt)' : 'var(--hd)',
              border: '1px solid var(--goldl)',
            }}
          >
            {todayCount > 0
              ? `Өнөөдөр ${todayCount} · Нийт ${reminders.length}`
              : `${birthdayCount > 0 ? `🎂 ${birthdayCount}` : ''}${birthdayCount > 0 && memorialCount > 0 ? ' · ' : ''}${memorialCount > 0 ? `🕯️ ${memorialCount}` : ''}`}
          </span>
        </div>

        <button
          type="button"
          onClick={() => setExpanded((prev) => !prev)}
          aria-expanded={expanded}
          style={{
            display: 'inline-flex',
            alignItems: 'center',
            gap: 4,
            fontSize: 12.5,
            fontWeight: 600,
            color: 'var(--pr)',
            background: 'transparent',
            border: 'none',
            cursor: 'pointer',
            padding: '4px 6px',
            borderRadius: 8,
          }}
        >
          {expanded ? 'Хураах' : 'Дэлгэрэнгүй харах'}
          {expanded ? <ChevronUp size={15} aria-hidden="true" /> : <ChevronDown size={15} aria-hidden="true" />}
        </button>
      </div>

      {expanded && (
        <div
          style={{
            display: 'grid',
            gridTemplateColumns: 'repeat(auto-fill, minmax(230px, 1fr))',
            gap: 10,
            marginTop: 12,
          }}
        >
          {reminders.map((item) => {
            const isToday = item.daysUntil === 0;
            const isBirthday = item.kind === 'birthday';
            const subtitle = isBirthday
              ? `${formatMonthDayMn(item.month, item.day)}${item.yearsCount > 0 ? ` · ${item.yearsCount} нас хүрнэ` : ''}`
              : `${formatMonthDayMn(item.month, item.day)}${item.yearsCount > 0 ? ` · ${item.yearsCount} жилийн дурсгал` : ' · Дурсгалын өдөр'}`;

            const cardContent = (
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: 10,
                  padding: '10px 12px',
                  borderRadius: 12,
                  border: isToday ? '1.5px solid var(--pr)' : '1px solid var(--goldl)',
                  background: 'var(--bg)',
                  textAlign: 'left',
                  width: '100%',
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', gap: 10, minWidth: 0 }}>
                  <span
                    aria-hidden="true"
                    style={{
                      width: 34,
                      height: 34,
                      borderRadius: 10,
                      display: 'inline-flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      flexShrink: 0,
                      background: isBirthday ? 'var(--pr)' : 'var(--goldl)',
                      color: isBirthday ? 'var(--pt)' : 'var(--hd)',
                    }}
                  >
                    {isBirthday ? <Cake size={16} /> : <Flame size={16} />}
                  </span>
                  <div style={{ minWidth: 0 }}>
                    <div
                      style={{
                        fontSize: 13.5,
                        fontWeight: 700,
                        color: 'var(--hd)',
                        whiteSpace: 'nowrap',
                        overflow: 'hidden',
                        textOverflow: 'ellipsis',
                      }}
                    >
                      {item.fullName}
                    </div>
                    <div style={{ fontSize: 12, color: 'var(--gt)', marginTop: 2 }}>{subtitle}</div>
                  </div>
                </div>
                <span
                  style={{
                    fontSize: 11.5,
                    fontWeight: 700,
                    padding: '3px 8px',
                    borderRadius: 999,
                    whiteSpace: 'nowrap',
                    flexShrink: 0,
                    background: isToday ? 'var(--pr)' : 'var(--card, var(--bg))',
                    color: isToday ? 'var(--pt)' : 'var(--hd)',
                    border: '1px solid var(--goldl)',
                  }}
                >
                  {formatDaysUntilMn(item.daysUntil)}
                </span>
              </div>
            );

            if (onSelectPerson) {
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => onSelectPerson(item.personId)}
                  style={{
                    padding: 0,
                    border: 'none',
                    background: 'transparent',
                    cursor: 'pointer',
                    width: '100%',
                  }}
                >
                  {cardContent}
                </button>
              );
            }

            const profileHref = familyId
              ? `/profile?family=${encodeURIComponent(familyId)}&person=${encodeURIComponent(item.personId)}`
              : `/profile?person=${encodeURIComponent(item.personId)}`;

            return (
              <Link
                key={item.id}
                href={profileHref}
                style={{ textDecoration: 'none', display: 'block' }}
              >
                {cardContent}
              </Link>
            );
          })}
        </div>
      )}
    </section>
  );
}
