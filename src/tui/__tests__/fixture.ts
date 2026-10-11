import type { SnapProject, SnapTask, Snapshot } from '../../lib/snapshot.js';

export const NOW = new Date(2026, 9, 10, 12, 0); // Sat Oct 10 2026, 12:00 local

const iso = (y: number, m: number, d: number, h = 17) => new Date(y, m - 1, d, h, 0).toISOString();

function task(partial: Partial<SnapTask> & Pick<SnapTask, 'id' | 'name'>): SnapTask {
  return {
    note: '',
    parentId: null,
    projectId: null,
    inInbox: false,
    isProjectRoot: false,
    childIds: [],
    status: 'available',
    completed: false,
    completionDate: null,
    dropDate: null,
    flagged: false,
    defer: null,
    due: null,
    planned: null,
    estimatedMinutes: null,
    tagIds: [],
    sequential: false,
    completedByChildren: false,
    repetition: null,
    added: iso(2026, 9, 1),
    modified: iso(2026, 9, 1),
    notifications: [],
    attachments: [],
    linkedFileUrls: [],
    ...partial,
    effectiveDue: partial.effectiveDue ?? partial.due ?? null,
    effectiveDefer: partial.effectiveDefer ?? partial.defer ?? null,
    effectivePlanned: partial.effectivePlanned ?? partial.planned ?? null,
    effectiveFlagged: partial.effectiveFlagged ?? partial.flagged ?? false,
  };
}

function project(p: Partial<SnapProject> & Pick<SnapProject, 'id' | 'name'>): SnapProject {
  return {
    status: 'active',
    type: 'parallel',
    folderId: null,
    reviewInterval: { steps: 1, unit: 'weeks' },
    lastReviewDate: iso(2026, 10, 1),
    nextReviewDate: iso(2026, 10, 8),
    nextTaskId: null,
    ...p,
  };
}

/**
 * Library:
 *   Folder Work
 *     Project Launch (sequential, review due): Write spec (due today, flagged) > Draft, Review draft; Ship (blocked)
 *   Project Home (single actions, review in future): Buy milk (tag Errands), Fix sink (dropped), Old chore (completed)
 * Inbox: Call dentist (due yesterday = overdue), Idea (deferred to the future = blocked)
 * Tags: Errands > Hardware (child), Waiting (on hold)
 */
export function fixtureSnapshot(): Snapshot {
  const tasks: SnapTask[] = [
    task({
      id: 'call',
      name: 'Call dentist',
      inInbox: true,
      due: iso(2026, 10, 9),
      status: 'overdue',
    }),
    task({
      id: 'idea',
      name: 'Idea',
      inInbox: true,
      defer: iso(2026, 10, 20, 0),
      status: 'blocked',
      note: 'about rockets',
      attachments: ['sketch.png', 'notes.pdf'],
    }),
    task({
      id: 'launch',
      name: 'Launch',
      isProjectRoot: true,
      projectId: 'launch',
      childIds: ['spec', 'ship'],
      sequential: true,
    }),
    task({
      id: 'spec',
      name: 'Write spec',
      parentId: 'launch',
      projectId: 'launch',
      childIds: ['draft', 'review'],
      due: iso(2026, 10, 10),
      flagged: true,
      status: 'dueSoon',
    }),
    task({
      id: 'draft',
      name: 'Draft',
      parentId: 'spec',
      projectId: 'launch',
      status: 'next',
      effectiveDue: iso(2026, 10, 10),
      estimatedMinutes: 30,
    }),
    task({
      id: 'review',
      name: 'Review draft',
      parentId: 'spec',
      projectId: 'launch',
      status: 'blocked',
      effectiveDue: iso(2026, 10, 10),
    }),
    task({
      id: 'ship',
      name: 'Ship',
      parentId: 'launch',
      projectId: 'launch',
      status: 'blocked',
      planned: iso(2026, 10, 12, 9),
      repetition: {
        ruleString: 'FREQ=WEEKLY',
        scheduleType: 'regularly',
        anchorDateKey: 'dueDate',
        catchUpAutomatically: false,
      },
    }),
    task({
      id: 'home',
      name: 'Home',
      isProjectRoot: true,
      projectId: 'home',
      childIds: ['milk', 'sink', 'chore'],
    }),
    task({
      id: 'milk',
      name: 'Buy milk',
      parentId: 'home',
      projectId: 'home',
      tagIds: ['errands'],
    }),
    task({
      id: 'sink',
      name: 'Fix sink',
      parentId: 'home',
      projectId: 'home',
      status: 'dropped',
      dropDate: iso(2026, 10, 5),
      tagIds: ['hardware'],
    }),
    task({
      id: 'chore',
      name: 'Old chore',
      parentId: 'home',
      projectId: 'home',
      status: 'completed',
      completed: true,
      completionDate: iso(2026, 10, 9, 10),
    }),
  ];
  return {
    generatedAt: NOW.toISOString(),
    settings: {
      defaultDueTime: '17:00',
      defaultStartTime: '00:00',
      defaultPlannedTime: '09:00',
      dueSoonSeconds: 259200,
      forecastTagId: null,
      forecastIncludesFlagged: true,
      forecastIncludesPlanned: true,
      forecastIncludesDeferred: false,
    },
    tasks,
    projects: [
      project({
        id: 'launch',
        name: 'Launch',
        type: 'sequential',
        folderId: 'work',
        nextTaskId: 'draft',
      }),
      project({
        id: 'home',
        name: 'Home',
        type: 'singleActions',
        nextReviewDate: iso(2026, 10, 30),
      }),
    ],
    folders: [
      {
        id: 'work',
        name: 'Work',
        status: 'active',
        parentId: null,
        children: [{ kind: 'project', id: 'launch' }],
      },
    ],
    tags: [
      {
        id: 'errands',
        name: 'Errands',
        status: 'active',
        parentId: null,
        childIds: ['hardware'],
        allowsNextAction: true,
        childrenAreMutuallyExclusive: false,
        location: null,
      },
      {
        id: 'hardware',
        name: 'Hardware',
        status: 'active',
        parentId: 'errands',
        childIds: [],
        allowsNextAction: true,
        childrenAreMutuallyExclusive: false,
        location: null,
      },
      {
        id: 'waiting',
        name: 'Waiting',
        status: 'on hold',
        parentId: null,
        childIds: [],
        allowsNextAction: false,
        childrenAreMutuallyExclusive: false,
        location: null,
      },
    ],
    perspectives: [
      ...['Inbox', 'Forecast', 'Flagged', 'Projects', 'Tags', 'Nearby', 'Review'].map((name) => ({
        id: name.toLowerCase(),
        name,
        kind: 'builtin' as const,
        rules: null,
        aggregation: null,
        layout: null,
        color: null,
      })),
      {
        id: 'ProcessCompleted',
        name: 'Completed',
        kind: 'custom',
        rules: [{ actionAvailability: 'completed' }],
        aggregation: null,
        layout: { viewMode: 'context', collation: 'completed', sort: 'completed' },
        color: null,
      },
      {
        id: 'errandsP',
        name: 'Errands Now',
        kind: 'custom',
        rules: [{ actionAvailability: 'available' }, { actionHasAnyOfTags: ['errands'] }],
        aggregation: 'all',
        layout: null,
        color: '#34C759',
      },
    ],
    inboxIds: ['call', 'idea'],
    library: [
      { kind: 'folder', id: 'work' },
      { kind: 'project', id: 'home' },
    ],
    topTagIds: ['errands', 'waiting'],
    canUndo: false,
    canRedo: false,
  };
}
