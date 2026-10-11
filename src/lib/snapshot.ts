// Whole-database snapshot and batched edits, used by `of tui`.
//
// The TUI loads everything in one osascript round-trip and computes every view
// locally, so navigation never waits on OmniFocus. Edits travel as JSON into a
// single interpreter script that applies them and returns a fresh snapshot in
// the same round-trip. User values only ever enter scripts through
// JSON.stringify, never string concatenation.

export type TaskStatus =
  | 'available'
  | 'blocked'
  | 'completed'
  | 'dropped'
  | 'dueSoon'
  | 'next'
  | 'overdue';

export type ProjectStatus = 'active' | 'on hold' | 'dropped' | 'done';
export type ProjectType = 'parallel' | 'sequential' | 'singleActions';
export type TagStatus = 'active' | 'on hold' | 'dropped';
export type FolderStatus = 'active' | 'dropped';
export type ScheduleType = 'regularly' | 'fromCompletion' | 'none';
export type AnchorDateKey = 'dueDate' | 'deferDate' | 'plannedDate';

export interface Repetition {
  ruleString: string;
  scheduleType: ScheduleType;
  anchorDateKey: AnchorDateKey;
  catchUpAutomatically: boolean;
}

export interface SnapNotification {
  kind: string;
  fireDate: string | null;
  relativeOffset: number | null;
  snoozed: boolean;
}

export interface SnapTask {
  id: string;
  name: string;
  note: string;
  /** Parent task ID. Top-level tasks of a project point at the project's root task, whose ID is the project ID. */
  parentId: string | null;
  projectId: string | null;
  inInbox: boolean;
  isProjectRoot: boolean;
  childIds: string[];
  status: TaskStatus;
  completed: boolean;
  completionDate: string | null;
  dropDate: string | null;
  flagged: boolean;
  effectiveFlagged: boolean;
  defer: string | null;
  due: string | null;
  planned: string | null;
  effectiveDefer: string | null;
  effectiveDue: string | null;
  effectivePlanned: string | null;
  estimatedMinutes: number | null;
  tagIds: string[];
  sequential: boolean;
  completedByChildren: boolean;
  repetition: Repetition | null;
  added: string | null;
  modified: string | null;
  notifications: SnapNotification[];
  /** File names of embedded attachments, in OmniFocus's order. */
  attachments: string[];
  linkedFileUrls: string[];
}

export interface SnapProject {
  id: string;
  name: string;
  status: ProjectStatus;
  type: ProjectType;
  folderId: string | null;
  reviewInterval: { steps: number; unit: string };
  lastReviewDate: string | null;
  nextReviewDate: string | null;
  nextTaskId: string | null;
}

export type SectionRef = { kind: 'project' | 'folder'; id: string };

export interface SnapFolder {
  id: string;
  name: string;
  status: FolderStatus;
  parentId: string | null;
  children: SectionRef[];
}

export interface SnapTag {
  id: string;
  name: string;
  status: TagStatus;
  parentId: string | null;
  childIds: string[];
  allowsNextAction: boolean;
  childrenAreMutuallyExclusive: boolean;
  /** Read through OmniFocus's AppleScript dictionary; Omni Automation has no tag locations. */
  location: TagPlace | null;
}

/** A tag's physical place, for Nearby. */
export interface TagPlace {
  name: string;
  latitude: number;
  longitude: number;
  radius: number | null;
  trigger: 'arriving' | 'leaving' | null;
}

/** How a custom perspective lays out its items, from its file representation. */
export interface PerspectiveLayout {
  /** "project" keeps the outline; "context" is a flat list. */
  viewMode: string;
  /** Grouping, e.g. none, project, context (tag), due, defer, completed, added, changed, flagged. */
  collation: string | null;
  sort: string | null;
}

export interface SnapPerspective {
  id: string;
  name: string;
  kind: 'builtin' | 'custom';
  rules: unknown[] | null;
  aggregation: 'all' | 'any' | 'none' | null;
  layout: PerspectiveLayout | null;
  /** A custom perspective's icon color as #RRGGBB, when it has one. */
  color: string | null;
  /** Base64 of the perspective's Info-v3.plist, decoded in Node; dropped after decoding. */
  plist?: string | null;
}

