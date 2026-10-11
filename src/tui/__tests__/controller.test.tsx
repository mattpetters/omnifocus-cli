import { afterAll, beforeEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Edit, Snapshot } from '../../lib/snapshot.js';
import { renderFrame } from '../app.js';
import { sendControl } from '../client.js';
import { serveControl } from '../control.js';
import { Controller, splitKeys, type Host } from '../controller.js';
import { cellWidth } from '../view.js';
import { fixtureSnapshot, NOW } from './fixture.js';

let edits: Edit[][] = [];
let copied: string[] = [];
let opened: string[] = [];
let imported: Record<string, unknown>[] = [];
let savedLocation: unknown = 'unset';
let snap: Snapshot;

function make(width = 120, height = 30): Controller {
  const host: Host = { openUrl: (u) => opened.push(u), copy: (t) => copied.push(t), quit: () => {} };
  return new Controller(
    {
      snapshot: async () => structuredClone(snap),
      apply: async (batch) => {
        edits.push(batch);
        return { error: null, created: batch.map(() => ['new1']), snapshot: structuredClone(snap) };
      },
      calendar: async () => ({ access: 'writeOnly', events: [] }),
      saveLocation: (l) => {
        savedLocation = l;
      },
      exportAttachment: async (taskId, index) => `/tmp/${taskId}-${index}`,
      perspectiveInfo: async () => ({ uuid: 'errandsP', name: 'Errands Now', iconNameInBundle: 'keep-me', viewState: { viewMode: 'project', viewModeState: { project: { collation: 'none', sidebarFilter: 'x' } } } }),
      importPerspective: async (info) => {
        imported.push(info);
        snap.perspectives.push({ id: info.uuid, name: info.name, kind: 'custom', rules: [], aggregation: null, layout: null, color: null });
      },
    },
    host,
    { width, height, now: () => NOW }
  );
}

async function ready(width?: number, height?: number): Promise<Controller> {
  const c = make(width, height);
  await c.refresh();
  return c;
}

function press(c: Controller, keys: string): void {
  for (const k of splitKeys(keys)) c.press(k);
}

const frame = (c: Controller) => renderFrame(c).join('\n');
const selected = (c: Controller) => c.currentRow()?.label;

beforeEach(() => {
  edits = [];
  copied = [];
  opened = [];
  imported = [];
  savedLocation = 'unset';
  snap = fixtureSnapshot();
});

