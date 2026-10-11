import { describe, expect, test } from 'bun:test';
import {
  buildIndex,
  buildView,
  sidebarEntries,
  type Availability,
  type ViewSpec,
} from '../model.js';
import { evaluatePerspective } from '../rules.js';
import { fixtureSnapshot, NOW } from './fixture.js';

const ix = buildIndex(fixtureSnapshot());

function view(perspective: string, extra: Partial<ViewSpec> = {}) {
  return buildView(ix, {
    perspective,
    availability: 'remaining',
    filter: '',
    search: '',
    focus: [],
    folded: new Set(),
    now: NOW,
    ...extra,
  });
}

const outline = (perspective: string, extra: Partial<ViewSpec> = {}) =>
  view(perspective, extra).rows.map((r) => `${'  '.repeat(r.depth)}${r.kind}:${r.label}`);

describe('views', () => {
  test('inbox lists remaining inbox items', () => {
    expect(outline('inbox')).toEqual(['task:Call dentist', 'task:Idea']);
    expect(outline('inbox', { availability: 'available' })).toEqual(['task:Call dentist']);
  });

  test('projects shows folders, projects, and task outlines', () => {
    expect(outline('projects')).toEqual([
      'folder:Work',
      '  project:Launch',
      '    task:Write spec',
      '      task:Draft',
      '      task:Review draft',
      '    task:Ship',
      'project:Home',
      '  task:Buy milk',
    ]);
  });

  test('availability filters keep ancestors of matching tasks', () => {
    expect(outline('projects', { availability: 'firstAvailable' })).toEqual([
      'folder:Work',
      '  project:Launch',
      '    task:Write spec',
      '      task:Draft',
      'project:Home',
      '  task:Buy milk',
    ]);
    expect(outline('projects', { availability: 'completed' })).toEqual([
      'folder:Work',
      'project:Home',
      '  task:Old chore',
    ]);
    expect(outline('projects', { availability: 'dropped' })).toEqual([
      'folder:Work',
      'project:Home',
      '  task:Fix sink',
    ]);
  });

  test('folding hides children', () => {
    expect(outline('projects', { folded: new Set(['p:launch']) })).toEqual([
      'folder:Work',
      '  project:Launch',
      'project:Home',
      '  task:Buy milk',
    ]);
  });

  test('tags lists tasks under each tag, then untagged', () => {
    const rows = outline('tags');
    expect(rows.slice(0, 4)).toEqual([
      'tag:Errands',
      '  task:Buy milk',
      '  tag:Hardware',
      'tag:Waiting',
    ]);
    expect(rows[4]).toBe('header:No Tag');
    expect(rows).toContain('  task:Call dentist');
    expect(rows).not.toContain('  task:Fix sink');
  });

  test('flagged lists directly flagged items', () => {
    expect(outline('flagged')).toEqual(['task:Write spec']);
  });

  test('forecast groups by day: overdue in Past, due and flagged today, planned later', () => {
    expect(outline('forecast')).toEqual([
      'header:Past',
      '  task:Call dentist',
      'header:Today · Sat, Oct 10',
      '  task:Write spec',
      '  task:Draft',
      '  task:Review draft',
      'header:Mon, Oct 12',
      '  task:Ship',
    ]);
  });

  test('review lists projects due for review, folded', () => {
    expect(outline('review')).toEqual(['header:Due for review', '  project:Launch']);
    expect(outline('review', { availability: 'all' })).toEqual([
      'header:Due for review',
      '  project:Launch',
      'header:Upcoming',
      '  project:Home',
    ]);
  });

  test('focus limits views to the focused folder', () => {
    expect(outline('projects', { focus: ['work'] })).toEqual([
      'folder:Work',
      '  project:Launch',
      '    task:Write spec',
      '      task:Draft',
      '      task:Review draft',
      '    task:Ship',
    ]);
    expect(outline('inbox', { focus: ['work'] })).toEqual(['empty:No remaining items']);
  });

  test('filter keeps matching rows and their ancestors', () => {
    expect(outline('projects', { filter: 'draft' })).toEqual([
      'folder:Work',
      '  project:Launch',
      '    task:Write spec',
      '      task:Draft',
      '      task:Review draft',
    ]);
    expect(outline('inbox', { filter: 'rockets' })).toEqual(['task:Idea']);
  });

  test('search spans projects, folders, tags, and tasks', () => {
    expect(outline('search', { search: 'e' }).filter((r) => r.startsWith('header'))).toEqual([
      'header:Projects',
      'header:Tags',
      'header:Tasks',
    ]);
    expect(outline('search', { search: 'work' })).toEqual(['header:Folders', '  folder:Work']);
  });

  test('nearby without places or a location says how to set them', () => {
    const rows = view('nearby').rows;
    expect(rows.map((r) => r.kind)).toEqual(['note', 'note']);
    expect(rows[0].label).toBe('No location · Ctrl+K › Set my location');
    expect(rows[1].label).toContain('Set tag location');
  });

  test('custom perspectives evaluate their rules', () => {
    expect(outline('errandsP', { availability: 'all' })).toEqual([
      'header:Home',
      '  task:Buy milk',
    ]);
    expect(outline('ProcessCompleted', { availability: 'completed' })).toEqual([
      'header:Fri, Oct 9',
      '  task:Old chore',
    ]);
  });

  test('empty states name the filter', () => {
    const availability: Availability = 'dropped';
    expect(outline('inbox', { availability })).toEqual(['empty:No dropped items']);
  });
});

