import type { SnapFolder, SnapProject, SnapTag, SnapTask, Snapshot } from '../lib/snapshot.js';
import { distanceKm, type CalendarResult, type GeoPoint } from '../lib/system.js';
import { addDays, isSameDay, startOfDay } from './dates.js';
import { evaluatePerspective } from './rules.js';

export type Availability =
  | 'remaining'
  | 'available'
  | 'firstAvailable'
  | 'completed'
  | 'dropped'
  | 'all';

export const AVAILABILITIES: Availability[] = [
  'remaining',
  'available',
  'firstAvailable',
  'completed',
  'dropped',
  'all',
];

export const AVAILABILITY_LABEL: Record<Availability, string> = {
  remaining: 'Remaining',
  available: 'Available',
  firstAvailable: 'First Available',
  completed: 'Completed',
  dropped: 'Dropped',
  all: 'All',
};

const AVAILABLE_STATUSES = new Set(['available', 'next', 'dueSoon', 'overdue']);

/** Done, including through a completed parent or project, which OmniFocus reports in taskStatus but not in `completed`. */
export const isCompleted = (t: SnapTask): boolean => t.completed || t.status === 'completed';
export const isRemaining = (t: SnapTask): boolean => !isCompleted(t) && t.status !== 'dropped';

export interface Index {
  snap: Snapshot;
  task: Map<string, SnapTask>;
  project: Map<string, SnapProject>;
  folder: Map<string, SnapFolder>;
  tag: Map<string, SnapTag>;
  /** Tag ID to IDs of tasks carrying it, in outline order. */
  tagTasks: Map<string, string[]>;
  firstAvailable: Set<string>;
}

export function buildIndex(snap: Snapshot): Index {
  const task = new Map(snap.tasks.map((t) => [t.id, t]));
  const project = new Map(snap.projects.map((p) => [p.id, p]));
  const tagTasks = new Map<string, string[]>();
  for (const t of snap.tasks) {
    for (const g of t.tagIds) {
      const list = tagTasks.get(g);
      if (list) list.push(t.id);
      else tagTasks.set(g, [t.id]);
    }
  }
  const ix: Index = {
    snap,
    task,
    project,
    folder: new Map(snap.folders.map((f) => [f.id, f])),
    tag: new Map(snap.tags.map((g) => [g.id, g])),
    tagTasks,
    firstAvailable: new Set(),
  };
  computeFirstAvailable(ix);
  return ix;
}

/** The first available action of each sequential-or-parallel project; every available item in inbox and single-action lists. */
function computeFirstAvailable(ix: Index): void {
  const available = (t: SnapTask) => AVAILABLE_STATUSES.has(t.status);
  for (const id of ix.snap.inboxIds) {
    const t = ix.task.get(id);
    if (t && available(t)) ix.firstAvailable.add(id);
  }
  for (const p of ix.snap.projects) {
    const root = ix.task.get(p.id);
    if (!root) continue;
    if (p.type === 'singleActions') {
      for (const id of root.childIds) {
        const t = ix.task.get(id);
        if (t && available(t)) ix.firstAvailable.add(id);
      }
      continue;
    }
    const first = findFirstAvailableLeaf(ix, root.childIds);
    if (first) ix.firstAvailable.add(first);
  }
}

function findFirstAvailableLeaf(ix: Index, ids: string[]): string | null {
  for (const id of ids) {
    const t = ix.task.get(id);
    if (!t || !AVAILABLE_STATUSES.has(t.status)) continue;
    if (t.childIds.length === 0) return id;
    const inner = findFirstAvailableLeaf(ix, t.childIds);
    if (inner) return inner;
  }
  return null;
}

export function taskMatches(t: SnapTask, a: Availability, ix: Index): boolean {
  switch (a) {
    case 'remaining':
      return isRemaining(t);
    case 'available':
      return AVAILABLE_STATUSES.has(t.status);
    case 'firstAvailable':
      return ix.firstAvailable.has(t.id);
    case 'completed':
      return isCompleted(t);
    case 'dropped':
      return t.status === 'dropped';
    case 'all':
      return true;
  }
}