describe('navigation and rendering', () => {
  test('opens on the inbox with the sidebar, list, and inspector', async () => {
    const c = await ready();
    const f = frame(c);
    expect(f).toContain('OmniFocus');
    expect(f).toContain('1 ▣ Inbox');
    expect(f).toContain('Call dentist');
    expect(f).toContain('Overdue'); // inspector status of the selected task
    expect(selected(c)).toBe('Call dentist');
  });

  test('every frame line fits the terminal exactly', async () => {
    for (const [w, h] of [
      [120, 30],
      [80, 24],
      [60, 15],
      [200, 50],
    ]) {
      const c = await ready(w, h);
      for (const keys of ['', '4', '4jjj', '2', '5', '<C-k>', '?', 'dtom']) {
        press(c, keys);
        const lines = renderFrame(c);
        expect(lines.length).toBe(h);
        for (const line of lines) expect(cellWidth(line)).toBeLessThanOrEqual(w);
        // Ink marks a pane line it had to cut with "…"; fixture rows fit, so none should be cut at wide sizes.
        if (w >= 120 && keys !== '?') expect(lines.filter((l) => /…\s*│/.test(l))).toEqual([]);
        press(c, '<Esc><Esc>');
      }
    }
  });

  test('number keys and g-sequences switch perspectives', async () => {
    const c = await ready();
    press(c, '4');
    expect(c.state.perspective).toBe('projects');
    press(c, 'gf');
    expect(c.state.perspective).toBe('forecast');
    press(c, 'gr');
    expect(c.state.perspective).toBe('review');
  });

  test('j/k, gg/G, folding with h/l and z', async () => {
    const c = await ready();
    press(c, '4');
    expect(selected(c)).toBe('Work');
    press(c, 'jj');
    expect(selected(c)).toBe('Write spec');
    press(c, 'h'); // folds Write spec
    expect(c.rows().map((r) => r.label)).not.toContain('Draft');
    press(c, 'l');
    expect(c.rows().map((r) => r.label)).toContain('Draft');
    press(c, 'G');
    expect(selected(c)).toBe('Buy milk');
    press(c, 'gg');
    expect(selected(c)).toBe('Work');
    press(c, 'Z');
    expect(c.rows().map((r) => r.label)).toEqual(['Work', 'Home']);
  });

  test('v cycles availability and remembers it per perspective', async () => {
    const c = await ready();
    press(c, 'v');
    expect(c.viewState().availability).toBe('available');
    expect(c.rows().map((r) => r.label)).toEqual(['Call dentist']);
    press(c, '4');
    expect(c.viewState().availability).toBe('remaining');
    press(c, '1');
    expect(c.viewState().availability).toBe('available');
  });

  test('Tab moves between panes; Enter in the inspector edits the field', async () => {
    const c = await ready();
    press(c, '<Tab>');
    expect(c.state.pane).toBe('inspector');
    press(c, '<S-Tab><S-Tab>');
    expect(c.state.pane).toBe('sidebar');
    press(c, 'j');
    expect(c.state.perspective).toBe('forecast');
    press(c, '<Enter>');
    expect(c.state.pane).toBe('list');
    press(c, '1<Tab>');
    const due = c.fields().findIndex((f) => f.label === 'Due');
    press(c, 'j'.repeat(due));
    press(c, '<Enter>');
    expect(c.state.overlay?.kind).toBe('prompt');
  });

  test('live filter narrows the view and Esc restores it', async () => {
    const c = await ready();
    press(c, '4/');
    c.type('draft');
    expect(c.rows().map((r) => r.label)).toEqual(['Work', 'Launch', 'Write spec', 'Draft', 'Review draft']);
    press(c, '<Esc>');
    expect(c.rows().length).toBeGreaterThan(5);
    press(c, '/');
    c.type('milk');
    press(c, '<Enter>');
    expect(c.rows().map((r) => r.label)).toEqual(['Home', 'Buy milk']);
    expect(frame(c)).toContain('/milk');
  });

  test('search spans the database', async () => {
    const c = await ready();
    press(c, 'gs');
    c.type('milk');
    press(c, '<Enter>');
    expect(c.state.perspective).toBe('search');
    expect(c.rows().map((r) => r.label)).toEqual(['Tasks', 'Buy milk']);
  });
});

