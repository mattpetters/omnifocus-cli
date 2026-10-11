import dayjs, { type Dayjs } from 'dayjs';
import type { SnapSettings } from '../lib/snapshot.js';

export type DateKind = 'due' | 'defer' | 'planned';

export type ParseResult = { ok: true; value: string | null } | { ok: false; error: string };

const WEEKDAYS = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];
const MONTHS = [
  'january',
  'february',
  'march',
  'april',
  'may',
  'june',
  'july',
  'august',
  'september',
  'october',
  'november',
  'december',
];

const UNITS: Record<string, 'hour' | 'day' | 'week' | 'month' | 'year'> = {
  h: 'hour',
  hr: 'hour',
  hrs: 'hour',
  hour: 'hour',
  hours: 'hour',
  d: 'day',
  day: 'day',
  days: 'day',
  w: 'week',
  wk: 'week',
  wks: 'week',
  week: 'week',
  weeks: 'week',
  m: 'month',
  mo: 'month',
  mos: 'month',
  month: 'month',
  months: 'month',
  y: 'year',
  yr: 'year',
  yrs: 'year',
  year: 'year',
  years: 'year',
};

function prefixMatch(word: string, names: string[]): number {
  if (word.length < 3) return -1;
  return names.findIndex((n) => n.startsWith(word));
}

function defaultTime(
  kind: DateKind,
  settings: Pick<SnapSettings, 'defaultDueTime' | 'defaultStartTime' | 'defaultPlannedTime'>
): [number, number] {
  const raw =
    kind === 'due'
      ? settings.defaultDueTime
      : kind === 'defer'
        ? settings.defaultStartTime
        : settings.defaultPlannedTime;
  const [h, m] = raw.split(':').map(Number);
  return [h || 0, m || 0];
}

/** Splits a trailing time ("5pm", "17:30", "@9", "at 9am") off the input. */
function splitTime(
  input: string
): { rest: string; time: [number, number] | null } | { error: string } {
  const m = input.match(/(?:^|\s)(?:@\s*|at\s+)?(\d{1,2})(?::(\d{2}))?\s*(am|pm|a|p)?$/);
  if (!m) return { rest: input, time: null };
  const explicit = m[2] !== undefined || m[3] !== undefined || /(@|at\s)/.test(m[0]);
  if (!explicit) return { rest: input, time: null };
  let h = Number(m[1]);
  const min = m[2] ? Number(m[2]) : 0;
  const mer = m[3];
  if (mer) {
    if (h < 1 || h > 12) return { error: `Invalid time: ${m[0].trim()}` };
    if (mer.startsWith('p') && h !== 12) h += 12;
    if (mer.startsWith('a') && h === 12) h = 0;
  }
  if (h > 23 || min > 59) return { error: `Invalid time: ${m[0].trim()}` };
  return { rest: input.slice(0, m.index).trim(), time: [h, min] };
}

function parseDatePart(text: string, now: Dayjs): { day: Dayjs; exact?: boolean } | null {
  if (text === '' || text === 'today' || text === 'tod' || text === 'tdy') return { day: now };
  if (text === 'now') return { day: now, exact: true };
  if (['tomorrow', 'tom', 'tmrw', 'tmw'].includes(text)) return { day: now.add(1, 'day') };
  if (['yesterday', 'yest', 'yday'].includes(text)) return { day: now.subtract(1, 'day') };
  if (text === 'next week') return { day: now.add(1, 'week') };
  if (text === 'next month') return { day: now.add(1, 'month') };
  if (text === 'next year') return { day: now.add(1, 'year') };

  const weekday = text.match(/^(?:next\s+|this\s+)?([a-z]+)$/);
  if (weekday) {
    const idx = prefixMatch(weekday[1], WEEKDAYS);
    if (idx >= 0) {
      let diff = (idx - now.day() + 7) % 7;
      if (diff === 0) diff = 7;
      return { day: now.add(diff, 'day') };
    }
  }

  const rel =
    text.match(/^(?:in\s+)?([+-]?)(\d+)\s*([a-z]+)$/) ?? text.match(/^()(\d+)\s*([a-z]+)\s+(ago)$/);
  if (rel) {
    const unit = UNITS[rel[3]];
    if (unit) {
      const sign = rel[1] === '-' || rel[4] === 'ago' ? -1 : 1;
      const day = now.add(sign * Number(rel[2]), unit);
      return { day, exact: unit === 'hour' };
    }
  }

  const iso = text.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/);
  if (iso) {
    const d = dayjs(new Date(Number(iso[1]), Number(iso[2]) - 1, Number(iso[3])));
    return d.isValid() && d.date() === Number(iso[3]) ? { day: d } : null;
  }

  const md =
    text.match(/^([a-z]+)\s+(\d{1,2})(?:,?\s+(\d{4}))?$/) ??
    text.match(/^(\d{1,2})\s+([a-z]+)(?:,?\s+(\d{4}))?$/);
  if (md) {
    const [monthWord, dayNum] = /^\d/.test(md[1]) ? [md[2], md[1]] : [md[1], md[2]];
    const month = prefixMatch(monthWord, MONTHS);
    if (month < 0) return null;
    return calendarDay(now, month, Number(dayNum), md[3] ? Number(md[3]) : null);
  }

  const slash = text.match(/^(\d{1,2})\/(\d{1,2})(?:\/(\d{2,4}))?$/);
  if (slash) {
    const year = slash[3] ? Number(slash[3].length === 2 ? `20${slash[3]}` : slash[3]) : null;
    return calendarDay(now, Number(slash[1]) - 1, Number(slash[2]), year);
  }

  return null;
}