/** OmniFocus preferences the TUI follows, read from Omni Automation's settings. */
export interface SnapSettings {
  defaultDueTime: string;
  defaultStartTime: string;
  defaultPlannedTime: string;
  dueSoonSeconds: number;
  forecastTagId: string | null;
  forecastIncludesFlagged: boolean;
  forecastIncludesPlanned: boolean;
  forecastIncludesDeferred: boolean;
}

export interface Snapshot {
  generatedAt: string;
  settings: SnapSettings;
  tasks: SnapTask[];
  projects: SnapProject[];
  folders: SnapFolder[];
  tags: SnapTag[];
  perspectives: SnapPerspective[];
  inboxIds: string[];
  library: SectionRef[];
  topTagIds: string[];
  canUndo: boolean;
  canRedo: boolean;
}

/** Where a task goes. `before`/`after` place it next to a sibling task. */
export type Location =
  | { kind: 'inbox'; at?: 'beginning' | 'ending' }
  | { kind: 'project'; id: string; at?: 'beginning' | 'ending' }
  | { kind: 'task'; id: string; at?: 'beginning' | 'ending' }
  | { kind: 'before' | 'after'; id: string };

/** Where a project or folder goes; `folderId: null` is the top level of the library. */
export type SectionLocation =
  | { kind: 'folder'; folderId: string | null; at?: 'beginning' | 'ending' }
  | { kind: 'before' | 'after'; id: string; type: 'project' | 'folder' };

/** Where a tag goes: inside a parent (`parentId: null` is the top level), or next to a sibling. */
export type TagLocation =
  | { kind: 'parent'; parentId: string | null; at?: 'beginning' | 'ending' }
  | { kind: 'before' | 'after'; id: string };

export interface TaskFields {
  name?: string;
  note?: string;
  flagged?: boolean;
  defer?: string | null;
  due?: string | null;
  planned?: string | null;
  estimatedMinutes?: number | null;
  sequential?: boolean;
  completedByChildren?: boolean;
  tagIds?: string[];
  repetition?: Repetition | null;
}

export interface ProjectFields extends Omit<TaskFields, 'sequential'> {
  status?: Exclude<ProjectStatus, 'done'>;
  type?: ProjectType;
  reviewInterval?: { steps: number; unit: string };
  nextReviewDate?: string | null;
}

export type Edit =
  | { op: 'task.create'; name: string; at?: Location; fields?: TaskFields }
  | { op: 'task.parse'; text: string; at?: Location }
  | { op: 'task.update'; id: string; fields: TaskFields }
  | { op: 'task.complete'; id: string; date?: string }
  | { op: 'task.uncomplete'; id: string }
  | { op: 'task.drop'; id: string; allOccurrences?: boolean }
  | { op: 'task.undrop'; id: string }
  | { op: 'task.delete'; id: string }
  | { op: 'task.move'; ids: string[]; at: Location }
  | { op: 'task.duplicate'; ids: string[] }
  | { op: 'task.convertToProject'; id: string; folderId?: string | null }
  | { op: 'task.addNotification'; id: string; date?: string; offsetSeconds?: number }
  | { op: 'task.removeNotification'; id: string; index: number }
  | { op: 'task.linkFile'; id: string; path: string }
  | { op: 'task.unlinkFile'; id: string; url: string }
  | { op: 'project.create'; name: string; at?: SectionLocation; fields?: ProjectFields }
  | { op: 'project.update'; id: string; fields: ProjectFields }
  | { op: 'project.markReviewed'; id: string }
  | { op: 'project.complete'; id: string }
  | { op: 'project.uncomplete'; id: string }
  | { op: 'project.delete'; id: string }
  | { op: 'project.duplicate'; ids: string[] }
  | { op: 'section.move'; refs: SectionRef[]; at: SectionLocation }
  | { op: 'folder.create'; name: string; at?: SectionLocation }
  | { op: 'folder.update'; id: string; name?: string; status?: FolderStatus }
  | { op: 'folder.delete'; id: string }
  | { op: 'tag.create'; name: string; at?: TagLocation }
  | {
      op: 'tag.update';
      id: string;
      name?: string;
      status?: TagStatus;
      allowsNextAction?: boolean;
      childrenAreMutuallyExclusive?: boolean;
    }
  | { op: 'tag.delete'; id: string }
  | { op: 'tag.move'; ids: string[]; at: TagLocation }
  | {
      op: 'perspective.setRules';
      id: string;
      rules: unknown[];
      aggregation: 'all' | 'any' | 'none';
    }
  | { op: 'task.addAttachment'; id: string; name: string; base64: string }
  | { op: 'task.removeAttachment'; id: string; index: number }
  | { op: 'perspective.rename'; id: string; name: string }
  | { op: 'perspective.delete'; id: string }
  /** Applied through AppleScript before the rest of the batch (see OmniFocus.applyEdits). */
  | {
      op: 'tag.setLocation';
      id: string;
      location: (Omit<TagPlace, 'trigger'> & { trigger: 'arriving' | 'leaving' }) | null;
    }
  | { op: 'db.cleanUp' }
  | { op: 'db.undo' }
  | { op: 'db.redo' }
  | { op: 'db.sync' };

