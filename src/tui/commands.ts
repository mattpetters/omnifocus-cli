// Every action the TUI can take. Keys, the command palette, the help screen,
// and `of tui run <title>` all read this one list, so a command added here is
// reachable everywhere at once.

import { copyFileSync, existsSync, readFileSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import type {
  Edit,
  Location,
  ProjectType,
  SectionLocation,
  Snapshot,
  SnapTask,
  TagLocation,
} from '../lib/snapshot.js';
import { parseLatLng } from '../lib/system.js';
import type { Controller, PickItem } from './controller.js';
import {
  formatEditableDate,
  formatMinutes,
  parseDateInput,
  parseMinutesInput,
  type DateKind,
} from './dates.js';
import { AVAILABILITY_LABEL, contextOf, isRemaining, type Row } from './model.js';
import { formatEditableRepeat, parseRepeatInput } from './repeat.js';

export interface Command {
  id: string;
  title: string;
  group: string;
  keys: string[];
  when?: (c: Controller) => boolean;
  run: (c: Controller) => void | Promise<void>;
  /** Kept out of the palette (plain cursor movement). */
  hidden?: boolean;
}

const row = (c: Controller): Row | undefined => c.currentRow();
const kind = (c: Controller) => row(c)?.kind;
const inList = (c: Controller) => c.state.pane === 'list';
const inSidebar = (c: Controller) => c.state.pane === 'sidebar';

/** The row is a task proper (not a project's root task). */
function isTask(c: Controller): boolean {
  const r = row(c);
  return r?.kind === 'task' && !c.index?.task.get(r.id)?.isProjectRoot;
}

/** The row is a project, whether listed as a project or by its root task. */
function projectId(c: Controller): string | null {
  const r = row(c);
  if (!r) return null;
  if (r.kind === 'project') return r.id;
  if (r.kind === 'task' && c.index?.task.get(r.id)?.isProjectRoot) return r.id;
  return null;
}

const hasTargets = (c: Controller) => c.targetTasks().length > 0;
const isFolder = (c: Controller) => kind(c) === 'folder';
const isTag = (c: Controller) => kind(c) === 'tag';

function patch(snap: Snapshot, ids: string[], fn: (t: SnapTask) => void): void {
  const set = new Set(ids);
  for (const t of snap.tasks) if (set.has(t.id)) fn(t);
}

function plural(n: number, word: string): string {
  return n === 1 ? word : `${n} ${word}s`;
}

// ── locations ──────────────────────────────────────────────────────────────

function siblingsOf(c: Controller, t: SnapTask): string[] {
  const ix = c.index!;
  if (t.parentId) return ix.task.get(t.parentId)?.childIds ?? [];
  if (t.inInbox) return ix.snap.inboxIds;
  return [];
}

function sectionSiblings(c: Controller, type: 'project' | 'folder', id: string) {
  const ix = c.index!;
  const parent = type === 'project' ? ix.project.get(id)?.folderId : ix.folder.get(id)?.parentId;
  return parent ? (ix.folder.get(parent)?.children ?? []) : ix.snap.library;
}

function folderPath(c: Controller, folderId: string | null): string {
  const ix = c.index!;
  const parts: string[] = [];
  while (folderId) {
    const f = ix.folder.get(folderId);
    if (!f) break;
    parts.unshift(f.name);
    folderId = f.parentId;
  }
  return parts.join(' › ');
}

function tagPath(c: Controller, id: string): string {
  const ix = c.index!;
  const parts: string[] = [];
  let g = ix.tag.get(id);
  while (g) {
    parts.unshift(g.name);
    g = g.parentId ? ix.tag.get(g.parentId) : undefined;
  }
  return parts.join(' › ');
}

/** Inbox, every remaining project, and every remaining action group. */
function taskDestinations(c: Controller, exclude: Set<string>): PickItem[] {
  const ix = c.index!;
  const items: PickItem[] = [{ id: 'inbox', label: 'Inbox' }];
  for (const p of ix.snap.projects) {
    if (p.status === 'done' || p.status === 'dropped') continue;
    items.push({
      id: `project:${p.id}`,
      label: ix.task.get(p.id)!.name,
      detail: folderPath(c, p.folderId) || 'Library',
    });
  }
  for (const t of ix.snap.tasks) {
    if (t.isProjectRoot || !isRemaining(t) || exclude.has(t.id)) continue;
    if (isDescendantOfAny(c, t, exclude)) continue;
    items.push({ id: `task:${t.id}`, label: t.name, detail: `in ${contextOf(ix, t)}` });
  }
  return items;
}

function isDescendantOfAny(c: Controller, t: SnapTask, ids: Set<string>): boolean {
  let p = t.parentId;
  while (p) {
    if (ids.has(p)) return true;
    p = c.index!.task.get(p)?.parentId ?? null;
  }
  return false;
}

function destinationLocation(id: string): Location {
  if (id === 'inbox') return { kind: 'inbox' };
  const [k, rest] = [id.slice(0, id.indexOf(':')), id.slice(id.indexOf(':') + 1)];
  return k === 'project' ? { kind: 'project', id: rest } : { kind: 'task', id: rest };
}

/** IDs of an item and everything nested under it, given each item's parent. */
function withDescendants(
  items: { id: string; parentId: string | null }[],
  root: string
): Set<string> {
  const out = new Set([root]);
  let grew = true;
  while (grew) {
    grew = false;
    for (const i of items) {
      if (i.parentId && out.has(i.parentId) && !out.has(i.id)) {
        out.add(i.id);
        grew = true;
      }
    }
  }
  return out;
}

function folderDestinations(c: Controller, exclude?: string): PickItem[] {
  const ix = c.index!;
  const blocked = exclude ? withDescendants(ix.snap.folders, exclude) : new Set<string>();
  const items: PickItem[] = [{ id: 'library', label: 'Library (top level)' }];
  for (const f of ix.snap.folders) {
    if (blocked.has(f.id)) continue;
    items.push({ id: f.id, label: f.name, detail: folderPath(c, f.parentId) || undefined });
  }
  return items;
}

function tagItems(c: Controller): PickItem[] {
  return c.index!.snap.tags.map((g) => ({
    id: g.id,
    label: g.name,
    detail: g.parentId ? tagPath(c, g.parentId) : g.status !== 'active' ? g.status : undefined,
  }));
}

/** Where a new task goes, given what the cursor is on: right after a task, at the end of a project, else the inbox. */
function newTaskLocation(c: Controller, place: 'after' | 'before' | 'child'): Location {
  const r = row(c);
  const ix = c.index!;
  if (r?.kind === 'project' || (r?.kind === 'task' && ix.task.get(r.id)?.isProjectRoot)) {
    return { kind: 'project', id: r.id, at: place === 'before' ? 'beginning' : 'ending' };
  }
  if (r?.kind === 'task') {
    if (place === 'child') return { kind: 'task', id: r.id, at: 'ending' };
    return { kind: place, id: r.id };
  }
  return { kind: 'inbox' };
}

// ── edit helpers ───────────────────────────────────────────────────────────

function selectCreated(c: Controller) {
  return (r: { created: string[][] }) => {
    const id = r.created.flat()[0];
    if (id) c.selectObject(id);
  };
}

function setDate(c: Controller, field: DateKind): void {
  const targets = c.targetTasks();
  if (targets.length === 0) return;
  const label = { due: 'Due', defer: 'Defer', planned: 'Planned' }[field];
  const initial = targets.length === 1 ? formatEditableDate(targets[0][field]) : '';
  c.prompt(
    `${label} date${targets.length > 1 ? ` for ${targets.length} items` : ''}`,
    initial,
    (value) => {
      const parsed = parseDateInput(value, field, c.state.snap!.settings, c.now());
      if (!parsed.ok) return parsed.error;
      const effective = {
        due: 'effectiveDue',
        defer: 'effectiveDefer',
        planned: 'effectivePlanned',
      } as const;
      void c.edit(
        targets.map(
          (t) => ({ op: 'task.update', id: t.id, fields: { [field]: parsed.value } }) as Edit
        ),
        parsed.value ? `${label} set` : `${label} cleared`,
        {
          optimistic: (snap) =>
            patch(
              snap,
              targets.map((t) => t.id),
              (t) => {
                t[field] = parsed.value;
                t[effective[field]] = parsed.value;
              }
            ),
        }
      );
    },
    { hint: 'today · tom 9am · fri · +3d · 2w · oct 20 · 2026-10-20 17:00 · none' }
  );
}

function toggleComplete(c: Controller): void {
  const targets = c.targetTasks();
  if (targets.length === 0) return;
  const completing = targets.some((t) => !t.completed);
  const edits: Edit[] = targets.map((t) =>
    t.isProjectRoot
      ? { op: completing ? 'project.complete' : 'project.uncomplete', id: t.id }
      : { op: completing ? 'task.complete' : 'task.uncomplete', id: t.id }
  );
  const now = c.now().toISOString();
  c.state.marked.clear();
  void c.edit(
    edits,
    completing ? `Completed ${plural(targets.length, 'item')}` : 'Marked incomplete',
    {
      optimistic: (snap) =>
        patch(
          snap,
          targets.map((t) => t.id),
          (t) => {
            t.completed = completing;
            t.status = completing ? 'completed' : 'available';
            t.completionDate = completing ? now : null;
          }
        ),
    }
  );
}

function toggleFlag(c: Controller): void {
  const targets = c.targetTasks();
  if (targets.length === 0) return;
  const flag = targets.some((t) => !t.flagged);
  void c.edit(
    targets.map((t) => ({ op: 'task.update', id: t.id, fields: { flagged: flag } })),
    flag ? 'Flagged' : 'Unflagged',
    {
      optimistic: (snap) =>
        patch(
          snap,
          targets.map((t) => t.id),
          (t) => {
            t.flagged = flag;
            t.effectiveFlagged = flag;
          }
        ),
    }
  );
}

function toggleDrop(c: Controller): void {
  const ix = c.index!;
  const r = row(c);
  if (isFolder(c) && r) {
    const f = ix.folder.get(r.id)!;
    void c.edit(
      [{ op: 'folder.update', id: f.id, status: f.status === 'active' ? 'dropped' : 'active' }],
      f.status === 'active' ? 'Folder dropped' : 'Folder activated'
    );
    return;
  }
  if (isTag(c) && r) {
    const g = ix.tag.get(r.id)!;
    void c.edit(
      [{ op: 'tag.update', id: g.id, status: g.status === 'dropped' ? 'active' : 'dropped' }],
      g.status === 'dropped' ? 'Tag activated' : 'Tag dropped'
    );
    return;
  }
  const targets = c.targetTasks();
  if (targets.length === 0) return;
  const dropping = targets.some((t) => t.status !== 'dropped');
  const edits: Edit[] = targets.map((t) =>
    t.isProjectRoot
      ? { op: 'project.update', id: t.id, fields: { status: dropping ? 'dropped' : 'active' } }
      : dropping
        ? { op: 'task.drop', id: t.id, allOccurrences: false }
        : { op: 'task.undrop', id: t.id }
  );
  c.state.marked.clear();
  void c.edit(edits, dropping ? `Dropped ${plural(targets.length, 'item')}` : 'Restored', {
    optimistic: (snap) =>
      patch(
        snap,
        targets.map((t) => t.id),
        (t) => {
          t.status = dropping ? 'dropped' : 'available';
        }
      ),
  });
}

function toggleHold(c: Controller): void {
  const ix = c.index!;
  const pid = projectId(c);
  if (pid) {
    const p = ix.project.get(pid)!;
    void c.edit(
      [
        {
          op: 'project.update',
          id: pid,
          fields: { status: p.status === 'on hold' ? 'active' : 'on hold' },
        },
      ],
      p.status === 'on hold' ? 'Project active' : 'Project on hold'
    );
    return;
  }
  const r = row(c);
  if (isTag(c) && r) {
    const g = ix.tag.get(r.id)!;
    void c.edit(
      [{ op: 'tag.update', id: g.id, status: g.status === 'on hold' ? 'active' : 'on hold' }],
      g.status === 'on hold' ? 'Tag active' : 'Tag on hold'
    );
  }
}

function rename(c: Controller): void {
  const r = row(c);
  const ix = c.index!;
  if (!r) return;
  if (r.kind === 'task' || r.kind === 'project') {
    const t = ix.task.get(r.id)!;
    c.prompt('Rename', t.name, (v) => {
      const name = v.trim();
      if (!name) return 'Name cannot be empty';
      void c.edit([{ op: 'task.update', id: t.id, fields: { name } }], 'Renamed', {
        optimistic: (snap) =>
          patch(snap, [t.id], (x) => {
            x.name = name;
          }),
      });
    });
  } else if (r.kind === 'folder') {
    c.prompt('Rename folder', r.label, (v) => {
      if (!v.trim()) return 'Name cannot be empty';
      void c.edit([{ op: 'folder.update', id: r.id, name: v.trim() }], 'Renamed');
    });
  } else if (r.kind === 'tag') {
    c.prompt('Rename tag', r.label, (v) => {
      if (!v.trim()) return 'Name cannot be empty';
      void c.edit([{ op: 'tag.update', id: r.id, name: v.trim() }], 'Renamed');
    });
  }
}

function deleteSelection(c: Controller): void {
  const r = row(c);
  if (!r) return;
  if (r.kind === 'folder') {
    c.confirm(
      `Delete folder "${r.label}" and everything in it? (y/n)`,
      () => void c.edit([{ op: 'folder.delete', id: r.id }], 'Folder deleted')
    );
    return;
  }
  if (r.kind === 'tag') {
    c.confirm(
      `Delete tag "${r.label}"? Tasks keep their other tags. (y/n)`,
      () => void c.edit([{ op: 'tag.delete', id: r.id }], 'Tag deleted')
    );
    return;
  }
  const targets = c.targetTasks();
  if (targets.length === 0) return;
  const what =
    targets.length === 1
      ? `"${targets[0].name}"${targets[0].isProjectRoot ? ' and all its actions' : ''}`
      : `${targets.length} items`;
  c.confirm(`Delete ${what}? OmniFocus can undo it (u). (y/n)`, () => {
    c.state.marked.clear();
    const edits: Edit[] = targets.map((t) =>
      t.isProjectRoot ? { op: 'project.delete', id: t.id } : { op: 'task.delete', id: t.id }
    );
    void c.edit(edits, `Deleted ${plural(targets.length, 'item')}`, {
      optimistic: (snap) => {
        const gone = new Set(targets.map((t) => t.id));
        snap.tasks = snap.tasks.filter((t) => !gone.has(t.id));
        snap.inboxIds = snap.inboxIds.filter((id) => !gone.has(id));
        for (const t of snap.tasks) t.childIds = t.childIds.filter((id) => !gone.has(id));
      },
    });
  });
}

function newTask(c: Controller, place: 'after' | 'before' | 'child'): void {
  const at = newTaskLocation(c, place);
  const where =
    at.kind === 'inbox' ? 'Inbox' : place === 'child' || at.kind === 'project' ? 'inside' : place;
  c.prompt(`New action (${where})`, '', (v) => {
    const name = v.trim();
    if (!name) return;
    void c.edit([{ op: 'task.create', name, at }], 'Action added', { after: selectCreated(c) });
  });
}

function newSection(
  c: Controller,
  type: 'project' | 'folder',
  place: 'after' | 'before' | 'inside'
): void {
  const r = row(c);
  let at: SectionLocation | undefined;
  if (r && place !== 'inside') {
    const pid = projectId(c);
    if (pid) at = { kind: place, id: pid, type: 'project' };
    else if (r.kind === 'folder') at = { kind: place, id: r.id, type: 'folder' };
  } else if (r?.kind === 'folder') {
    at = { kind: 'folder', folderId: r.id };
  }
  c.prompt(type === 'project' ? 'New project' : 'New folder', '', (v) => {
    const name = v.trim();
    if (!name) return;
    void c.edit(
      [{ op: type === 'project' ? 'project.create' : 'folder.create', name, at } as Edit],
      `${type === 'project' ? 'Project' : 'Folder'} added`,
      {
        after: (res) => {
          if (c.state.perspective !== 'projects') c.setPerspective('projects');
          selectCreated(c)(res);
        },
      }
    );
  });
}

function newTag(c: Controller, place: 'after' | 'before' | 'child'): void {
  const r = row(c);
  let at: TagLocation | undefined;
  if (r?.kind === 'tag')
    at = place === 'child' ? { kind: 'parent', parentId: r.id } : { kind: place, id: r.id };
  c.prompt(place === 'child' ? 'New tag inside' : 'New tag', '', (v) => {
    const name = v.trim();
    if (!name) return;
    void c.edit([{ op: 'tag.create', name, at }], 'Tag added', {
      after: (res) => {
        if (c.state.perspective !== 'tags') c.setPerspective('tags');
        selectCreated(c)(res);
      },
    });
  });
}

/** `o`/`O`/`a`: what gets created depends on the row, mirroring Return in OmniFocus. */
function createRelative(c: Controller, place: 'after' | 'before' | 'child'): void {
  const r = row(c);
  if (r?.kind === 'tag' || (c.state.perspective === 'tags' && !r)) return newTag(c, place);
  if (r?.kind === 'folder') {
    if (place === 'child') return newSection(c, 'project', 'inside');
    return newSection(c, 'folder', place);
  }
  if (projectId(c) && place !== 'child' && c.state.perspective === 'projects')
    return newSection(c, 'project', place);
  if (!r && c.state.perspective === 'projects') return newSection(c, 'project', 'inside');
  newTask(c, place);
}

/**
 * OmniFocus quick-entry syntax, parsed by OmniFocus itself (Task.byParsingTransportText).
 * Checked against OmniFocus 4: `@Tag` (existing tags), `::Project`, `#defer #due`
 * (one `#` sets due), `$15m` estimate, `!` flag, `//` note; each line is a task.
 */
const TRANSPORT_SYNTAX = /(^|\s)(@\S|::\S|#\S|\$\d|!(\s|$))|\/\//;

function capture(c: Controller): void {
  c.prompt(
    'Capture to Inbox',
    '',
    (v) => {
      const lines = v
        .split(/\n/)
        .map((l) => l.trim())
        .filter(Boolean);
      if (lines.length === 0) return;
      // Plain names are created as typed, so "Call Bob!" keeps its "!"; syntax goes to OmniFocus's parser.
      const edits: Edit[] = lines.map((line) =>
        TRANSPORT_SYNTAX.test(line)
          ? { op: 'task.parse', text: line }
          : { op: 'task.create', name: line, at: { kind: 'inbox' } }
      );
      void c.edit(edits, `Captured ${plural(lines.length, 'item')}`);
    },
    { hint: 'Buy milk @Errands ::Home #mon #fri $15m ! //note' }
  );
}

function moveTargets(c: Controller): void {
  const r = row(c);
  const ix = c.index!;
  const pid = projectId(c);
  if (pid || r?.kind === 'folder') {
    const type = pid ? 'project' : 'folder';
    const id = pid ?? r!.id;
    c.pick(
      `Move ${type} to`,
      folderDestinations(c, type === 'folder' ? id : undefined),
      ([dest]) => {
        void c.edit(
          [
            {
              op: 'section.move',
              refs: [{ kind: type, id }],
              at: { kind: 'folder', folderId: dest === 'library' ? null : dest },
            },
          ],
          'Moved'
        );
      }
    );
    return;
  }
  if (r?.kind === 'tag') {
    const blocked = withDescendants(ix.snap.tags, r.id);
    const items = [
      { id: 'top', label: 'Top level' },
      ...tagItems(c).filter((i) => !blocked.has(i.id)),
    ];
    c.pick('Move tag into', items, ([dest]) => {
      void c.edit(
        [
          {
            op: 'tag.move',
            ids: [r.id],
            at: { kind: 'parent', parentId: dest === 'top' ? null : dest },
          },
        ],
        'Moved'
      );
    });
    return;
  }
  const targets = c.targetTasks();
  if (targets.length === 0) return;
  const ids = new Set(targets.map((t) => t.id));
  c.pick(`Move ${plural(targets.length, 'item')} to`, taskDestinations(c, ids), ([dest]) => {
    c.state.marked.clear();
    void c.edit(
      [{ op: 'task.move', ids: [...ids], at: destinationLocation(dest) }],
      `Moved to ${dest === 'inbox' ? 'Inbox' : ix.task.get(dest.split(':')[1])?.name}`
    );
  });
}

/** `[` and `]`: swap with the previous or next sibling. */
function reorder(c: Controller, dir: -1 | 1): void {
  const ix = c.index!;
  const r = row(c);
  if (!r) return;
  const pid = projectId(c);
  if (pid || r.kind === 'folder') {
    const type = pid ? 'project' : 'folder';
    const id = pid ?? r.id;
    const sibs = sectionSiblings(c, type, id);
    const i = sibs.findIndex((s) => s.id === id);
    const other = sibs[i + dir];
    if (!other) return;
    void c.edit(
      [
        {
          op: 'section.move',
          refs: [{ kind: type, id }],
          at: { kind: dir < 0 ? 'before' : 'after', id: other.id, type: other.kind },
        },
      ],
      'Moved'
    );
    return;
  }
  if (r.kind === 'tag') {
    const g = ix.tag.get(r.id)!;
    const sibs = g.parentId ? ix.tag.get(g.parentId)!.childIds : ix.snap.topTagIds;
    const other = sibs[sibs.indexOf(g.id) + dir];
    if (other)
      void c.edit(
        [{ op: 'tag.move', ids: [g.id], at: { kind: dir < 0 ? 'before' : 'after', id: other } }],
        'Moved'
      );
    return;
  }
  const t = c.currentTask();
  if (!t) return;
  const sibs = siblingsOf(c, t);
  const other = sibs[sibs.indexOf(t.id) + dir];
  if (!other) return;
  void c.edit(
    [{ op: 'task.move', ids: [t.id], at: { kind: dir < 0 ? 'before' : 'after', id: other } }],
    'Moved'
  );
}

function indent(c: Controller): void {
  const t = c.currentTask();
  if (!t || t.isProjectRoot) return;
  const sibs = siblingsOf(c, t);
  const prev = sibs[sibs.indexOf(t.id) - 1];
  if (!prev) {
    c.state.message = 'Nothing above to indent under';
    return;
  }
  void c.edit(
    [{ op: 'task.move', ids: [t.id], at: { kind: 'task', id: prev, at: 'ending' } }],
    'Indented'
  );
}

function outdent(c: Controller): void {
  const ix = c.index!;
  const t = c.currentTask();
  if (!t || !t.parentId) return;
  const parent = ix.task.get(t.parentId);
  if (!parent || parent.isProjectRoot) {
    c.state.message = 'Already at the top level';
    return;
  }
  void c.edit(
    [{ op: 'task.move', ids: [t.id], at: { kind: 'after', id: parent.id } }],
    'Outdented'
  );
}

function setTags(c: Controller): void {
  const targets = c.targetTasks();
  if (targets.length === 0) return;
  const common = targets[0].tagIds.filter((id) => targets.every((t) => t.tagIds.includes(id)));
  c.pick(
    `Tags for ${targets.length === 1 ? targets[0].name : `${targets.length} items`} (Space/Tab toggles, Enter saves)`,
    tagItems(c),
    (ids) => {
      void c.edit(
        targets.map((t) => ({ op: 'task.update', id: t.id, fields: { tagIds: ids } })),
        'Tags set',
        {
          optimistic: (snap) =>
            patch(
              snap,
              targets.map((t) => t.id),
              (t) => {
                t.tagIds = ids;
              }
            ),
        }
      );
    },
    {
      multi: true,
      selected: common,
      create: {
        label: (q) => `Create tag "${q}" and add it`,
        run: (name) => {
          const edits: Edit[] = [{ op: 'tag.create', name }];
          for (const t of targets)
            edits.push({ op: 'task.update', id: t.id, fields: { tagIds: [...t.tagIds, '$0'] } });
          void c.edit(edits, `Tag "${name}" added`);
        },
      },
    }
  );
}

function setEstimate(c: Controller): void {
  const targets = c.targetTasks();
  if (targets.length === 0) return;
  c.prompt(
    'Estimated duration',
    targets.length === 1 ? formatMinutes(targets[0].estimatedMinutes) : '',
    (v) => {
      const parsed = parseMinutesInput(v);
      if (!parsed.ok) return parsed.error;
      void c.edit(
        targets.map((t) => ({
          op: 'task.update',
          id: t.id,
          fields: { estimatedMinutes: parsed.value },
        })),
        'Estimate set',
        {
          optimistic: (snap) =>
            patch(
              snap,
              targets.map((t) => t.id),
              (t) => {
                t.estimatedMinutes = parsed.value;
              }
            ),
        }
      );
    },
    { hint: '15 · 30m · 1h · 1h30m · none' }
  );
}

function setRepeat(c: Controller): void {
  const targets = c.targetTasks();
  if (targets.length === 0) return;
  c.prompt(
    'Repeat',
    targets.length === 1 ? formatEditableRepeat(targets[0].repetition) : '',
    (v) => {
      const parsed = parseRepeatInput(v);
      if (!parsed.ok) return parsed.error;
      void c.edit(
        targets.map((t) => ({ op: 'task.update', id: t.id, fields: { repetition: parsed.value } })),
        parsed.value ? 'Repeat set' : 'Repeat cleared'
      );
    },
    {
      hint: 'daily · weekdays · every 2 weeks on mon, thu · monthly after completion · + defer/planned · none',
    }
  );
}

function editNote(c: Controller): void {
  const t = c.currentTask();
  if (!t) return;
  void c.editLongText(`Note: ${t.name}`, t.note, (note) => {
    void c.edit([{ op: 'task.update', id: t.id, fields: { note } }], 'Note saved', {
      optimistic: (snap) =>
        patch(snap, [t.id], (x) => {
          x.note = note;
        }),
    });
  });
}

function cycleType(c: Controller): void {
  const ix = c.index!;
  const pid = projectId(c);
  if (pid) {
    const order: ProjectType[] = ['parallel', 'sequential', 'singleActions'];
    const p = ix.project.get(pid)!;
    const type = order[(order.indexOf(p.type) + 1) % order.length];
    void c.edit(
      [{ op: 'project.update', id: pid, fields: { type } }],
      `Project is ${{ parallel: 'parallel', sequential: 'sequential', singleActions: 'single actions' }[type]}`
    );
    return;
  }
  const t = c.currentTask();
  if (!t) return;
  void c.edit(
    [{ op: 'task.update', id: t.id, fields: { sequential: !t.sequential } }],
    t.sequential ? 'Children are parallel' : 'Children are sequential'
  );
}

function setProjectStatus(c: Controller): void {
  const pid = projectId(c);
  if (!pid) return;
  const items: PickItem[] = [
    { id: 'active', label: 'Active' },
    { id: 'on hold', label: 'On hold' },
    { id: 'done', label: 'Completed' },
    { id: 'dropped', label: 'Dropped' },
  ];
  const p = c.index!.project.get(pid)!;
  c.pick(
    'Project status',
    items,
    ([s]) => {
      const edits: Edit[] =
        s === 'done'
          ? [{ op: 'project.complete', id: pid }]
          : p.status === 'done'
            ? [
                { op: 'project.uncomplete', id: pid },
                { op: 'project.update', id: pid, fields: { status: s as 'active' } },
              ]
            : [
                {
                  op: 'project.update',
                  id: pid,
                  fields: { status: s as 'active' | 'on hold' | 'dropped' },
                },
              ];
      void c.edit(edits, `Project ${items.find((i) => i.id === s)!.label.toLowerCase()}`);
    },
    { selected: [p.status] }
  );
}

function markReviewed(c: Controller): void {
  const ix = c.index!;
  const ids = c.state.marked.size
    ? [...c.state.marked].filter((id) => ix.project.has(id))
    : [projectId(c)].filter((x): x is string => !!x);
  if (ids.length === 0) return;
  c.state.marked.clear();
  void c.edit(
    ids.map((id) => ({ op: 'project.markReviewed', id })),
    `Reviewed ${plural(ids.length, 'project')}`
  );
}

function setReviewInterval(c: Controller): void {
  const pid = projectId(c);
  if (!pid) return;
  const p = c.index!.project.get(pid)!;
  c.prompt(
    'Review every',
    `${p.reviewInterval.steps} ${p.reviewInterval.unit}`,
    (v) => {
      const m = v
        .trim()
        .toLowerCase()
        .match(/^(\d+)\s*(d|day|days|w|week|weeks|m|month|months|y|year|years)$/);
      if (!m || Number(m[1]) < 1) return 'Use a number and a unit, e.g. "2 weeks"';
      const unit = { d: 'days', w: 'weeks', m: 'months', y: 'years' }[
        m[2][0] as 'd' | 'w' | 'm' | 'y'
      ];
      void c.edit(
        [
          {
            op: 'project.update',
            id: pid,
            fields: { reviewInterval: { steps: Number(m[1]), unit } },
          },
        ],
        'Review interval set'
      );
    },
    { hint: '1 week · 2 weeks · 1 month · 1 year' }
  );
}

function setNextReview(c: Controller): void {
  const pid = projectId(c);
  if (!pid) return;
  const p = c.index!.project.get(pid)!;
  c.prompt('Next review', formatEditableDate(p.nextReviewDate), (v) => {
    const parsed = parseDateInput(v, 'defer', c.state.snap!.settings, c.now());
    if (!parsed.ok) return parsed.error;
    void c.edit(
      [{ op: 'project.update', id: pid, fields: { nextReviewDate: parsed.value } }],
      'Next review set'
    );
  });
}

function addNotification(c: Controller): void {
  const t = c.currentTask();
  if (!t) return;
  c.prompt('Notify at (a date, or minutes before due like "-15m")', '', (v) => {
    const rel = v.trim().match(/^-\s*(\d+)\s*(m|min|h|hr|d)?/i);
    if (rel) {
      if (!t.effectiveDue) return 'A relative notification needs a due date';
      const mult =
        { m: 60, min: 60, h: 3600, hr: 3600, d: 86400 }[(rel[2] ?? 'm').toLowerCase() as 'm'] ?? 60;
      void c.edit(
        [{ op: 'task.addNotification', id: t.id, offsetSeconds: -Number(rel[1]) * mult }],
        'Notification added'
      );
      return;
    }
    const parsed = parseDateInput(v, 'due', c.state.snap!.settings, c.now());
    if (!parsed.ok || !parsed.value) return parsed.ok ? 'Enter a date' : parsed.error;
    void c.edit(
      [{ op: 'task.addNotification', id: t.id, date: parsed.value }],
      'Notification added'
    );
  });
}

function removeNotification(c: Controller): void {
  const t = c.currentTask();
  if (!t || t.notifications.length === 0) return;
  c.pick(
    'Remove notification',
    t.notifications.map((n, i) => ({
      id: String(i),
      label: n.fireDate ? new Date(n.fireDate).toLocaleString() : n.kind,
      detail: n.kind,
    })),
    ([i]) => {
      void c.edit(
        [{ op: 'task.removeNotification', id: t.id, index: Number(i) }],
        'Notification removed'
      );
    }
  );
}

function completeOn(c: Controller): void {
  const targets = c.targetTasks();
  if (targets.length === 0) return;
  c.prompt('Completed on', 'today', (v) => {
    const parsed = parseDateInput(v, 'defer', c.state.snap!.settings, c.now());
    if (!parsed.ok || !parsed.value) return parsed.ok ? 'Enter a date' : parsed.error;
    c.state.marked.clear();
    void c.edit(
      targets.map((t) => ({ op: 'task.complete', id: t.id, date: parsed.value! }) as Edit),
      `Completed ${plural(targets.length, 'item')}`
    );
  });
}

function dropAllOccurrences(c: Controller): void {
  const t = c.currentTask();
  if (!t?.repetition) return;
  c.confirm(`Drop "${t.name}" and stop it repeating? (y/n)`, () => {
    void c.edit([{ op: 'task.drop', id: t.id, allOccurrences: true }], 'Dropped all occurrences');
  });
}

function linkFile(c: Controller): void {
  const t = c.currentTask();
  if (!t) return;
  c.prompt(
    'Link file (path)',
    '',
    (v) => {
      const path = v.trim().replace(/^~(?=\/|$)/, homedir());
      if (!path) return;
      if (!existsSync(path)) return `No such file: ${path}`;
      void c.edit([{ op: 'task.linkFile', id: t.id, path: resolve(path) }], 'File linked');
    },
    { hint: 'a path on this Mac; OmniFocus stores a link, not a copy' }
  );
}

function pickLink(c: Controller, title: string, then: (url: string) => void): void {
  const t = c.currentTask();
  if (!t || t.linkedFileUrls.length === 0) return;
  if (t.linkedFileUrls.length === 1) return then(t.linkedFileUrls[0]);
  c.pick(
    title,
    t.linkedFileUrls.map((u) => ({
      id: u,
      label: decodeURIComponent(u.replace(/^file:\/\//, '')),
    })),
    ([u]) => then(u)
  );
}

interface PerspectiveForm {
  name: string;
  aggregation: 'all' | 'any' | 'none';
  rules: unknown[];
  /** "project" keeps the outline, "context" lists actions flat. */
  viewMode: string;
  grouping: string;
  sort: string;
}

const PERSPECTIVE_HELP =
  'grouping: none, project, context (tag), due, defer, planned, completed, modified, added, flagged · sort: none, due, defer, planned, completed, modified, added, name, flagged, duration · rules: see README';

function readForm(text: string): PerspectiveForm | string {
  let f: Partial<PerspectiveForm>;
  try {
    f = JSON.parse(text);
  } catch (err) {
    return `Not saved, the JSON does not parse: ${(err as Error).message}`;
  }
  if (typeof f.name !== 'string' || !f.name.trim()) return 'Not saved: "name" is required';
  if (!Array.isArray(f.rules)) return 'Not saved: "rules" must be a list';
  const aggregation = f.aggregation ?? 'all';
  if (!['all', 'any', 'none'].includes(aggregation))
    return 'Not saved: "aggregation" is all, any, or none';
  return {
    name: f.name.trim(),
    aggregation,
    rules: f.rules,
    viewMode: f.viewMode === 'context' ? 'context' : 'project',
    grouping: f.grouping || 'none',
    sort: f.sort || 'none',
  };
}

/** Writes a form into a perspective's settings file, keeping everything else it holds. */
function applyForm(info: Record<string, unknown>, f: PerspectiveForm): Record<string, unknown> {
  const viewState =
    (info.viewState as { viewModeState?: Record<string, Record<string, unknown>> }) ?? {};
  const modes = viewState.viewModeState ?? {};
  return {
    ...info,
    name: f.name,
    filterRules: JSON.stringify(f.rules),
    topLevelFilterAggregation: f.aggregation,
    viewState: {
      ...viewState,
      viewMode: f.viewMode,
      viewModeState: {
        ...modes,
        [f.viewMode]: { ...modes[f.viewMode], collation: f.grouping, sort: f.sort },
      },
    },
  };
}

function savePerspective(
  c: Controller,
  info: Record<string, unknown> & { uuid: string; name: string },
  label: string
): void {
  c.state.saving.push(label);
  c.emit();
  c.backend.importPerspective!(info)
    .then(async () => {
      await c.refresh(true);
      c.setPerspective(info.uuid);
      c.state.message = `${label} ✓`;
    })
    .catch((err: unknown) => {
      c.state.error = `${label} failed: ${(err as Error).message}`;
    })
    .finally(() => {
      c.state.saving.splice(c.state.saving.indexOf(label), 1);
      c.emit();
    });
}

function newPerspective(c: Controller): void {
  if (!c.backend.importPerspective) return;
  const template: PerspectiveForm = {
    name: 'New Perspective',
    aggregation: 'all',
    rules: [{ actionAvailability: 'available' }, { actionStatus: 'flagged' }],
    viewMode: 'project',
    grouping: 'project',
    sort: 'due',
  };
  void c.editLongText(
    `New perspective (JSON) — ${PERSPECTIVE_HELP}`,
    JSON.stringify(template, null, 2),
    (text) => {
      const f = readForm(text);
      if (typeof f === 'string') {
        c.state.error = f;
        return;
      }
      const uuid = `oftui${Math.random().toString(36).slice(2, 10)}`;
      savePerspective(
        c,
        applyForm({ uuid, version: '3.0.0.2' }, f) as Record<string, unknown> & {
          uuid: string;
          name: string;
        },
        `Perspective "${f.name}" created`
      );
    }
  );
}

function editPerspective(c: Controller): void {
  const p = c.state.snap?.perspectives.find((x) => x.id === c.state.perspective);
  if (!p || p.kind !== 'custom') return;
  const current: PerspectiveForm = {
    name: p.name,
    aggregation: p.aggregation ?? 'all',
    rules: p.rules ?? [],
    viewMode: p.layout?.viewMode ?? 'project',
    grouping: p.layout?.collation ?? 'none',
    sort: p.layout?.sort ?? 'none',
  };
  void c.editLongText(
    `${p.name} (JSON; changing name, viewMode, grouping, or sort opens an OmniFocus window) — ${PERSPECTIVE_HELP}`,
    JSON.stringify(current, null, 2),
    (text) => {
      const f = readForm(text);
      if (typeof f === 'string') {
        c.state.error = f;
        return;
      }
      const layoutChanged =
        f.name !== current.name ||
        f.viewMode !== current.viewMode ||
        f.grouping !== current.grouping ||
        f.sort !== current.sort;
      if (!layoutChanged || !c.backend.perspectiveInfo || !c.backend.importPerspective) {
        // Rules alone change in place through Omni Automation.
        void c.edit(
          [{ op: 'perspective.setRules', id: p.id, rules: f.rules, aggregation: f.aggregation }],
          `Rules saved for ${p.name}`
        );
        return;
      }
      // Name and layout live in the perspective's settings file; OmniFocus replaces the perspective when it is re-imported.
      c.backend
        .perspectiveInfo(p.id)
        .then((info) =>
          savePerspective(
            c,
            applyForm(info, f) as Record<string, unknown> & { uuid: string; name: string },
            `Perspective "${f.name}" saved`
          )
        )
        .catch((err: unknown) => {
          c.state.error = `Could not read ${p.name}: ${(err as Error).message}`;
          c.emit();
        });
    }
  );
}

function currentCustomPerspective(c: Controller) {
  const p = c.state.snap?.perspectives.find((x) => x.id === c.state.perspective);
  return p?.kind === 'custom' ? p : undefined;
}

function renamePerspective(c: Controller): void {
  const p = currentCustomPerspective(c);
  if (!p) return;
  c.prompt('Rename perspective', p.name, (v) => {
    if (!v.trim()) return 'Name cannot be empty';
    void c.edit([{ op: 'perspective.rename', id: p.id, name: v.trim() }], 'Perspective renamed');
  });
}

function deletePerspective(c: Controller): void {
  const p = currentCustomPerspective(c);
  if (!p) return;
  c.confirm(`Delete the perspective "${p.name}"? Its tasks stay. (y/n)`, () => {
    c.setPerspective('inbox');
    void c.edit([{ op: 'perspective.delete', id: p.id }], `Perspective "${p.name}" deleted`);
  });
}

// ── attachments ─────────────────────────────────────────────────────────────

function pickAttachment(c: Controller, title: string, then: (index: number) => void): void {
  const t = c.currentTask();
  if (!t || t.attachments.length === 0) return;
  if (t.attachments.length === 1) return then(0);
  c.pick(
    title,
    t.attachments.map((name, i) => ({ id: String(i), label: name })),
    ([i]) => then(Number(i))
  );
}

function openAttachment(c: Controller): void {
  const t = c.currentTask();
  if (!t || !c.backend.exportAttachment) return;
  pickAttachment(c, 'Open attachment', (index) => {
    c.state.message = `Opening ${t.attachments[index]}…`;
    c.backend.exportAttachment!(t.id, index)
      .then((file) => {
        c.host.openUrl(file);
        c.state.message = `Opened ${t.attachments[index]}`;
      })
      .catch((err: unknown) => {
        c.state.error = `Could not open the attachment: ${(err as Error).message}`;
      })
      .finally(() => c.emit());
  });
}

function saveAttachment(c: Controller): void {
  const t = c.currentTask();
  if (!t || !c.backend.exportAttachment) return;
  pickAttachment(c, 'Save attachment', (index) => {
    const name = t.attachments[index];
    c.prompt('Save to', join(homedir(), 'Downloads', name), (v) => {
      const dest = resolve(v.trim().replace(/^~(?=\/|$)/, homedir()));
      if (!existsSync(dirname(dest))) return `No such folder: ${dirname(dest)}`;
      c.backend.exportAttachment!(t.id, index)
        .then((file) => {
          copyFileSync(file, dest);
          c.state.message = `Saved ${dest}`;
        })
        .catch((err: unknown) => {
          c.state.error = `Could not save the attachment: ${(err as Error).message}`;
        })
        .finally(() => c.emit());
    });
  });
}

const MAX_ATTACHMENT_BYTES = 100 * 1024 * 1024;

function addAttachment(c: Controller): void {
  const t = c.currentTask();
  if (!t) return;
  c.prompt(
    'Attach file (path)',
    '',
    (v) => {
      const path = resolve(v.trim().replace(/^~(?=\/|$)/, homedir()));
      if (!v.trim()) return;
      if (!existsSync(path) || !statSync(path).isFile()) return `No such file: ${path}`;
      if (statSync(path).size > MAX_ATTACHMENT_BYTES)
        return 'Files over 100 MB are better linked (Link file…) than embedded';
      void c.edit(
        [
          {
            op: 'task.addAttachment',
            id: t.id,
            name: basename(path),
            base64: readFileSync(path).toString('base64'),
          },
        ],
        `Attached ${basename(path)}`
      );
    },
    { hint: 'the file is copied into OmniFocus and syncs with it' }
  );
}

function removeAttachment(c: Controller): void {
  const t = c.currentTask();
  if (!t) return;
  pickAttachment(c, 'Remove attachment', (index) => {
    c.confirm(`Remove "${t.attachments[index]}" from "${t.name}"? (y/n)`, () => {
      void c.edit([{ op: 'task.removeAttachment', id: t.id, index }], 'Attachment removed');
    });
  });
}

// ── places ──────────────────────────────────────────────────────────────────

function setTagLocation(c: Controller): void {
  const r = row(c);
  if (r?.kind !== 'tag') return;
  const g = c.index!.tag.get(r.id)!;
  const loc = g.location;
  const initial = loc
    ? `${loc.latitude}, ${loc.longitude}${loc.radius ? `, ${loc.radius}` : ''}; ${loc.name.split('\n')[0]}`
    : '';
  c.prompt(
    `Location of ${g.name}`,
    initial,
    (v) => {
      const text = v.trim();
      if (!text || text === 'none') {
        void c.edit([{ op: 'tag.setLocation', id: g.id, location: null }], 'Tag location cleared');
        return;
      }
      const [coords, ...nameParts] = text.split(';');
      const parts = coords.split(',').map((x) => x.trim());
      const point = parseLatLng(`${parts[0]}, ${parts[1] ?? ''}`);
      if (!point)
        return 'Use "latitude, longitude[, radius km][; name]", e.g. 32.71, -117.16, 0.5; Office';
      const radius = parts[2] ? Number(parts[2]) : (loc?.radius ?? 0.2);
      if (!(radius >= 0.1 && radius <= 10)) return 'Radius is 0.1 to 10 km';
      void c.edit(
        [
          {
            op: 'tag.setLocation',
            id: g.id,
            location: {
              ...point,
              radius,
              name: nameParts.join(';').trim() || g.name,
              trigger: loc?.trigger ?? 'arriving',
            },
          },
        ],
        'Tag location set'
      );
    },
    { hint: 'latitude, longitude[, radius km][; name] · none clears' }
  );
}

function setTagAlert(c: Controller): void {
  const r = row(c);
  if (r?.kind !== 'tag') return;
  const g = c.index!.tag.get(r.id)!;
  const loc = g.location;
  if (!loc) return;
  c.pick(
    'Notify when',
    [
      { id: 'arriving', label: 'Arriving' },
      { id: 'leaving', label: 'Leaving' },
    ],
    ([trigger]) => {
      void c.edit(
        [{ op: 'tag.setLocation', id: g.id, location: { ...loc, trigger: trigger as 'arriving' } }],
        `Alert when ${trigger}`
      );
    },
    { selected: [loc.trigger ?? 'arriving'] }
  );
}

function setMyLocation(c: Controller): void {
  const ix = c.index!;
  c.prompt(
    'My location',
    c.state.location ? `${c.state.location.latitude}, ${c.state.location.longitude}` : '',
    (v) => {
      const text = v.trim();
      if (!text || text === 'none') {
        c.state.location = null;
      } else {
        const point = parseLatLng(text);
        const tag = point
          ? undefined
          : ix.snap.tags.find((g) => g.location && g.name.toLowerCase() === text.toLowerCase());
        if (!point && !tag)
          return 'Use "latitude, longitude", or the name of a tag that has a location';
        c.state.location = point
          ? { ...point, label: text }
          : {
              latitude: tag!.location!.latitude,
              longitude: tag!.location!.longitude,
              label: tag!.name,
            };
      }
      c.backend.saveLocation?.(c.state.location);
      c.restoreCursor(null);
      c.state.message = c.state.location
        ? `Measuring from ${c.state.location.label}`
        : 'Location cleared';
    },
    { hint: 'latitude, longitude · or a tag name with a location · none clears' }
  );
}

function useMacLocation(c: Controller): void {
  if (!c.backend.deviceLocation) return;
  c.state.message = "Asking macOS for this Mac's location…";
  c.backend
    .deviceLocation(true)
    .then((loc) => {
      c.state.location = loc;
      c.backend.saveLocation?.(loc);
      c.restoreCursor(null);
      c.state.message = "Using this Mac's location";
    })
    .catch((err: unknown) => {
      c.state.error = (err as Error).message;
    })
    .finally(() => c.emit());
}

function allowCalendar(c: Controller): void {
  if (!c.backend.requestCalendarAccess) return;
  c.state.message = 'Waiting for the macOS calendar prompt…';
  c.backend
    .requestCalendarAccess()
    .then(async (access) => {
      await c.refreshCalendar();
      c.state.message =
        access === 'full'
          ? 'Calendar events now show in Forecast'
          : 'No full access: System Settings › Privacy & Security › Calendars, then Ctrl+R';
    })
    .catch((err: unknown) => {
      c.state.error = `Calendar access: ${(err as Error).message}`;
    })
    .finally(() => c.emit());
}

function convertToProject(c: Controller): void {
  const t = c.currentTask();
  if (!t || t.isProjectRoot) return;
  c.pick(`Convert "${t.name}" to a project in`, folderDestinations(c), ([dest]) => {
    void c.edit(
      [{ op: 'task.convertToProject', id: t.id, folderId: dest === 'library' ? null : dest }],
      'Converted to project',
      {
        after: (r) => {
          c.setPerspective('projects');
          selectCreated(c)(r);
        },
      }
    );
  });
}

function duplicate(c: Controller): void {
  const pid = projectId(c);
  if (pid && c.state.marked.size === 0) {
    void c.edit([{ op: 'project.duplicate', ids: [pid] }], 'Project duplicated', {
      after: selectCreated(c),
    });
    return;
  }
  const targets = c.targetTasks().filter((t) => !t.isProjectRoot);
  if (targets.length === 0) return;
  c.state.marked.clear();
  void c.edit(
    [{ op: 'task.duplicate', ids: targets.map((t) => t.id) }],
    `Duplicated ${plural(targets.length, 'item')}`,
    { after: selectCreated(c) }
  );
}

function link(c: Controller): string | null {
  const t = c.currentTask();
  return t ? `omnifocus:///task/${t.id}` : null;
}

function toggleFocus(c: Controller): void {
  const r = row(c);
  const pid = projectId(c);
  const id = pid ?? (r?.kind === 'folder' ? r.id : null);
  if (!id) {
    c.state.focus = [];
    c.state.message = 'Unfocused';
    c.restoreCursor(null);
    return;
  }
  c.state.focus = c.state.focus.includes(id)
    ? c.state.focus.filter((f) => f !== id)
    : [...c.state.focus, id];
  c.state.message = c.state.focus.length
    ? `Focused on ${c.state.focus.length === 1 ? (r?.label ?? '') : `${c.state.focus.length} items`}`
    : 'Unfocused';
  c.restoreCursor(r?.key ?? null);
}

function liveFilter(c: Controller): void {
  const vs = c.viewState();
  const before = vs.filter;
  c.prompt('Filter', before, () => undefined, {
    live: (v) => {
      vs.filter = v;
      c.state.cursor = 0;
      c.restoreCursor(null);
    },
    cancel: () => {
      vs.filter = before;
      c.restoreCursor(null);
    },
  });
}

function search(c: Controller): void {
  const previous = c.state.perspective;
  c.setPerspective('search');
  c.prompt('Search everything', c.state.search, () => undefined, {
    live: (v) => {
      c.state.search = v;
      c.state.cursor = 0;
      c.restoreCursor(null);
    },
    cancel: () => c.setPerspective(previous),
  });
}

function toggleMark(c: Controller): void {
  const t = c.currentTask();
  if (!t) return;
  if (c.state.marked.has(t.id)) c.state.marked.delete(t.id);
  else c.state.marked.add(t.id);
  c.moveCursor(1);
}

function markAll(c: Controller): void {
  for (const r of c.rows()) if (r.kind === 'task' || r.kind === 'project') c.state.marked.add(r.id);
}

function enter(c: Controller): void {
  if (inSidebar(c)) {
    c.state.pane = 'list';
    return;
  }
  if (c.state.pane === 'inspector') {
    const field = c.fields()[c.state.inspectorCursor];
    const cmd = field?.command && c.commands.find((x) => x.id === field.command);
    if (cmd && (!cmd.when || cmd.when(c))) void cmd.run(c);
    return;
  }
  const r = row(c);
  if (!r) return;
  if (r.foldable && (r.kind !== 'task' || r.folded)) {
    c.toggleFold(r);
    return;
  }
  if (r.kind === 'task' || r.kind === 'project') {
    c.state.showInspector = true;
    c.state.pane = 'inspector';
  }
}

function cyclePane(c: Controller, dir: 1 | -1): void {
  const layout = c.layout();
  const panes = (['sidebar', 'list', 'inspector'] as const).filter(
    (p) => p === 'list' || (p === 'sidebar' ? layout.sidebar : layout.inspector)
  );
  const i = panes.indexOf(c.state.pane as (typeof panes)[number]);
  c.state.pane = panes[(i + dir + panes.length) % panes.length];
}

function perspectiveItems(c: Controller): PickItem[] {
  return c.state.snap!.perspectives.map((p, i) => ({
    id: p.id,
    label: p.name,
    detail: i < 9 ? String(i + 1) : undefined,
  }));
}

export function buildCommands(_c: Controller): Command[] {
  const go = (n: number): Command => ({
    id: `perspective${n}`,
    title: `Go to perspective ${n}`,
    group: 'Go',
    keys: [String(n)],
    hidden: true,
    when: (c) => !!c.state.snap && n <= c.state.snap.perspectives.length,
    run: (c) => c.setPerspective(c.state.snap!.perspectives[n - 1].id),
  });

  const ready = (c: Controller) => !!c.state.snap;

  const list: Command[] = [
    // Navigation
    {
      id: 'down',
      title: 'Down',
      group: 'Move',
      keys: ['j', '<Down>'],
      hidden: true,
      run: (c) => c.moveCursor(1),
    },
    {
      id: 'up',
      title: 'Up',
      group: 'Move',
      keys: ['k', '<Up>'],
      hidden: true,
      run: (c) => c.moveCursor(-1),
    },
    {
      id: 'top',
      title: 'First item',
      group: 'Move',
      keys: ['g g', '<Home>'],
      hidden: true,
      run: (c) => c.jumpTo(0),
    },
    {
      id: 'bottom',
      title: 'Last item',
      group: 'Move',
      keys: ['G', '<End>'],
      hidden: true,
      run: (c) => c.jumpTo(-1),
    },
    {
      id: 'halfDown',
      title: 'Half page down',
      group: 'Move',
      keys: ['<C-d>'],
      hidden: true,
      run: (c) => c.moveCursor(Math.floor(c.listHeight() / 2)),
    },
    {
      id: 'halfUp',
      title: 'Half page up',
      group: 'Move',
      keys: ['<C-u>'],
      hidden: true,
      run: (c) => c.moveCursor(-Math.floor(c.listHeight() / 2)),
    },
    {
      id: 'pageDown',
      title: 'Page down',
      group: 'Move',
      keys: ['<PageDown>', '<C-f>'],
      hidden: true,
      run: (c) => c.moveCursor(c.listHeight()),
    },
    {
      id: 'pageUp',
      title: 'Page up',
      group: 'Move',
      keys: ['<PageUp>'],
      hidden: true,
      run: (c) => c.moveCursor(-c.listHeight()),
    },
    {
      id: 'nextPane',
      title: 'Next pane',
      group: 'Move',
      keys: ['<Tab>'],
      hidden: true,
      run: (c) => cyclePane(c, 1),
    },
    {
      id: 'prevPane',
      title: 'Previous pane',
      group: 'Move',
      keys: ['<S-Tab>'],
      hidden: true,
      run: (c) => cyclePane(c, -1),
    },
    {
      id: 'enter',
      title: 'Open / edit field',
      group: 'Move',
      keys: ['<Enter>'],
      hidden: true,
      run: enter,
    },
    {
      id: 'unfold',
      title: 'Unfold',
      group: 'View',
      keys: ['l', '<Right>'],
      hidden: true,
      when: inList,
      run: (c) => {
        const r = row(c);
        if (r?.foldable && r.folded) c.toggleFold(r, false);
        else if (r?.foldable) c.moveCursor(1);
      },
    },
    {
      id: 'fold',
      title: 'Fold / go to parent',
      group: 'View',
      keys: ['h', '<Left>'],
      hidden: true,
      when: inList,
      run: (c) => {
        const r = row(c);
        if (r?.foldable && !r.folded) c.toggleFold(r, true);
        else {
          const p = c.parentRowIndex();
          if (p >= 0) c.jumpTo(p);
        }
      },
    },
    {
      id: 'inspectorToList',
      title: 'Back to the list (from the inspector)',
      group: 'Move',
      keys: ['h', '<Left>'],
      hidden: true,
      when: (c) => c.state.pane === 'inspector',
      run: (c) => {
        c.state.pane = 'list';
      },
    },
    {
      id: 'sidebarToList',
      title: 'Into the list (from the sidebar)',
      group: 'Move',
      keys: ['l', '<Right>'],
      hidden: true,
      when: inSidebar,
      run: (c) => {
        c.state.pane = 'list';
      },
    },
    {
      id: 'toggleFold',
      title: 'Fold or unfold',
      group: 'View',
      keys: ['z'],
      when: inList,
      run: (c) => c.toggleFold(),
    },
    {
      id: 'foldAll',
      title: 'Fold or unfold everything',
      group: 'View',
      keys: ['Z'],
      when: inList,
      run: (c) => c.foldAll(),
    },
    {
      id: 'escape',
      title: 'Clear marks and filter',
      group: 'View',
      keys: ['<Esc>'],
      hidden: true,
      run: (c) => {
        if (c.state.pane !== 'list') c.state.pane = 'list';
        else if (c.state.marked.size) c.state.marked.clear();
        else if (c.viewState().filter) {
          c.viewState().filter = '';
          c.restoreCursor(c.currentRow()?.key ?? null);
        } else if (c.state.focus.length) toggleFocus(c);
      },
    },

    // Perspectives
    ...Array.from({ length: 9 }, (_, i) => go(i + 1)),
    {
      id: 'inbox',
      title: 'Go to Inbox',
      group: 'Go',
      keys: ['g i'],
      when: ready,
      run: (c) => c.setPerspective('inbox'),
    },
    {
      id: 'forecast',
      title: 'Go to Forecast',
      group: 'Go',
      keys: ['g f'],
      when: ready,
      run: (c) => c.setPerspective('forecast'),
    },
    {
      id: 'flaggedView',
      title: 'Go to Flagged',
      group: 'Go',
      keys: ['g l'],
      when: ready,
      run: (c) => c.setPerspective('flagged'),
    },
    {
      id: 'projectsView',
      title: 'Go to Projects',
      group: 'Go',
      keys: ['g p'],
      when: ready,
      run: (c) => c.setPerspective('projects'),
    },
    {
      id: 'tagsView',
      title: 'Go to Tags',
      group: 'Go',
      keys: ['g t'],
      when: ready,
      run: (c) => c.setPerspective('tags'),
    },
    {
      id: 'reviewView',
      title: 'Go to Review',
      group: 'Go',
      keys: ['g r'],
      when: ready,
      run: (c) => c.setPerspective('review'),
    },
    {
      id: 'nearbyView',
      title: 'Go to Nearby',
      group: 'Go',
      keys: ['g n'],
      when: ready,
      run: (c) => c.setPerspective('nearby'),
    },
    {
      id: 'perspective',
      title: 'Go to perspective…',
      group: 'Go',
      keys: ['g v'],
      when: ready,
      run: (c) =>
        c.pick('Perspective', perspectiveItems(c), ([id]) => c.setPerspective(id), {
          selected: [c.state.perspective],
        }),
    },
    {
      id: 'search',
      title: 'Search everything…',
      group: 'Go',
      keys: ['g s', '<C-s>'],
      when: ready,
      run: search,
    },
    {
      id: 'filter',
      title: 'Filter this view…',
      group: 'View',
      keys: ['/'],
      when: ready,
      run: liveFilter,
    },
    {
      id: 'availNext',
      title: 'Next availability filter',
      group: 'View',
      keys: ['v'],
      when: ready,
      run: (c) => {
        c.cycleAvailability(1);
        c.state.message = `Showing ${AVAILABILITY_LABEL[c.viewState().availability].toLowerCase()}`;
      },
    },
    {
      id: 'availPrev',
      title: 'Previous availability filter',
      group: 'View',
      keys: ['V'],
      when: ready,
      run: (c) => {
        c.cycleAvailability(-1);
        c.state.message = `Showing ${AVAILABILITY_LABEL[c.viewState().availability].toLowerCase()}`;
      },
    },
    {
      id: 'availability',
      title: 'Show… (availability)',
      group: 'View',
      keys: [],
      when: ready,
      run: (c) =>
        c.pick(
          'Show',
          Object.entries(AVAILABILITY_LABEL).map(([id, label]) => ({ id, label })),
          ([a]) => {
            c.viewState().availability = a as never;
            c.restoreCursor(null);
          },
          { selected: [c.viewState().availability] }
        ),
    },
    {
      id: 'focus',
      title: 'Focus on project or folder (toggle)',
      group: 'View',
      keys: ['F'],
      when: ready,
      run: toggleFocus,
    },
    {
      id: 'unfocus',
      title: 'Unfocus',
      group: 'View',
      keys: [],
      when: (c) => c.state.focus.length > 0,
      run: (c) => {
        c.state.focus = [];
        c.restoreCursor(null);
      },
    },
    {
      id: 'sidebar',
      title: 'Show or hide the sidebar',
      group: 'View',
      keys: ['<C-b>'],
      run: (c) => {
        c.state.showSidebar = !c.state.showSidebar;
        if (!c.state.showSidebar && inSidebar(c)) c.state.pane = 'list';
      },
    },
    {
      id: 'inspector',
      title: 'Show or hide the inspector',
      group: 'View',
      keys: ['i'],
      run: (c) => {
        c.state.showInspector = !c.state.showInspector;
        if (!c.state.showInspector && c.state.pane === 'inspector') c.state.pane = 'list';
      },
    },
    {
      id: 'refresh',
      title: 'Refresh from OmniFocus',
      group: 'Database',
      keys: ['<C-r>'],
      run: (c) => c.refresh(),
    },

    // Selection
    {
      id: 'mark',
      title: 'Mark or unmark (multi-select)',
      group: 'Select',
      keys: ['<Space>'],
      when: (c) => inList(c) && !!c.currentTask(),
      run: toggleMark,
    },
    {
      id: 'markAll',
      title: 'Mark everything shown',
      group: 'Select',
      keys: [],
      when: ready,
      run: markAll,
    },
    {
      id: 'unmark',
      title: 'Clear marks',
      group: 'Select',
      keys: [],
      when: (c) => c.state.marked.size > 0,
      run: (c) => c.state.marked.clear(),
    },

    // Create
    {
      id: 'capture',
      title: 'Capture to Inbox…',
      group: 'Create',
      keys: ['c'],
      when: ready,
      run: capture,
    },
    {
      id: 'newBelow',
      title: 'New item below…',
      group: 'Create',
      keys: ['o'],
      when: ready,
      run: (c) => createRelative(c, 'after'),
    },
    {
      id: 'newAbove',
      title: 'New item above…',
      group: 'Create',
      keys: ['O'],
      when: ready,
      run: (c) => createRelative(c, 'before'),
    },
    {
      id: 'newChild',
      title: 'New item inside…',
      group: 'Create',
      keys: ['a'],
      when: ready,
      run: (c) => createRelative(c, 'child'),
    },
    {
      id: 'newProject',
      title: 'New project…',
      group: 'Create',
      keys: ['g P'],
      when: ready,
      run: (c) => newSection(c, 'project', isFolder(c) ? 'inside' : 'after'),
    },
    {
      id: 'newFolder',
      title: 'New folder…',
      group: 'Create',
      keys: [],
      when: ready,
      run: (c) => newSection(c, 'folder', isFolder(c) ? 'inside' : 'after'),
    },
    {
      id: 'newTag',
      title: 'New tag…',
      group: 'Create',
      keys: [],
      when: ready,
      run: (c) => newTag(c, 'after'),
    },
    {
      id: 'duplicate',
      title: 'Duplicate',
      group: 'Create',
      keys: ['C'],
      when: hasTargets,
      run: duplicate,
    },
    {
      id: 'convertToProject',
      title: 'Convert to project…',
      group: 'Create',
      keys: [],
      when: isTask,
      run: convertToProject,
    },

    // Edit
    {
      id: 'complete',
      title: 'Complete or uncomplete',
      group: 'Edit',
      keys: ['x'],
      when: hasTargets,
      run: toggleComplete,
    },
    {
      id: 'flag',
      title: 'Flag or unflag',
      group: 'Edit',
      keys: ['f'],
      when: hasTargets,
      run: toggleFlag,
    },
    {
      id: 'rename',
      title: 'Rename…',
      group: 'Edit',
      keys: ['r'],
      when: (c) => !!row(c) && kind(c) !== 'header',
      run: rename,
    },
    {
      id: 'note',
      title: 'Edit note…',
      group: 'Edit',
      keys: ['e'],
      when: (c) => !!c.currentTask(),
      run: editNote,
    },
    {
      id: 'due',
      title: 'Set due date…',
      group: 'Edit',
      keys: ['d'],
      when: hasTargets,
      run: (c) => setDate(c, 'due'),
    },
    {
      id: 'defer',
      title: 'Set defer date…',
      group: 'Edit',
      keys: ['s'],
      when: hasTargets,
      run: (c) => setDate(c, 'defer'),
    },
    {
      id: 'planned',
      title: 'Set planned date…',
      group: 'Edit',
      keys: ['p'],
      when: hasTargets,
      run: (c) => setDate(c, 'planned'),
    },
    {
      id: 'estimate',
      title: 'Set estimated duration…',
      group: 'Edit',
      keys: ['E'],
      when: hasTargets,
      run: setEstimate,
    },
    {
      id: 'repeat',
      title: 'Set repeat…',
      group: 'Edit',
      keys: ['w'],
      when: hasTargets,
      run: setRepeat,
    },
    { id: 'tags', title: 'Set tags…', group: 'Edit', keys: ['t'], when: hasTargets, run: setTags },
    {
      id: 'move',
      title: 'Move to…',
      group: 'Edit',
      keys: ['M'],
      when: (c) => hasTargets(c) || isFolder(c) || isTag(c),
      run: moveTargets,
    },
    {
      id: 'moveUp',
      title: 'Move up',
      group: 'Edit',
      keys: ['['],
      when: (c) => !!row(c),
      run: (c) => reorder(c, -1),
    },
    {
      id: 'moveDown',
      title: 'Move down',
      group: 'Edit',
      keys: [']'],
      when: (c) => !!row(c),
      run: (c) => reorder(c, 1),
    },
    {
      id: 'indent',
      title: 'Indent (make a sub-action)',
      group: 'Edit',
      keys: ['>'],
      when: isTask,
      run: indent,
    },
    { id: 'outdent', title: 'Outdent', group: 'Edit', keys: ['<'], when: isTask, run: outdent },
    {
      id: 'drop',
      title: 'Drop or restore',
      group: 'Edit',
      keys: ['D'],
      when: (c) => hasTargets(c) || isFolder(c) || isTag(c),
      run: toggleDrop,
    },
    {
      id: 'hold',
      title: 'Put on hold or reactivate',
      group: 'Edit',
      keys: ['H'],
      when: (c) => !!projectId(c) || isTag(c),
      run: toggleHold,
    },
    {
      id: 'delete',
      title: 'Delete…',
      group: 'Edit',
      keys: ['X'],
      when: (c) => hasTargets(c) || isFolder(c) || isTag(c),
      run: deleteSelection,
    },
    {
      id: 'type',
      title: 'Change type (parallel / sequential / single actions)',
      group: 'Edit',
      keys: ['T'],
      when: (c) => !!projectId(c) || !!c.currentTask()?.childIds.length,
      run: cycleType,
    },
    {
      id: 'completedByChildren',
      title: 'Toggle complete with last action',
      group: 'Edit',
      keys: [],
      when: (c) => !!c.currentTask(),
      run: (c) => {
        const t = c.currentTask()!;
        void c.edit(
          [
            {
              op: 'task.update',
              id: t.id,
              fields: { completedByChildren: !t.completedByChildren },
            },
          ],
          t.completedByChildren ? 'Completes manually' : 'Completes with last action'
        );
      },
    },
    {
      id: 'notify',
      title: 'Add notification…',
      group: 'Edit',
      keys: ['N'],
      when: (c) => !!c.currentTask(),
      run: addNotification,
    },
    {
      id: 'unnotify',
      title: 'Remove notification…',
      group: 'Edit',
      keys: [],
      when: (c) => !!c.currentTask()?.notifications.length,
      run: removeNotification,
    },
    {
      id: 'completeOn',
      title: 'Complete on date…',
      group: 'Edit',
      keys: [],
      when: hasTargets,
      run: completeOn,
    },
    {
      id: 'dropAll',
      title: 'Drop all occurrences (stop repeating)',
      group: 'Edit',
      keys: [],
      when: (c) => !!c.currentTask()?.repetition,
      run: dropAllOccurrences,
    },
    {
      id: 'linkFile',
      title: 'Link file…',
      group: 'Edit',
      keys: [],
      when: (c) => !!c.currentTask(),
      run: linkFile,
    },
    {
      id: 'openLink',
      title: 'Open linked file',
      group: 'Other',
      keys: [],
      when: (c) => !!c.currentTask()?.linkedFileUrls.length,
      run: (c) => pickLink(c, 'Open linked file', (u) => c.host.openUrl(u)),
    },
    {
      id: 'unlinkFile',
      title: 'Remove linked file…',
      group: 'Edit',
      keys: [],
      when: (c) => !!c.currentTask()?.linkedFileUrls.length,
      run: (c) =>
        pickLink(c, 'Remove linked file', (url) => {
          const t = c.currentTask()!;
          void c.edit([{ op: 'task.unlinkFile', id: t.id, url }], 'Link removed');
        }),
    },
    {
      id: 'newPerspective',
      title: 'New perspective… (opens an OmniFocus window)',
      group: 'View',
      keys: [],
      when: (c) => !!c.backend.importPerspective,
      run: newPerspective,
    },
    {
      id: 'editPerspective',
      title: 'Edit perspective (rules, grouping, sort)…',
      group: 'View',
      keys: [],
      when: (c: Controller) => !!currentCustomPerspective(c),
      run: editPerspective,
    },
    {
      id: 'renamePerspective',
      title: 'Rename perspective…',
      group: 'View',
      keys: [],
      when: (c: Controller) => !!currentCustomPerspective(c),
      run: renamePerspective,
    },
    {
      id: 'deletePerspective',
      title: 'Delete perspective…',
      group: 'View',
      keys: [],
      when: (c: Controller) => !!currentCustomPerspective(c),
      run: deletePerspective,
    },
    {
      id: 'openAttachment',
      title: 'Open attachment',
      group: 'Other',
      keys: [],
      when: (c) => !!c.currentTask()?.attachments.length,
      run: openAttachment,
    },
    {
      id: 'saveAttachment',
      title: 'Save attachment to…',
      group: 'Other',
      keys: [],
      when: (c) => !!c.currentTask()?.attachments.length,
      run: saveAttachment,
    },
    {
      id: 'addAttachment',
      title: 'Attach file…',
      group: 'Edit',
      keys: [],
      when: (c) => !!c.currentTask(),
      run: addAttachment,
    },
    {
      id: 'removeAttachment',
      title: 'Remove attachment…',
      group: 'Edit',
      keys: [],
      when: (c) => !!c.currentTask()?.attachments.length,
      run: removeAttachment,
    },
    {
      id: 'tagLocation',
      title: 'Set tag location…',
      group: 'Tag',
      keys: [],
      when: isTag,
      run: setTagLocation,
    },
    {
      id: 'tagAlert',
      title: 'Set tag location alert (arriving / leaving)…',
      group: 'Tag',
      keys: [],
      when: (c) => isTag(c) && !!c.index?.tag.get(row(c)!.id)?.location,
      run: setTagAlert,
    },
    {
      id: 'myLocation',
      title: 'Set my location (for Nearby)…',
      group: 'View',
      keys: [],
      when: ready,
      run: setMyLocation,
    },
    {
      id: 'macLocation',
      title: "Use this Mac's location (for Nearby)",
      group: 'View',
      keys: [],
      when: (c) => !!c.backend.deviceLocation,
      run: useMacLocation,
    },
    {
      id: 'allowCalendar',
      title: 'Allow calendar access (events in Forecast)',
      group: 'View',
      keys: [],
      when: (c) => !!c.backend.requestCalendarAccess,
      run: allowCalendar,
    },

    // Projects
    {
      id: 'projectStatus',
      title: 'Set project status…',
      group: 'Project',
      keys: [],
      when: (c) => !!projectId(c),
      run: setProjectStatus,
    },
    {
      id: 'markReviewed',
      title: 'Mark reviewed',
      group: 'Project',
      keys: ['R'],
      when: (c) => !!projectId(c) || [...c.state.marked].some((id) => c.index?.project.has(id)),
      run: markReviewed,
    },
    {
      id: 'reviewInterval',
      title: 'Set review interval…',
      group: 'Project',
      keys: [],
      when: (c) => !!projectId(c),
      run: setReviewInterval,
    },
    {
      id: 'nextReview',
      title: 'Set next review date…',
      group: 'Project',
      keys: [],
      when: (c) => !!projectId(c),
      run: setNextReview,
    },

    // Tags
    {
      id: 'allowsNextAction',
      title: 'Toggle tag allows next action (waiting tag)',
      group: 'Tag',
      keys: [],
      when: isTag,
      run: (c) => {
        const g = c.index!.tag.get(row(c)!.id)!;
        void c.edit(
          [{ op: 'tag.update', id: g.id, allowsNextAction: !g.allowsNextAction }],
          g.allowsNextAction ? 'Tag blocks next actions' : 'Tag allows next actions'
        );
      },
    },
    {
      id: 'mutuallyExclusive',
      title: 'Toggle mutually exclusive child tags',
      group: 'Tag',
      keys: [],
      when: isTag,
      run: (c) => {
        const g = c.index!.tag.get(row(c)!.id)!;
        void c.edit(
          [
            {
              op: 'tag.update',
              id: g.id,
              childrenAreMutuallyExclusive: !g.childrenAreMutuallyExclusive,
            },
          ],
          'Tag updated'
        );
      },
    },

    // Database
    {
      id: 'undo',
      title: 'Undo',
      group: 'Database',
      keys: ['u'],
      when: ready,
      run: (c) => void c.edit([{ op: 'db.undo' }], 'Undo'),
    },
    {
      id: 'redo',
      title: 'Redo',
      group: 'Database',
      keys: ['U'],
      when: ready,
      run: (c) => void c.edit([{ op: 'db.redo' }], 'Redo'),
    },
    {
      id: 'cleanUp',
      title: 'Clean up (file inbox items, hide completed)',
      group: 'Database',
      keys: [],
      when: ready,
      run: (c) => void c.edit([{ op: 'db.cleanUp' }], 'Cleaned up'),
    },
    {
      id: 'sync',
      title: 'Sync now',
      group: 'Database',
      keys: ['S'],
      when: ready,
      run: (c) =>
        void c.edit([{ op: 'db.sync' }], 'Sync started', {
          after: () => setTimeout(() => void c.refresh(true), 5000),
        }),
    },

    // Other
    {
      id: 'copyLink',
      title: 'Copy OmniFocus link',
      group: 'Other',
      keys: ['y'],
      when: (c) => !!c.currentTask(),
      run: (c) => {
        const url = link(c)!;
        c.host.copy(url);
        c.state.message = `Copied ${url}`;
      },
    },
    {
      id: 'copyName',
      title: 'Copy name',
      group: 'Other',
      keys: ['Y'],
      when: (c) => !!row(c),
      run: (c) => {
        const name = row(c)!.label;
        c.host.copy(name);
        c.state.message = `Copied "${name}"`;
      },
    },
    {
      id: 'open',
      title: 'Open in OmniFocus',
      group: 'Other',
      keys: ['g o'],
      when: (c) => !!c.currentTask(),
      run: (c) => c.host.openUrl(link(c)!),
    },
    {
      id: 'palette',
      title: 'Command palette',
      group: 'Other',
      keys: ['<C-k>', ':'],
      hidden: true,
      run: (c) => {
        c.state.overlay = { kind: 'palette', query: '', cursor: 0 };
      },
    },
    {
      id: 'help',
      title: 'Keyboard shortcuts',
      group: 'Other',
      keys: ['?'],
      run: (c) => {
        c.state.overlay = { kind: 'help', scroll: 0 };
      },
    },
    {
      id: 'quit',
      title: 'Quit',
      group: 'Other',
      keys: ['q', '<C-c>'],
      run: (c) => {
        c.stop();
        c.host.quit();
      },
    },
  ];
  return list;
}
