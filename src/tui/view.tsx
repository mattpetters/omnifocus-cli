// Renders controller state. Every pane is a column of exactly `height` lines,
// each cut to its pane's width, so the frame never wraps or scrolls the
// terminal and the headless renderer gets the same frame the terminal shows.

import { Box, Text } from 'ink';
import type { ReactNode } from 'react';
import stringWidth from 'string-width';
import type { SnapTask } from '../lib/snapshot.js';
import type { Command } from './commands.js';
import type { Controller, Overlay } from './controller.js';
import { formatMinutes, formatShortDate } from './dates.js';
import type { Tone } from './inspector.js';
import { AVAILABILITY_LABEL, isCompleted, isRemaining, sidebarEntries, type Row } from './model.js';

interface Seg {
  text: string;
  color?: string;
  dim?: boolean;
  bold?: boolean;
  inverse?: boolean;
  strike?: boolean;
  underline?: boolean;
}

/** Display width as Ink measures it, so padding lines up with what Ink draws. */
export const cellWidth: (s: string) => number = stringWidth;

function cut(s: string, width: number): string {
  if (width <= 0) return '';
  if (cellWidth(s) <= width) return s;
  let out = '';
  let w = 0;
  for (const ch of s) {
    const cw = cellWidth(ch);
    if (w + cw > width - 1) break;
    out += ch;
    w += cw;
  }
  return `${out}…`;
}

function pad(s: string, width: number): string {
  const c = cut(s, width);
  return c + ' '.repeat(Math.max(0, width - cellWidth(c)));
}

/** Fits segments into exactly `width` cells: the flexible segment shrinks first, then the line is cut. */
function fitLine(segs: Seg[], width: number, flex = -1): Seg[] {
  const total = segs.reduce((n, s) => n + cellWidth(s.text), 0);
  let out = segs.map((s) => ({ ...s }));
  if (total > width && flex >= 0) {
    const over = total - width;
    const f = out[flex];
    f.text = cut(f.text, Math.max(1, cellWidth(f.text) - over));
  }
  let used = 0;
  const fitted: Seg[] = [];
  for (const s of out) {
    const room = width - used;
    if (room <= 0) break;
    const text = cellWidth(s.text) > room ? cut(s.text, room) : s.text;
    fitted.push({ ...s, text });
    used += cellWidth(text);
  }
  out = fitted;
  if (used < width) out.push({ text: ' '.repeat(width - used), inverse: segs.some((s) => s.inverse) && out.length > 0 ? out[out.length - 1].inverse : undefined });
  return out;
}

function Line({ segs, width, flex }: { segs: Seg[]; width: number; flex?: number }) {
  return (
    <Text wrap="truncate">
      {fitLine(segs, width, flex).map((s, i) => (
        <Text
          // biome-ignore lint/suspicious/noArrayIndexKey: segments are positional
          key={i}
          color={s.color}
          dimColor={s.dim}
          bold={s.bold}
          inverse={s.inverse}
          strikethrough={s.strike}
          underline={s.underline}
        >
          {s.text}
        </Text>
      ))}
    </Text>
  );
}

function Column({ lines, width }: { lines: ReactNode[]; width: number }) {
  return (
    <Box flexDirection="column" width={width} flexShrink={0}>
      {lines}
    </Box>
  );
}

function separator(height: number, key: string) {
  return (
    <Column
      key={key}
      width={1}
      lines={Array.from({ length: height }, (_, i) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: fixed rows
        <Text key={i} dimColor>
          │
        </Text>
      ))}
    />
  );
}

function blankLines(n: number, width: number, start = 0): ReactNode[] {
  return Array.from({ length: Math.max(0, n) }, (_, i) => <Line key={`blank${start + i}`} segs={[]} width={width} />);
}

const TONE: Record<Tone, Partial<Seg>> = {
  overdue: { color: 'red' },
  dueSoon: { color: 'yellow' },
  dim: { dim: true },
  flag: { color: '#ff8c00' },
  ok: { color: 'green' },
  heading: { bold: true },
};

// ── rows ────────────────────────────────────────────────────────────────────

function taskGlyph(t: SnapTask): Seg {
  if (isCompleted(t)) return { text: '✓', color: 'green' };
  if (t.status === 'dropped') return { text: '✕', dim: true };
  if (t.status === 'overdue') return { text: '○', color: 'red' };
  if (t.status === 'dueSoon') return { text: '○', color: 'yellow' };
  if (t.status === 'blocked') return { text: '○', dim: true };
  return { text: '○' };
}