describe('places, calendar, and perspective layout', () => {
  const placed = () => {
    const snap = fixtureSnapshot();
    snap.tags[0].location = {
      name: 'Corner store',
      latitude: 32.72,
      longitude: -117.16,
      radius: 0.2,
      trigger: 'arriving',
    };
    snap.tags[2].location = {
      name: 'Office',
      latitude: 32.96,
      longitude: -117.16,
      radius: 0.2,
      trigger: 'leaving',
    };
    return buildIndex(snap);
  };
  const spec = (perspective: string, extra: Partial<ViewSpec> = {}): ViewSpec => ({
    perspective,
    availability: 'remaining',
    filter: '',
    search: '',
    focus: [],
    folded: new Set(),
    now: NOW,
    ...extra,
  });

  test('nearby lists placed tags nearest first, with distances', () => {
    const v = buildView(
      placed(),
      spec('nearby', { location: { latitude: 32.7157, longitude: -117.1611, label: 'downtown' } })
    );
    expect(v.rows.map((r) => `${r.kind}:${r.label}${r.context ? ` (${r.context})` : ''}`)).toEqual([
      'note:From downtown · Ctrl+K › Set my location',
      'tag:Errands (489 m)',
      'task:Buy milk (Home)',
      'tag:Waiting (27 km)',
    ]);
  });

  test('nearby without a location still lists places', () => {
    const v = buildView(placed(), spec('nearby'));
    expect(v.rows.filter((r) => r.kind === 'tag').map((r) => r.context)).toEqual([
      'Corner store',
      'Office',
    ]);
  });

  test('forecast puts calendar events at the top of their days', () => {
    const at = (d: number, h: number) => new Date(2026, 9, d, h).toISOString();
    const calendar = {
      access: 'full' as const,
      events: [
        {
          id: 'e1',
          title: 'Standup',
          start: at(10, 9),
          end: at(10, 10),
          allDay: false,
          calendar: 'Work',
          location: null,
        },
        {
          id: 'e2',
          title: 'Trip',
          start: new Date(2026, 9, 11).toISOString(),
          end: new Date(2026, 9, 13).toISOString(),
          allDay: true,
          calendar: 'Home',
          location: null,
        },
      ],
    };
    const rows = buildView(ix, spec('forecast', { calendar })).rows.map(
      (r) => `${r.kind}:${r.label}`
    );
    expect(rows.slice(2)).toEqual([
      'header:Today · Sat, Oct 10',
      'event:Standup',
      'task:Write spec',
      'task:Draft',
      'task:Review draft',
      'header:Tomorrow · Sun, Oct 11',
      'event:Trip',
      'header:Mon, Oct 12',
      'event:Trip',
      'task:Ship',
    ]);
  });

  test('forecast says how to get events when access is missing', () => {
    const rows = buildView(
      ix,
      spec('forecast', { calendar: { access: 'writeOnly', events: [] } })
    ).rows;
    expect(rows.find((r) => r.kind === 'note')?.label).toContain('Allow calendar access');
  });

  test('custom perspectives follow their grouping and sort', () => {
    const snap = fixtureSnapshot();
    const p = snap.perspectives.find((x) => x.id === 'errandsP')!;
    p.rules = [{ actionAvailability: 'remaining' }];
    const out = (layout: typeof p.layout) => {
      p.layout = layout;
      return buildView(buildIndex(snap), spec('errandsP')).rows.map((r) => `${r.kind}:${r.label}`);
    };
    expect(out({ viewMode: 'context', collation: 'none', sort: 'name' }).slice(0, 3)).toEqual([
      'task:Buy milk',
      'task:Call dentist',
      'task:Draft',
    ]);
    expect(out({ viewMode: 'context', collation: 'context', sort: 'none' })).toContain(
      'header:Errands'
    );
    expect(out({ viewMode: 'context', collation: 'due', sort: 'due' }).slice(0, 2)).toEqual([
      'header:Fri, Oct 9',
      'task:Call dentist',
    ]);
    expect(out({ viewMode: 'context', collation: 'flagged', sort: 'none' })[0]).toBe(
      'header:Not Flagged'
    );
    const warnings: string[] = [];
    p.layout = { viewMode: 'context', collation: 'mystery', sort: 'alsoMystery' };
    buildView(buildIndex(snap), spec('errandsP')).warnings.forEach((w) => warnings.push(w));
    expect(warnings).toHaveLength(2);
  });
});

