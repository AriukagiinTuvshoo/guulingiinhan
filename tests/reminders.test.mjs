import assert from 'node:assert/strict';
import test from 'node:test';
import {
  computeUpcomingReminders,
  formatDaysUntilMn,
  formatMonthDayMn,
} from '../lib/reminders.ts';

test('computeUpcomingReminders returns today and upcoming birthdays and memorials sorted by proximity', () => {
  const now = new Date(2026, 11, 3); // 2026-12-03
  const persons = [
    { id: 'p1', first_name: 'Түвшинтулга', last_name: 'Дагмидмаа', birth_date: '2000-12-03', is_alive: true },
    { id: 'p2', first_name: 'Баавай', last_name: '', birth_date: '1948-05-10', death_date: '2020-12-08', is_alive: false },
    { id: 'p3', first_name: 'Ариука', last_name: 'Бат', birth_date: '1998-01-05', is_alive: true },
    { id: 'p4', first_name: 'Холбоогүй', last_name: '', birth_date: '1990-06-15', is_alive: true },
    { id: 'p5', first_name: 'Огноогүй', last_name: '', birth_date: null, is_alive: true },
  ];

  const reminders = computeUpcomingReminders(persons, { now, windowDays: 45 });
  assert.equal(reminders.length, 3);

  // 1st: Today birthday
  assert.equal(reminders[0].personId, 'p1');
  assert.equal(reminders[0].kind, 'birthday');
  assert.equal(reminders[0].daysUntil, 0);
  assert.equal(reminders[0].yearsCount, 26);

  // 2nd: Memorial in 5 days
  assert.equal(reminders[1].personId, 'p2');
  assert.equal(reminders[1].kind, 'memorial');
  assert.equal(reminders[1].daysUntil, 5);
  assert.equal(reminders[1].yearsCount, 6);

  // 3rd: Year-wrap Jan 5 birthday (33 days from Dec 3)
  assert.equal(reminders[2].personId, 'p3');
  assert.equal(reminders[2].kind, 'birthday');
  assert.equal(reminders[2].daysUntil, 33);
  assert.equal(reminders[2].yearsCount, 29);
  assert.equal(reminders[2].nextOccurrence, '2027-01-05');
});

test('computeUpcomingReminders handles Feb 29 leap year birthdays in non-leap years', () => {
  const now = new Date(2026, 1, 20); // 2026-02-20 (non-leap year)
  const persons = [
    { id: 'leap', first_name: 'Өндөржил', birth_date: '1996-02-29', is_alive: true },
  ];
  const reminders = computeUpcomingReminders(persons, { now, windowDays: 15 });
  assert.equal(reminders.length, 1);
  assert.equal(reminders[0].daysUntil, 8);
  assert.equal(reminders[0].nextOccurrence, '2026-02-28');
  assert.equal(reminders[0].yearsCount, 30);
});

test('Mongolian reminder format helpers return readable strings', () => {
  assert.equal(formatDaysUntilMn(0), 'Өнөөдөр!');
  assert.equal(formatDaysUntilMn(1), 'Маргааш');
  assert.equal(formatDaysUntilMn(7), '7 хоногийн дараа');
  assert.equal(formatMonthDayMn(12, 3), '12-р сарын 3');
});
