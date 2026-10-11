import type { AnchorDateKey, Repetition, ScheduleType } from '../lib/snapshot.js';

const DAY_CODES = ['SU', 'MO', 'TU', 'WE', 'TH', 'FR', 'SA'];
const DAY_NAMES = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];
const DAY_LABELS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

const FREQ_OF: Record<string, string> = {
  day: 'DAILY',
  days: 'DAILY',
  week: 'WEEKLY',
  weeks: 'WEEKLY',
  month: 'MONTHLY',
  months: 'MONTHLY',
  year: 'YEARLY',
  years: 'YEARLY',
};

const UNIT_OF: Record<string, [string, string]> = {
  DAILY: ['day', 'days'],
  WEEKLY: ['week', 'weeks'],
  MONTHLY: ['month', 'months'],
  YEARLY: ['year', 'years'],
  HOURLY: ['hour', 'hours'],
  MINUTELY: ['minute', 'minutes'],
};

export type RepeatParse = { ok: true; value: Repetition | null } | { ok: false; error: string };

function dayCode(word: string): string | null {
  if (word.length < 2) return null;
  const idx = DAY_NAMES.findIndex((n) => n.startsWith(word));
  return idx >= 0 ? DAY_CODES[idx] : null;
}

/**
 * Reads a repeat the way a person says it:
 *   daily · weekly · monthly · yearly · weekdays · weekends
 *   every 3 days · every 2 weeks on mon, thu · every monday
 * followed by optional modifiers:
 *   "after completion" (repeat from completion), "defer"/"planned" (the date
 *   the repeat moves; due by default), "catch up".
 * A raw RRULE ("FREQ=WEEKLY;BYDAY=MO") is passed through. "none" clears it.
 */
export function parseRepeatInput(input: string): RepeatParse {
  let text = input.trim().toLowerCase().replace(/\s+/g, ' ');
  if (text === '' || text === 'none' || text === 'never' || text === '-')
    return { ok: true, value: null };

  let scheduleType: ScheduleType = 'regularly';
  let anchorDateKey: AnchorDateKey = 'dueDate';
  let catchUpAutomatically = false;

  const take = (re: RegExp): boolean => {
    if (!re.test(text)) return false;
    text = text.replace(re, ' ').replace(/\s+/g, ' ').trim();
    return true;
  };
  if (take(/,?\s*(?:after|from) completion\b/)) scheduleType = 'fromCompletion';
  if (take(/,?\s*(?:from|on|by)?\s*defer(?: date)?\b/)) anchorDateKey = 'deferDate';
  else if (take(/,?\s*(?:from|on|by)?\s*planned(?: date)?\b/)) anchorDateKey = 'plannedDate';
  else take(/,?\s*(?:from|on|by)?\s*due(?: date)?\b/);
  if (take(/,?\s*catch(?:ing)? ?up\b/)) catchUpAutomatically = true;

  const rrule = input.trim().match(/^(?:RRULE:)?(FREQ=[A-Z]+.*)$/i);
  const ruleString = rrule ? rrule[1].toUpperCase().split(/\s/)[0] : toRRule(text);
  if (!ruleString) return { ok: false, error: `Could not understand repeat: ${input}` };
  return { ok: true, value: { ruleString, scheduleType, anchorDateKey, catchUpAutomatically } };
}

