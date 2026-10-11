// Evaluates custom perspective filter rules (Perspective.Custom.archivedFilterRules)
// locally, so a perspective opens without switching the OmniFocus window.
// Rule names and values follow Omni's documentation:
// https://omni-automation.com/omnifocus/perspective.html ("Filter Rules and Values").

import dayjs from 'dayjs';
import type { SnapPerspective, SnapTask } from '../lib/snapshot.js';
import { parseDateInput } from './dates.js';
import { isCompleted, isRemaining, type Index } from './model.js';

type Rule = Record<string, unknown>;

const AVAILABLE = new Set(['available', 'next', 'dueSoon', 'overdue']);

const DATE_FIELDS: Record<string, keyof SnapTask> = {
  due: 'effectiveDue',
  defer: 'effectiveDefer',
  planned: 'effectivePlanned',
  completed: 'completionDate',
  dropped: 'dropDate',
  added: 'added',
  changed: 'modified',
};

export function evaluatePerspective(
  ix: Index,
  perspective: SnapPerspective,
  now: Date,
  warnings: string[]
): SnapTask[] {
  const rules = (perspective.rules ?? []) as Rule[];
  const aggregation = perspective.aggregation ?? 'all';
  const ctx = new Ctx(ix, now, warnings);
  return ix.snap.tasks.filter((t) => ctx.aggregate(aggregation, rules, t));
}

class Ctx {
  private warned = new Set<string>();

  constructor(
    readonly ix: Index,
    readonly now: Date,
    readonly warnings: string[]
  ) {}

  warn(message: string): void {
    if (this.warned.has(message)) return;
    this.warned.add(message);
    this.warnings.push(message);
  }

  aggregate(type: string, rules: Rule[], t: SnapTask): boolean {
    const active = rules.filter((r) => !('disabledRule' in r));
    if (type === 'any') return active.length === 0 || active.some((r) => this.rule(r, t));
    if (type === 'none') return !active.some((r) => this.rule(r, t));
    return active.every((r) => this.rule(r, t));
  }

  rule(r: Rule, t: SnapTask): boolean {
    if ('aggregateType' in r) {
      return this.aggregate(String(r.aggregateType), (r.aggregateRules as Rule[]) ?? [], t);
    }
    if ('actionAvailability' in r) return this.availability(String(r.actionAvailability), t);
    if ('actionStatus' in r) {
      if (r.actionStatus === 'flagged') return t.effectiveFlagged;
      if (r.actionStatus === 'due') return t.status === 'overdue' || t.status === 'dueSoon';
      return this.unsupported(r);
    }
    if ('actionHasDueDate' in r) return !!t.effectiveDue === !!r.actionHasDueDate;
    if ('actionHasDeferDate' in r) return !!t.effectiveDefer === !!r.actionHasDeferDate;
    if ('actionHasDuration' in r) return !!t.estimatedMinutes === !!r.actionHasDuration;
    if ('actionWithinDuration' in r) {
      return t.estimatedMinutes !== null && t.estimatedMinutes <= Number(r.actionWithinDuration);
    }
    if ('actionIsProject' in r) return t.isProjectRoot === !!r.actionIsProject;
    if ('actionIsGroup' in r)
      return (!t.isProjectRoot && t.childIds.length > 0) === !!r.actionIsGroup;
    if ('actionIsProjectOrGroup' in r) {
      return (t.isProjectRoot || t.childIds.length > 0) === !!r.actionIsProjectOrGroup;
    }
    if ('actionIsLeaf' in r)
      return (!t.isProjectRoot && t.childIds.length === 0) === !!r.actionIsLeaf;
    if ('actionRepeats' in r) return !!t.repetition === !!r.actionRepeats;
    if ('actionIsUntagged' in r) return (t.tagIds.length === 0) === !!r.actionIsUntagged;
    if ('actionHasAnyOfTags' in r) {
      const ids = r.actionHasAnyOfTags as string[];
      return t.tagIds.some((g) => ids.includes(g));
    }
    if ('actionHasAllOfTags' in r) {
      return (r.actionHasAllOfTags as string[]).every((g) => t.tagIds.includes(g));
    }
    if ('actionHasTagWithStatus' in r) return this.tagStatus(String(r.actionHasTagWithStatus), t);
    if ('actionHasNoProject' in r) return (t.inInbox || !t.projectId) === !!r.actionHasNoProject;
    if ('actionIsInSingleActionsList' in r) {
      const p = t.projectId ? this.ix.project.get(t.projectId) : undefined;
      return (!t.isProjectRoot && p?.type === 'singleActions') === !!r.actionIsInSingleActionsList;
    }
    if ('actionHasProjectWithStatus' in r)
      return this.projectStatus(String(r.actionHasProjectWithStatus), t);
    if ('actionWithinFocus' in r) return this.withinFocus(r.actionWithinFocus as string[], t);
    if ('actionMatchingSearch' in r) {
      const text = `${t.name}\n${t.note}`.toLowerCase();
      return (r.actionMatchingSearch as string[]).every((term) =>
        text.includes(String(term).toLowerCase())
      );
    }
    if ('actionDateField' in r) return this.dateRule(r, t);
    return this.unsupported(r);
  }

  unsupported(r: Rule): boolean {
    this.warn(`Unsupported perspective rule, treated as not matching: ${JSON.stringify(r)}`);
    return false;
  }