/** A row as left segments (with the name at `flex`, which shrinks first) and right-aligned metadata. */
function rowSegments(c: Controller, row: Row, now: Date): { segs: Seg[]; flex: number; right?: Meta[] } {
  const ix = c.index!;
  const indent = '  '.repeat(row.depth);
  const fold = row.foldable ? (row.folded ? '▸ ' : '▾ ') : '  ';
  const segs: Seg[] = [];

  if (row.kind === 'header') {
    segs.push({ text: `${fold}${row.label}`, bold: true, underline: true });
    if (row.count !== undefined) segs.push({ text: `  ${row.count}`, dim: true });
    return { segs, flex: 0 };
  }
  if (row.kind === 'empty') return { segs: [{ text: `  ${row.label}`, dim: true }], flex: 0 };
  if (row.kind === 'note') return { segs: [{ text: `  ${row.label}`, dim: true, color: 'yellow' }], flex: 0 };
  if (row.kind === 'event') {
    const e = c.state.calendar?.events.find((x) => x.id === row.id);
    const when = !e ? '' : e.allDay ? 'all day' : `${new Date(e.start).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}–${new Date(e.end).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}`;
    return {
      segs: [{ text: ' ' }, { text: `${'  '.repeat(row.depth)}  ` }, { text: '▍ ', color: PERSPECTIVE_COLORS.forecast }, { text: row.label }],
      flex: 3,
      right: [
        { seg: { text: ` ${row.context ?? ''}`, dim: true }, priority: 3 },
        { seg: { text: ` ${when}`, color: PERSPECTIVE_COLORS.forecast }, priority: 8 },
      ],
    };
  }

  if (row.kind === 'folder') {
    const f = ix.folder.get(row.id)!;
    segs.push({ text: `${indent}${fold}` }, { text: '▤ ', color: 'blue' }, { text: row.label, bold: true, dim: f.status === 'dropped', strike: f.status === 'dropped' });
    return { segs, flex: 2 };
  }

  if (row.kind === 'tag') {
    const g = ix.tag.get(row.id)!;
    segs.push(
      { text: `${indent}${fold}` },
      { text: '@ ', color: PERSPECTIVE_COLORS.tags },
      { text: row.label, bold: true, dim: g.status !== 'active', strike: g.status === 'dropped' }
    );
    if (g.status === 'on hold') segs.push({ text: ' (on hold)', dim: true });
    if (row.count) segs.push({ text: `  ${row.count}`, dim: true });
    const right: Meta[] = [];
    if (g.location) right.push({ seg: { text: ' ⌖', color: PERSPECTIVE_COLORS.nearby }, priority: 5 });
    if (row.context) right.push({ seg: { text: ` ${row.context}`, dim: true }, priority: 6 });
    return { segs, flex: 2, right };
  }

  const t = ix.task.get(row.id);
  if (!t) return { segs: [{ text: row.label }], flex: 0 };
  const p = t.isProjectRoot ? ix.project.get(t.id) : undefined;
  const marked = c.state.marked.has(t.id);

  segs.push({ text: marked ? '▌' : ' ', color: 'magenta' }, { text: `${indent}${fold}` });
  if (p) {
    const glyph = p.type === 'sequential' ? '⋮ ' : p.type === 'singleActions' ? '☰ ' : '◇ ';
    const inactive = p.status !== 'active';
    segs.push({ text: glyph, color: p.status === 'done' ? 'green' : PERSPECTIVE_COLORS.projects });
    segs.push({ text: t.name, bold: true, dim: inactive, strike: p.status === 'dropped' || p.status === 'done' });
    if (p.status === 'on hold') segs.push({ text: ' (on hold)', dim: true });
  } else {
    segs.push(taskGlyph(t), { text: ' ' });
    const done = isCompleted(t) || t.status === 'dropped';
    segs.push({ text: t.name, dim: t.status === 'blocked' || done, strike: done });
  }
  const flex = segs.length - 1;

  // Each piece carries a priority; when the row is too narrow the lowest go first, dates last.
  const meta: Meta[] = [];
  if (t.note) meta.push({ seg: { text: ' ≡', dim: true }, priority: 1 });
  if (t.repetition) meta.push({ seg: { text: ' ↻', dim: true }, priority: 2 });
  if (t.flagged) meta.push({ seg: { text: ' ⚑', color: PERSPECTIVE_COLORS.flagged }, priority: 7 });
  if (t.tagIds.length && c.state.perspective !== 'tags') {
    meta.push({ seg: { text: ` ${t.tagIds.map((id) => ix.tag.get(id)?.name).join(', ')}`, color: PERSPECTIVE_COLORS.tags }, priority: 3 });
  }
  if (row.context) meta.push({ seg: { text: ` ${row.context}`, dim: true }, priority: 4 });
  if (t.estimatedMinutes) meta.push({ seg: { text: ` ${formatMinutes(t.estimatedMinutes)}`, dim: true }, priority: 2 });
  const due = t.due ?? (isRemaining(t) ? t.effectiveDue : null);
  if (t.defer && t.status === 'blocked' && new Date(t.defer) > now) {
    meta.push({ seg: { text: ` ⏵${formatShortDate(t.defer, now)}`, dim: true }, priority: 5 });
  }
  if (t.planned) meta.push({ seg: { text: ` ◷${formatShortDate(t.planned, now)}`, color: 'blue' }, priority: 6 });
  if (due) {
    meta.push({
      seg: {
        text: ` ${formatShortDate(due, now)}`,
        color: t.status === 'overdue' ? 'red' : t.status === 'dueSoon' ? 'yellow' : undefined,
        dim: t.status !== 'overdue' && t.status !== 'dueSoon',
      },
      priority: 8,
    });
  }
  if (t.completionDate && t.completed) meta.push({ seg: { text: ` ✓${formatShortDate(t.completionDate, now)}`, dim: true }, priority: 8 });
  return { segs, flex, right: meta };
}

