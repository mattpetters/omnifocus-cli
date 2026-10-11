// Exercises every `of tui` edit against the real OmniFocus database, on
// throwaway objects named "zz-of-tui-selftest…", and deletes them at the end,
// even after a failure. Run it after changing src/lib/snapshot.ts:
//
//   bun scripts/selftest-edits.ts
//
// It writes to your database (and so syncs, briefly) but touches nothing that
// existed before. It skips clean up, undo, redo, and sync, which act on the
// whole database.
import { OmniFocus } from '../src/lib/omnifocus.ts';
import type { Edit, Snapshot } from '../src/lib/snapshot.ts';
const of = new OmniFocus();
const P = 'zz-of-tui-selftest';
let failures = 0;
const check = (label: string, ok: boolean, extra: unknown = '') => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${label}`, ok ? '' : JSON.stringify(extra)); if (!ok) failures++; };
async function run(edits: Edit[], label: string, expectError = false) {
  const t = Date.now();
  const r = await of.applyEdits(edits);
  console.log(`  [${label}: ${Date.now() - t}ms${r.error ? ` error: ${r.error}` : ''}]`);
  if (r.error && !expectError) failures++;
  return r;
}
const task = (s: Snapshot, name: string) => s.tasks.find((t) => t.name === name);
const tomorrow = new Date(Date.now() + 86400e3); tomorrow.setHours(17, 0, 0, 0);
const created: { folders: string[]; projects: string[]; tags: string[]; tasks: string[] } = { folders: [], projects: [], tags: [], tasks: [] };

try {
  const r1 = await run([
    { op: 'folder.create', name: `${P} folder` },
    { op: 'project.create', name: `${P} project`, at: { kind: 'folder', folderId: '$0' }, fields: { type: 'sequential', note: 'proj note', due: tomorrow.toISOString(), flagged: true, reviewInterval: { steps: 2, unit: 'weeks' } } },
    { op: 'tag.create', name: `${P} tag` },
    { op: 'task.create', name: `${P} t1`, at: { kind: 'project', id: '$1' }, fields: { tagIds: ['$2'], estimatedMinutes: 15, due: tomorrow.toISOString(), repetition: { ruleString: 'FREQ=WEEKLY', scheduleType: 'fromCompletion', anchorDateKey: 'dueDate', catchUpAutomatically: false } } },
    { op: 'task.create', name: `${P} t2`, at: { kind: 'after', id: '$3' } },
    { op: 'task.create', name: `${P} child`, at: { kind: 'task', id: '$4', at: 'ending' } },
    { op: 'task.parse', text: `${P} parsed ! $10m //parsed note`, at: { kind: 'project', id: '$1' } },
    { op: 'task.create', name: `${P} inbox`, at: { kind: 'inbox' } },
  ], 'create');
  const [F, Pj, G, T1, T2, C, Parsed, I] = r1.created.map((c) => c[0]);
  created.folders.push(F); created.projects.push(Pj); created.tags.push(G); created.tasks.push(I);
  let s = r1.snapshot;
  const proj = s.projects.find((p) => p.id === Pj);
  check('folder created', s.folders.some((f) => f.id === F && f.children.some((c) => c.id === Pj)));
  check('project fields', !!proj && proj.type === 'sequential' && proj.folderId === F && proj.reviewInterval.steps === 2 && task(s, `${P} project`)?.flagged === true && task(s, `${P} project`)?.note === 'proj note', proj);
  const t1 = task(s, `${P} t1`);
  check('task fields', !!t1 && t1.tagIds[0] === G && t1.estimatedMinutes === 15 && t1.repetition?.scheduleType === 'fromCompletion' && t1.due === tomorrow.toISOString(), t1);
  check('task order + child', JSON.stringify(s.tasks.find((t) => t.id === Pj)?.childIds.slice(0, 3)) === JSON.stringify([T1, T2, Parsed]) && task(s, `${P} t2`)?.childIds[0] === C, s.tasks.find((t) => t.id === Pj)?.childIds);
  const parsed = s.tasks.find((t) => t.id === Parsed);
  check('transport text parsed', !!parsed && parsed.name.trim() === `${P} parsed` && parsed.flagged && parsed.estimatedMinutes === 10 && parsed.note === 'parsed note', parsed);
  check('inbox task', s.inboxIds.includes(I));

  const r2 = await run([
    { op: 'task.update', id: T1, fields: { name: `${P} t1 renamed`, flagged: true, defer: tomorrow.toISOString(), planned: tomorrow.toISOString(), note: 'line1\nline2', repetition: null } },
    { op: 'task.move', ids: [T2], at: { kind: 'before', id: T1 } },
    { op: 'task.complete', id: C },
    { op: 'task.addNotification', id: T1, offsetSeconds: -900 },
    { op: 'task.addNotification', id: T1, date: tomorrow.toISOString() },
    { op: 'task.update', id: T2, fields: { sequential: true, completedByChildren: true } },
  ], 'update');
  s = r2.snapshot;
  const t1b = s.tasks.find((t) => t.id === T1);
  check('rename/flag/defer/planned/note/repeat cleared', !!t1b && t1b.name.endsWith('renamed') && t1b.flagged && !!t1b.defer && !!t1b.planned && t1b.note === 'line1\nline2' && t1b.repetition === null, t1b);
  check('notifications added', t1b?.notifications.length === 2, t1b?.notifications);
  check('moved before', s.tasks.find((t) => t.id === Pj)?.childIds[0] === T2);
  check('completed', s.tasks.find((t) => t.id === C)?.completed === true);
  check('sequential + auto-done', s.tasks.find((t) => t.id === T2)?.sequential === true && s.tasks.find((t) => t.id === T2)?.completedByChildren === true);

  const r3 = await run([
    { op: 'task.uncomplete', id: C },
    { op: 'task.drop', id: C, allOccurrences: false },
    { op: 'task.removeNotification', id: T1, index: 0 },
    { op: 'task.move', ids: [I], at: { kind: 'task', id: T1, at: 'ending' } },
  ], 'drop/move');
  s = r3.snapshot;
  check('dropped', s.tasks.find((t) => t.id === C)?.status === 'dropped', s.tasks.find((t) => t.id === C)?.status);
  check('notification removed', s.tasks.find((t) => t.id === T1)?.notifications.length === 1);
  check('inbox task moved under t1', s.tasks.find((t) => t.id === I)?.parentId === T1 && !s.inboxIds.includes(I));

  const r4 = await run([
    { op: 'task.undrop', id: C },
    { op: 'task.duplicate', ids: [T1] },
    { op: 'project.update', id: Pj, fields: { status: 'on hold', type: 'singleActions', nextReviewDate: tomorrow.toISOString() } },
    { op: 'project.markReviewed', id: Pj },
    { op: 'tag.update', id: G, name: `${P} tag2`, allowsNextAction: false, status: 'on hold', childrenAreMutuallyExclusive: true },
    { op: 'tag.create', name: `${P} child tag`, at: { kind: 'parent', parentId: G } },
    { op: 'folder.update', id: F, name: `${P} folder2` },
    { op: 'project.duplicate', ids: [Pj] },
  ], 'undrop/dup/project/tag');
  s = r4.snapshot;
  const [, dupTask, , , , childTag, , dupProj] = r4.created.map((c) => c[0]);
  created.tags.push(childTag); created.projects.push(dupProj);
  check('undropped', s.tasks.find((t) => t.id === C)?.status !== 'dropped');
  check('task duplicated', !!s.tasks.find((t) => t.id === dupTask));
  const p2 = s.projects.find((p) => p.id === Pj);
  check('project hold/type/reviewed', p2?.status === 'on hold' && p2.type === 'singleActions' && !!p2.lastReviewDate && new Date(p2.lastReviewDate).toDateString() === new Date().toDateString(), p2);
  const g2 = s.tags.find((g) => g.id === G);
  check('tag updated', g2?.name === `${P} tag2` && !g2.allowsNextAction && g2.status === 'on hold' && g2.childrenAreMutuallyExclusive && g2.childIds.includes(childTag), g2);
  check('folder renamed', s.folders.find((f) => f.id === F)?.name === `${P} folder2`);
  check('project duplicated', !!s.projects.find((p) => p.id === dupProj));

  const r5 = await run([
    { op: 'task.convertToProject', id: dupTask, folderId: F },
    { op: 'tag.move', ids: [childTag], at: { kind: 'parent', parentId: null } },
    { op: 'tag.move', ids: [childTag], at: { kind: 'before', id: G } },
    { op: 'section.move', refs: [{ kind: 'project', id: dupProj }], at: { kind: 'folder', folderId: null } },
    { op: 'section.move', refs: [{ kind: 'project', id: dupProj }], at: { kind: 'folder', folderId: F, at: 'beginning' } },
    { op: 'project.complete', id: dupProj },
  ], 'convert/move');
  s = r5.snapshot;
  const conv = r5.created[0][0];
  if (conv) created.projects.push(conv);
  check('converted to project', !!s.projects.find((p) => p.id === conv && p.folderId === F), conv);
  const top = s.topTagIds;
  check('tag moved before', top.indexOf(childTag) >= 0 && top.indexOf(childTag) === top.indexOf(G) - 1, top);
  check('section moved', s.folders.find((f) => f.id === F)?.children[0]?.id === dupProj);
  check('project completed', s.projects.find((p) => p.id === dupProj)?.status === 'done');

  // Attachments: embed, read back, remove.
  const bytes = Buffer.from('zz-of-tui-selftest attachment\n');
  const r7 = await run([{ op: 'task.addAttachment', id: T1, name: 'zz.txt', base64: bytes.toString('base64') }], 'attach');
  check('attachment added', r7.snapshot.tasks.find((t) => t.id === T1)?.attachments.join() === 'zz.txt');
  const got = await of.getAttachment(T1, 0);
  check('attachment bytes round-trip', got.name === 'zz.txt' && got.data.equals(bytes), got.name);
  const r8 = await run([{ op: 'task.removeAttachment', id: T1, index: 0 }], 'unattach');
  check('attachment removed', r8.snapshot.tasks.find((t) => t.id === T1)?.attachments.length === 0);

  // Tag location through AppleScript, then cleared.
  const r9 = await run([{ op: 'tag.setLocation', id: G, location: { name: 'Selftest place', latitude: 32.72, longitude: -117.16, radius: 0.5, trigger: 'leaving' } }], 'tag location');
  const loc = r9.snapshot.tags.find((g) => g.id === G)?.location;
  check('tag location set', loc?.name === 'Selftest place' && Math.abs(loc.latitude - 32.72) < 1e-6 && loc.radius === 0.5 && loc.trigger === 'leaving', loc);
  const r10 = await run([{ op: 'tag.setLocation', id: G, location: null }], 'clear tag location');
  check('tag location cleared', r10.snapshot.tags.find((g) => g.id === G)?.location === null);

  // Custom perspective: create by import, edit rules, rename, change layout by re-import, delete.
  const uuid = `zzoftui${Date.now().toString(36)}`;
  const info = { uuid, name: `${P} perspective`, version: '3.0.0.2', filterRules: JSON.stringify([{ actionStatus: 'flagged' }]), topLevelFilterAggregation: 'all', viewState: { viewMode: 'project', viewModeState: { project: { collation: 'project', sort: 'due' } } } };
  await of.importPerspective(info);
  let snapP = await of.getSnapshot();
  let persp = snapP.perspectives.find((p) => p.id === uuid);
  check('perspective created', persp?.name === `${P} perspective` && persp.layout?.collation === 'project' && persp.layout.sort === 'due', persp);
  const r11 = await run([{ op: 'perspective.setRules', id: uuid, rules: [{ actionAvailability: 'available' }], aggregation: 'any' }, { op: 'perspective.rename', id: uuid, name: `${P} perspective 2` }], 'perspective rules + rename');
  persp = r11.snapshot.perspectives.find((p) => p.id === uuid);
  check('perspective rules + rename', persp?.name === `${P} perspective 2` && persp.aggregation === 'any' && JSON.stringify(persp.rules) === '[{"actionAvailability":"available"}]', persp);
  const current = await of.getPerspectiveInfo(uuid);
  await of.importPerspective({ ...current, uuid, name: `${P} perspective 3`, viewState: { viewMode: 'context', viewModeState: { context: { collation: 'due', sort: 'name' } } } });
  snapP = await of.getSnapshot();
  persp = snapP.perspectives.find((p) => p.id === uuid);
  check('perspective layout replaced in place', snapP.perspectives.filter((p) => p.id === uuid).length === 1 && persp?.name === `${P} perspective 3` && persp.layout?.viewMode === 'context' && persp.layout.collation === 'due' && persp.aggregation === 'any', persp);
  const r12 = await run([{ op: 'perspective.delete', id: uuid }], 'perspective delete');
  check('perspective deleted', !r12.snapshot.perspectives.some((p) => p.id === uuid));

  const r6 = await run([{ op: 'project.uncomplete', id: dupProj }, { op: 'task.update', id: 'does-not-exist', fields: { name: 'x' } }, { op: 'task.update', id: T1, fields: { name: 'should not run' } }], 'error path', true);
  check('error stops the batch, earlier edits applied', r6.error === 'Task not found: does-not-exist' && r6.snapshot.projects.find((p) => p.id === dupProj)?.status !== 'done' && !r6.snapshot.tasks.some((t) => t.name === 'should not run'), r6.error);
} catch (err) {
  console.log('CRASH', err);
  failures++;
} finally {
  // Delete everything created, whatever happened above.
  const s = await of.getSnapshot();
  const edits: Edit[] = [];
  for (const t of s.tasks) if (t.name.startsWith(P) && !t.isProjectRoot && (t.inInbox || !t.projectId)) edits.push({ op: 'task.delete', id: t.id });
  for (const f of s.folders) if (f.name.startsWith(P)) edits.push({ op: 'folder.delete', id: f.id });
  for (const p of s.projects) if (s.tasks.find((t) => t.id === p.id)?.name.startsWith(P) && !s.folders.some((f) => f.name.startsWith(P) && f.id === p.folderId)) edits.push({ op: 'project.delete', id: p.id });
  for (const p of s.perspectives) if (p.kind === 'custom' && p.name.startsWith(P)) edits.push({ op: 'perspective.delete', id: p.id });
  for (const g of s.tags) if (g.name.startsWith(P) && !(g.parentId && s.tags.find((x) => x.id === g.parentId)?.name.startsWith(P))) edits.push({ op: 'tag.delete', id: g.id });
  const r = await of.applyEdits(edits);
  const left = [...r.snapshot.tasks.map((t) => t.name), ...r.snapshot.folders.map((f) => f.name), ...r.snapshot.tags.map((g) => g.name), ...r.snapshot.perspectives.map((p) => p.name)].filter((n) => n.startsWith(P));
  console.log(`cleanup: ${edits.length} deletes, error=${r.error}, leftover=${JSON.stringify(left)}`);
  if (left.length) failures++;
}
console.log(failures ? `${failures} FAILURE(S)` : 'ALL OK');