describe('editing', () => {
  test('x completes with an optimistic update', async () => {
    const c = await ready();
    press(c, 'x');
    expect(c.index!.task.get('call')!.completed).toBe(true);
    await c.idle();
    expect(edits).toEqual([[{ op: 'task.complete', id: 'call' }]]);
  });

  test('x on a project completes the project', async () => {
    const c = await ready();
    press(c, '4j');
    press(c, 'x');
    await c.idle();
    expect(edits).toEqual([[{ op: 'project.complete', id: 'launch' }]]);
  });

  test('f flags; Space marks several, then one key acts on all', async () => {
    const c = await ready();
    press(c, 'f');
    await c.idle();
    expect(edits[0]).toEqual([{ op: 'task.update', id: 'call', fields: { flagged: true } }]);
    press(c, '<Space><Space>');
    expect(c.state.marked).toEqual(new Set(['call', 'idea']));
    press(c, 'D');
    await c.idle();
    expect(edits[1]).toEqual([
      { op: 'task.drop', id: 'call', allOccurrences: false },
      { op: 'task.drop', id: 'idea', allOccurrences: false },
    ]);
    expect(c.state.marked.size).toBe(0);
  });

  test('d reads natural dates with OmniFocus default times', async () => {
    const c = await ready();
    press(c, 'd<C-u>');
    c.type('tomorrow');
    press(c, '<Enter>');
    await c.idle();
    expect(edits[0]).toEqual([{ op: 'task.update', id: 'call', fields: { due: new Date(2026, 9, 11, 17).toISOString() } }]);
  });

  test('bad dates keep the prompt open with an error', async () => {
    const c = await ready();
    press(c, 's');
    c.type('whenever');
    press(c, '<Enter>');
    expect(c.state.overlay?.kind).toBe('prompt');
    expect(c.state.error).toContain('Could not understand');
    expect(frame(c)).toContain('Could not understand');
    press(c, '<Esc>');
    expect(edits).toEqual([]);
  });

  test('t picks tags, and can create one in the same batch', async () => {
    const c = await ready();
    press(c, 't');
    c.type('err');
    press(c, '<Tab><Enter>');
    await c.idle();
    expect(edits[0]).toEqual([{ op: 'task.update', id: 'call', fields: { tagIds: ['errands'] } }]);

    press(c, 't');
    c.type('Phone');
    press(c, '<Down><Enter>');
    await c.idle();
    expect(edits[1]).toEqual([
      { op: 'tag.create', name: 'Phone' },
      { op: 'task.update', id: 'call', fields: { tagIds: ['$0'] } },
    ]);
  });

  test('M moves to a project picked by fuzzy name', async () => {
    const c = await ready();
    press(c, 'M');
    c.type('home');
    press(c, '<Enter>');
    await c.idle();
    expect(edits[0]).toEqual([{ op: 'task.move', ids: ['call'], at: { kind: 'project', id: 'home' } }]);
  });

  test('o, O, and a create relative to the cursor', async () => {
    const c = await ready();
    press(c, '4jj'); // Write spec
    press(c, 'o');
    c.type('After');
    press(c, '<Enter>a');
    c.type('Child');
    press(c, '<Enter>');
    await c.idle();
    expect(edits[0]).toEqual([{ op: 'task.create', name: 'After', at: { kind: 'after', id: 'spec' } }]);
    expect(edits[1]).toEqual([{ op: 'task.create', name: 'Child', at: { kind: 'task', id: 'spec', at: 'ending' } }]);

    press(c, 'gg'); // folder
    press(c, 'a');
    c.type('New proj');
    press(c, '<Enter>');
    await c.idle();
    expect(edits[2]).toEqual([{ op: 'project.create', name: 'New proj', at: { kind: 'folder', folderId: 'work' } }]);
  });

  test('c captures; TaskPaper syntax goes through OmniFocus parsing', async () => {
    const c = await ready();
    press(c, 'c');
    c.type('Plain thing');
    press(c, '<Enter>c');
    c.type('Milk @Errands ::Home #fri $10m !');
    press(c, '<Enter>c');
    c.type('Call Bob!');
    press(c, '<Enter>');
    await c.idle();
    expect(edits[0]).toEqual([{ op: 'task.create', name: 'Plain thing', at: { kind: 'inbox' } }]);
    expect(edits[1]).toEqual([{ op: 'task.parse', text: 'Milk @Errands ::Home #fri $10m !' }]);
    expect(edits[2]).toEqual([{ op: 'task.create', name: 'Call Bob!', at: { kind: 'inbox' } }]);
  });

  test('r renames, w sets a repeat, E an estimate', async () => {
    const c = await ready();
    press(c, 'r<C-u>');
    c.type('Call the dentist');
    press(c, '<Enter>w');
    c.type('every 2 weeks after completion');
    press(c, '<Enter>E');
    c.type('1h30m');
    press(c, '<Enter>');
    await c.idle();
    expect(edits).toEqual([
      [{ op: 'task.update', id: 'call', fields: { name: 'Call the dentist' } }],
      [{ op: 'task.update', id: 'call', fields: { repetition: { ruleString: 'FREQ=WEEKLY;INTERVAL=2', scheduleType: 'fromCompletion', anchorDateKey: 'dueDate', catchUpAutomatically: false } } }],
      [{ op: 'task.update', id: 'call', fields: { estimatedMinutes: 90 } }],
    ]);
  });

  test('e edits the note in a field when headless', async () => {
    const c = await ready();
    press(c, 'e');
    expect(c.state.overlay).toMatchObject({ kind: 'prompt', multiline: true });
    c.type('line one');
    press(c, '<Enter>');
    c.type('line two');
    press(c, '<C-s>');
    await c.idle();
    expect(edits[0]).toEqual([{ op: 'task.update', id: 'call', fields: { note: 'line one\nline two' } }]);
  });

  test('X asks before deleting', async () => {
    const c = await ready();
    press(c, 'X');
    expect(frame(c)).toContain('Delete "Call dentist"?');
    press(c, 'n');
    expect(edits).toEqual([]);
    press(c, 'Xy');
    await c.idle();
    expect(edits[0]).toEqual([{ op: 'task.delete', id: 'call' }]);
  });

  test('[ ] reorder and > < indent among siblings', async () => {
    const c = await ready();
    press(c, 'j]'); // already last: nothing to swap with
    press(c, '[');
    press(c, '>');
    await c.idle();
    expect(edits[0]).toEqual([{ op: 'task.move', ids: ['idea'], at: { kind: 'before', id: 'call' } }]);
    expect(edits[1]).toEqual([{ op: 'task.move', ids: ['idea'], at: { kind: 'task', id: 'call', at: 'ending' } }]);
    press(c, '4jjj<'); // Draft, child of Write spec
    await c.idle();
    expect(edits[2]).toEqual([{ op: 'task.move', ids: ['draft'], at: { kind: 'after', id: 'spec' } }]);
  });

  test('project commands: hold, type, review', async () => {
    const c = await ready();
    press(c, '4j');
    press(c, 'H');
    press(c, 'T');
    press(c, 'R');
    await c.idle();
    expect(edits).toEqual([
      [{ op: 'project.update', id: 'launch', fields: { status: 'on hold' } }],
      [{ op: 'project.update', id: 'launch', fields: { type: 'singleActions' } }],
      [{ op: 'project.markReviewed', id: 'launch' }],
    ]);
  });

  test('tag and folder commands', async () => {
    const c = await ready();
    press(c, '5'); // Tags: Errands
    press(c, 'H');
    press(c, 'a');
    c.type('Hardware store');
    press(c, '<Enter>');
    await c.idle();
    expect(edits[0]).toEqual([{ op: 'tag.update', id: 'errands', status: 'on hold' }]);
    expect(edits[1]).toEqual([{ op: 'tag.create', name: 'Hardware store', at: { kind: 'parent', parentId: 'errands' } }]);
    press(c, '4D'); // folder Work
    await c.idle();
    expect(edits[2]).toEqual([{ op: 'folder.update', id: 'work', status: 'dropped' }]);
  });

  test('palette runs commands by fuzzy title and opens items', async () => {
    const c = await ready();
    press(c, '<C-k>');
    c.type('flag or');
    press(c, '<Enter>');
    await c.idle();
    expect(edits[0]).toEqual([{ op: 'task.update', id: 'call', fields: { flagged: true } }]);
    press(c, ':');
    c.type('review draft');
    const matches = c.paletteMatches('review draft');
    const idx = matches.findIndex((m) => m.jump?.label === 'Review draft');
    press(c, '<Down>'.repeat(idx));
    press(c, '<Enter>');
    expect(c.state.perspective).toBe('projects');
    expect(selected(c)).toBe('Review draft');
  });

  test('palette ranks prefix and word matches before loose ones', async () => {
    const c = await ready();
    const titles = c.paletteMatches('>rev').map((m) => m.command?.title);
    expect(titles[0]).toBe('Go to Review');
    expect(c.paletteMatches('>due')[0].command?.title).toBe('Set due date…');
  });

  test('complete on a date, drop all occurrences, perspective rules', async () => {
    const c = await ready();
    expect(c.runByTitle('complete on date')).toBeNull();
    press(c, '<C-u>');
    c.type('yesterday');
    press(c, '<Enter>');
    await c.idle();
    expect(edits[0]).toEqual([{ op: 'task.complete', id: 'call', date: new Date(2026, 9, 9, 0).toISOString() }]);

    press(c, '4jjjjj'); // Ship repeats
    expect(selected(c)).toBe('Ship');
    expect(c.runByTitle('drop all occurrences')).toBeNull();
    press(c, 'y');
    await c.idle();
    expect(edits[1]).toEqual([{ op: 'task.drop', id: 'ship', allOccurrences: true }]);

    expect(c.runByTitle('edit perspective (rules')).toContain('No command');
    press(c, '9'); // Errands Now (custom)
    expect(c.runByTitle('edit perspective (rules')).toBeNull();
    const o = c.state.overlay as { value: string };
    const form = JSON.parse(o.value);
    expect(form).toEqual({ name: 'Errands Now', aggregation: 'all', rules: [{ actionAvailability: 'available' }, { actionHasAnyOfTags: ['errands'] }], viewMode: 'project', grouping: 'none', sort: 'none' });
    o.value = JSON.stringify({ ...form, aggregation: 'any', rules: [{ actionStatus: 'flagged' }] });
    press(c, '<C-s>');
    await c.idle();
    expect(edits[2]).toEqual([{ op: 'perspective.setRules', id: 'errandsP', rules: [{ actionStatus: 'flagged' }], aggregation: 'any' }]);

    expect(c.runByTitle('edit perspective (rules')).toBeNull();
    (c.state.overlay as { value: string }).value = '{not json';
    press(c, '<C-s>');
    expect(c.state.error).toContain('does not parse');
    expect(edits).toHaveLength(3);
  });

  test('link file validates the path', async () => {
    const c = await ready();
    expect(c.runByTitle('link file')).toBeNull();
    c.type('/definitely/not/here.txt');
    press(c, '<Enter>');
    expect(c.state.error).toContain('No such file');
    press(c, '<C-u>');
    c.type(import.meta.path);
    press(c, '<Enter>');
    await c.idle();
    expect(edits[0]).toEqual([{ op: 'task.linkFile', id: 'call', path: import.meta.path }]);
  });

  test('attachments: open, add, remove', async () => {
    const c = await ready();
    press(c, 'j'); // Idea has two attachments
    expect(c.fields().filter((f) => f.label === 'Attached').map((f) => f.value)).toEqual(['sketch.png', 'notes.pdf']);
    expect(c.runByTitle('open attachment')).toBeNull();
    press(c, '2'); // picker: second attachment
    await new Promise((r) => setTimeout(r, 0));
    expect(opened).toEqual(['/tmp/idea-1']);

    expect(c.runByTitle('attach file')).toBeNull();
    c.type('/no/such/file');
    press(c, '<Enter>');
    expect(c.state.error).toContain('No such file');
    press(c, '<C-u>');
    c.type(import.meta.path);
    press(c, '<Enter>');
    await c.idle();
    const add = edits[0][0] as { op: string; name: string; base64: string };
    expect(add.op).toBe('task.addAttachment');
    expect(add.name).toBe('controller.test.tsx');
    expect(Buffer.from(add.base64, 'base64').toString()).toContain('attachments: open, add, remove');

    expect(c.runByTitle('remove attachment')).toBeNull();
    press(c, '1y');
    await c.idle();
    expect(edits[1]).toEqual([{ op: 'task.removeAttachment', id: 'idea', index: 0 }]);
  });

  test('tag locations and my location', async () => {
    const c = await ready();
    press(c, '5'); // Errands
    expect(c.runByTitle('set tag location')).toBeNull();
    c.type('somewhere');
    press(c, '<Enter>');
    expect(c.state.error).toContain('latitude, longitude');
    press(c, '<C-u>');
    c.type('32.72, -117.16, 0.5; Corner store');
    press(c, '<Enter>');
    await c.idle();
    expect(edits[0]).toEqual([{ op: 'tag.setLocation', id: 'errands', location: { latitude: 32.72, longitude: -117.16, radius: 0.5, name: 'Corner store', trigger: 'arriving' } }]);

    snap.tags[0].location = { name: 'Corner store', latitude: 32.72, longitude: -117.16, radius: 0.5, trigger: 'arriving' };
    await c.refresh();
    expect(c.runByTitle('set tag location alert')).toBeNull();
    press(c, '2');
    await c.idle();
    expect((edits[1][0] as { location: { trigger: string } }).location.trigger).toBe('leaving');

    expect(c.runByTitle('set my location')).toBeNull();
    c.type('errands');
    press(c, '<Enter>');
    expect(c.state.location).toEqual({ latitude: 32.72, longitude: -117.16, label: 'Errands' });
    expect(savedLocation).toEqual(c.state.location);
    press(c, '6');
    expect(frame(c)).toContain('From Errands');
  });

  test('forecast shows the calendar access note', async () => {
    const c = await ready();
    press(c, '2');
    expect(frame(c)).toContain('Events hidden · Ctrl+K › Allow calendar access');
  });

  test('perspectives: create, edit layout, rename, delete', async () => {
    const c = await ready();
    expect(c.runByTitle('new perspective… (opens an omnifocus window)')).toBeNull();
    const o = c.state.overlay as { value: string };
    o.value = JSON.stringify({ name: 'Quick wins', aggregation: 'all', rules: [{ actionWithinDuration: 15 }], viewMode: 'context', grouping: 'none', sort: 'duration' });
    press(c, '<C-s>');
    await c.idle();
    await new Promise((r) => setTimeout(r, 10));
    expect(imported[0]).toMatchObject({ name: 'Quick wins', filterRules: '[{"actionWithinDuration":15}]', topLevelFilterAggregation: 'all', viewState: { viewMode: 'context', viewModeState: { context: { collation: 'none', sort: 'duration' } } } });
    expect(c.state.perspective).toBe(imported[0].uuid as string);

    press(c, '9'); // Errands Now
    expect(c.runByTitle('edit perspective (rules')).toBeNull();
    const form = JSON.parse((c.state.overlay as { value: string }).value);
    (c.state.overlay as { value: string }).value = JSON.stringify({ ...form, grouping: 'due', sort: 'due' });
    press(c, '<C-s>');
    await new Promise((r) => setTimeout(r, 10));
    await c.idle();
    // Settings it does not edit (the icon, the sidebar filter) survive the re-import.
    expect(imported[1]).toMatchObject({ uuid: 'errandsP', iconNameInBundle: 'keep-me', viewState: { viewMode: 'project', viewModeState: { project: { collation: 'due', sort: 'due', sidebarFilter: 'x' } } } });

    press(c, '9');
    expect(c.runByTitle('rename perspective')).toBeNull();
    press(c, '<C-u>');
    c.type('Errands');
    press(c, '<Enter>');
    expect(c.runByTitle('delete perspective')).toBeNull();
    press(c, 'y');
    await c.idle();
    expect(edits.slice(-2)).toEqual([
      [{ op: 'perspective.rename', id: 'errandsP', name: 'Errands' }],
      [{ op: 'perspective.delete', id: 'errandsP' }],
    ]);
    expect(c.state.perspective).toBe('inbox');
  });

  test('y copies the OmniFocus link; u undoes', async () => {
    const c = await ready();
    press(c, 'y');
    expect(copied).toEqual(['omnifocus:///task/call']);
    press(c, 'u');
    await c.idle();
    expect(edits[0]).toEqual([{ op: 'db.undo' }]);
  });

  test('F focuses a folder', async () => {
    const c = await ready();
    press(c, '4F');
    expect(c.state.focus).toEqual(['work']);
    press(c, '1');
    expect(c.rows()[0].kind).toBe('empty');
    expect(frame(c)).toContain('focused');
  });

  test('failed edits surface the error and reload', async () => {
    const c = make();
    await c.refresh();
    (c.backend as { apply: unknown }).apply = async () => {
      throw Object.assign(new Error('boom'), { stderr: 'execution error: Error: Task not found: call (-2700)' });
    };
    press(c, 'x');
    await c.idle();
    expect(c.state.error).toBe('Completed item failed: Task not found: call');
    expect(c.index!.task.get('call')!.completed).toBe(false);
  });
});

