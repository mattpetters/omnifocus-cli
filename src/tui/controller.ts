// The TUI's state machine. It owns all state and handles every key, so the
// interactive app, the headless instance, and the tests drive the same object;
// rendering is a pure function of `controller.state`.

import type { Edit, EditResult, Snapshot, SnapTask } from '../lib/snapshot.js';
import type { CalendarAccess, CalendarResult, GeoPoint } from '../lib/system.js';
import { buildCommands, type Command } from './commands.js';
import { inspectorFields } from './inspector.js';
import {
  AVAILABILITIES,
  buildIndex,
  buildView,
  defaultAvailability,
  isRemaining,
  type Availability,
  type Index,
  type Row,
  type View,
} from './model.js';

export interface Backend {
  snapshot(): Promise<Snapshot>;
  apply(edits: Edit[]): Promise<EditResult>;
  /** Calendar events for Forecast; absent backends show none. */
  calendar?(from: Date, to: Date): Promise<CalendarResult>;
  requestCalendarAccess?(): Promise<CalendarAccess>;
  deviceLocation?(ask: boolean): Promise<GeoPoint>;
  loadLocation?(): GeoPoint | null;
  saveLocation?(location: GeoPoint | null): void;
  /** Writes an embedded attachment to a temporary file and returns its path. */
  exportAttachment?(taskId: string, index: number): Promise<string>;
  perspectiveInfo?(id: string): Promise<Record<string, unknown>>;
  importPerspective?(info: Record<string, unknown> & { uuid: string; name: string }): Promise<void>;
}

export interface Host {
  /** Lends the terminal to $EDITOR; returns null when cancelled. Absent when headless, which edits in a field of its own. */
  editText?: (initial: string, title: string) => Promise<string | null>;
  openUrl(url: string): void;
  copy(text: string): void;
  quit(): void;
}

export type Pane = 'sidebar' | 'list' | 'inspector';

export interface PickItem {
  id: string;
  label: string;
  detail?: string;
  depth?: number;
}

export type Overlay =
  | {
      kind: 'prompt';
      title: string;
      value: string;
      cursor: number;
      multiline: boolean;
      hint?: string;
      /** Returns an error message to keep the prompt open. */
      submit: (value: string) => string | undefined | void;
      /** Called on every change, for fields that act as you type. */
      live?: (value: string) => void;
      cancel?: () => void;
    }
  | {
      kind: 'picker';
      title: string;
      items: PickItem[];
      query: string;
      cursor: number;
      multi: boolean;
      selected: Set<string>;
      submit: (ids: string[]) => void;
      /** Offered as the last item when the query names nothing that exists. */
      create?: { label: (query: string) => string; run: (query: string) => void };
    }
  | { kind: 'palette'; query: string; cursor: number }
  | { kind: 'confirm'; message: string; yes: () => void }
  | { kind: 'help'; scroll: number };

interface ViewState {
  availability: Availability;
  folded: Set<string>;
  cursorKey: string | null;
  filter: string;
}

export interface State {
  snap: Snapshot | null;
  calendar: CalendarResult | null;
  location: GeoPoint | null;
  loading: boolean;
  /** Labels of edits still in flight, oldest first. */
  saving: string[];
  error: string | null;
  message: string | null;
  warnings: string[];
  perspective: string;
  views: Record<string, ViewState>;
  search: string;
  focus: string[];
  pane: Pane;
  sidebarCursor: number;
  cursor: number;
  scroll: number;
  inspectorCursor: number;
  marked: Set<string>;
  showSidebar: boolean;
  showInspector: boolean;
  overlay: Overlay | null;
  pendingKeys: string[];
  width: number;
  height: number;
}

export const SIDEBAR_WIDTH = 24;
export const INSPECTOR_WIDTH = 42;
const POLL_MS = 60_000;

export class Controller {
  state: State;
  readonly commands: Command[];
  private listeners = new Set<() => void>();
  private queue: Promise<unknown> = Promise.resolve();
  private ix: Index | null = null;
  private viewCache: { snap: Snapshot; key: string; view: View } | null = null;
  private pollTimer: ReturnType<typeof setInterval> | null = null;
  private idleWaiters: (() => void)[] = [];

