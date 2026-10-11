import { describe, expect, test } from 'bun:test';
import { formatShortDate, parseDateInput, parseMinutesInput } from '../dates.js';
import { describeRepeat, formatEditableRepeat, parseRepeatInput } from '../repeat.js';
import { NOW } from './fixture.js';

const settings = {
  defaultDueTime: '17:00',
  defaultStartTime: '00:00',
  defaultPlannedTime: '09:00',
};
const local = (y: number, m: number, d: number, h = 0, min = 0) =>
  new Date(y, m - 1, d, h, min).toISOString();

describe('parseDateInput', () => {
  const cases: [string, 'due' | 'defer' | 'planned', string | null][] = [
    ['', 'due', null],
    ['none', 'due', null],
    ['today', 'due', local(2026, 10, 10, 17)],
    ['tod', 'defer', local(2026, 10, 10, 0)],
    ['tomorrow', 'planned', local(2026, 10, 11, 9)],
    ['tom 9am', 'due', local(2026, 10, 11, 9)],
    ['mon', 'due', local(2026, 10, 12, 17)],
    ['saturday', 'due', local(2026, 10, 17, 17)], // today is Saturday: the next one
    ['fri 5:30pm', 'due', local(2026, 10, 16, 17, 30)],
    ['+3d', 'due', local(2026, 10, 13, 17)],
    ['2w', 'due', local(2026, 10, 24, 17)],
    ['in 1 month', 'due', local(2026, 11, 10, 17)],
    ['3 days ago', 'defer', local(2026, 10, 7, 0)],
    ['oct 20', 'due', local(2026, 10, 20, 17)],
    ['20 october', 'due', local(2026, 10, 20, 17)],
    ['jan 5', 'due', local(2027, 1, 5, 17)], // already past this year
    ['10/20', 'due', local(2026, 10, 20, 17)],
    ['2026-12-01', 'due', local(2026, 12, 1, 17)],
    ['2026-12-01 08:15', 'due', local(2026, 12, 1, 8, 15)],
    ['@14:00', 'due', local(2026, 10, 10, 14)],
    ['12am', 'due', local(2026, 10, 10, 0)],
  ];
  for (const [input, kind, expected] of cases) {
    test(`${kind} "${input}"`, () => {
      expect(parseDateInput(input, kind, settings, NOW)).toEqual({ ok: true, value: expected });
    });
  }

  test('now keeps the exact time', () => {
    expect(parseDateInput('now', 'due', settings, NOW)).toEqual({
      ok: true,
      value: NOW.toISOString(),
    });
  });

  for (const bad of ['blorp', 'feb 30', '13pm', '25:00', 'every day']) {
    test(`rejects "${bad}"`, () => {
      expect(parseDateInput(bad, 'due', settings, NOW).ok).toBe(false);
    });
  }
});

describe('formatShortDate', () => {
  test('relative names near today, dates further out', () => {
    expect(formatShortDate(local(2026, 10, 10, 17), NOW)).toBe('Today 17:00');
    expect(formatShortDate(local(2026, 10, 11), NOW)).toBe('Tomorrow');
    expect(formatShortDate(local(2026, 10, 9, 9, 5), NOW)).toBe('Yesterday 9:05');
    expect(formatShortDate(local(2026, 10, 14), NOW)).toBe('Wed');
    expect(formatShortDate(local(2026, 11, 20), NOW)).toBe('Nov 20');
    expect(formatShortDate(local(2027, 2, 1), NOW)).toBe('Feb 1 2027');
  });
});

describe('parseMinutesInput', () => {
  test.each([
    ['30', 30],
    ['45m', 45],
    ['1h', 60],
    ['1h30m', 90],
    ['1.5h', 90],
    ['90 min', 90],
    ['', null],
  ] as const)('"%s" → %p', (input, expected) => {
    expect(parseMinutesInput(input)).toEqual({ ok: true, value: expected });
  });
  test('rejects nonsense', () => expect(parseMinutesInput('soon').ok).toBe(false));
});

describe('parseRepeatInput', () => {
  const base = { scheduleType: 'regularly', anchorDateKey: 'dueDate', catchUpAutomatically: false };
  test.each([
    ['daily', 'FREQ=DAILY'],
    ['weekly', 'FREQ=WEEKLY'],
    ['every 2 weeks', 'FREQ=WEEKLY;INTERVAL=2'],
    ['every 3 days', 'FREQ=DAILY;INTERVAL=3'],
    ['every monday', 'FREQ=WEEKLY;BYDAY=MO'],
    ['every mon, wed and fri', 'FREQ=WEEKLY;BYDAY=MO,WE,FR'],
    ['every 2 weeks on tue thu', 'FREQ=WEEKLY;INTERVAL=2;BYDAY=TU,TH'],
    ['weekdays', 'FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR'],
    ['yearly', 'FREQ=YEARLY'],
    ['FREQ=MONTHLY;BYMONTHDAY=1', 'FREQ=MONTHLY;BYMONTHDAY=1'],
  ])('"%s"', (input, ruleString) => {
    expect(parseRepeatInput(input)).toEqual({ ok: true, value: { ruleString, ...base } as never });
  });

  test('modifiers', () => {
    expect(parseRepeatInput('every 2 weeks after completion defer catch up')).toEqual({
      ok: true,
      value: {
        ruleString: 'FREQ=WEEKLY;INTERVAL=2',
        scheduleType: 'fromCompletion',
        anchorDateKey: 'deferDate',
        catchUpAutomatically: true,
      },
    });
    expect(
      parseRepeatInput('monthly planned').ok && parseRepeatInput('monthly planned')
    ).toMatchObject({
      value: { anchorDateKey: 'plannedDate' },
    });
  });

  test('none clears, nonsense fails', () => {
    expect(parseRepeatInput('none')).toEqual({ ok: true, value: null });
    expect(parseRepeatInput('every blue moon').ok).toBe(false);
    expect(parseRepeatInput('every 2 months on mon').ok).toBe(false);
  });

  test('describe and editable form round-trip', () => {
    const rep = {
      ruleString: 'FREQ=WEEKLY;INTERVAL=2;BYDAY=MO,TH',
      scheduleType: 'fromCompletion',
      anchorDateKey: 'deferDate',
      catchUpAutomatically: false,
    } as const;
    expect(describeRepeat(rep)).toBe(
      'Every 2 weeks on Mon, Thu · after completion · moves defer date'
    );
    expect(parseRepeatInput(formatEditableRepeat(rep))).toEqual({ ok: true, value: rep });
  });
});
