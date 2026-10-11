// The control socket a running TUI serves, so an agent can read the screen and
// press keys in it (`of tui screen/press/type/run/quit`). It exposes UI state
// only; it adds no data operations beyond what a key press already does.

import { chmodSync, existsSync, unlinkSync } from 'node:fs';
import { connect, createServer } from 'node:net';
import {
  socketPath,
  type ControlRequest,
  type ControlResponse,
  type ScreenReport,
} from './client.js';
import { splitKeys, type Controller } from './controller.js';
import { AVAILABILITY_LABEL } from './model.js';
import { hints } from './view.js';

const SETTLE_MS = 15_000;

export function screenReport(c: Controller, frame: string[], settled: boolean): ScreenReport {
  const s = c.state;
  const vs = c.viewState();
  const row = c.currentRow();
  const o = s.overlay;
  let showing = `${c.view().title} › ${AVAILABILITY_LABEL[vs.availability]}`;
  if (s.focus.length) showing += ` › focused on ${s.focus.length}`;
  if (vs.filter) showing += ` › filter "${vs.filter}"`;
  const focus = o
    ? o.kind === 'prompt'
      ? `field "${o.title}"`
      : o.kind === 'picker'
        ? `picker "${o.title}"`
        : o.kind
    : s.pane;
  return {
    showing,
    focus,
    selected: row && row.kind !== 'header' ? { kind: row.kind, id: row.id, name: row.label } : null,
    marked: [...s.marked],
    field:
      o?.kind === 'prompt'
        ? { title: o.title, value: o.value }
        : o?.kind === 'picker' || o?.kind === 'palette'
          ? { title: o.kind === 'picker' ? o.title : 'Commands', value: o.query }
          : null,
    saving: [...s.saving],
    loading: s.loading,
    settled,
    message: s.message,
    error: s.error,
    warnings: [...s.warnings],
    frame,
    keysHere: o ? 'Enter confirm · Esc cancel' : hints(c),
    commands: c
      .available()
      .filter((cmd) => !cmd.hidden)
      .map((cmd) => ({ title: cmd.title, keys: cmd.keys })),
  };
}

export async function serveControl(
  c: Controller,
  frame: () => string[]
): Promise<{ listening: boolean; path: string; close: () => Promise<void> }> {
  const path = socketPath();
  if (existsSync(path)) {
    const alive = await new Promise<boolean>((resolve) => {
      const probe = connect(path);
      probe.once('connect', () => {
        probe.destroy();
        resolve(true);
      });
      probe.once('error', () => resolve(false));
    });
    if (alive) return { listening: false, path, close: async () => {} };
    unlinkSync(path);
  }

  const handle = async (req: ControlRequest): Promise<ControlResponse> => {
    let error: string | null = null;
    switch (req.cmd) {
      case 'screen':
        break;
      case 'press':
        for (const k of splitKeys(req.keys)) c.press(k);
        break;
      case 'type':
        c.type(req.text);
        break;
      case 'run':
        error = c.runByTitle(req.title);
        break;
      case 'quit':
        setImmediate(() => c.host.quit());
        return { ok: true };
      default:
        return { ok: false, error: `Unknown request: ${JSON.stringify(req)}` };
    }
    const settled = await c.idle(SETTLE_MS);
    return { ok: !error, error: error ?? undefined, screen: screenReport(c, frame(), settled) };
  };

  const server = createServer((sock) => {
    let buf = '';
    sock.setEncoding('utf8');
    sock.on('error', () => {});
    sock.on('data', (d) => {
      buf += d;
      const nl = buf.indexOf('\n');
      if (nl < 0) return;
      let req: ControlRequest;
      try {
        req = JSON.parse(buf.slice(0, nl));
      } catch {
        sock.end(
          `${JSON.stringify({ ok: false, error: 'Requests are one JSON object per line' })}\n`
        );
        return;
      }
      handle(req)
        .catch((err: unknown) => ({ ok: false, error: String(err) }))
        .then((resp) => sock.end(`${JSON.stringify(resp)}\n`));
    });
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(path, () => resolve());
  });
  chmodSync(path, 0o600);

  return {
    listening: true,
    path,
    close: () =>
      new Promise<void>((resolve) => {
        server.close(() => resolve());
        try {
          unlinkSync(path);
        } catch {
          // Already gone.
        }
      }),
  };
}