describe('rules', () => {
  const run = (rules: unknown[], aggregation: 'all' | 'any' | 'none' | null = null) => {
    const warnings: string[] = [];
    const names = evaluatePerspective(
      ix,
      { id: 'x', name: 'x', kind: 'custom', rules, aggregation, layout: null, color: null },
      NOW,
      warnings
    ).map((t) => t.id);
    return { names, warnings };
  };

  test('aggregates and nested aggregates', () => {
    expect(run([{ actionHasDueDate: true }, { actionStatus: 'flagged' }], 'any').names).toEqual([
      'call',
      'spec',
      'draft',
      'review',
    ]);
    expect(
      run([{ aggregateType: 'none', aggregateRules: [{ actionAvailability: 'remaining' }] }]).names
    ).toEqual(['sink', 'chore']);
    expect(run([{ disabledRule: { actionAvailability: 'remaining' } }]).names.length).toBe(
      ix.snap.tasks.length
    );
  });

  test('structure rules', () => {
    expect(run([{ actionIsProject: true }]).names).toEqual(['launch', 'home']);
    expect(run([{ actionIsGroup: true }]).names).toEqual(['spec']);
    expect(run([{ actionHasNoProject: true }]).names).toEqual(['call', 'idea']);
    expect(run([{ actionIsInSingleActionsList: true }]).names).toEqual(['milk', 'sink', 'chore']);
    expect(run([{ actionWithinFocus: ['work'] }, { actionIsLeaf: true }]).names).toEqual([
      'draft',
      'review',
      'ship',
    ]);
  });

  test('tags, search, duration, repeat', () => {
    expect(run([{ actionHasTagWithStatus: 'remaining' }]).names).toEqual(['milk', 'sink']);
    expect(run([{ actionIsUntagged: false }]).names).toEqual(['milk', 'sink']);
    expect(run([{ actionMatchingSearch: ['ROCKET'] }]).names).toEqual(['idea']);
    expect(run([{ actionWithinDuration: 30 }]).names).toEqual(['draft']);
    expect(run([{ actionRepeats: true }]).names).toEqual(['ship']);
  });

  test('project status rules', () => {
    expect(run([{ actionHasProjectWithStatus: 'active' }, { actionIsLeaf: true }]).names).toEqual([
      'draft',
      'review',
      'ship',
      'milk',
      'sink',
      'chore',
    ]);
  });

  test('date rules', () => {
    expect(run([{ actionDateField: 'due', actionDateIsToday: true }]).names).toEqual([
      'spec',
      'draft',
      'review',
    ]);
    expect(run([{ actionDateField: 'due', actionDateIsYesterday: true }]).names).toEqual(['call']);
    expect(
      run([
        {
          actionDateField: 'planned',
          actionDateIsInTheNext: { relativeAfterAmount: 3, relativeComponent: 'day' },
        },
      ]).names
    ).toEqual(['ship']);
    expect(
      run([
        {
          actionDateField: 'completed',
          actionDateIsInThePast: { relativeBeforeAmount: 1, relativeComponent: 'week' },
        },
      ]).names
    ).toEqual(['chore']);
    expect(
      run([
        {
          actionDateField: 'defer',
          actionDateIsAfterDateSpec: { dynamic: 'oct 15' },
          actionDateIsBeforeDateSpec: { dynamic: 'oct 25' },
        },
      ]).names
    ).toEqual(['idea']);
  });

  test('unknown rules warn once and match nothing', () => {
    const r = run([{ actionSomethingNew: 1 }]);
    expect(r.names).toEqual([]);
    expect(r.warnings).toHaveLength(1);
  });
});

describe('sidebar', () => {
  test('counts and urgency', () => {
    const byId = Object.fromEntries(sidebarEntries(ix, NOW).map((e) => [e.id, e]));
    expect(byId.inbox.count).toBe(2);
    expect(byId.forecast).toMatchObject({ count: 4, urgency: 'overdue' });
    expect(byId.flagged).toMatchObject({ count: 1, urgency: 'dueSoon' });
    expect(byId.review.count).toBe(1);
  });
});
