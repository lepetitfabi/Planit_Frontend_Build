import type { Prisma } from '@prisma/client';
import { prisma } from '../../common/prisma';
import { AppError } from '../../common/errors';
import { skillsByPerson } from '../core/profile/profile.service';
import { preferencesByPerson } from './preferences.service';
import { type RuleEnv, type RuleKey, type RulePerson, type RuleSetting, type RuleShift, LEGAL_NOTE, RULES, parseDayStart, prepareShift, resolveRules, ruleDef, violationsFor } from './rules';

type Db = Prisma.TransactionClient | typeof prisma;

export async function getRules(eventId: number) {
  const event = await prisma.event.findUnique({ where: { id: eventId }, select: { ruleSettings: true } });
  const rules = resolveRules(event?.ruleSettings);
  return {
    rules: RULES.map((def) => ({
      key: def.key,
      label: def.label,
      description: def.description,
      kind: def.kind,
      unit: def.unit,
      min: def.min ?? null,
      max: def.max ?? null,
      ...rules[def.key],
    })),
    legalNote: LEGAL_NOTE,
  };
}

export async function putRules(eventId: number, input: Partial<Record<RuleKey, Partial<RuleSetting>>>) {
  const event = await prisma.event.findUnique({ where: { id: eventId }, select: { ruleSettings: true } });
  const current = resolveRules(event?.ruleSettings);
  for (const [key, patch] of Object.entries(input) as [RuleKey, Partial<RuleSetting>][]) {
    const def = ruleDef(key);
    if (!def || def.kind === 'fixed' || !patch) continue;
    const next = { ...current[key], ...patch };
    if (def.unit === 'minutes' && next.value !== null) {
      if (typeof next.value !== 'number' || next.value < (def.min ?? 0) || next.value > (def.max ?? Infinity)) {
        throw new AppError(400, 'VALIDATION_ERROR', `${def.label}: Wert zwischen ${def.min} und ${def.max} Minuten angeben.`);
      }
    }
    if (def.unit === 'text' && next.value !== null && typeof next.value !== 'string') {
      throw new AppError(400, 'VALIDATION_ERROR', `${def.label}: Text angeben.`);
    }
    if (def.unit === 'minutes' && next.enabled && next.value === null) {
      throw new AppError(400, 'VALIDATION_ERROR', `${def.label}: Wert fehlt.`);
    }
    current[key] = next;
  }
  const stored = Object.fromEntries(RULES.filter((r) => r.kind !== 'fixed').map((r) => [r.key, current[r.key]]));
  await prisma.event.update({ where: { id: eventId }, data: { ruleSettings: stored as unknown as Prisma.InputJsonObject } });
  return getRules(eventId);
}

export async function loadRuleEnv(eventId: number, db: Db = prisma): Promise<RuleEnv> {
  const event = await db.event.findUnique({ where: { id: eventId }, select: { ruleSettings: true, timezone: true, dayStartTime: true } });
  if (!event) throw new AppError(404, 'EVENT_NOT_FOUND', 'Event nicht gefunden.');
  return { rules: resolveRules(event.ruleSettings), timeZone: event.timezone, dayStartMinutes: parseDayStart(event.dayStartTime) };
}

export type PlanningPerson = RulePerson & { existing: RuleShift[]; hasAccount: boolean };

/**
 * Alles, was Regeln und Verteilung über die Personen eines Events wissen müssen:
 * Skills, Wünsche, Nichtverfügbarkeiten und die schon belegten (nicht freien) Plätze.
 */
export async function loadPlanningPersons(eventId: number, env: RuleEnv, db: Db = prisma, onlyPersonId?: number): Promise<Map<number, PlanningPerson>> {
  const [persons, taken, skills, prefs] = await Promise.all([
    db.person.findMany({ where: { eventId, ...(onlyPersonId ? { id: onlyPersonId } : {}) }, select: { id: true, displayName: true, userId: true }, orderBy: { id: 'asc' } }),
    db.shiftSlot.findMany({
      where: {
        status: { not: 'free' },
        personId: onlyPersonId ?? { not: null },
        block: { grid: { category: { eventId } } },
      },
      select: { id: true, personId: true, isLead: true, block: { select: { id: true, startAt: true, endAt: true, grid: { select: { categoryId: true } } } } },
    }),
    skillsByPerson(eventId, db as Prisma.TransactionClient),
    preferencesByPerson(eventId, db),
  ]);
  const out = new Map<number, PlanningPerson>();
  for (const p of persons) {
    const pref = prefs.get(p.id);
    out.set(p.id, {
      id: p.id,
      name: p.displayName,
      hasAccount: p.userId !== null,
      skills: skills.get(p.id) ?? [],
      wishes: pref?.categoryIds ?? [],
      targetMinutes: pref?.targetMinutes ?? null,
      maxMinutes: pref?.maxMinutes ?? null,
      unavailability: (pref?.unavailability ?? []).map((u) => ({ startAt: u.startAt.getTime(), endAt: u.endAt.getTime() })),
      existing: [],
    });
  }
  for (const t of taken) {
    out.get(t.personId!)?.existing.push(
      prepareShift({ id: t.id, blockId: t.block.id, categoryId: t.block.grid.categoryId, startAt: t.block.startAt, endAt: t.block.endAt, isLead: t.isLead }, env),
    );
  }
  return out;
}

/**
 * Regelwarnungen für eine manuelle Eintragung (ohne Überlappung, die prüft `assertNoOverlap`).
 * Ohne `allow` gibt es 409 RULE_WARNING mit den Meldungen; das UI fragt nach und wiederholt mit `allowRuleWarnings`.
 */
export async function assertRuleWarnings(
  tx: Prisma.TransactionClient,
  eventId: number,
  personId: number,
  slot: { id: number; isLead: boolean; block: { id: number; startAt: Date; endAt: Date; grid: { categoryId: number } } },
  allow: boolean,
): Promise<void> {
  if (allow) return;
  const env = await loadRuleEnv(eventId, tx);
  const person = (await loadPlanningPersons(eventId, env, tx, personId)).get(personId);
  if (!person) return;
  const shift = prepareShift({ id: slot.id, blockId: slot.block.id, categoryId: slot.block.grid.categoryId, startAt: slot.block.startAt, endAt: slot.block.endAt, isLead: slot.isLead }, env);
  const warnings = violationsFor(
    person,
    person.existing.filter((s) => s.id !== slot.id),
    shift,
    env,
  ).filter((v) => v.rule !== 'noOverlap');
  if (warnings.length > 0) {
    const messages = warnings.map((v) => `${person.name} ${v.text}`);
    throw new AppError(409, 'RULE_WARNING', `${messages.join('. ')}.`, { warnings: messages, rules: warnings.map((v) => v.rule) });
  }
}