interface Meta {
  seg: Seg;
  priority: number;
}

/**
 * Puts the metadata at the right edge. When the row is too narrow, metadata
 * pieces drop lowest-priority first until the name keeps about half the
 * row; only then does the name shrink.
 */
function alignRow(left: Seg[], flex: number, meta: Meta[], width: number): Seg[] {
  if (meta.length === 0) return left;
  const lw = left.reduce((n, x) => n + cellWidth(x.text), 0);
  const nameW = cellWidth(left[flex]?.text ?? '');
  const keepName = Math.min(nameW, Math.max(16, Math.floor(width / 2)));
  const budget = width - (lw - nameW + keepName) - 1;
  let kept = meta.map((m) => ({ ...m }));
  const widthOf = (m: Meta[]) => m.reduce((n, x) => n + cellWidth(x.seg.text), 0);
  while (kept.length && widthOf(kept) > budget) {
    const lowest = kept.reduce((a, b) => (b.priority < a.priority ? b : a));
    // A long text piece (project, tags) is shortened rather than dropped while enough of it stays readable.
    const room = cellWidth(lowest.seg.text) - (widthOf(kept) - budget);
    if (room >= 10) {
      lowest.seg = { ...lowest.seg, text: cut(lowest.seg.text, room) };
      break;
    }
    kept = kept.filter((m) => m !== lowest);
  }
  if (kept.length === 0) return left;
  const right = kept.map((m) => m.seg);
  const shrunk = fitLine(left, Math.max(1, width - widthOf(kept) - 1), flex);
  return [...shrunk, { text: ' ' }, ...right];
}

function listLines(c: Controller, width: number, height: number): ReactNode[] {
  const rows = c.rows();
  const now = c.now();
  const s = c.state;
  const out: ReactNode[] = [];
  for (let i = s.scroll; i < Math.min(rows.length, s.scroll + height); i++) {
    const row = rows[i];
    const r = rowSegments(c, row, now);
    let segs = alignRow(r.segs, r.flex, r.right ?? [], width);
    const selected = i === s.cursor;
    if (selected) {
      const focused = s.pane === 'list' && !s.overlay;
      segs = segs.map((x) => (focused ? { ...x, inverse: true } : { ...x, bold: true, underline: x.text.trim().length > 0 }));
    }
    out.push(<Line key={row.key} segs={segs} width={width} />);
  }
  return [...out, ...blankLines(height - out.length, width, out.length)];
}