  constructor(
    readonly backend: Backend,
    readonly host: Host,
    opts: { width: number; height: number; now?: () => Date }
  ) {
    if (opts.now) this.now = opts.now;
    this.state = {
      snap: null,
      calendar: null,
      location: null,
      loading: false,
      saving: [],
      error: null,
      message: null,
      warnings: [],
      perspective: 'inbox',
      views: {},
      search: '',
      focus: [],
      pane: 'list',
      sidebarCursor: 0,
      cursor: 0,
      scroll: 0,
      inspectorCursor: 0,
      marked: new Set(),
      showSidebar: true,
      showInspector: true,
      overlay: null,
      pendingKeys: [],
      width: opts.width,
      height: opts.height,
    };
    this.commands = buildCommands(this);
  }

  now: () => Date = () => new Date();

  // ── lifecycle ────────────────────────────────────────────────────────────

  subscribe(fn: () => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  emit(): void {
    for (const fn of this.listeners) fn();
    if (this.isIdle()) {
      const waiters = this.idleWaiters;
      this.idleWaiters = [];
      for (const w of waiters) w();
    }
  }

  isIdle(): boolean {
    return !this.state.loading && this.state.saving.length === 0;
  }

  /** Resolves once nothing is loading or saving, or after `timeoutMs`. */
  idle(timeoutMs = 15_000): Promise<boolean> {
    if (this.isIdle()) return Promise.resolve(true);
    return new Promise((resolve) => {
      const timer = setTimeout(() => resolve(false), timeoutMs);
      this.idleWaiters.push(() => {
        clearTimeout(timer);
        resolve(true);
      });
    });
  }

  startPolling(): void {
    this.pollTimer = setInterval(() => {
      if (this.isIdle()) void this.refresh(true);
    }, POLL_MS);
    this.pollTimer.unref?.();
  }

  stop(): void {
    if (this.pollTimer) clearInterval(this.pollTimer);
  }

  resize(width: number, height: number): void {
    this.state.width = width;
    this.state.height = height;
    this.clampCursor();
    this.emit();
  }

  async refresh(quiet = false): Promise<void> {
    this.state.loading = true;
    if (!quiet) this.state.message = 'Loading…';
    this.emit();
    try {
      if (!this.state.location) this.state.location = this.backend.loadLocation?.() ?? null;
      const [snap] = await Promise.all([this.backend.snapshot(), this.refreshCalendar()]);
      this.setSnapshot(snap);
      if (!quiet) this.state.message = null;
      this.state.error = null;
    } catch (err) {
      this.state.error = `Could not read OmniFocus: ${errorText(err)}`;
    } finally {
      this.state.loading = false;
      this.emit();
    }
  }

  /** Reads the next week of calendar events; failures leave Forecast without events rather than failing the load. */
  async refreshCalendar(): Promise<void> {
    if (!this.backend.calendar) return;
    const from = new Date(this.now());
    from.setHours(0, 0, 0, 0);
    const to = new Date(from.getTime() + 7 * 86_400_000);
    try {
      this.state.calendar = await this.backend.calendar(from, to);
    } catch {
      this.state.calendar = { access: 'denied', events: [] };
    }
    this.viewCache = null;
  }

  setSnapshot(snap: Snapshot): void {
    const key = this.currentRow()?.key ?? null;
    this.state.snap = snap;
    this.ix = buildIndex(snap);
    this.viewCache = null;
    for (const id of this.state.marked) if (!this.ix.task.has(id)) this.state.marked.delete(id);
    this.state.focus = this.state.focus.filter(
      (id) => this.ix!.project.has(id) || this.ix!.folder.has(id)
    );
    this.restoreCursor(key);
  }

  // ── derived data ─────────────────────────────────────────────────────────

  get index(): Index | null {
    return this.ix;
  }

  viewState(perspective = this.state.perspective): ViewState {
    let v = this.state.views[perspective];
    if (!v) {
      v = {
        availability: defaultAvailability(perspective),
        folded: new Set(),
        cursorKey: null,
        filter: '',
      };
      this.state.views[perspective] = v;
    }
    return v;
  }

  view(): View {
    const snap = this.state.snap;
    if (!snap || !this.ix) return { title: 'OmniFocus', rows: [], warnings: [] };
    const vs = this.viewState();
    const now = this.now();
    const key = JSON.stringify([
      this.state.perspective,
      vs.availability,
      vs.filter,
      this.state.search,
      this.state.focus,
      [...vs.folded],
      now.toDateString(),
      this.state.location,
      this.state.calendar?.access,
      this.state.calendar?.events.length,
    ]);
    if (this.viewCache?.snap === snap && this.viewCache.key === key) return this.viewCache.view;
    const view = buildView(this.ix, {
      perspective: this.state.perspective,
      availability: vs.availability,
      filter: vs.filter,
      search: this.state.search,
      focus: this.state.focus,
      folded: vs.folded,
      now,
      calendar: this.state.calendar,
      location: this.state.location,
    });
    this.viewCache = { snap, key, view };
    return view;
  }

  rows(): Row[] {
    return this.view().rows;
  }

  currentRow(): Row | undefined {
    const row = this.rows()[this.state.cursor];
    return row && row.kind !== 'empty' && row.kind !== 'note' ? row : undefined;
  }

  currentTask(): SnapTask | undefined {
    const row = this.currentRow();
    if (!row || !this.ix) return undefined;
    if (row.kind === 'task' || row.kind === 'project') return this.ix.task.get(row.id);
    return undefined;
  }

  /** Marked tasks, or the task (or project root) under the cursor. */
  targetTasks(): SnapTask[] {
    if (!this.ix) return [];
    if (this.state.marked.size > 0) {
      return [...this.state.marked]
        .map((id) => this.ix!.task.get(id))
        .filter((t): t is SnapTask => !!t);
    }
    const t = this.currentTask();
    return t ? [t] : [];
  }

  listHeight(): number {
    return Math.max(1, this.state.height - 2);
  }

  layout(): { sidebar: number; inspector: number; list: number } {
    const { width, showSidebar, showInspector } = this.state;
    const sidebar = showSidebar && width >= 60 ? SIDEBAR_WIDTH : 0;
    const inspector = showInspector && width >= 100 ? INSPECTOR_WIDTH : 0;
    return {
      sidebar,
      inspector,
      list: Math.max(10, width - sidebar - inspector - (sidebar ? 1 : 0) - (inspector ? 1 : 0)),
    };
  }

  /** Commands that apply where the cursor is. */
  available(): Command[] {
    return this.commands.filter((c) => !c.when || c.when(this));
  }

  // ── cursor & navigation ──────────────────────────────────────────────────

  setPerspective(id: string): void {
    this.viewState().cursorKey = this.currentRow()?.key ?? null;
    this.state.perspective = id;
    this.state.marked.clear();
    this.state.warnings = [];
    const idx = this.state.snap?.perspectives.findIndex((p) => p.id === id) ?? -1;
    if (idx >= 0) this.state.sidebarCursor = idx;
    this.state.cursor = 0;
    this.state.scroll = 0;
    this.restoreCursor(this.viewState().cursorKey);
    this.state.warnings = this.view().warnings;
  }

  restoreCursor(key: string | null): void {
    const rows = this.rows();
    if (key) {
      const idx = rows.findIndex((r) => r.key === key);
      if (idx >= 0) this.state.cursor = idx;
    }
    this.clampCursor();
  }

  clampCursor(): void {
    const rows = this.rows();
    const s = this.state;
    s.cursor = Math.max(0, Math.min(s.cursor, rows.length - 1));
    // Headers are not selectable when something else is.
    // Notes are explanations, never a cursor stop.
    if (rows[s.cursor]?.kind === 'note') {
      const next = rows.findIndex((r, i) => i > s.cursor && r.kind !== 'note');
      if (next >= 0) s.cursor = next;
    }
    if (rows[s.cursor]?.kind === 'header' && rows.some((r) => r.kind !== 'header')) {
      const next = rows.findIndex((r, i) => i > s.cursor && r.kind !== 'header');
      if (next >= 0 && rows[s.cursor + 1]?.kind !== 'header') s.cursor = next;
    }
    const h = this.listHeight();
    if (s.cursor < s.scroll) s.scroll = s.cursor;
    if (s.cursor >= s.scroll + h) s.scroll = s.cursor - h + 1;
    s.scroll = Math.max(0, Math.min(s.scroll, Math.max(0, rows.length - h)));
    s.inspectorCursor = Math.min(s.inspectorCursor, Math.max(0, this.fields().length - 1));
  }

  moveCursor(delta: number): void {
    const s = this.state;
    if (s.pane === 'sidebar') {
      const n = s.snap?.perspectives.length ?? 0;
      if (n === 0) return;
      s.sidebarCursor = Math.max(0, Math.min(n - 1, s.sidebarCursor + delta));
      this.setPerspective(s.snap!.perspectives[s.sidebarCursor].id);
      return;
    }
    if (s.pane === 'inspector') {
      s.inspectorCursor = Math.max(
        0,
        Math.min(this.fields().length - 1, s.inspectorCursor + delta)
      );
      return;
    }
    const rows = this.rows();
    let next = Math.max(0, Math.min(rows.length - 1, s.cursor + delta));
    // Step over notes in the direction of travel.
    const step = delta < 0 ? -1 : 1;
    while (rows[next]?.kind === 'note' && next + step >= 0 && next + step < rows.length)
      next += step;
    if (rows[next]?.kind !== 'note') s.cursor = next;
    this.clampCursor();
  }

  jumpTo(index: number): void {
    if (this.state.pane === 'sidebar') {
      this.moveCursor(index - this.state.sidebarCursor);
      return;
    }
    this.state.cursor = index < 0 ? this.rows().length - 1 : index;
    this.clampCursor();
  }

  /** Puts the cursor on an object wherever it shows in the current view. */
  selectObject(id: string): boolean {
    const idx = this.rows().findIndex((r) => r.id === id && r.kind !== 'header');
    if (idx < 0) return false;
    this.state.cursor = idx;
    this.clampCursor();
    return true;
  }

  toggleFold(row: Row | undefined = this.currentRow(), fold?: boolean): void {
    if (!row || !row.foldable) return;
    const folded = this.viewState().folded;
    // Review starts projects folded, so its fold set records the opposite.
    const inverted = this.state.perspective === 'review' && row.kind === 'project';
    const isFolded = row.folded;
    const want = fold ?? !isFolded;
    if (want === isFolded) return;
    if (want !== inverted) folded.add(row.key);
    else folded.delete(row.key);
    this.viewCache = null;
    this.restoreCursor(row.key);
  }

  foldAll(): void {
    const rows = this.rows();
    const anyOpen = rows.some((r) => r.foldable && !r.folded);
    const vs = this.viewState();
    vs.folded = new Set();
    if (anyOpen) {
      // Fold top-level foldables; children of folded rows stay hidden anyway.
      for (const r of rows)
        if (
          r.foldable &&
          (r.depth === 0 || (this.state.perspective === 'review' && r.kind === 'header'))
        )
          vs.folded.add(r.key);
    }
    this.viewCache = null;
    this.state.cursor = 0;
    this.clampCursor();
  }

  parentRowIndex(): number {
    const rows = this.rows();
    const row = rows[this.state.cursor];
    if (!row) return -1;
    for (let i = this.state.cursor - 1; i >= 0; i--) if (rows[i].depth < row.depth) return i;
    return -1;
  }

  cycleAvailability(delta: number): void {
    const vs = this.viewState();
    const i = AVAILABILITIES.indexOf(vs.availability);
    vs.availability = AVAILABILITIES[(i + delta + AVAILABILITIES.length) % AVAILABILITIES.length];
    this.restoreCursor(this.currentRow()?.key ?? null);
  }

  fields() {
    return this.ix ? inspectorFields(this, this.currentRow()) : [];
  }

  // ── overlays ─────────────────────────────────────────────────────────────

  prompt(
    title: string,
    initial: string,
    submit: (v: string) => string | undefined | void,
    opts: {
      hint?: string;
      multiline?: boolean;
      live?: (v: string) => void;
      cancel?: () => void;
    } = {}
  ): void {
    this.state.overlay = {
      kind: 'prompt',
      title,
      value: initial,
      cursor: initial.length,
      multiline: !!opts.multiline,
      hint: opts.hint,
      submit,
      live: opts.live,
      cancel: opts.cancel,
    };
  }

  pick(
    title: string,
    items: PickItem[],
    submit: (ids: string[]) => void,
    opts: {
      multi?: boolean;
      selected?: string[];
      create?: { label: (q: string) => string; run: (q: string) => void };
    } = {}
  ): void {
    const selected = new Set(opts.selected ?? []);
    const first = opts.multi
      ? 0
      : Math.max(
          0,
          items.findIndex((i) => selected.has(i.id))
        );
    this.state.overlay = {
      kind: 'picker',
      title,
      items,
      query: '',
      cursor: first,
      multi: !!opts.multi,
      selected,
      submit,
      create: opts.create,
    };
  }

  confirm(message: string, yes: () => void): void {
    this.state.overlay = { kind: 'confirm', message, yes };
  }

  /** Long text: $EDITOR when the host has a terminal to lend, else a multi-line field. */
  async editLongText(title: string, initial: string, save: (text: string) => void): Promise<void> {
    if (this.host.editText) {
      const text = await this.host.editText(initial, title);
      if (text !== null && text !== initial) save(text);
      this.emit();
      return;
    }
    this.prompt(title, initial, (v) => save(v), {
      multiline: true,
      hint: 'Ctrl+S save · Esc cancel',
    });
    this.emit();
  }

  pickerMatches(o: Extract<Overlay, { kind: 'picker' }>): PickItem[] {
    const q = o.query.toLowerCase();
    return q
      ? o.items.filter((i) => fuzzy(i.label, q) || (i.detail && fuzzy(i.detail, q)))
      : o.items;
  }

  paletteMatches(
    query: string
  ): { command?: Command; jump?: { id: string; label: string; detail: string } }[] {
    const q = query.trim().toLowerCase();
    const commandsOnly = q.startsWith('>');
    const cq = commandsOnly ? q.slice(1).trim() : q;
    const cmds = this.available()
      .filter((c) => !c.hidden)
      .map((command) => ({ command, score: cq ? matchScore(command.title, cq) : 0 }))
      .filter((m) => m.score >= 0)
      .sort((a, b) => a.score - b.score)
      .map(({ command }) => ({ command }));
    if (commandsOnly || !q || !this.ix) return cmds;
    const jumps: { jump: { id: string; label: string; detail: string } }[] = [];
    for (const p of this.state.snap!.perspectives) {
      if (fuzzy(p.name, q))
        jumps.push({ jump: { id: `perspective:${p.id}`, label: p.name, detail: 'perspective' } });
    }
    for (const t of this.state.snap!.tasks) {
      if (jumps.length > 60) break;
      if (t.name.toLowerCase().includes(q) && isRemaining(t)) {
        jumps.push({
          jump: {
            id: `${t.isProjectRoot ? 'project' : 'task'}:${t.id}`,
            label: t.name,
            detail: t.isProjectRoot ? 'project' : 'task',
          },
        });
      }
    }
    for (const g of this.state.snap!.tags) {
      if (g.name.toLowerCase().includes(q))
        jumps.push({ jump: { id: `tag:${g.id}`, label: g.name, detail: 'tag' } });
    }
    for (const f of this.state.snap!.folders) {
      if (f.name.toLowerCase().includes(q))
        jumps.push({ jump: { id: `folder:${f.id}`, label: f.name, detail: 'folder' } });
    }
    return [...cmds, ...jumps];
  }

  /** Opens an object: switches to the perspective that shows it and selects it. */
  reveal(kind: string, id: string): void {
    const ix = this.ix;
    if (!ix) return;
    if (kind === 'perspective') {
      this.setPerspective(id);
      return;
    }
    if (kind === 'tag') {
      this.setPerspective('tags');
      this.viewState().filter = '';
    } else if (kind === 'task') {
      const t = ix.task.get(id);
      this.setPerspective(t?.inInbox ? 'inbox' : 'projects');
    } else {
      this.setPerspective('projects');
    }
    const vs = this.viewState();
    vs.filter = '';
    if (!this.selectObject(id)) {
      // Not visible under the current availability: show everything, then unfold its ancestors.
      vs.availability = 'all';
      this.unfoldAncestors(kind, id);
      this.viewCache = null;
      this.selectObject(id);
    } else {
      this.unfoldAncestors(kind, id);
      this.viewCache = null;
      this.selectObject(id);
    }
  }

  private unfoldAncestors(kind: string, id: string): void {
    const ix = this.ix!;
    const folded = this.viewState().folded;
    if (kind === 'task') {
      let t = ix.task.get(id);
      while (t?.parentId) {
        const parent = ix.task.get(t.parentId)!;
        folded.delete(parent.isProjectRoot ? `p:${parent.id}` : `t:${parent.id}`);
        t = parent;
      }
      if (t?.isProjectRoot) id = t.id;
      else return;
    }
    if (kind === 'tag') {
      let g = ix.tag.get(id);
      while (g?.parentId) {
        folded.delete(`g:${g.parentId}`);
        g = ix.tag.get(g.parentId);
      }
      return;
    }
    let folderId = ix.project.get(id)?.folderId ?? ix.folder.get(id)?.parentId ?? null;
    while (folderId) {
      folded.delete(`f:${folderId}`);
      folderId = ix.folder.get(folderId)?.parentId ?? null;
    }
  }

  // ── edits ────────────────────────────────────────────────────────────────

  /**
   * Queues edits behind any in flight. `optimistic` patches the local snapshot
   * at once so the screen reacts before OmniFocus answers; the snapshot that
   * comes back replaces it either way.
   */
  edit(
    edits: Edit[],
    label: string,
    opts: { optimistic?: (snap: Snapshot) => void; after?: (r: EditResult) => void } = {}
  ): Promise<void> {
    if (edits.length === 0) return Promise.resolve();
    if (opts.optimistic && this.state.snap) {
      const copy = structuredClone(this.state.snap);
      opts.optimistic(copy);
      this.setSnapshot(copy);
    }
    this.state.saving.push(label);
    this.state.error = null;
    this.emit();
    const run = this.queue.then(async () => {
      try {
        const result = await this.backend.apply(edits);
        this.setSnapshot(result.snapshot);
        if (result.error) this.state.error = `${label} failed: ${result.error}`;
        else this.state.message = `${label} ✓`;
        opts.after?.(result);
      } catch (err) {
        // Reload first: the optimistic patch may be wrong, and a successful reload clears errors.
        await this.refresh(true);
        this.state.error = `${label} failed: ${errorText(err)}`;
      } finally {
        this.state.saving.splice(this.state.saving.indexOf(label), 1);
        this.emit();
      }
    });
    this.queue = run;
    return run;
  }

  // ── input ────────────────────────────────────────────────────────────────

  press(key: string): void {
    this.state.message = this.state.saving.length ? this.state.message : null;
    const o = this.state.overlay;
    if (o) this.pressOverlay(o, key);
    else this.pressMain(key);
    this.emit();
  }

  /** Text typed into the focused field; outside a field each character is a key press. */
  type(text: string): void {
    const o = this.state.overlay;
    if (o && (o.kind === 'prompt' || o.kind === 'picker' || o.kind === 'palette')) {
      this.insertText(o, text);
      if (o.kind === 'prompt') o.live?.(o.value);
      this.emit();
      return;
    }
    for (const ch of text) this.press(ch === ' ' ? '<Space>' : ch);
  }

  runByTitle(title: string): string | null {
    const t = title.toLowerCase().replace(/…$/, '').trim();
    const avail = this.available();
    const exact = avail.find((c) => c.title.toLowerCase().replace(/…$/, '') === t);
    const partial = avail.filter((c) => c.title.toLowerCase().includes(t));
    const cmd = exact ?? (partial.length === 1 ? partial[0] : undefined);
    if (!cmd) {
      return partial.length > 1
        ? `"${title}" matches several commands: ${partial.map((c) => c.title).join(', ')}`
        : `No command "${title}" here`;
    }
    this.state.overlay = null;
    void cmd.run(this);
    this.emit();
    return null;
  }

  private pressMain(key: string): void {
    const seq = [...this.state.pendingKeys, key];
    const avail = this.available();
    const exact = avail.find((c) => c.keys.some((k) => sameSeq(splitKeys(k), seq)));
    if (exact) {
      this.state.pendingKeys = [];
      void exact.run(this);
      return;
    }
    const prefix = avail.some((c) => c.keys.some((k) => startsWith(splitKeys(k), seq)));
    if (prefix) {
      this.state.pendingKeys = seq;
      return;
    }
    this.state.pendingKeys = [];
    if (seq.length > 1) this.pressMain(key);
  }

  private pressOverlay(o: Overlay, key: string): void {
    switch (o.kind) {
      case 'help':
        if (key === 'j' || key === '<Down>') o.scroll++;
        else if (key === 'k' || key === '<Up>') o.scroll = Math.max(0, o.scroll - 1);
        else if (key === '<C-d>' || key === '<PageDown>') o.scroll += 10;
        else if (key === '<C-u>' || key === '<PageUp>') o.scroll = Math.max(0, o.scroll - 10);
        else this.state.overlay = null;
        return;
      case 'confirm':
        this.state.overlay = null;
        if (key === 'y' || key === 'Y' || key === '<Enter>') o.yes();
        return;
      case 'prompt':
        return this.pressPrompt(o, key);
      case 'picker':
        return this.pressPicker(o, key);
      case 'palette':
        return this.pressPalette(o, key);
    }
  }

  private pressPrompt(o: Extract<Overlay, { kind: 'prompt' }>, key: string): void {
    if (key === '<Esc>' || key === '<C-c>') {
      this.state.overlay = null;
      o.cancel?.();
      return;
    }
    const submit = (!o.multiline && key === '<Enter>') || key === '<C-s>';
    if (submit) {
      this.state.overlay = null;
      // Cleared first so a submit handler can report its own error.
      this.state.error = null;
      const err = o.submit(o.value);
      if (typeof err === 'string') {
        this.state.overlay = o;
        this.state.error = err;
      }
      return;
    }
    const before = o.value;
    if (key === '<Enter>') this.insertText(o, '\n');
    else this.editField(o, key);
    if (o.value !== before) o.live?.(o.value);
  }

  private pressPicker(o: Extract<Overlay, { kind: 'picker' }>, key: string): void {
    const matches = this.pickerMatches(o);
    const createRow =
      o.create &&
      o.query.trim() &&
      !o.items.some((i) => i.label.toLowerCase() === o.query.trim().toLowerCase());
    const total = matches.length + (createRow ? 1 : 0);
    if (key === '<Esc>' || key === '<C-c>') {
      this.state.overlay = null;
      return;
    }
    if (key === '<Down>' || key === '<C-n>' || (key === 'j' && !o.query))
      o.cursor = Math.min(total - 1, o.cursor + 1);
    else if (key === '<Up>' || key === '<C-p>' || (key === 'k' && !o.query))
      o.cursor = Math.max(0, o.cursor - 1);
    else if (key === '<Tab>' || (key === '<Space>' && o.multi && !o.query)) {
      const item = matches[o.cursor];
      if (o.multi && item) {
        if (o.selected.has(item.id)) o.selected.delete(item.id);
        else o.selected.add(item.id);
      }
    } else if (key === '<Enter>') {
      if (createRow && o.cursor === matches.length) {
        this.state.overlay = null;
        o.create!.run(o.query.trim());
        return;
      }
      const item = matches[o.cursor];
      this.state.overlay = null;
      if (o.multi) o.submit([...o.selected]);
      else if (item) o.submit([item.id]);
    } else if (/^[1-9]$/.test(key) && !o.query && !o.multi) {
      const item = matches[Number(key) - 1];
      if (item) {
        this.state.overlay = null;
        o.submit([item.id]);
      }
    } else if (this.editField(o, key)) {
      o.cursor = 0;
    }
  }

  private pressPalette(o: Extract<Overlay, { kind: 'palette' }>, key: string): void {
    const matches = this.paletteMatches(o.query);
    if (key === '<Esc>' || key === '<C-c>' || (key === '<BS>' && !o.query)) {
      this.state.overlay = null;
      return;
    }
    if (key === '<Down>' || key === '<C-n>') o.cursor = Math.min(matches.length - 1, o.cursor + 1);
    else if (key === '<Up>' || key === '<C-p>') o.cursor = Math.max(0, o.cursor - 1);
    else if (key === '<Enter>') {
      const m = matches[o.cursor];
      this.state.overlay = null;
      if (m?.command) void m.command.run(this);
      else if (m?.jump) {
        const [kind, ...rest] = m.jump.id.split(':');
        this.reveal(kind, rest.join(':'));
      }
    } else if (this.editField(o, key)) {
      o.cursor = 0;
    }
  }

  private insertText(
    o: { value?: string; query?: string; cursor?: number; kind: string },
    text: string
  ): void {
    if (o.kind === 'prompt') {
      const p = o as Extract<Overlay, { kind: 'prompt' }>;
      const clean = p.multiline ? text : text.replace(/\r?\n/g, ' ');
      p.value = p.value.slice(0, p.cursor) + clean + p.value.slice(p.cursor);
      p.cursor += clean.length;
    } else {
      const q = o as { query: string; cursor: number };
      q.query += text.replace(/\r?\n/g, ' ');
      q.cursor = 0;
    }
  }

  /** Line editing shared by prompts, pickers, and the palette. Returns true when the key was handled. */
  private editField(o: Overlay, key: string): boolean {
    if (o.kind === 'prompt') {
      const v = o.value;
      const c = o.cursor;
      switch (key) {
        case '<BS>':
          if (c > 0) {
            o.value = v.slice(0, c - 1) + v.slice(c);
            o.cursor--;
          }
          return true;
        case '<Del>':
          o.value = v.slice(0, c) + v.slice(c + 1);
          return true;
        case '<Left>':
          o.cursor = Math.max(0, c - 1);
          return true;
        case '<Right>':
          o.cursor = Math.min(v.length, c + 1);
          return true;
        case '<Home>':
        case '<C-a>':
          o.cursor = 0;
          return true;
        case '<End>':
        case '<C-e>':
          o.cursor = v.length;
          return true;
        case '<C-u>':
          o.value = v.slice(c);
          o.cursor = 0;
          return true;
        case '<C-k>':
          o.value = v.slice(0, c);
          return true;
        case '<C-w>': {
          const start = v.slice(0, c).replace(/\S+\s*$/, '').length;
          o.value = v.slice(0, start) + v.slice(c);
          o.cursor = start;
          return true;
        }
      }
      const ch = printable(key);
      if (ch === null) return false;
      this.insertText(o, ch);
      return true;
    }
    if (o.kind === 'picker' || o.kind === 'palette') {
      if (key === '<BS>') {
        o.query = o.query.slice(0, -1);
        return true;
      }
      if (key === '<C-u>' || key === '<C-w>') {
        o.query = '';
        return true;
      }
      const ch = printable(key);
      if (ch === null) return false;
      o.query += ch;
      return true;
    }
    return false;
  }
}

function printable(key: string): string | null {
  if (key === '<Space>') return ' ';
  if (key.startsWith('<') && key.length > 1 && key.endsWith('>')) return null;
  return key;
}

/** `gg<Enter><C-k>` → ['g', 'g', '<Enter>', '<C-k>']; whitespace between keys is ignored. */
export function splitKeys(spec: string): string[] {
  const out: string[] = [];
  const re = /<[^<>\s]+>|\S/g;
  for (const m of spec.matchAll(re)) out.push(m[0]);
  return out;
}

function sameSeq(a: string[], b: string[]): boolean {
  return a.length === b.length && a.every((k, i) => k === b[i]);
}

function startsWith(full: string[], prefix: string[]): boolean {
  return full.length > prefix.length && prefix.every((k, i) => k === full[i]);
}

/** Letters in order: `cs` finds "Change status". */
/** Lower is better: 0 prefix, 1 word start, 2 substring, 3 letters in order, -1 no match. */
export function matchScore(text: string, query: string): number {
  const t = text.toLowerCase();
  const q = query.toLowerCase();
  if (t.startsWith(q)) return 0;
  if (t.includes(` ${q}`)) return 1;
  if (t.includes(q)) return 2;
  return fuzzy(t, q) ? 3 : -1;
}

export function fuzzy(text: string, query: string): boolean {
  const t = text.toLowerCase();
  if (t.includes(query)) return true;
  let i = 0;
  for (const ch of query) {
    if (ch === ' ') continue;
    i = t.indexOf(ch, i);
    if (i < 0) return false;
    i++;
  }
  return true;
}

export function errorText(err: unknown): string {
  const e = err as { stderr?: string; message?: string };
  const raw = (e?.stderr || e?.message || String(err)).trim();
  // osascript prefixes errors with "execution error: Error: …"; keep the meaningful tail.
  const m = raw.match(/Error: (.*?)(?: \(-?\d+\))?$/m);
  return (m ? m[1] : raw).split('\n')[0];
}
