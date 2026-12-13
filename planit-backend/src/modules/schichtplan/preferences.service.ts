import type { Prisma } from '@prisma/client';
import { prisma } from '../../common/prisma';
import { AppError } from '../../common/errors';
import { registerPersonMergeHook } from '../core/merge-hooks';
import { notify } from '../core/notifications/notify';
import type { PutPreferencesInput } from './schichtplan.schemas';

type Tx = Prisma.TransactionClient;

export interface Viewer {
  userId: number;
  role: 'admin' | 'helper';
  personId: number | null;
}

/** Wünsche einer Person, wie die Verteilung sie liest (Etappe 13) */
export interface PreferenceData {
  categoryIds: number[];
  targetMinutes: number | null;
  minMinutes: number | null;
  maxMinutes: number | null;
  unavailability: { startAt: Date; endAt: Date }[];
}

const asIds = (v: Prisma.JsonValue): number[] => (Array.isArray(v) ? v.filter((x): x is number => typeof x === 'number') : []);

async function loadPerson(eventId: number, personId: number) {
  const person = await prisma.person.findFirst({ where: { id: personId, eventId }, select: { id: true, displayName: true, userId: true } });
  if (!person) throw new AppError(404, 'PERSON_NOT_FOUND', 'Person nicht gefunden.');
  return person;
}

function assertAccess(viewer: Viewer, personId: number) {
  if (viewer.personId !== personId && viewer.role !== 'admin') {
    throw new AppError(403, 'FORBIDDEN', 'Du kannst nur deine eigenen Wünsche sehen und ändern.');
  }
}

export async function getPreferences(eventId: number, personId: number, viewer: Viewer) {
  await loadPerson(eventId, personId);
  assertAccess(viewer, personId);
  const [pref, unavailability] = await Promise.all([
    prisma.personPreference.findUnique({ where: { personId } }),
    prisma.personUnavailability.findMany({ where: { personId }, orderBy: { startAt: 'asc' } }),
  ]);
  let adminChange: { at: Date; byName: string | null } | null = null;
  if (pref?.adminChangedAt) {
    const by = pref.adminChangedById
      ? await prisma.person.findFirst({ where: { eventId, userId: pref.adminChangedById }, select: { displayName: true } })
      : null;
    adminChange = { at: pref.adminChangedAt, byName: by?.displayName ?? null };
  }
  return {
    personId,
    isSelf: viewer.personId === personId,
    categoryIds: pref ? asIds(pref.categoryIds) : [],
    targetMinutes: pref?.targetMinutes ?? null,
    minMinutes: pref?.minMinutes ?? null,
    maxMinutes: pref?.maxMinutes ?? null,
    note: pref?.note ?? null,
    unavailability: unavailability.map((u) => ({ id: u.id, startAt: u.startAt, endAt: u.endAt, reason: u.reason })),
    adminChange,
    updatedAt: pref?.updatedAt ?? null,
  };
}

export async function putPreferences(eventId: number, personId: number, viewer: Viewer, input: PutPreferencesInput) {
  await loadPerson(eventId, personId);
  assertAccess(viewer, personId);
  const isSelf = viewer.personId === personId;

  const categoryIds = [...new Set(input.categoryIds)];
  if (categoryIds.length > 0) {
    const found = await prisma.shiftCategory.count({ where: { eventId, id: { in: categoryIds } } });
    if (found !== categoryIds.length) throw new AppError(404, 'CATEGORY_NOT_FOUND', 'Kategorie nicht gefunden.');
  }

  await prisma.$transaction(async (tx) => {
    const data = {
      categoryIds,
      targetMinutes: input.targetMinutes ?? null,
      minMinutes: input.minMinutes ?? null,
      maxMinutes: input.maxMinutes ?? null,
      note: input.note || null,
      // Speichert die Person selbst, hat sie die Änderung des Admins gesehen
      adminChangedAt: isSelf ? null : new Date(),
      adminChangedById: isSelf ? null : viewer.userId,
    };
    await tx.personPreference.upsert({ where: { personId }, create: { eventId, personId, ...data }, update: data });
    await tx.personUnavailability.deleteMany({ where: { personId } });
    if (input.unavailability.length > 0) {
      await tx.personUnavailability.createMany({
        data: input.unavailability.map((u) => ({
          eventId,
          personId,
          startAt: u.startAt,
          endAt: u.endAt,
          reason: u.reason || null,
          createdById: viewer.userId,
        })),
      });
    }
    if (!isSelf) {
      await notify(tx, { eventId, personIds: [personId], type: 'preferences_changed', payload: {} });
    }
  });
  return getPreferences(eventId, personId, viewer);
}

/** Alle Wünsche eines Events (für Personenvorschlag und automatische Verteilung) */
export async function preferencesByPerson(eventId: number, db: Tx | typeof prisma = prisma): Promise<Map<number, PreferenceData>> {
  const [prefs, unavailability] = await Promise.all([
    db.personPreference.findMany({ where: { eventId } }),
    db.personUnavailability.findMany({ where: { eventId }, select: { personId: true, startAt: true, endAt: true } }),
  ]);
  const out = new Map<number, PreferenceData>();
  const entry = (personId: number) => {
    let e = out.get(personId);
    if (!e) {
      e = { categoryIds: [], targetMinutes: null, minMinutes: null, maxMinutes: null, unavailability: [] };
      out.set(personId, e);
    }
    return e;
  };
  for (const p of prefs) {
    Object.assign(entry(p.personId), {
      categoryIds: asIds(p.categoryIds),
      targetMinutes: p.targetMinutes,
      minMinutes: p.minMinutes,
      maxMinutes: p.maxMinutes,
    });
  }
  for (const u of unavailability) entry(u.personId).unavailability.push({ startAt: u.startAt, endAt: u.endAt });
  return out;
}

// Zusammenführen: Wünsche der Ziel-Person haben Vorrang; Nichtverfügbarkeiten beider bleiben erhalten.
registerPersonMergeHook({
  name: 'preferences',
  async findConflicts() {
    return [];
  },
  async move(tx, ctx) {
    const target = await tx.personPreference.findUnique({ where: { personId: ctx.targetPersonId } });
    if (target) await tx.personPreference.deleteMany({ where: { personId: ctx.sourcePersonId } });
    else await tx.personPreference.updateMany({ where: { personId: ctx.sourcePersonId }, data: { personId: ctx.targetPersonId } });
    await tx.personUnavailability.updateMany({ where: { personId: ctx.sourcePersonId }, data: { personId: ctx.targetPersonId } });
  },
});