// ── panes ───────────────────────────────────────────────────────────────────

/**
 * OmniFocus 4's own perspective colors, read from the named colors in its asset
 * catalog (inboxColor, forecastColor, …), dark-appearance variants where it has
 * them. Custom perspectives use their icon color, else defaultPerspectivesColor.
 */
export const PERSPECTIVE_COLORS: Record<string, string> = {
  inbox: '#7272A3',
  forecast: '#FF383C',
  flagged: '#FF8D28',
  projects: '#0088FF',
  tags: '#9F46F2',
  nearby: '#34C759',
  review: '#6155F5',
};
const DEFAULT_PERSPECTIVE_COLOR = '#9F46F2';

const PERSPECTIVE_GLYPHS: Record<string, string> = {
  inbox: '▣',
  forecast: '◷',
  flagged: '⚑',
  projects: '◇',
  tags: '⌗',
  nearby: '⌖',
  review: '↻',
};

function sidebarLines(c: Controller, width: number, height: number): ReactNode[] {
  const s = c.state;
  const ix = c.index;
  if (!ix) return blankLines(height, width);
  const entries = sidebarEntries(ix, c.now());
  const out: ReactNode[] = [];
  entries.forEach((e, i) => {
    if (i === 7 && entries.length > 7) out.push(<Line key="sep" segs={[{ text: ' Custom', dim: true }]} width={width} />);
    const current = e.id === s.perspective;
    const cursor = s.pane === 'sidebar' && i === s.sidebarCursor;
    const num = i < 9 ? `${i + 1} ` : '  ';
    const count = e.count ? String(e.count) : '';
    const persp = s.snap!.perspectives.find((p) => p.id === e.id);
    const color = PERSPECTIVE_COLORS[e.id] ?? persp?.color ?? DEFAULT_PERSPECTIVE_COLOR;
    const glyph = PERSPECTIVE_GLYPHS[e.id] ?? '●';
    const name = pad(e.name, width - count.length - 6);
    out.push(
      <Line
        key={e.id}
        width={width}
        segs={[
          { text: ` ${num}`, inverse: cursor, dim: !cursor },
          { text: `${glyph} `, color: cursor ? undefined : color, inverse: cursor },
          { text: name, bold: current, inverse: cursor, color: current && !cursor ? color : undefined },
          { text: `${count} `, inverse: cursor, color: e.urgency === 'overdue' ? 'red' : e.urgency === 'dueSoon' ? 'yellow' : undefined, dim: !e.urgency },
        ]}
      />
    );
  });
  if (s.focus.length) {
    out.push(<Line key="fsep" segs={[]} width={width} />);
    out.push(<Line key="focus" segs={[{ text: ' Focus', bold: true, color: 'magenta' }]} width={width} />);
    for (const id of s.focus) {
      const name = ix.task.get(id)?.name ?? ix.folder.get(id)?.name ?? id;
      out.push(<Line key={`f${id}`} segs={[{ text: `  ${name}`, color: 'magenta' }]} width={width} />);
    }
  }
  return [...out.slice(0, height), ...blankLines(height - out.length, width, out.length)];
}

function inspectorLines(c: Controller, width: number, height: number): ReactNode[] {
  const fields = c.fields();
  const s = c.state;
  if (fields.length === 0) return [<Line key="none" segs={[{ text: ' Nothing selected', dim: true }]} width={width} />, ...blankLines(height - 1, width, 1)];
  const labelW = 13;
  const out: ReactNode[] = [];
  fields.forEach((f, i) => {
    const selected = s.pane === 'inspector' && i === s.inspectorCursor;
    const tone = f.tone ? TONE[f.tone] : {};
    if (f.label === 'Note') {
      out.push(<Line key="note-sep" segs={[{ text: ` ${'─'.repeat(width - 2)}`, dim: true }]} width={width} />);
      out.push(<Line key="note-l" segs={[{ text: ' Note', bold: true, inverse: selected }, { text: f.value ? '' : '  (empty — e to edit)', dim: true }]} width={width} />);
      for (const [j, line] of wrap(f.value, width - 2).entries()) {
        out.push(<Line key={`note${j}`} segs={[{ text: ` ${line}` }]} width={width} />);
      }
      return;
    }
    if (tone.bold && i === 0) {
      out.push(<Line key={`f${i}`} segs={[{ text: ` ${f.value}`, bold: true, inverse: selected }]} width={width} />);
      out.push(<Line key="kind" segs={[{ text: ` ${f.label}`, dim: true }]} width={width} />);
      out.push(<Line key="sep0" segs={[]} width={width} />);
      return;
    }
    out.push(
      <Line
        key={`f${i}`}
        width={width}
        flex={1}
        segs={[
          { text: ` ${pad(f.label, labelW - 1)}`, dim: true, inverse: selected },
          { text: f.value || '—', ...tone, dim: !f.value || tone.dim, inverse: selected },
        ]}
      />
    );
  });
  return [...out.slice(0, height), ...blankLines(height - out.length, width, out.length)];
}