function projectMatches(p: SnapProject, a: Availability): boolean {
  switch (a) {
    case 'remaining':
      return p.status === 'active' || p.status === 'on hold';
    case 'available':
    case 'firstAvailable':
      return p.status === 'active';
    case 'completed':
      return p.status === 'done';
    case 'dropped':
      return p.status === 'dropped';
    case 'all':
      return true;
  }
}

/** Projects inside the focused projects and folders, or null when nothing is focused. */
export function focusedProjectIds(ix: Index, focus: string[]): Set<string> | null {
  if (focus.length === 0) return null;
  const out = new Set<string>();
  const addFolder = (f: SnapFolder) => {
    for (const c of f.children) {
      if (c.kind === 'project') out.add(c.id);
      else {
        const sub = ix.folder.get(c.id);
        if (sub) addFolder(sub);
      }
    }
  };
  for (const id of focus) {
    if (ix.project.has(id)) out.add(id);
    const f = ix.folder.get(id);
    if (f) addFolder(f);
  }
  return out;
}

export type RowKind = 'task' | 'project' | 'folder' | 'tag' | 'event' | 'header' | 'note' | 'empty';

export interface Row {
  /** Unique within a view; a task listed under two tags gets two keys. */
  key: string;
  kind: RowKind;
  id: string;
  depth: number;
  label: string;
  foldable: boolean;
  folded: boolean;
  /** Where the item lives, for flat lists: the project name, or Inbox. */
  context?: string;
  count?: number;
}

export interface ViewSpec {
  perspective: string;
  availability: Availability;
  /** Narrows the rows of the view, keeping the ancestors of what matches. */
  filter: string;
  /** Text for the search view. */
  search: string;
  focus: string[];
  /** Row keys whose fold state differs from the default (expanded). */
  folded: Set<string>;
  now: Date;
  /** Calendar events for Forecast; null until read. */
  calendar?: CalendarResult | null;
  /** Where Nearby measures from; null when unknown. */
  location?: GeoPoint | null;
}

export interface View {
  title: string;
  rows: Row[];
  warnings: string[];
}

/** Availability each built-in starts with, as in OmniFocus's View options. */
export function defaultAvailability(perspective: string): Availability {
  if (perspective === 'completed' || perspective === 'ProcessCompleted') return 'completed';
  if (perspective === 'ProcessRecentChanges') return 'all';
  return 'remaining';
}

export function contextOf(ix: Index, t: SnapTask): string {
  if (t.isProjectRoot) {
    const p = ix.project.get(t.id);
    const folder = p?.folderId ? ix.folder.get(p.folderId) : undefined;
    return folder ? folder.name : 'Library';
  }
  if (t.inInbox || !t.projectId) return 'Inbox';
  return ix.task.get(t.projectId)?.name ?? '';
}

export function matchesText(t: { name: string; note?: string }, query: string): boolean {
  const q = query.toLowerCase();
  return t.name.toLowerCase().includes(q) || (t.note ?? '').toLowerCase().includes(q);
}

class Builder {
  rows: Row[] = [];
  private visCache = new Map<string, boolean>();

  constructor(
    readonly ix: Index,
    readonly spec: ViewSpec,
    readonly focusProjects: Set<string> | null
  ) {}

  inFocus(t: SnapTask): boolean {
    if (!this.focusProjects) return true;
    return !!t.projectId && this.focusProjects.has(t.projectId);
  }

  /** A task shows when it matches the availability filter or any descendant does. */
  visible = (id: string): boolean => {
    const cached = this.visCache.get(id);
    if (cached !== undefined) return cached;
    const t = this.ix.task.get(id);
    let v = false;
    if (t && this.inFocus(t)) {
      v = taskMatches(t, this.spec.availability, this.ix) || t.childIds.some(this.visible);
    }
    this.visCache.set(id, v);
    return v;
  };

  isFolded(key: string): boolean {
    return this.spec.folded.has(key);
  }

  push(row: Omit<Row, 'folded'>): boolean {
    const folded = row.foldable && this.isFolded(row.key);
    this.rows.push({ ...row, folded });
    return folded;
  }

  taskTree(ids: string[], depth: number, prefix: string): void {
    for (const id of ids) {
      if (!this.visible(id)) continue;
      const t = this.ix.task.get(id)!;
      const kids = t.childIds.filter(this.visible);
      const folded = this.push({
        key: `${prefix}t:${id}`,
        kind: 'task',
        id,
        depth,
        label: t.name,
        foldable: kids.length > 0,
      });
      if (!folded) this.taskTree(kids, depth + 1, prefix);
    }
  }

