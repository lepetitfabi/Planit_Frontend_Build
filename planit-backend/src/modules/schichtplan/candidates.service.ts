import { prisma } from '../../common/prisma';
import { AppError } from '../../common/errors';
import { type CandidateAssignment, type CandidateInput, rankCandidates } from './candidates';
import { prepareShift, violationsFor } from './rules';
import { loadPlanningPersons, loadRuleEnv } from './rules.service';

/**
 * Personenvorschlag für einen Platz (nur Admins): Einordnung und Sortierung passieren hier im Backend,
 * das Frontend zeigt nur an. Suche über den Namen, Paginierung über beide Gruppen hinweg.
 * Regelverstöße (Etappe 13) und Nichtverfügbarkeit erscheinen als Warnungen und schieben in „schon verplant“.
 */
export async function slotCandidates(eventId: number, slotId: number, query: { q?: string; offset: number; limit: number }) {
  const slot = await prisma.shiftSlot.findFirst({
    where: { id: slotId, block: { grid: { category: { eventId } } } },
    include: { block: { include: { grid: { select: { categoryId: true } } } } },
  });
  if (!slot) throw new AppError(404, 'SLOT_NOT_FOUND', 'Schichtplatz nicht gefunden.');

  const env = await loadRuleEnv(eventId);
  const [persons, taken] = await Promise.all([
    loadPlanningPersons(eventId, env),
    prisma.shiftSlot.findMany({
      where: { status: { not: 'free' }, personId: { not: null }, block: { grid: { category: { eventId } } } },
      select: {
        id: true,
        personId: true,
        block: { select: { id: true, startAt: true, endAt: true, grid: { select: { category: { select: { id: true, name: true } } } } } },
      },
    }),
  ]);

  const byPerson = new Map<number, CandidateAssignment[]>();
  for (const t of taken) {
    if (t.id === slot.id) continue;
    const list = byPerson.get(t.personId!) ?? [];
    list.push({
      blockId: t.block.id,
      categoryId: t.block.grid.category.id,
      category: t.block.grid.category.name,
      startAt: t.block.startAt,
      endAt: t.block.endAt,
    });
    byPerson.set(t.personId!, list);
  }

  const categoryId = slot.block.grid.categoryId;
  const shift = prepareShift({ id: slot.id, blockId: slot.blockId, categoryId, startAt: slot.block.startAt, endAt: slot.block.endAt, isLead: slot.isLead }, env);
  const needle = query.q?.toLowerCase();
  const inputs: CandidateInput[] = [...persons.values()]
    .filter((p) => !needle || p.name.toLowerCase().includes(needle))
    .map((p) => {
      const rank = p.wishes.indexOf(categoryId);
      const warnings = violationsFor(
        p,
        p.existing.filter((s) => s.id !== slot.id),
        shift,
        env,
      )
        .filter((v) => v.rule !== 'noOverlap')
        .map((v) => (v.rule === 'unavailability' ? 'Nicht verfügbar' : v.text));
      return {
        id: p.id,
        displayName: p.name,
        hasAccount: p.hasAccount,
        assignments: byPerson.get(p.id) ?? [],
        skills: p.skills,
        wishRank: rank >= 0 ? rank : null,
        targetMinutes: p.targetMinutes,
        maxMinutes: p.maxMinutes,
        warnings,
      };
    });
  const ranked = rankCandidates(
    { blockId: slot.blockId, categoryId, startAt: slot.block.startAt, endAt: slot.block.endAt, isLead: slot.isLead },
    inputs,
  );
  const items = ranked.slice(query.offset, query.offset + query.limit);
  return {
    items,
    total: ranked.length,
    availableCount: ranked.filter((c) => c.group === 'available').length,
    busyCount: ranked.filter((c) => c.group === 'busy').length,
    offset: query.offset,
    limit: query.limit,
  };
}