function wrap(text: string, width: number): string[] {
  const out: string[] = [];
  for (const para of text.split('\n')) {
    let line = '';
    for (const word of para.split(/(\s+)/)) {
      if (cellWidth(line + word) > width) {
        if (line.trim()) out.push(line.trimEnd());
        line = word.trimStart();
        while (cellWidth(line) > width) {
          out.push(cut(line, width));
          line = line.slice(width - 1);
        }
      } else {
        line += word;
      }
    }
    out.push(line);
  }
  return out;
}

// ── overlays ────────────────────────────────────────────────────────────────

function overlayLines(c: Controller, o: Overlay, width: number, height: number): ReactNode[] {
  const out: ReactNode[] = [];
  const title = (t: string) => out.push(<Line key="title" segs={[{ text: ` ${t}`, bold: true, color: 'cyan' }]} width={width} />);
  const query = (q: string, placeholder: string) =>
    out.push(
      <Line key="query" width={width} segs={[{ text: ' › ', color: 'cyan' }, { text: q, bold: true }, { text: ' ', inverse: true }, { text: q ? '' : ` ${placeholder}`, dim: true }]} />
    );
  const listed = (items: { key: string; segs: Seg[] }[], cursor: number) => {
    const room = height - out.length;
    const start = Math.max(0, Math.min(cursor - Math.floor(room / 2), items.length - room));
    items.slice(start, start + room).forEach((item, j) => {
      const i = start + j;
      out.push(<Line key={item.key} width={width} flex={1} segs={item.segs.map((sg) => (i === cursor ? { ...sg, inverse: true } : sg))} />);
    });
  };

  if (o.kind === 'picker') {
    title(o.title);
    query(o.query, o.multi ? 'type to filter · Space toggles · Enter saves' : 'type to filter · Enter picks');
    const matches = c.pickerMatches(o);
    const items = matches.map((m, i) => ({
      key: `p${m.id}`,
      segs: [
        { text: o.multi ? (o.selected.has(m.id) ? ' [x] ' : ' [ ] ') : !o.query && i < 9 ? ` ${i + 1} ` : '   ' },
        { text: m.label },
        { text: m.detail ? `  ${m.detail}` : '', dim: true },
      ] as Seg[],
    }));
    if (o.create && o.query.trim() && !o.items.some((i) => i.label.toLowerCase() === o.query.trim().toLowerCase())) {
      items.push({ key: 'create', segs: [{ text: ' + ', color: 'green' }, { text: o.create.label(o.query.trim()), color: 'green' }] });
    }
    if (items.length === 0) out.push(<Line key="none" segs={[{ text: '   No matches', dim: true }]} width={width} />);
    listed(items, o.cursor);
  } else if (o.kind === 'palette') {
    title('Commands');
    query(o.query, 'type a command, or a task, project, tag, or perspective to open · > commands only');
    const matches = c.paletteMatches(o.query);
    listed(
      matches.map((m, i) => {
        if (m.command) {
          return {
            key: `c${m.command.id}`,
            segs: expandRight([{ text: `  ${m.command.title}` }, { text: `  ${m.command.group}`, dim: true }], [{ text: `${keyLabel(m.command)} `, color: 'cyan' }], width),
          };
        }
        return { key: `j${m.jump!.id}${i}`, segs: [{ text: `  ${m.jump!.label}` }, { text: `  ${m.jump!.detail}`, dim: true }] };
      }),
      o.cursor
    );
  } else if (o.kind === 'help') {
    title('Keyboard shortcuts — any other key closes · j/k scroll');
    const lines: { key: string; segs: Seg[] }[] = [];
    const groups = new Map<string, Command[]>();
    for (const cmd of c.commands) {
      if (cmd.keys.length === 0 && cmd.hidden) continue;
      const g = groups.get(cmd.group) ?? [];
      g.push(cmd);
      groups.set(cmd.group, g);
    }
    for (const [group, cmds] of groups) {
      lines.push({ key: `g${group}`, segs: [{ text: ` ${group}`, bold: true, underline: true }] });
      for (const cmd of cmds) {
        if (cmd.id.startsWith('perspective') && cmd.id !== 'perspective1' && cmd.id !== 'perspective') continue;
        const keys = cmd.id === 'perspective1' ? '1–9' : keyLabel(cmd) || '(palette)';
        const label = cmd.id === 'perspective1' ? 'Go to perspective 1–9' : cmd.title;
        lines.push({ key: cmd.id, segs: [{ text: `   ${pad(keys, 16)}`, color: 'cyan' }, { text: label }] });
      }
    }
    lines.push({ key: 'fields', segs: [{ text: ' In text fields: Enter saves · Esc cancels · Ctrl+A/E/U/K/W edit · Ctrl+S saves multi-line', dim: true }] });
    for (const l of lines.slice(o.scroll, o.scroll + height - 1)) out.push(<Line key={l.key} segs={l.segs} width={width} />);
  } else if (o.kind === 'confirm') {
    out.push(...blankLines(Math.floor(height / 2) - 1, width));
    out.push(<Line key="msg" segs={[{ text: `  ${o.message}`, bold: true, color: 'yellow' }]} width={width} />);
  } else if (o.kind === 'prompt' && o.multiline) {
    title(o.title);
    out.push(<Line key="hint" segs={[{ text: ` ${o.hint ?? ''}`, dim: true }]} width={width} />);
    let offset = 0;
    for (const [j, line] of o.value.split('\n').entries()) {
      const col = o.cursor - offset;
      const segs: Seg[] = [{ text: ' ' }];
      if (col >= 0 && col <= line.length) {
        segs.push({ text: line.slice(0, col) }, { text: line.charAt(col) || ' ', inverse: true }, { text: line.slice(col + 1) });
      } else {
        segs.push({ text: line });
      }
      out.push(<Line key={`ml${j}`} segs={segs} width={width} />);
      offset += line.length + 1;
    }
  }
  return [...out.slice(0, height), ...blankLines(height - out.length, width, out.length)];
}

