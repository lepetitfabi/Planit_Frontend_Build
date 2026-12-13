import { prisma } from '../../common/prisma';
import { AppError } from '../../common/errors';
import { autoassign } from './autoassign';
import { festivalDay, prepareShift } from './rules';
import { loadPlanningPersons, loadRuleEnv } from './rules.service';
import { type Actor, assignMany } from './slots.service';

export interface AutoScope {
  type: 'event' | 'day' | 'category';
  /** Kalendertag in der Eventzeitzone (YYYY-MM-DD) bei type = day, wie in der Tagesleiste; zählt nach Schichtbeginn */
  day?: string;
  categoryId?: number;
}

/**
 * Vorschlag berechnen (nur freie Plätze im Umfang). Es wird nichts gespeichert. Verwendet nur Daten, die Admins
 * ohnehin sehen; nichts verlässt den Server.
 */
export async function previewAutoassign(eventId: number, scope: AutoScope) {
  if (scope.type === 'category') {
    const category = await prisma.shiftCategory.findFirst({ where: { id: scope.categoryId, eventId } });
    if (!category) throw new AppError(404, 'CATEGORY_NOT_FOUND', 'Kategorie nicht gefunden.');
  }
  const env = await loadRuleEnv(eventId);
  const [freeSlots, persons] = await Promise.all([
    prisma.shiftSlot.findMany({
      where: {
        status: 'free',
        block: { grid: { category: { eventId, ...(scope.type === 'category' ? { id: scope.categoryId } : {}) } } },
      },
      select: {
        id: true,
        isLead: true,
        block: { select: { id: true, startAt: true, endAt: true, grid: { select: { category: { select: { id: true, name: true } } } } } },
      },
      orderBy: { id: 'asc' },
    }),
    loadPlanningPersons(eventId, env),
  ]);
  const shifts = freeSlots
    .map((s) => ({
      raw: s,
      shift: prepareShift(
        { id: s.id, blockId: s.block.id, categoryId: s.block.grid.category.id, startAt: s.block.startAt, endAt: s.block.endAt, isLead: s.isLead },
        env,
      ),
    }))
    .filter((x) => scope.type !== 'day' || festivalDay(x.shift.startAt, env.timeZone, 0) === scope.day);

  const result = autoassign(
    shifts.map((x) => x.shift),
    [...persons.values()],
    env,
  );
  const slotInfo = new Map(
    shifts.map(({ raw }) => [
      raw.id,
      { category: raw.block.grid.category.name, categoryId: raw.block.grid.category.id, startAt: raw.block.startAt, endAt: raw.block.endAt, isLead: raw.isLead },
    ]),
  );
  const nameOf = (id: number) => persons.get(id)?.name ?? '';
  return {
    scope,
    freeSlots: shifts.length,
    persons: persons.size,
    assignments: result.assignments.map((a) => ({ ...a, personName: nameOf(a.personId), ...slotInfo.get(a.slotId)! })),
    unfilled: result.unfilled.map((u) => ({ ...u, ...slotInfo.get(u.slotId)! })),
    summary: result.summary.map((s) => ({ ...s, personName: nameOf(s.personId) })),
  };
}

/** Bestätigten Vorschlag anwenden: alles oder nichts, mit den üblichen Prüfungen und Benachrichtigungen. */
export async function applyAutoassign(actor: Actor, input: { assignments: { slotId: number; personId: number }[]; mode: 'request' | 'confirm' }) {
  const seen = new Set<number>();
  for (const a of input.assignments) {
    if (seen.has(a.slotId)) throw new AppError(400, 'VALIDATION_ERROR', 'Ein Platz kommt mehrfach vor.');
    seen.add(a.slotId);
  }
  const results = await assignMany(actor, input.assignments, input.mode);
  return { applied: results.length, mode: input.mode };
}
