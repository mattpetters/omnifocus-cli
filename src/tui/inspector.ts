import type { SnapTask } from '../lib/snapshot.js';
import type { Controller } from './controller.js';
import { formatLongDate, formatMinutes } from './dates.js';
import { contextOf, isRemaining, type Row } from './model.js';
import { describeRepeat } from './repeat.js';

export type Tone = 'overdue' | 'dueSoon' | 'dim' | 'flag' | 'ok' | 'heading';

export interface Field {
  label: string;
  value: string;
  tone?: Tone;
  /** Command ID that Enter runs on this field. */
  command?: string;
}

const STATUS_LABEL: Record<string, string> = {
  available: 'Available',
  next: 'Next action',
  blocked: 'Blocked',
  dueSoon: 'Due soon',
  overdue: 'Overdue',
  completed: 'Completed',
  dropped: 'Dropped',
};

const TYPE_LABEL = {
  parallel: 'Parallel',
  sequential: 'Sequential',
  singleActions: 'Single actions',
};

function tagNames(c: Controller, t: SnapTask): string {
  return t.tagIds.map((id) => c.index!.tag.get(id)?.name ?? id).join(', ');
}

function dateTone(c: Controller, t: SnapTask, field: 'due' | 'other'): Tone | undefined {
  if (field !== 'due' || !isRemaining(t)) return undefined;
  if (t.status === 'overdue') return 'overdue';
  if (t.status === 'dueSoon') return 'dueSoon';
  return undefined;
}

function taskCommon(c: Controller, t: SnapTask): Field[] {
  const inherited = (own: string | null, eff: string | null) =>
    own ? formatLongDate(own) : eff ? `${formatLongDate(eff)} (inherited)` : '';
  return [
    { label: 'Tags', value: tagNames(c, t), command: 'tags' },
    {
      label: 'Flagged',
      value: t.flagged ? 'Yes' : t.effectiveFlagged ? 'Inherited' : 'No',
      tone: t.effectiveFlagged ? 'flag' : undefined,
      command: 'flag',
    },
    { label: 'Defer', value: inherited(t.defer, t.effectiveDefer), command: 'defer' },
    {
      label: 'Due',
      value: inherited(t.due, t.effectiveDue),
      tone: dateTone(c, t, 'due'),
      command: 'due',
    },
    { label: 'Planned', value: inherited(t.planned, t.effectivePlanned), command: 'planned' },
    { label: 'Estimate', value: formatMinutes(t.estimatedMinutes), command: 'estimate' },
    { label: 'Repeat', value: describeRepeat(t.repetition), command: 'repeat' },
    {
      label: 'Notify',
      value: t.notifications
        .map((n) => (n.fireDate ? formatLongDate(n.fireDate) : n.kind))
        .join('; '),
      command: 'notify',
    },
  ];
}

function taskTail(t: SnapTask): Field[] {
  const out: Field[] = [];
  if (t.completionDate)
    out.push({ label: 'Completed', value: formatLongDate(t.completionDate), tone: 'ok' });
  if (t.dropDate) out.push({ label: 'Dropped', value: formatLongDate(t.dropDate), tone: 'dim' });
  for (const name of t.attachments)
    out.push({ label: 'Attached', value: name, command: 'openAttachment' });
  for (const url of t.linkedFileUrls) out.push({ label: 'Linked', value: url, tone: 'dim' });
  out.push(
    { label: 'Added', value: formatLongDate(t.added), tone: 'dim' },
    { label: 'Changed', value: formatLongDate(t.modified), tone: 'dim' },
    { label: 'ID', value: t.id, tone: 'dim', command: 'copyLink' },
    { label: 'Note', value: t.note, command: 'note' }
  );
  return out;
}