export interface EditResult {
  /** First failing edit's message; edits before it were applied, later ones skipped. */
  error: string | null;
  /** IDs of objects created by each edit, in order. */
  created: string[][];
  snapshot: Snapshot;
}

const BUILD_SNAPSHOT = `
  function buildSnapshot() {
    const enumName = (v) => {
      const s = String(v);
      const i = s.lastIndexOf(': ');
      return i >= 0 ? s.slice(i + 2, -1) : s;
    };
    const lc = (s) => s.charAt(0).toLowerCase() + s.slice(1);
    const iso = (d) => (d ? d.toISOString() : null);
    const idOf = (o) => (o ? o.id.primaryKey : null);
    const projectIds = new Set(flattenedProjects.map((p) => p.id.primaryKey));

    const projectStatus = (s) => {
      if (s === Project.Status.Active) return 'active';
      if (s === Project.Status.OnHold) return 'on hold';
      if (s === Project.Status.Done) return 'done';
      return 'dropped';
    };
    const tagStatus = (s) => {
      if (s === Tag.Status.Active) return 'active';
      if (s === Tag.Status.OnHold) return 'on hold';
      return 'dropped';
    };
    const repetition = (r) =>
      r
        ? {
            ruleString: r.ruleString,
            scheduleType: lc(enumName(r.scheduleType)),
            anchorDateKey: lc(enumName(r.anchorDateKey)),
            catchUpAutomatically: r.catchUpAutomatically,
          }
        : null;
    const relativeOffset = (n) => {
      try {
        return n.relativeFireOffset;
      } catch (e) {
        return null;
      }
    };
    const sectionRef = (s) => ({ kind: s instanceof Project ? 'project' : 'folder', id: s.id.primaryKey });

    const tasks = flattenedTasks.map((t) => ({
      id: t.id.primaryKey,
      name: t.name,
      note: t.note || '',
      parentId: idOf(t.parent),
      projectId: idOf(t.containingProject),
      inInbox: t.inInbox,
      isProjectRoot: projectIds.has(t.id.primaryKey),
      childIds: t.children.map((c) => c.id.primaryKey),
      status: lc(enumName(t.taskStatus)),
      completed: t.completed,
      completionDate: iso(t.completionDate),
      dropDate: iso(t.dropDate),
      flagged: t.flagged,
      effectiveFlagged: t.effectiveFlagged,
      defer: iso(t.deferDate),
      due: iso(t.dueDate),
      planned: iso(t.plannedDate),
      effectiveDefer: iso(t.effectiveDeferDate),
      effectiveDue: iso(t.effectiveDueDate),
      effectivePlanned: iso(t.effectivePlannedDate),
      estimatedMinutes: t.estimatedMinutes || null,
      tagIds: t.tags.map((g) => g.id.primaryKey),
      sequential: t.sequential,
      completedByChildren: t.completedByChildren,
      repetition: repetition(t.repetitionRule),
      added: iso(t.added),
      modified: iso(t.modified),
      notifications: t.notifications.map((n) => ({
        kind: lc(enumName(n.kind)),
        fireDate: iso(n.nextFireDate),
        // Reading relativeFireOffset throws on an absolute notification.
        relativeOffset: relativeOffset(n),
        snoozed: n.isSnoozed,
      })),
      attachments: t.attachments.map((a, i) => a.preferredFilename || a.filename || 'attachment ' + (i + 1)),
      linkedFileUrls: t.linkedFileURLs.map((u) => u.string),
    }));

    const projects = flattenedProjects.map((p) => ({
      id: p.id.primaryKey,
      name: p.name,
      status: projectStatus(p.status),
      type: p.containsSingletonActions ? 'singleActions' : p.sequential ? 'sequential' : 'parallel',
      folderId: idOf(p.parentFolder),
      reviewInterval: { steps: p.reviewInterval.steps, unit: p.reviewInterval.unit },
      lastReviewDate: iso(p.lastReviewDate),
      nextReviewDate: iso(p.nextReviewDate),
      nextTaskId: idOf(p.nextTask),
    }));

    const folders = flattenedFolders.map((f) => ({
      id: f.id.primaryKey,
      name: f.name,
      status: f.status === Folder.Status.Active ? 'active' : 'dropped',
      parentId: idOf(f.parent),
      children: f.children.map(sectionRef),
    }));

    const tagList = flattenedTags.map((g) => ({
      id: g.id.primaryKey,
      name: g.name,
      status: tagStatus(g.status),
      parentId: idOf(g.parent),
      childIds: g.children.map((c) => c.id.primaryKey),
      allowsNextAction: g.allowsNextAction,
      childrenAreMutuallyExclusive: g.childrenAreMutuallyExclusive,
      location: null,
    }));

    const perspectivePlist = (p) => {
      try {
        const info = p.fileWrapper().children.find((c) => /^Info.*\\.plist$/.test(c.preferredFilename || ''));
        return info && info.contents ? info.contents.toBase64() : null;
      } catch (e) {
        return null;
      }
    };

    const builtIns = ['Inbox', 'Forecast', 'Flagged', 'Projects', 'Tags', 'Nearby', 'Review'];
    const perspectives = builtIns
      .map((name) => ({ id: name.toLowerCase(), name, kind: 'builtin', rules: null, aggregation: null, layout: null, color: null }))
      .concat(
        Perspective.Custom.all.map((p) => ({
          id: p.identifier,
          name: p.name,
          kind: 'custom',
          rules: p.archivedFilterRules || null,
          aggregation: p.archivedTopLevelFilterAggregation || null,
          layout: null,
          color: p.iconColor ? '#' + p.iconColor.hex.replace(/^#/, '').slice(0, 6) : null,
          plist: perspectivePlist(p),
        }))
      );

    const setting = (key, fallback) => {
      try {
        const v = settings.objectForKey(key);
        return v === null || v === undefined || v === '' ? fallback : v;
      } catch (e) {
        return fallback;
      }
    };

    return {
      generatedAt: new Date().toISOString(),
      settings: {
        defaultDueTime: setting('DefaultDueTime', '17:00'),
        defaultStartTime: setting('DefaultStartTime', '00:00'),
        defaultPlannedTime: setting('DefaultPlannedTime', '09:00'),
        dueSoonSeconds: setting('DueSoonInterval', 86400 * 2),
        forecastTagId: setting('_ForecastBlessedTagIdentifier', null),
        forecastIncludesFlagged: setting('_ForecastTodayIncludesFlaggedItems', true),
        forecastIncludesPlanned: setting('_ForecastIncludePlannedItems', true),
        forecastIncludesDeferred: setting('_ForecastIncludeDeferredItems', false),
      },
      tasks,
      projects,
      folders,
      tags: tagList,
      perspectives,
      inboxIds: inbox.map((t) => t.id.primaryKey),
      library: library.map(sectionRef),
      topTagIds: tags.map((g) => g.id.primaryKey),
      canUndo: canUndo,
      canRedo: canRedo,
    };
  }
`;