  flatTask(t: SnapTask, depth: number, prefix: string): void {
    this.push({
      key: `${prefix}t:${t.id}`,
      kind: 'task',
      id: t.id,
      depth,
      label: t.name,
      foldable: false,
      context: contextOf(this.ix, t),
    });
  }

  header(id: string, label: string, count?: number): boolean {
    return this.push({
      key: `h:${id}`,
      kind: 'header',
      id,
      depth: 0,
      label,
      foldable: true,
      count,
    });
  }

  /** An explanatory line that the cursor skips. */
  note(label: string): void {
    this.rows.push({
      key: `note:${this.rows.length}`,
      kind: 'note',
      id: 'note',
      depth: 0,
      label,
      foldable: false,
      folded: false,
    });
  }

  empty(label: string): void {
    this.rows.push({
      key: 'empty',
      kind: 'empty',
      id: 'empty',
      depth: 0,
      label,
      foldable: false,
      folded: false,
    });
  }
}

export function buildView(ix: Index, spec: ViewSpec): View {
  const b = new Builder(ix, spec, focusedProjectIds(ix, spec.focus));
  const warnings: string[] = [];
  const perspective = ix.snap.perspectives.find((p) => p.id === spec.perspective);
  let title = perspective?.name ?? spec.perspective;

  switch (spec.perspective) {
    case 'inbox':
      if (!b.focusProjects) b.taskTree(ix.snap.inboxIds, 0, '');
      break;
    case 'projects':
      libraryTree(b, ix.snap.library, 0);
      break;
    case 'tags':
      tagsView(b);
      break;
    case 'flagged':
      for (const t of ix.snap.tasks) {
        if (t.flagged && b.inFocus(t) && taskMatches(t, spec.availability, ix))
          b.flatTask(t, 0, '');
      }
      break;
    case 'forecast':
      forecastView(b);
      break;
    case 'review':
      reviewView(b);
      break;
    case 'nearby':
      nearbyView(b);
      break;
    case 'search':
      title = spec.search ? `Search: ${spec.search}` : 'Search';
      searchView(b);
      break;
    default:
      if (perspective?.kind === 'custom') customView(b, perspective.id, warnings);
      else b.empty(`Unknown perspective: ${spec.perspective}`);
  }

  let rows = b.rows;
  if (spec.filter) rows = filterRows(rows, spec.filter, ix);
  if (rows.length === 0) {
    rows = [
      {
        key: 'empty',
        kind: 'empty',
        id: 'empty',
        depth: 0,
        label: emptyLabel(spec),
        foldable: false,
        folded: false,
      },
    ];
  }
  return { title, rows, warnings };
}

function emptyLabel(spec: ViewSpec): string {
  if (spec.filter) return `Nothing matches "${spec.filter}"`;
  if (spec.perspective === 'search' && !spec.search)
    return 'Type to search tasks, projects, folders, and tags';
  return `No ${AVAILABILITY_LABEL[spec.availability].toLowerCase()} items`;
}

function libraryTree(b: Builder, refs: Snapshot['library'], depth: number): void {
  const { ix, spec } = b;
  const showDropped = spec.availability === 'all' || spec.availability === 'dropped';
  const focus = b.focusProjects;
  for (const ref of refs) {
    if (ref.kind === 'folder') {
      const f = ix.folder.get(ref.id);
      if (!f || (f.status === 'dropped' && !showDropped)) continue;
      if (focus && !folderTouchesFocus(ix, f, focus)) continue;
      const folded = b.push({
        key: `f:${f.id}`,
        kind: 'folder',
        id: f.id,
        depth,
        label: f.name,
        foldable: f.children.length > 0,
      });
      if (!folded) libraryTree(b, f.children, depth + 1);
    } else {
      const p = ix.project.get(ref.id);
      const root = ix.task.get(ref.id);
      if (!p || !root) continue;
      if (focus && !focus.has(p.id)) continue;
      const kids = root.childIds.filter(b.visible);
      if (!projectMatches(p, spec.availability) && kids.length === 0) continue;
      const folded = b.push({
        key: `p:${p.id}`,
        kind: 'project',
        id: p.id,
        depth,
        label: root.name,
        foldable: kids.length > 0,
        count: kids.length,
      });
      if (!folded) b.taskTree(kids, depth + 1, '');
    }
  }
}