/** Left segments, then padding, then right segments ending at the right edge. */
function expandRight(left: Seg[], right: Seg[], width: number): Seg[] {
  const used = [...left, ...right].reduce((n, x) => n + cellWidth(x.text), 0);
  return [...left, { text: ' '.repeat(Math.max(1, width - used)) }, ...right];
}

export function keyLabel(cmd: Command): string {
  return cmd.keys
    .slice(0, 2)
    .map((k) => k.replace(/<C-(.)>/g, '^$1').replace(/<S-Tab>/, '⇧Tab').replace(/<([A-Za-z]+)>/g, '$1').replace(/ /g, ''))
    .join(' ');
}

// ── bars ────────────────────────────────────────────────────────────────────

function topBar(c: Controller, width: number) {
  const s = c.state;
  const view = c.view();
  const vs = c.viewState();
  const left: Seg[] = [
    { text: ' OmniFocus ', bold: true, inverse: true },
    { text: ` ${view.title}`, bold: true },
    { text: `  ${AVAILABILITY_LABEL[vs.availability]}`, color: 'cyan' },
  ];
  if (s.focus.length) left.push({ text: '  ◎ focused', color: 'magenta' });
  if (vs.filter) left.push({ text: `  /${vs.filter}`, color: 'yellow' });
  if (s.marked.size) left.push({ text: `  ${s.marked.size} marked`, color: 'magenta' });
  const right: Seg[] = [];
  if (s.loading) right.push({ text: 'loading… ', color: 'yellow' });
  else if (s.saving.length) right.push({ text: `saving${s.saving.length > 1 ? ` ${s.saving.length}` : ''}… `, color: 'yellow' });
  else if (s.snap) right.push({ text: `read ${new Date(s.snap.generatedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })} `, dim: true });
  return <Line segs={expandRight(left, right, width)} width={width} />;
}