function toRRule(text: string): string | null {
  const simple: Record<string, string> = {
    daily: 'FREQ=DAILY',
    'every day': 'FREQ=DAILY',
    weekly: 'FREQ=WEEKLY',
    'every week': 'FREQ=WEEKLY',
    biweekly: 'FREQ=WEEKLY;INTERVAL=2',
    fortnightly: 'FREQ=WEEKLY;INTERVAL=2',
    monthly: 'FREQ=MONTHLY',
    'every month': 'FREQ=MONTHLY',
    quarterly: 'FREQ=MONTHLY;INTERVAL=3',
    yearly: 'FREQ=YEARLY',
    annually: 'FREQ=YEARLY',
    'every year': 'FREQ=YEARLY',
    weekdays: 'FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR',
    'every weekday': 'FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR',
    weekends: 'FREQ=WEEKLY;BYDAY=SA,SU',
    'every weekend': 'FREQ=WEEKLY;BYDAY=SA,SU',
  };
  if (simple[text]) return simple[text];

  const m = text.match(/^every (?:(\d+) )?(days?|weeks?|months?|years?)(?: on (.+))?$/);
  if (m) {
    const interval = m[1] ? Number(m[1]) : 1;
    if (interval < 1) return null;
    let rule = `FREQ=${FREQ_OF[m[2]]}`;
    if (interval > 1) rule += `;INTERVAL=${interval}`;
    if (m[3]) {
      if (FREQ_OF[m[2]] !== 'WEEKLY') return null;
      const days = parseDays(m[3]);
      if (!days) return null;
      rule += `;BYDAY=${days}`;
    }
    return rule;
  }

  const onDays = text.match(/^every (.+)$/);
  if (onDays) {
    const days = parseDays(onDays[1]);
    if (days) return `FREQ=WEEKLY;BYDAY=${days}`;
  }
  return null;
}

function parseDays(list: string): string | null {
  const codes = list
    .split(/\s*(?:,|and|\s)\s*/)
    .filter(Boolean)
    .map(dayCode);
  if (codes.length === 0 || codes.some((c) => c === null)) return null;
  return DAY_CODES.filter((c) => codes.includes(c)).join(',');
}

/** "Every 2 weeks on Mon, Thu · after completion · moves defer date". */
export function describeRepeat(rep: Repetition | null): string {
  if (!rep) return '';
  const parts = Object.fromEntries(
    rep.ruleString.split(';').map((p) => {
      const [k, v] = p.split('=');
      return [k.toUpperCase(), v];
    })
  );
  const unit = UNIT_OF[parts.FREQ];
  let text: string;
  if (!unit) {
    text = rep.ruleString;
  } else {
    const interval = Number(parts.INTERVAL ?? 1);
    text = interval === 1 ? `Every ${unit[0]}` : `Every ${interval} ${unit[1]}`;
    if (parts.BYDAY) {
      const labels = parts.BYDAY.split(',').map((c: string) => {
        const idx = DAY_CODES.indexOf(c.replace(/^[-+\d]+/, ''));
        return idx >= 0 ? `${c.match(/^[-+\d]+/)?.[0] ?? ''}${DAY_LABELS[idx]}` : c;
      });
      text += ` on ${labels.join(', ')}`;
    }
    if (parts.BYMONTHDAY) text += ` on day ${parts.BYMONTHDAY}`;
    const extra = Object.keys(parts).filter(
      (k) => !['FREQ', 'INTERVAL', 'BYDAY', 'BYMONTHDAY'].includes(k)
    );
    if (extra.length) text += ` (${extra.map((k) => `${k}=${parts[k]}`).join(';')})`;
  }
  if (rep.scheduleType === 'fromCompletion') text += ' · after completion';
  if (rep.anchorDateKey === 'deferDate') text += ' · moves defer date';
  if (rep.anchorDateKey === 'plannedDate') text += ' · moves planned date';
  if (rep.catchUpAutomatically) text += ' · catches up';
  return text;
}

/** Inverse of parseRepeatInput for prefilling the edit prompt. */
export function formatEditableRepeat(rep: Repetition | null): string {
  if (!rep) return '';
  const mods: string[] = [];
  if (rep.scheduleType === 'fromCompletion') mods.push('after completion');
  if (rep.anchorDateKey === 'deferDate') mods.push('defer');
  if (rep.anchorDateKey === 'plannedDate') mods.push('planned');
  if (rep.catchUpAutomatically) mods.push('catch up');
  return [rep.ruleString, ...mods].join(' ');
}