  availability(value: string, t: SnapTask): boolean {
    switch (value) {
      case 'firstAvailable':
        return this.ix.firstAvailable.has(t.id);
      case 'available':
        return AVAILABLE.has(t.status);
      case 'remaining':
        return isRemaining(t);
      case 'completed':
        return isCompleted(t);
      case 'dropped':
        return t.status === 'dropped';
      default:
        return this.unsupported({ actionAvailability: value });
    }
  }

  tagStatus(value: string, t: SnapTask): boolean {
    return t.tagIds.some((id) => {
      const g = this.ix.tag.get(id);
      if (!g) return false;
      switch (value) {
        case 'remaining':
          return g.status !== 'dropped';
        case 'active':
          return g.status === 'active';
        case 'onHold':
          return g.status === 'on hold';
        case 'dropped':
          return g.status === 'dropped';
        case 'stalled':
          return (
            g.status === 'active' &&
            !(this.ix.tagTasks.get(id) ?? []).some((tid) =>
              AVAILABLE.has(this.ix.task.get(tid)!.status)
            )
          );
        default:
          return this.unsupported({ actionHasTagWithStatus: value });
      }
    });
  }

  projectStatus(value: string, t: SnapTask): boolean {
    const p = t.projectId ? this.ix.project.get(t.projectId) : undefined;
    if (!p) return false;
    const root = this.ix.task.get(p.id);
    switch (value) {
      case 'active':
        return p.status === 'active';
      case 'remaining':
        return p.status === 'active' || p.status === 'on hold';
      case 'onHold':
        return p.status === 'on hold';
      case 'completed':
        return p.status === 'done';
      case 'dropped':
        return p.status === 'dropped';
      case 'stalled':
        return p.status === 'active' && !(root?.childIds ?? []).some((id) => this.hasAvailable(id));
      case 'pending':
        return p.status === 'active' && !!root?.defer && new Date(root.defer) > this.now;
      default:
        return this.unsupported({ actionHasProjectWithStatus: value });
    }
  }

  private hasAvailable(id: string): boolean {
    const t = this.ix.task.get(id);
    if (!t) return false;
    return AVAILABLE.has(t.status) || t.childIds.some((c) => this.hasAvailable(c));
  }

  withinFocus(ids: string[], t: SnapTask): boolean {
    if (!t.projectId) return false;
    if (ids.includes(t.projectId)) return true;
    let folderId = this.ix.project.get(t.projectId)?.folderId ?? null;
    while (folderId) {
      if (ids.includes(folderId)) return true;
      folderId = this.ix.folder.get(folderId)?.parentId ?? null;
    }
    return false;
  }

  dateRule(r: Rule, t: SnapTask): boolean {
    const field = DATE_FIELDS[String(r.actionDateField)];
    if (!field) return this.unsupported(r);
    const raw = t[field] as string | null;
    if (!raw) return false;
    const d = dayjs(raw);
    const now = dayjs(this.now);
    if (r.actionDateIsToday) return d.isSame(now, 'day');
    if (r.actionDateIsYesterday) return d.isSame(now.subtract(1, 'day'), 'day');
    if (r.actionDateIsTomorrow) return d.isSame(now.add(1, 'day'), 'day');
    if (r.actionDateIsInThePast) {
      const spec = r.actionDateIsInThePast as {
        relativeBeforeAmount: number;
        relativeComponent: string;
      };
      const unit = relUnit(spec.relativeComponent);
      if (!unit) return this.unsupported(r);
      return d.isBefore(now) && !d.isBefore(now.subtract(spec.relativeBeforeAmount, unit));
    }
    if (r.actionDateIsInTheNext) {
      const spec = r.actionDateIsInTheNext as {
        relativeAfterAmount: number;
        relativeComponent: string;
      };
      const unit = relUnit(spec.relativeComponent);
      if (!unit) return this.unsupported(r);
      return !d.isBefore(now) && d.isBefore(now.add(spec.relativeAfterAmount, unit));
    }
    if (r.actionDateIsOnDateSpec) {
      const day = this.dateSpec(r.actionDateIsOnDateSpec, r);
      return day !== null && d.isSame(day, 'day');
    }
    if (r.actionDateIsAfterDateSpec || r.actionDateIsBeforeDateSpec) {
      const after = r.actionDateIsAfterDateSpec
        ? this.dateSpec(r.actionDateIsAfterDateSpec, r)
        : null;
      const before = r.actionDateIsBeforeDateSpec
        ? this.dateSpec(r.actionDateIsBeforeDateSpec, r)
        : null;
      if ((r.actionDateIsAfterDateSpec && !after) || (r.actionDateIsBeforeDateSpec && !before))
        return false;
      return (!after || !d.isBefore(after, 'day')) && (!before || !d.isAfter(before, 'day'));
    }
    return this.unsupported(r);
  }

  /** A date spec is `{ dynamic: "<text>" }` (a phrase such as "today" or "2 weeks ago") or `{ date: "<iso>" }`. */
  private dateSpec(spec: unknown, r: Rule): Date | null {
    const s = spec as { dynamic?: string; date?: string };
    const text = s.dynamic ?? s.date;
    if (typeof text === 'string') {
      const parsed = parseDateInput(
        text,
        'defer',
        { defaultDueTime: '00:00', defaultStartTime: '00:00', defaultPlannedTime: '00:00' },
        this.now
      );
      if (parsed.ok && parsed.value) return new Date(parsed.value);
    }
    this.unsupported(r);
    return null;
  }
}

function relUnit(c: string): 'year' | 'month' | 'week' | 'day' | 'hour' | null {
  return (['year', 'month', 'week', 'day', 'hour'] as const).find((u) => u === c) ?? null;
}
