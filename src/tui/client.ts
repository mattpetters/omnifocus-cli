// Talks to a running `of tui` over its control socket. Kept free of React and
// Ink so `of tui screen/press/...` start fast.
//
// This drives the interface only: what is on screen, and key presses. Reading
// or changing OmniFocus data from a script is what the CLI commands and the MCP
// server (`of mcp`) are for.

import { connect } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

export function socketPath(): string {
  return process.env.OF_TUI_SOCKET || join(tmpdir(), `of-tui-${process.getuid?.() ?? 'user'}.sock`);
}

export type ControlRequest =
  | { cmd: 'screen' }
  | { cmd: 'press'; keys: string }
  | { cmd: 'type'; text: string }
  | { cmd: 'run'; title: string }
  | { cmd: 'quit' };

export interface ScreenReport {
  showing: string;
  /** Where keys go: a pane (sidebar, list, inspector) or an open overlay. */
  focus: string;
  selected: { kind: string; id: string; name: string } | null;
  marked: string[];
  field: { title: string; value: string } | null;
  saving: string[];
  loading: boolean;
  /** False when OmniFocus had not answered within the wait. */
  settled: boolean;
  message: string | null;
  error: string | null;
  warnings: string[];
  frame: string[];
  keysHere: string;
  commands: { title: string; keys: string[] }[];
}

export interface ControlResponse {
  ok: boolean;
  error?: string;
  screen?: ScreenReport;
}

export class NoTuiError extends Error {}

export function sendControl(req: ControlRequest, path = socketPath()): Promise<ControlResponse> {
  return new Promise((resolve, reject) => {
    const sock = connect(path);
    let buf = '';
    sock.setEncoding('utf8');
    sock.on('connect', () => sock.write(`${JSON.stringify(req)}\n`));
    sock.on('data', (d) => {
      buf += d;
    });
    sock.on('end', () => {
      try {
        resolve(JSON.parse(buf));
      } catch {
        reject(new Error(`Bad reply from of tui: ${buf.slice(0, 200)}`));
      }
    });
    sock.on('error', (err: NodeJS.ErrnoException) => {
      if (err.code === 'ENOENT' || err.code === 'ECONNREFUSED') {
        reject(
          new NoTuiError(
            'No of tui is running. Start one with `of tui`, or `of tui --headless` for agents.'
          )
        );
      } else reject(err);
    });
  });
}

export function formatScreen(r: ScreenReport): string {
  const lines = ['# of tui screen', '', `- Showing: ${r.showing}`, `- Focus: ${r.focus}`];
  if (r.selected)
    lines.push(`- Selected: ${r.selected.kind} "${r.selected.name}" (${r.selected.id})`);
  if (r.marked.length) lines.push(`- Marked: ${r.marked.length}`);
  if (r.field) lines.push(`- Field: ${r.field.title} = "${r.field.value}"`);
  if (r.loading) lines.push('- Loading: reading OmniFocus');
  if (r.saving.length) lines.push(`- Saving: ${r.saving.join(', ')}`);
  if (!r.settled) lines.push('- Still waiting on OmniFocus; run `of tui screen` again shortly');
  if (r.error) lines.push(`- Error: ${r.error}`);
  if (r.message) lines.push(`- Message: ${r.message}`);
  for (const w of r.warnings) lines.push(`- Warning: ${w}`);
  lines.push(
    '',
    '```text',
    ...r.frame.map((l) => l.trimEnd()),
    '```',
    '',
    `Keys here: ${r.keysHere}`,
    '',
    '## Commands here',
    ''
  );
  for (const c of r.commands)
    lines.push(
      `- ${c.title}${c.keys.length ? ` (${c.keys.map((k) => `\`${k}\``).join(', ')})` : ''}`
    );
  return lines.join('\n');
}