function folderTouchesFocus(ix: Index, f: SnapFolder, focus: Set<string>): boolean {
  return f.children.some((c) => {
    if (c.kind === 'project') return focus.has(c.id);
    const sub = ix.folder.get(c.id);
    return !!sub && folderTouchesFocus(ix, sub, focus);
  });
}

function tagsView(b: Builder): void {
  const { ix, spec } = b;
  const showDropped = spec.availability === 'all' || spec.availability === 'dropped';
  const walk = (ids: string[], depth: number) => {
    for (const id of ids) {
      const g = ix.tag.get(id);
      if (!g || (g.status === 'dropped' && !showDropped)) continue;
      const tasks = (ix.tagTasks.get(id) ?? [])
        .map((tid) => ix.task.get(tid)!)
        .filter((t) => b.inFocus(t) && taskMatches(t, spec.availability, ix));
      const folded = b.push({
        key: `g:${id}`,
        kind: 'tag',
        id,
        depth,
        label: g.name,
        foldable: tasks.length > 0 || g.childIds.length > 0,
        count: tasks.length,
      });
      if (folded) continue;
      for (const t of tasks) b.flatTask(t, depth + 1, `g:${id}/`);
      walk(g.childIds, depth + 1);
    }
  };
  walk(ix.snap.topTagIds, 0);

  const untagged = ix.snap.tasks.filter(
    (t) =>
      t.tagIds.length === 0 &&
      !t.isProjectRoot &&
      b.inFocus(t) &&
      taskMatches(t, spec.availability, ix)
  );
  if (untagged.length > 0 && !b.header('untagged', 'No Tag', untagged.length)) {
    for (const t of untagged) b.flatTask(t, 1, 'untagged/');
  }
}

function forecastView(b: Builder): void {
  const { ix, spec } = b;
  const settings = ix.snap.settings;
  const today = startOfDay(spec.now);
  const days = Array.from({ length: 7 }, (_, i) => addDays(today, i));
  type Section = { id: string; label: string; tasks: SnapTask[]; events: CalendarResult['events'] };
  const sections: Section[] = [
    { id: 'past', label: 'Past', tasks: [], events: [] },
    ...days.map((d, i) => ({
      id: `day${i}`,
      label: i === 0 ? `Today · ${fmtDay(d)}` : i === 1 ? `Tomorrow · ${fmtDay(d)}` : fmtDay(d),
      tasks: [] as SnapTask[],
      events: [] as CalendarResult['events'],
    })),
    { id: 'future', label: 'Future', tasks: [], events: [] },
  ];
  const sectionFor = (iso: string): number => {
    const d = new Date(iso);
    if (d < today) return 0;
    const i = days.findIndex((day) => isSameDay(day, d));
    return i >= 0 ? i + 1 : sections.length - 1;
  };

  for (const t of ix.snap.tasks) {
    if (!b.inFocus(t) || !taskMatches(t, spec.availability, ix)) continue;
    const hit = new Set<number>();
    if (t.effectiveDue) hit.add(sectionFor(t.effectiveDue));
    if (settings.forecastIncludesPlanned && t.effectivePlanned)
      hit.add(sectionFor(t.effectivePlanned));
    if (settings.forecastIncludesDeferred && t.effectiveDefer) {
      const s = sectionFor(t.effectiveDefer);
      if (s > 0) hit.add(s);
    }
    const inToday =
      (settings.forecastIncludesFlagged && t.flagged) ||
      (!!settings.forecastTagId && t.tagIds.includes(settings.forecastTagId));
    if (inToday) hit.add(1);
    // Planned and deferred dates in the past are not overdue; only due dates fill Past.
    if (hit.has(0) && !(t.effectiveDue && new Date(t.effectiveDue) < today)) hit.delete(0);
    for (const s of hit) sections[s].tasks.push(t);
  }

  // Calendar events sit at the top of each day, as in OmniFocus.
  const calendar = spec.calendar;
  for (const e of calendar?.events ?? []) {
    const start = new Date(e.start);
    const end = new Date(e.end);
    days.forEach((day, i) => {
      const next = addDays(day, 1);
      if (start < next && end > day) sections[i + 1].events.push(e);
    });
  }

  for (const s of sections) {
    const count = s.tasks.length + s.events.length;
    if (count === 0 && s.id !== 'day0') continue;
    if (b.header(s.id, s.label, count)) continue;
    if (s.id === 'day0' && calendar && calendar.access !== 'full') {
      b.note('Events hidden · Ctrl+K › Allow calendar access');
    }
    for (const e of s.events.sort((a, c) =>
      a.allDay === c.allDay ? (a.start < c.start ? -1 : 1) : a.allDay ? -1 : 1
    )) {
      b.rows.push({
        key: `${s.id}/e:${e.id}`,
        kind: 'event',
        id: e.id,
        depth: 1,
        label: e.title,
        foldable: false,
        folded: false,
        context: e.calendar,
      });
    }
    for (const t of s.tasks) b.flatTask(t, 1, `${s.id}/`);
  }
}

