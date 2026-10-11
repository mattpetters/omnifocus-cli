import { execFile, spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { render, renderToString, useApp, useInput, usePaste, type Key, type SuspendTerminal } from 'ink';
import { useEffect, useReducer } from 'react';
import { stripVTControlCharacters } from 'node:util';
import { OmniFocus } from '../lib/omnifocus.js';
import {
  calendarEvents,
  deviceLocation,
  loadSavedLocation,
  requestCalendarAccess,
  saveLocation,
} from '../lib/system.js';
import { Controller, type Backend, type Host } from './controller.js';
import { serveControl } from './control.js';
import { Screen } from './view.js';

export function omniBackend(): Backend {
  const of = new OmniFocus();
  return {
    snapshot: () => of.getSnapshot(),
    apply: (edits) => of.applyEdits(edits),
    calendar: calendarEvents,
    requestCalendarAccess,
    deviceLocation,
    loadLocation: () => loadSavedLocation(),
    saveLocation: (location) => saveLocation(location),
    exportAttachment: async (taskId, index) => {
      const { name, data } = await of.getAttachment(taskId, index);
      const dir = mkdtempSync(join(tmpdir(), 'of-attachment-'));
      const file = join(dir, basename(name) || 'attachment');
      writeFileSync(file, data);
      return file;
    },
    perspectiveInfo: (id) => of.getPerspectiveInfo(id),
    importPerspective: (info) => of.importPerspective(info),
  };
}

/** The current frame as plain text lines, exactly as the terminal would show it. */
export function renderFrame(c: Controller): string[] {
  const out = stripVTControlCharacters(renderToString(<Screen c={c} />, { columns: c.state.width }));
  return out.split('\n').slice(0, c.state.height);
}

/** Ink key event → the key names commands use (`j`, `<Enter>`, `<C-k>`, `<S-Tab>`). */
export function translateKey(input: string, key: Key): string[] {
  if (key.return) return ['<Enter>'];
  if (key.escape) return ['<Esc>'];
  if (key.tab) return [key.shift ? '<S-Tab>' : '<Tab>'];
  // macOS Backspace arrives as `delete`; forward delete has no separate meaning here.
  if (key.backspace || key.delete) return ['<BS>'];
  if (key.upArrow) return ['<Up>'];
  if (key.downArrow) return ['<Down>'];
  if (key.leftArrow) return ['<Left>'];
  if (key.rightArrow) return ['<Right>'];
  if (key.pageUp) return ['<PageUp>'];
  if (key.pageDown) return ['<PageDown>'];
  if (key.home) return ['<Home>'];
  if (key.end) return ['<End>'];
  if (key.ctrl && input) return [`<C-${input.toLowerCase()}>`];
  if (key.meta && input) return [`<A-${input}>`];
  return [...input].map((ch) => (ch === ' ' ? '<Space>' : ch));
}

function copyToClipboard(text: string): void {
  const osc52 = () => process.stdout.write(`\x1b]52;c;${Buffer.from(text).toString('base64')}\x07`);
  if (process.platform !== 'darwin' || process.env.SSH_TTY) return void osc52();
  const child = execFile('pbcopy', (err) => {
    if (err) osc52();
  });
  child.stdin?.end(text);
}

function editInEditor(suspend: SuspendTerminal, initial: string, title: string): Promise<string | null> {
  const dir = mkdtempSync(join(tmpdir(), 'of-tui-'));
  const file = join(dir, `${title.replace(/[^\w.-]+/g, '-').slice(0, 40) || 'note'}.md`);
  writeFileSync(file, initial);
  const editor = process.env.VISUAL || process.env.EDITOR || 'vi';
  let result: string | null = null;
  return suspend(() => {
    // The editor command may carry flags ("code -w"), so it goes through the shell.
    const r = spawnSync(`${editor} "$OF_TUI_FILE"`, { shell: true, stdio: 'inherit', env: { ...process.env, OF_TUI_FILE: file } });
    if (r.status === 0) result = readFileSync(file, 'utf8');
  })
    .then(() => result)
    .finally(() => rmSync(dir, { recursive: true, force: true }));
}

function App({ c, bind }: { c: Controller; bind: (suspend: SuspendTerminal, exit: () => void) => void }) {
  const [, rerender] = useReducer((n: number) => n + 1, 0);
  const { exit, suspendTerminal } = useApp();

  useEffect(() => {
    bind(suspendTerminal, () => exit());
    const off = c.subscribe(rerender);
    const onResize = () => c.resize(process.stdout.columns, process.stdout.rows);
    process.stdout.on('resize', onResize);
    return () => {
      off();
      process.stdout.off('resize', onResize);
    };
  }, [c, bind, exit, suspendTerminal]);

  useInput((input, key) => {
    for (const k of translateKey(input, key)) c.press(k);
  });
  usePaste((text) => c.type(text));

  return <Screen c={c} />;
}

export async function runTui(): Promise<void> {
  if (!process.stdin.isTTY || !process.stdout.isTTY) {
    throw new Error('of tui needs a terminal. For scripts and agents, run `of tui --headless` and drive it with `of tui press/screen`.');
  }
  let suspend: SuspendTerminal | null = null;
  let exitApp: () => void = () => {};
  const host: Host = {
    editText: (initial, title) => (suspend ? editInEditor(suspend, initial, title) : Promise.resolve(null)),
    openUrl: (url) => void execFile('open', [url]),
    copy: copyToClipboard,
    quit: () => exitApp(),
  };
  const c = new Controller(omniBackend(), host, { width: process.stdout.columns, height: process.stdout.rows });
  const control = await serveControl(c, () => renderFrame(c));
  const app = render(
    <App
      c={c}
      bind={(s, e) => {
        suspend = s;
        exitApp = e;
      }}
    />,
    { alternateScreen: true, exitOnCtrlC: false }
  );
  if (!control.listening) c.state.message = `Another of tui owns the control socket; this one cannot be driven by agents.`;
  void c.refresh().then(() => c.startPolling());
  try {
    await app.waitUntilExit();
  } finally {
    c.stop();
    await control.close();
  }
}

export async function runHeadless(size: string): Promise<void> {
  const m = size.match(/^(\d+)x(\d+)$/);
  if (!m) throw new Error(`--size takes WIDTHxHEIGHT, e.g. 120x40 (got ${size})`);
  let resolveQuit: () => void = () => {};
  const quit = new Promise<void>((r) => {
    resolveQuit = r;
  });
  const host: Host = {
    openUrl: (url) => void execFile('open', [url]),
    copy: (text) => {
      c.state.message = `Copied: ${text}`;
    },
    quit: () => resolveQuit(),
  };
  const c = new Controller(omniBackend(), host, { width: Number(m[1]), height: Number(m[2]) });
  const control = await serveControl(c, () => renderFrame(c));
  if (!control.listening) throw new Error('Another of tui is already running; drive it with `of tui press/screen`, or quit it first.');
  await c.refresh();
  c.startPolling();
  process.stdout.write(`of tui headless (${m[1]}x${m[2]}) on ${control.path}\n`);
  await quit;
  c.stop();
  await control.close();
}