/** A month/day with no year means the next time that date comes around. */
function calendarDay(
  now: Dayjs,
  month: number,
  day: number,
  year: number | null
): { day: Dayjs } | null {
  let d = dayjs(new Date(year ?? now.year(), month, day));
  if (!d.isValid() || d.month() !== month) return null;
  if (year === null && d.isBefore(now.startOf('day'))) d = d.add(1, 'year');
  return { day: d };
}

/**
 * Parses what a person types for a date: "tomorrow", "fri 9am", "+3d", "2w",
 * "oct 20", "10/20", "2026-10-20 17:30", "in 3 days", "now". Empty, "none", or
 * "-" clears the date. Dates without a time get OmniFocus's default time for
 * that kind of date.
 */
export function parseDateInput(
  input: string,
  kind: DateKind,
  settings: Pick<SnapSettings, 'defaultDueTime' | 'defaultStartTime' | 'defaultPlannedTime'>,
  now: Date = new Date()
): ParseResult {
  const text = input.trim().toLowerCase().replace(/\s+/g, ' ');
  if (text === '' || text === 'none' || text === 'clear' || text === '-')
    return { ok: true, value: null };

  const isoFull = input.trim().match(/^\d{4}-\d{2}-\d{2}[T ]\d{1,2}:\d{2}/);
  if (isoFull) {
    const d = dayjs(input.trim().replace(' ', 'T'));
    return d.isValid()
      ? { ok: true, value: d.toISOString() }
      : { ok: false, error: `Invalid date: ${input}` };
  }

  const split = splitTime(text);
  if ('error' in split) return { ok: false, error: split.error };
  const parsed = parseDatePart(split.rest, dayjs(now));
  if (!parsed) return { ok: false, error: `Could not understand date: ${input}` };

  if (parsed.exact && !split.time) return { ok: true, value: parsed.day.toISOString() };
  const [h, m] = split.time ?? defaultTime(kind, settings);
  return { ok: true, value: parsed.day.hour(h).minute(m).second(0).millisecond(0).toISOString() };
}

export function startOfDay(d: Date): Date {
  return dayjs(d).startOf('day').toDate();
}

export function addDays(d: Date, n: number): Date {
  return dayjs(d).add(n, 'day').toDate();
}

export function isSameDay(a: Date, b: Date): boolean {
  return dayjs(a).isSame(b, 'day');
}

/** "Today 17:00", "Tomorrow", "Fri 9:00", "Oct 20", "Jan 5 2027". Time is shown when it is not midnight. */
export function formatShortDate(iso: string | null, now: Date = new Date()): string {
  if (!iso) return '';
  const d = dayjs(iso);
  const today = dayjs(now).startOf('day');
  const diff = d.startOf('day').diff(today, 'day');
  const time = d.hour() === 0 && d.minute() === 0 ? '' : ` ${d.format('H:mm')}`;
  let day: string;
  if (diff === 0) day = 'Today';
  else if (diff === 1) day = 'Tomorrow';
  else if (diff === -1) day = 'Yesterday';
  else if (diff > 1 && diff < 7) day = d.format('ddd');
  else if (d.year() === today.year()) day = d.format('MMM D');
  else day = d.format('MMM D YYYY');
  return day + time;
}

/** Full form for the inspector: "Fri, Oct 16 2026 17:00". */
export function formatLongDate(iso: string | null): string {
  if (!iso) return '';
  return dayjs(iso).format('ddd, MMM D YYYY H:mm');
}

/** Value to prefill an edit prompt with, which parseDateInput reads back unchanged. */
export function formatEditableDate(iso: string | null): string {
  if (!iso) return '';
  return dayjs(iso).format('YYYY-MM-DD HH:mm');
}

export function formatMinutes(minutes: number | null): string {
  if (!minutes) return '';
  if (minutes < 60) return `${minutes}m`;
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return m ? `${h}h${m}m` : `${h}h`;
}

/** "30", "30m", "1h", "1h30m", "1.5h", "90 min"; empty or "none" clears. */
export function parseMinutesInput(
  input: string
): { ok: true; value: number | null } | { ok: false; error: string } {
  const text = input.trim().toLowerCase().replace(/\s+/g, '');
  if (text === '' || text === 'none' || text === '-') return { ok: true, value: null };
  const m = text.match(/^(?:(\d+(?:\.\d+)?)h(?:ours?|rs?)?)?(?:(\d+)m(?:in(?:utes?|s)?)?)?$/);
  if (m && (m[1] || m[2])) {
    return { ok: true, value: Math.round(Number(m[1] ?? 0) * 60 + Number(m[2] ?? 0)) };
  }
  if (/^\d+$/.test(text)) return { ok: true, value: Number(text) };
  return { ok: false, error: `Could not understand duration: ${input}` };
}