export function hints(c: Controller): string {
  const s = c.state;
  if (s.pane === 'sidebar') return 'j/k perspective · Enter/l list · Tab pane · ^K commands · ? help';
  if (s.pane === 'inspector') return 'j/k field · Enter edit · h/Esc back · ? help';
  const r = c.currentRow();
  if (!r) return 'c capture · o new · v show · / filter · ^K commands · ? help · q quit';
  if (r.kind === 'folder') return 'a new project · o new folder · r rename · M move · D drop · F focus · z fold · ^K · ?';
  if (r.kind === 'tag') return 'a new tag inside · o new tag · r rename · H hold · D drop · M move · z fold · ^K · ?';
  if (r.kind === 'project' || c.currentTask()?.isProjectRoot) return 'a add action · x complete · H hold · R reviewed · T type · d due · F focus · M move · ^K · ?';
  return 'x done · f flag · d due · s defer · t tags · M move · e note · o new · Space mark · ^K · ?';
}

function statusBar(c: Controller, width: number) {
  const s = c.state;
  const o = s.overlay;
  if (o?.kind === 'prompt' && !o.multiline) {
    const before = o.value.slice(0, o.cursor);
    const at = o.value.slice(o.cursor, o.cursor + 1) || ' ';
    const after = o.value.slice(o.cursor + 1);
    const segs: Seg[] = [{ text: ` ${o.title}: `, bold: true, color: 'cyan' }, { text: before }, { text: at, inverse: true }, { text: after }];
    const err = s.error ? [{ text: `  ${s.error}`, color: 'red' }] : o.hint ? [{ text: `  ${o.hint}`, dim: true }] : [];
    return <Line segs={[...segs, ...err]} width={width} />;
  }
  if (s.error) return <Line segs={[{ text: ` ✗ ${s.error}`, color: 'red' }]} width={width} />;
  if (s.pendingKeys.length) return <Line segs={[{ text: ` ${s.pendingKeys.join('')}…`, color: 'cyan' }]} width={width} />;
  if (s.message) return <Line segs={[{ text: ` ${s.message}`, color: 'green' }]} width={width} />;
  if (s.warnings.length) return <Line segs={[{ text: ` ⚠ ${s.warnings[0]}`, color: 'yellow' }]} width={width} />;
  return <Line segs={[{ text: ` ${hints(c)}`, dim: true }]} width={width} />;
}

// ── screen ──────────────────────────────────────────────────────────────────

export function Screen({ c }: { c: Controller }) {
  const s = c.state;
  const height = c.listHeight();
  const layout = c.layout();
  const o = s.overlay;
  const panelOverlay = o && !(o.kind === 'prompt' && !o.multiline);

  if (!s.snap) {
    const msg = s.error ?? 'Reading OmniFocus…';
    return (
      <Box flexDirection="column" width={s.width} height={s.height}>
        {topBar(c, s.width)}
        <Column width={s.width} lines={[...blankLines(Math.floor(height / 2), s.width), <Line key="msg" segs={[{ text: `  ${msg}`, color: s.error ? 'red' : undefined }]} width={s.width} />, ...blankLines(height - Math.floor(height / 2) - 1, s.width, 99)]} />
        <Line segs={[{ text: s.error ? ' Ctrl+R retries · q quits' : '', dim: true }]} width={s.width} />
      </Box>
    );
  }

  const main: ReactNode[] = [];
  if (layout.sidebar) {
    main.push(<Column key="sidebar" width={layout.sidebar} lines={sidebarLines(c, layout.sidebar, height)} />);
    main.push(separator(height, 'sep1'));
  }
  if (panelOverlay) {
    const w = layout.list + (layout.inspector ? layout.inspector + 1 : 0);
    main.push(<Column key="overlay" width={w} lines={overlayLines(c, o, w, height)} />);
  } else {
    main.push(<Column key="list" width={layout.list} lines={listLines(c, layout.list, height)} />);
    if (layout.inspector) {
      main.push(separator(height, 'sep2'));
      main.push(<Column key="inspector" width={layout.inspector} lines={inspectorLines(c, layout.inspector, height)} />);
    }
  }

  return (
    <Box flexDirection="column" width={s.width} height={s.height}>
      {topBar(c, s.width)}
      <Box flexDirection="row" height={height}>
        {main}
      </Box>
      {statusBar(c, s.width)}
    </Box>
  );
}