function nearbyView(b: Builder): void {
  const { ix, spec } = b;
  const here = spec.location ?? null;
  const placed = ix.snap.tags
    .filter((g) => g.location && g.status !== 'dropped')
    .map((g) => ({ g, km: here ? distanceKm(here, g.location!) : null }))
    .sort((a, c) => (a.km ?? 0) - (c.km ?? 0) || a.g.name.localeCompare(c.g.name));
  b.note(
    here
      ? `From ${here.label} · Ctrl+K › Set my location`
      : 'No location · Ctrl+K › Set my location'
  );
  if (placed.length === 0) {
    b.note('No tags have places · Ctrl+K › Set tag location');
    return;
  }
  for (const { g, km } of placed) {
    const tasks = (ix.tagTasks.get(g.id) ?? [])
      .map((id) => ix.task.get(id)!)
      .filter((t) => b.inFocus(t) && taskMatches(t, spec.availability, ix));
    const folded = b.push({
      key: `n:${g.id}`,
      kind: 'tag',
      id: g.id,
      depth: 0,
      label: g.name,
      foldable: tasks.length > 0,
      count: tasks.length,
      context: km === null ? g.location!.name.split('\n')[0] : formatKm(km),
    });
    if (!folded) for (const t of tasks) b.flatTask(t, 1, `n:${g.id}/`);
  }
}

export function formatKm(km: number): string {
  return km < 1
    ? `${Math.round(km * 1000)} m`
    : km < 10
      ? `${km.toFixed(1)} km`
      : `${Math.round(km)} km`;
}

function fmtDay(d: Date): string {
  return d.toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' });
}

function reviewView(b: Builder): void {
  const { ix, spec } = b;
  const endOfToday = addDays(startOfDay(spec.now), 1);
  const focus = b.focusProjects;
  const candidates = ix.snap.projects
    .filter((p) => (p.status === 'active' || p.status === 'on hold') && p.nextReviewDate)
    .filter((p) => !focus || focus.has(p.id))
    .sort((a, c) => (a.nextReviewDate! < c.nextReviewDate! ? -1 : 1));
  const due = candidates.filter((p) => new Date(p.nextReviewDate!) < endOfToday);
  const groups: [string, string, SnapProject[]][] =
    spec.availability === 'all'
      ? [
          ['due', 'Due for review', due],
          ['upcoming', 'Upcoming', candidates.filter((p) => !due.includes(p))],
        ]
      : [['due', 'Due for review', due]];
  for (const [id, label, projects] of groups) {
    if (projects.length === 0) continue;
    if (b.header(id, label, projects.length)) continue;
    for (const p of projects) {
      const root = ix.task.get(p.id);
      if (!root) continue;
      const kids = root.childIds.filter(b.visible);
      const key = `${id}/p:${p.id}`;
      // Projects start folded here: a review reads the list of projects first.
      const folded = kids.length > 0 && !b.spec.folded.has(key);
      b.rows.push({
        key,
        kind: 'project',
        id: p.id,
        depth: 1,
        label: root.name,
        foldable: kids.length > 0,
        folded,
        context: p.folderId ? ix.folder.get(p.folderId)?.name : undefined,
        count: kids.length,
      });
      if (!folded) b.taskTree(kids, 2, `${id}/`);
    }
  }
}