describe('control socket', () => {
  const dir = mkdtempSync(join(tmpdir(), 'of-tui-test-'));
  process.env.OF_TUI_SOCKET = join(dir, 'tui.sock');
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  test('screen, press, type, run, quit', async () => {
    const c = await ready(100, 20);
    let quit = false;
    (c.host as Host).quit = () => {
      quit = true;
    };
    const server = await serveControl(c, () => renderFrame(c));
    expect(server.listening).toBe(true);
    try {
      const screen = await sendControl({ cmd: 'screen' });
      expect(screen.screen!.selected).toEqual({ kind: 'task', id: 'call', name: 'Call dentist' });
      expect(screen.screen!.frame).toHaveLength(20);
      expect(screen.screen!.commands.some((x) => x.title === 'Complete or uncomplete')).toBe(true);

      const pressed = await sendControl({ cmd: 'press', keys: '4jj' });
      expect(pressed.screen!.selected!.name).toBe('Write spec');

      await sendControl({ cmd: 'press', keys: 'r<C-u>' });
      const typed = await sendControl({ cmd: 'type', text: 'Spec v2' });
      expect(typed.screen!.field).toEqual({ title: 'Rename', value: 'Spec v2' });
      await sendControl({ cmd: 'press', keys: '<Enter>' });
      expect(edits.at(-1)).toEqual([{ op: 'task.update', id: 'spec', fields: { name: 'Spec v2' } }]);

      const ran = await sendControl({ cmd: 'run', title: 'flag or unflag' });
      expect(ran.ok).toBe(true);
      expect(edits.at(-1)).toEqual([{ op: 'task.update', id: 'spec', fields: { flagged: false } }]);

      const bad = await sendControl({ cmd: 'run', title: 'set' });
      expect(bad.ok).toBe(false);
      expect(bad.error).toContain('matches several commands');

      await sendControl({ cmd: 'quit' });
      await new Promise((r) => setTimeout(r, 10));
      expect(quit).toBe(true);

      // A second TUI does not steal the socket.
      const second = await serveControl(c, () => []);
      expect(second.listening).toBe(false);
    } finally {
      await server.close();
    }
    await expect(sendControl({ cmd: 'screen' })).rejects.toThrow('No of tui is running');
  });
});