const APPLY_EDITS = `
  function applyEdits(edits) {
    const fail = (msg) => { throw new Error(msg); };
    const created = [];
    // "$2" names the first object created by edit 2 of this batch.
    const ref = (id) => {
      if (typeof id !== 'string' || id.charAt(0) !== '$') return id;
      const made = created[Number(id.slice(1))];
      return (made && made[0]) || fail('No object created by edit ' + id.slice(1));
    };
    const task = (id) => Task.byIdentifier(ref(id)) || fail('Task not found: ' + id);
    const project = (id) => Project.byIdentifier(ref(id)) || fail('Project not found: ' + id);
    const folder = (id) => Folder.byIdentifier(ref(id)) || fail('Folder not found: ' + id);
    const tag = (id) => Tag.byIdentifier(ref(id)) || fail('Tag not found: ' + id);
    const date = (v) => (v ? new Date(v) : null);

    function location(at) {
      if (!at || at.kind === 'inbox') return at && at.at === 'beginning' ? inbox.beginning : inbox.ending;
      if (at.kind === 'project') return at.at === 'beginning' ? project(at.id).beginning : project(at.id).ending;
      if (at.kind === 'task') return at.at === 'beginning' ? task(at.id).beginning : task(at.id).ending;
      if (at.kind === 'before') return task(at.id).before;
      if (at.kind === 'after') return task(at.id).after;
      fail('Unknown location: ' + JSON.stringify(at));
    }

    function sectionLocation(at) {
      if (!at) return library.ending;
      if (at.kind === 'folder') {
        const parent = at.folderId ? folder(at.folderId) : library;
        return at.at === 'beginning' ? parent.beginning : parent.ending;
      }
      const sibling = at.type === 'project' ? project(at.id) : folder(at.id);
      return at.kind === 'before' ? sibling.before : sibling.after;
    }

    function tagLocation(at) {
      if (!at) return tags.ending;
      if (at.kind === 'before') return tag(at.id).before;
      if (at.kind === 'after') return tag(at.id).after;
      const parent = at.parentId ? tag(at.parentId) : tags;
      return at.at === 'beginning' ? parent.beginning : parent.ending;
    }

    function setRepetition(target, r) {
      if (r === null) { target.repetitionRule = null; return; }
      const key = (s) => s.charAt(0).toUpperCase() + s.slice(1);
      target.repetitionRule = new Task.RepetitionRule(
        r.ruleString,
        null,
        Task.RepetitionScheduleType[key(r.scheduleType || 'regularly')],
        Task.AnchorDateKey[key(r.anchorDateKey || 'dueDate')],
        !!r.catchUpAutomatically
      );
    }

    // Fields shared by tasks and projects; on a project these write through to its root task.
    function setCommon(target, f) {
      if (f.name !== undefined) target.name = f.name;
      if (f.note !== undefined) target.note = f.note;
      if (f.flagged !== undefined) target.flagged = f.flagged;
      if (f.defer !== undefined) target.deferDate = date(f.defer);
      if (f.due !== undefined) target.dueDate = date(f.due);
      if (f.planned !== undefined) target.plannedDate = date(f.planned);
      if (f.estimatedMinutes !== undefined) target.estimatedMinutes = f.estimatedMinutes;
      if (f.completedByChildren !== undefined) target.completedByChildren = f.completedByChildren;
      if (f.tagIds !== undefined) { target.clearTags(); target.addTags(f.tagIds.map(tag)); }
      if (f.repetition !== undefined) setRepetition(target, f.repetition);
    }

    function setTaskFields(t, f) {
      setCommon(t, f);
      if (f.sequential !== undefined) t.sequential = f.sequential;
    }

    function setProjectFields(p, f) {
      setCommon(p, f);
      if (f.status !== undefined) {
        p.status = f.status === 'active' ? Project.Status.Active
          : f.status === 'on hold' ? Project.Status.OnHold
          : Project.Status.Dropped;
      }
      if (f.type !== undefined) {
        p.containsSingletonActions = f.type === 'singleActions';
        p.sequential = f.type === 'sequential';
      }
      if (f.reviewInterval !== undefined) {
        const ri = p.reviewInterval;
        ri.steps = f.reviewInterval.steps;
        ri.unit = f.reviewInterval.unit;
        p.reviewInterval = ri;
      }
      if (f.nextReviewDate !== undefined) p.nextReviewDate = date(f.nextReviewDate);
    }

    function addInterval(d, ri) {
      const r = new Date(d.getTime());
      const n = ri.steps;
      if (ri.unit === 'days') r.setDate(r.getDate() + n);
      else if (ri.unit === 'weeks') r.setDate(r.getDate() + 7 * n);
      else if (ri.unit === 'months') r.setMonth(r.getMonth() + n);
      else if (ri.unit === 'years') r.setFullYear(r.getFullYear() + n);
      else fail('Unknown review unit: ' + ri.unit);
      return r;
    }

    const ids = (objs) => objs.map((o) => o.id.primaryKey);

    function apply(e) {
      switch (e.op) {
        case 'task.create': {
          const t = new Task(e.name, location(e.at));
          if (e.fields) setTaskFields(t, e.fields);
          return ids([t]);
        }
        case 'task.parse': {
          const created = Task.byParsingTransportText(e.text, null);
          if (e.at) moveTasks(created, location(e.at));
          return ids(created);
        }
        case 'task.update': setTaskFields(task(e.id), e.fields); return [];
        case 'task.complete': task(e.id).markComplete(date(e.date)); return [];
        case 'task.uncomplete': task(e.id).markIncomplete(); return [];
        case 'task.drop': task(e.id).drop(!!e.allOccurrences, null); return [];
        case 'task.undrop': task(e.id).active = true; return [];
        case 'task.delete': deleteObject(task(e.id)); return [];
        case 'task.move': moveTasks(e.ids.map(task), location(e.at)); return [];
        case 'task.duplicate': {
          const originals = e.ids.map(task);
          return ids(duplicateTasks(originals, originals[originals.length - 1].after));
        }
        case 'task.convertToProject': {
          const dest = e.folderId ? folder(e.folderId).ending : library.ending;
          return ids(convertTasksToProjects([task(e.id)], dest));
        }
        case 'task.addNotification': {
          const t = task(e.id);
          if (e.date) t.addNotification(new Date(e.date));
          else if (typeof e.offsetSeconds === 'number') t.addNotification(e.offsetSeconds);
          else fail('Notification needs a date or an offset');
          return [];
        }
        case 'task.removeNotification': {
          const t = task(e.id);
          const n = t.notifications[e.index] || fail('No notification at index ' + e.index);
          t.removeNotification(n);
          return [];
        }
        case 'project.create': {
          const p = new Project(e.name, sectionLocation(e.at));
          if (e.fields) setProjectFields(p, e.fields);
          return ids([p]);
        }
        case 'project.update': setProjectFields(project(e.id), e.fields); return [];
        case 'project.markReviewed': {
          const p = project(e.id);
          const now = new Date();
          p.lastReviewDate = now;
          p.nextReviewDate = addInterval(now, p.reviewInterval);
          return [];
        }
        case 'project.complete': project(e.id).markComplete(null); return [];
        case 'project.uncomplete': project(e.id).markIncomplete(); return [];
        case 'project.delete': deleteObject(project(e.id)); return [];
        case 'project.duplicate': {
          const originals = e.ids.map(project);
          return ids(duplicateSections(originals, originals[originals.length - 1].after));
        }
        case 'section.move': {
          const sections = e.refs.map((r) => (r.kind === 'project' ? project(r.id) : folder(r.id)));
          moveSections(sections, sectionLocation(e.at));
          return [];
        }
        case 'folder.create': return ids([new Folder(e.name, sectionLocation(e.at))]);
        case 'folder.update': {
          const f = folder(e.id);
          if (e.name !== undefined) f.name = e.name;
          if (e.status !== undefined) f.status = e.status === 'active' ? Folder.Status.Active : Folder.Status.Dropped;
          return [];
        }
        case 'folder.delete': deleteObject(folder(e.id)); return [];
        case 'tag.create': return ids([new Tag(e.name, tagLocation(e.at))]);
        case 'tag.update': {
          const g = tag(e.id);
          if (e.name !== undefined) g.name = e.name;
          if (e.status !== undefined) {
            g.status = e.status === 'active' ? Tag.Status.Active
              : e.status === 'on hold' ? Tag.Status.OnHold
              : Tag.Status.Dropped;
          }
          if (e.allowsNextAction !== undefined) g.allowsNextAction = e.allowsNextAction;
          if (e.childrenAreMutuallyExclusive !== undefined) g.childrenAreMutuallyExclusive = e.childrenAreMutuallyExclusive;
          return [];
        }
        case 'tag.delete': deleteObject(tag(e.id)); return [];
        case 'tag.move': moveTags(e.ids.map(tag), tagLocation(e.at)); return [];
        case 'task.linkFile': task(e.id).addLinkedFileURL(URL.fromPath(e.path, false, null)); return [];
        case 'task.unlinkFile': {
          const url = URL.fromString(e.url, null) || fail('Not a URL: ' + e.url);
          task(e.id).removeLinkedFileWithURL(url);
          return [];
        }
        case 'perspective.setRules': {
          const p = Perspective.Custom.byIdentifier(e.id) || fail('Perspective not found: ' + e.id);
          p.archivedFilterRules = e.rules;
          p.archivedTopLevelFilterAggregation = e.aggregation;
          return [];
        }
        case 'task.addAttachment':
          task(e.id).addAttachment(FileWrapper.withContents(e.name, Data.fromBase64(e.base64)));
          return [];
        case 'task.removeAttachment': {
          const t = task(e.id);
          if (e.index < 0 || e.index >= t.attachments.length) fail('No attachment at index ' + e.index);
          t.removeAttachmentAtIndex(e.index);
          return [];
        }
        case 'perspective.rename': {
          const p = Perspective.Custom.byIdentifier(e.id) || fail('Perspective not found: ' + e.id);
          p.name = e.name;
          return [];
        }
        case 'perspective.delete': {
          deleteObject(Perspective.Custom.byIdentifier(e.id) || fail('Perspective not found: ' + e.id));
          return [];
        }
        case 'db.cleanUp': cleanUp(); return [];
        case 'db.undo': undo(); return [];
        case 'db.redo': redo(); return [];
        case 'db.sync': document.sync(); return [];
        default: fail('Unknown edit: ' + e.op);
      }
    }

    let error = null;
    for (const e of edits) {
      try {
        created.push(apply(e));
      } catch (err) {
        error = String((err && err.message) || err);
        break;
      }
    }
    return { error, created };
  }
`;

export function snapshotScript(): string {
  return `${BUILD_SNAPSHOT}\nJSON.stringify(buildSnapshot());`;
}

export function editsScript(edits: Edit[]): string {
  return `${BUILD_SNAPSHOT}\n${APPLY_EDITS}\n(() => {
    const r = applyEdits(${JSON.stringify(edits)});
    return JSON.stringify({ error: r.error, created: r.created, snapshot: buildSnapshot() });
  })();`;
}

/** Returns one attachment's bytes as base64; OmniFocus is sandboxed, so Node writes the file. */
export function attachmentScript(taskId: string, index: number): string {
  return `(() => {
    const t = Task.byIdentifier(${JSON.stringify(taskId)});
    if (!t) throw new Error('Task not found: ' + ${JSON.stringify(taskId)});
    const a = t.attachments[${JSON.stringify(index)}];
    if (!a) throw new Error('No attachment at index ' + ${JSON.stringify(index)});
    return JSON.stringify({ name: a.preferredFilename || a.filename || 'attachment', base64: a.contents ? a.contents.toBase64() : '' });
  })();`;
}