function customView(b: Builder, id: string, warnings: string[]): void {
  const { ix, spec } = b;
  const perspective = ix.snap.perspectives.find((p) => p.id === id)!;
  const matched = evaluatePerspective(ix, perspective, spec.now, warnings).filter((t) =>
    b.inFocus(t)
  );

  const layout = perspective.layout;
  const sorted = sortTasks(matched, layout?.sort ?? null, warnings);
  const collation = layout?.collation ?? (layout?.viewMode === 'context' ? 'none' : 'project');
  const groupOf = grouping(ix, collation, warnings);
  if (!groupOf) {
    for (const t of sorted) b.flatTask(t, 0, '');
    return;
  }
  const groups = new Map<string, SnapTask[]>();
  for (const t of sorted) {
    const key = groupOf(t);
    const list = groups.get(key);
    if (list) list.push(t);
    else groups.set(key, [t]);
  }
  for (const [name, tasks] of groups) {
    if (b.header(name, name, tasks.length)) continue;
    for (const t of tasks) b.flatTask(t, 1, `${name}/`);
  }
}

const DATE_FIELD: Record<string, keyof SnapTask> = {
  due: 'effectiveDue',
  defer: 'effectiveDefer',
  start: 'effectiveDefer',
  planned: 'effectivePlanned',
  completed: 'completionDate',
  modified: 'modified',
  changed: 'modified',
  added: 'added',
};
/** Fields whose newest items come first, as OmniFocus sorts them. */
const NEWEST_FIRST = new Set(['completed', 'modified', 'changed', 'added']);

/** OmniFocus's perspective sort keys, read from the perspective's settings; unknown keys keep outline order. */
function sortTasks(tasks: SnapTask[], sort: string | null, warnings: string[]): SnapTask[] {
  if (!sort || sort === 'none' || sort === 'manual') return tasks;
  const field = DATE_FIELD[sort];
  if (field) {
    const dir = NEWEST_FIRST.has(sort) ? -1 : 1;
    return [...tasks].sort((a, c) => {
      const x = a[field] as string | null;
      const y = c[field] as string | null;
      if (x === y) return 0;
      if (!x) return 1;
      if (!y) return -1;
      return x < y ? -dir : dir;
    });
  }
  if (sort === 'name') return [...tasks].sort((a, c) => a.name.localeCompare(c.name));
  if (sort === 'flagged')
    return [...tasks].sort((a, c) => Number(c.effectiveFlagged) - Number(a.effectiveFlagged));
  if (sort === 'duration' || sort === 'estimate') {
    return [...tasks].sort(
      (a, c) => (a.estimatedMinutes ?? Infinity) - (c.estimatedMinutes ?? Infinity)
    );
  }
  warnings.push(
    `This perspective sorts by "${sort}", which the TUI does not know; showing outline order`
  );
  return tasks;
}

/** The group a task falls in under a perspective's grouping; null for an ungrouped list. */
function grouping(
  ix: Index,
  collation: string,
  warnings: string[]
): ((t: SnapTask) => string) | null {
  if (collation === 'none' || collation === 'ungrouped') return null;
  if (collation === 'project' || collation === 'folder') {
    return (t) => (t.isProjectRoot ? 'Projects' : contextOf(ix, t));
  }
  if (collation === 'context' || collation === 'tag') {
    return (t) => (t.tagIds.length ? (ix.tag.get(t.tagIds[0])?.name ?? 'No Tag') : 'No Tag');
  }
  if (collation === 'flagged') return (t) => (t.effectiveFlagged ? 'Flagged' : 'Not Flagged');
  const field = DATE_FIELD[collation];
  if (field) {
    const none = `No ${collation === 'modified' ? 'change' : collation} date`;
    return (t) => {
      const v = t[field] as string | null;
      return v ? fmtDay(new Date(v)) : none;
    };
  }
  warnings.push(
    `This perspective groups by "${collation}", which the TUI does not know; grouping by project`
  );
  return (t) => (t.isProjectRoot ? 'Projects' : contextOf(ix, t));
}