export function inspectorFields(c: Controller, row: Row | undefined): Field[] {
  const ix = c.index;
  if (!ix || !row) return [];

  if (row.kind === 'task') {
    const t = ix.task.get(row.id);
    if (!t) return [];
    if (t.isProjectRoot) return projectFields(c, row.id);
    const fields: Field[] = [
      { label: 'Action', value: t.name, tone: 'heading', command: 'rename' },
      {
        label: 'Status',
        value: STATUS_LABEL[t.status] ?? t.status,
        tone: t.status === 'overdue' ? 'overdue' : undefined,
        command: 'complete',
      },
      {
        label: 'Location',
        value:
          t.parentId && !ix.task.get(t.parentId)?.isProjectRoot
            ? `${contextOf(ix, t)} › ${ix.task.get(t.parentId)?.name}`
            : contextOf(ix, t),
        command: 'move',
      },
      ...taskCommon(c, t),
    ];
    if (t.childIds.length > 0) {
      fields.push(
        { label: 'Children', value: t.sequential ? 'Sequential' : 'Parallel', command: 'type' },
        {
          label: 'Auto-done',
          value: t.completedByChildren ? 'Completes with last action' : 'No',
          command: 'completedByChildren',
        }
      );
    }
    return [...fields, ...taskTail(t)];
  }

  if (row.kind === 'project') return projectFields(c, row.id);

  if (row.kind === 'folder') {
    const f = ix.folder.get(row.id);
    if (!f) return [];
    const projects = f.children.filter((ch) => ch.kind === 'project').length;
    return [
      { label: 'Folder', value: f.name, tone: 'heading', command: 'rename' },
      { label: 'Status', value: f.status === 'active' ? 'Active' : 'Dropped', command: 'drop' },
      {
        label: 'Parent',
        value: f.parentId ? (ix.folder.get(f.parentId)?.name ?? '') : 'Library',
        command: 'move',
      },
      {
        label: 'Contains',
        value: `${projects} project(s), ${f.children.length - projects} folder(s)`,
        tone: 'dim',
      },
      { label: 'ID', value: f.id, tone: 'dim', command: 'copyLink' },
    ];
  }

  if (row.kind === 'tag') {
    const g = ix.tag.get(row.id);
    if (!g) return [];
    const tasks = (ix.tagTasks.get(g.id) ?? []).map((id) => ix.task.get(id)!);
    const remaining = tasks.filter(isRemaining).length;
    return [
      { label: 'Tag', value: g.name, tone: 'heading', command: 'rename' },
      {
        label: 'Status',
        value: g.status === 'active' ? 'Active' : g.status === 'on hold' ? 'On hold' : 'Dropped',
        command: 'hold',
      },
      {
        label: 'Parent',
        value: g.parentId ? (ix.tag.get(g.parentId)?.name ?? '') : 'Top level',
        command: 'move',
      },
      {
        label: 'Next action',
        value: g.allowsNextAction ? 'Allowed' : 'Not allowed (waiting)',
        command: 'allowsNextAction',
      },
      {
        label: 'Exclusive',
        value: g.childrenAreMutuallyExclusive ? 'Children are mutually exclusive' : 'No',
        command: 'mutuallyExclusive',
      },
      {
        label: 'Location',
        value: g.location
          ? `${g.location.name.split('\n')[0]} (${g.location.latitude.toFixed(4)}, ${g.location.longitude.toFixed(4)})`
          : '',
        command: 'tagLocation',
      },
      ...(g.location
        ? [
            {
              label: 'Alert',
              value: g.location.trigger === 'leaving' ? 'When leaving' : 'When arriving',
              command: 'tagAlert',
            },
          ]
        : []),
      { label: 'Tasks', value: `${remaining} remaining of ${tasks.length}`, tone: 'dim' },
      { label: 'ID', value: g.id, tone: 'dim', command: 'copyLink' },
    ];
  }

  if (row.kind === 'event') {
    const e = c.state.calendar?.events.find((x) => x.id === row.id);
    if (!e) return [];
    const fmt = (iso: string) => (e.allDay ? new Date(iso).toDateString() : formatLongDate(iso));
    return [
      { label: 'Event', value: e.title, tone: 'heading' },
      { label: 'Calendar', value: e.calendar },
      { label: 'Starts', value: e.allDay ? `${fmt(e.start)} (all day)` : fmt(e.start) },
      { label: 'Ends', value: fmt(e.end) },
      { label: 'Where', value: e.location ?? '' },
    ];
  }
  if (row.kind === 'header')
    return [
      {
        label: row.label,
        value: row.count !== undefined ? `${row.count} item(s)` : '',
        tone: 'heading',
      },
    ];
  return [];
}

function projectFields(c: Controller, id: string): Field[] {
  const ix = c.index!;
  const p = ix.project.get(id);
  const t = ix.task.get(id);
  if (!p || !t) return [];
  const next = p.nextTaskId && p.nextTaskId !== p.id ? ix.task.get(p.nextTaskId)?.name : undefined;
  const reviewDue = p.nextReviewDate && new Date(p.nextReviewDate) <= c.now();
  return [
    { label: 'Project', value: t.name, tone: 'heading', command: 'rename' },
    {
      label: 'Status',
      value: { active: 'Active', 'on hold': 'On hold', dropped: 'Dropped', done: 'Completed' }[
        p.status
      ],
      command: 'projectStatus',
    },
    {
      label: 'Folder',
      value: p.folderId ? (ix.folder.get(p.folderId)?.name ?? '') : 'Library',
      command: 'move',
    },
    { label: 'Type', value: TYPE_LABEL[p.type], command: 'type' },
    { label: 'Next', value: next ?? '', tone: 'dim' },
    ...taskCommon(c, t),
    {
      label: 'Auto-done',
      value: t.completedByChildren ? 'Completes with last action' : 'No',
      command: 'completedByChildren',
    },
    {
      label: 'Review',
      value:
        p.reviewInterval.steps === 1
          ? `Every ${p.reviewInterval.unit.replace(/s$/, '')}`
          : `Every ${p.reviewInterval.steps} ${p.reviewInterval.unit}`,
      command: 'reviewInterval',
    },
    {
      label: 'Last rev.',
      value: formatLongDate(p.lastReviewDate),
      tone: 'dim',
      command: 'markReviewed',
    },
    {
      label: 'Next rev.',
      value: formatLongDate(p.nextReviewDate),
      tone: reviewDue ? 'dueSoon' : undefined,
      command: 'nextReview',
    },
    { label: 'Actions', value: `${t.childIds.length} top-level`, tone: 'dim' },
    ...taskTail(t),
  ];
}