function searchView(b: Builder): void {
  const { ix, spec } = b;
  const q = spec.search.trim();
  if (!q) return;
  const projects = ix.snap.projects.filter((p) => matchesText(ix.task.get(p.id)!, q));
  if (projects.length && !b.header('projects', 'Projects', projects.length)) {
    for (const p of projects) {
      b.push({
        key: `s/p:${p.id}`,
        kind: 'project',
        id: p.id,
        depth: 1,
        label: ix.task.get(p.id)!.name,
        foldable: false,
        context: p.status,
      });
    }
  }
  const folders = ix.snap.folders.filter((f) => matchesText(f, q));
  if (folders.length && !b.header('folders', 'Folders', folders.length)) {
    for (const f of folders)
      b.push({
        key: `s/f:${f.id}`,
        kind: 'folder',
        id: f.id,
        depth: 1,
        label: f.name,
        foldable: false,
      });
  }
  const tags = ix.snap.tags.filter((g) => matchesText(g, q));
  if (tags.length && !b.header('tags', 'Tags', tags.length)) {
    for (const g of tags)
      b.push({
        key: `s/g:${g.id}`,
        kind: 'tag',
        id: g.id,
        depth: 1,
        label: g.name,
        foldable: false,
      });
  }
  const tasks = ix.snap.tasks.filter(
    (t) =>
      !t.isProjectRoot && b.inFocus(t) && taskMatches(t, spec.availability, ix) && matchesText(t, q)
  );
  if (tasks.length && !b.header('tasks', 'Tasks', tasks.length)) {
    for (const t of tasks) b.flatTask(t, 1, 's/');
  }
}

/** Keeps rows whose label (or task note) matches, plus the ancestors and group headers above them. */
export function filterRows(rows: Row[], query: string, ix: Index): Row[] {
  const keep = rows.map(() => false);
  const q = query.toLowerCase();
  for (let i = 0; i < rows.length; i++) {
    const r = rows[i];
    if (r.kind === 'header' || r.kind === 'empty') continue;
    const note = r.kind === 'task' ? (ix.task.get(r.id)?.note ?? '') : '';
    if (!r.label.toLowerCase().includes(q) && !note.toLowerCase().includes(q)) continue;
    keep[i] = true;
    let depth = r.depth;
    for (let j = i - 1; j >= 0 && depth > 0; j--) {
      if (rows[j].depth < depth) {
        keep[j] = true;
        depth = rows[j].depth;
      }
    }
  }
  return rows.filter((_, i) => keep[i]);
}

export interface SidebarEntry {
  id: string;
  name: string;
  count: number | null;
  /** Colours the count: overdue red, due soon orange. */
  urgency: 'overdue' | 'dueSoon' | null;
}

export function sidebarEntries(ix: Index, now: Date): SidebarEntry[] {
  const remaining = isRemaining;
  const today = startOfDay(now);
  const endOfToday = addDays(today, 1);
  const overdue = ix.snap.tasks.filter((t) => remaining(t) && t.status === 'overdue').length;
  const dueToday = ix.snap.tasks.filter(
    (t) =>
      remaining(t) &&
      t.effectiveDue &&
      new Date(t.effectiveDue) >= today &&
      new Date(t.effectiveDue) < endOfToday
  ).length;
  const inbox = ix.snap.inboxIds.filter((id) => {
    const t = ix.task.get(id);
    return t && remaining(t);
  }).length;
  const flagged = ix.snap.tasks.filter((t) => t.flagged && AVAILABLE_STATUSES.has(t.status));
  const review = ix.snap.projects.filter(
    (p) =>
      (p.status === 'active' || p.status === 'on hold') &&
      p.nextReviewDate &&
      new Date(p.nextReviewDate) < endOfToday
  ).length;

  return ix.snap.perspectives.map((p) => {
    switch (p.id) {
      case 'inbox':
        return { id: p.id, name: p.name, count: inbox, urgency: null };
      case 'forecast':
        return {
          id: p.id,
          name: p.name,
          count: overdue + dueToday,
          urgency: overdue > 0 ? 'overdue' : dueToday > 0 ? 'dueSoon' : null,
        };
      case 'flagged':
        return {
          id: p.id,
          name: p.name,
          count: flagged.length,
          urgency: flagged.some((t) => t.status === 'overdue')
            ? 'overdue'
            : flagged.some((t) => t.status === 'dueSoon')
              ? 'dueSoon'
              : null,
        };
      case 'review':
        return { id: p.id, name: p.name, count: review, urgency: null };
      default:
        return { id: p.id, name: p.name, count: null, urgency: null };
    }
  });
}
