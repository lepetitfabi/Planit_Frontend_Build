import { Prisma, type Role } from '@prisma/client';
import { prisma } from '../../common/prisma';
import { AppError } from '../../common/errors';
import { adminPersonIds, markSlotNotificationsRead, notify } from '../core/notifications/notify';
import { registerPersonMergeHook } from '../core/merge-hooks';
import { assertProfileComplete } from '../core/profile/profile.service';
import { overlapFilter } from './time';
import { assertRuleWarnings } from './rules.service';

type Tx = Prisma.TransactionClient;

export interface Actor {
  eventId: number;
  userId: number;
  role: Role;
  personId: number | null;
}

const ctxInclude = { person: true, block: { include: { grid: { include: { category: true } } } } } satisfies Prisma.ShiftSlotInclude;
type SlotCtx = Prisma.ShiftSlotGetPayload<{ include: typeof ctxInclude }>;

// ---------- Hilfen ----------

async function loadSlot(tx: Tx, eventId: number, slotId: number): Promise<SlotCtx> {
  const slot = await tx.shiftSlot.findFirst({
    where: { id: slotId, block: { grid: { category: { eventId } } } },
    include: ctxInclude,
  });
  if (!slot) throw new AppError(404, 'SLOT_NOT_FOUND', 'Schichtplatz nicht gefunden.');
  return slot;
}

/** Sperrt die Person-Zeile, damit zwei gleichzeitige Eintragungen derselben Person die Überschneidungsprüfung nicht umgehen. */
async function lockPerson(tx: Tx, personId: number): Promise<void> {
  await tx.$queryRaw`SELECT id FROM persons WHERE id = ${personId} FOR UPDATE`;
}

async function requirePerson(tx: Tx, eventId: number, personId: number) {
  const person = await tx.person.findFirst({ where: { id: personId, eventId } });
  if (!person) throw new AppError(404, 'PERSON_NOT_FOUND', 'Person nicht gefunden.');
  return person;
}

/** Zeitraum einer Schicht in der Zeitzone des Events, z. B. „12.12., 10:00–12:00“. */
function shiftTime(block: { startAt: Date; endAt: Date }, timeZone: string): string {
  const day = new Intl.DateTimeFormat('de-DE', { timeZone, day: '2-digit', month: '2-digit' });
  const time = new Intl.DateTimeFormat('de-DE', { timeZone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
  return `${day.format(block.startAt)}, ${time.format(block.startAt)}–${time.format(block.endAt)}`;
}

/** Doppelbelegung vermeiden: Gibt es eine überlappende, nicht freie Schicht derselben Person? */
async function assertNoOverlap(tx: Tx, personId: number, slot: SlotCtx, allowOverlap: boolean): Promise<void> {
  const conflicts = await tx.shiftSlot.findMany({
    where: {
      personId,
      id: { not: slot.id },
      status: { not: 'free' },
      block: overlapFilter(slot.block),
    },
    include: { block: { include: { grid: { include: { category: { include: { event: { select: { timezone: true } } } } } } } } },
  });
  if (conflicts.length > 0 && !allowOverlap) {
    const names = conflicts.map((c) => {
      const { category } = c.block.grid;
      const open = c.status === 'confirmed' ? '' : ', noch nicht bestätigt';
      return `${category.name} (${shiftTime(c.block, category.event.timezone)}${open})`;
    });
    throw new AppError(409, 'SHIFT_OVERLAP', `Diese Person ist zur gleichen Zeit schon eingetragen: ${names.join('; ')}.`, {
      conflicts: conflicts.map((c) => ({
        slotId: c.id,
        category: c.block.grid.category.name,
        startAt: c.block.startAt,
        endAt: c.block.endAt,
        status: c.status,
      })),
    });
  }
}

/** Zustandswechsel mit optimistischem Locking (Version). Eine erfasste Anwesenheit gilt danach nicht mehr. */
async function setState(
  tx: Tx,
  slot: SlotCtx,
  data: { status: 'free' | 'requested_by_helper' | 'requested_by_admin' | 'confirmed'; personId: number | null; requestedById: number | null },
): Promise<{ slotId: number; status: typeof data.status }> {
  const result = await tx.shiftSlot.updateMany({
    where: { id: slot.id, version: slot.version },
    data: { ...data, attendance: null, attendanceNote: null, version: { increment: 1 } },
  });
  if (result.count !== 1) {
    throw new AppError(409, 'SLOT_CHANGED', 'Der Platz wurde gerade von jemand anderem geändert. Bitte lade den Plan neu.');
  }
  return { slotId: slot.id, status: data.status };
}

function payload(slot: SlotCtx, person?: { id: number; displayName: string } | null): Prisma.InputJsonObject {
  return {
    slotId: slot.id,
    category: slot.block.grid.category.name,
    startAt: slot.block.startAt.toISOString(),
    endAt: slot.block.endAt.toISOString(),
    isLead: slot.isLead,
    ...(person ? { personId: person.id, personName: person.displayName } : {}),
  };
}

/** Annehmen/Ablehnen darf die Person selbst, oder ein Admin stellvertretend für Personen ohne Account. */
function assertCanActFor(actor: Actor, slot: SlotCtx): { onBehalf: boolean } {
  const own = slot.personId !== null && slot.personId === actor.personId;
  const onBehalf = actor.role === 'admin' && slot.person !== null && slot.person.userId === null;
  if (!own && !onBehalf) {
    throw new AppError(403, 'FORBIDDEN', 'Du darfst für diese Person nichts entscheiden.');
  }
  return { onBehalf: !own && onBehalf };
}

function requireAdmin(actor: Actor): void {
  if (actor.role !== 'admin') throw new AppError(403, 'FORBIDDEN', 'Dafür sind Event-Admin-Rechte nötig.');
}

function expectStatus(slot: SlotCtx, ...allowed: SlotCtx['status'][]): void {
  if (!allowed.includes(slot.status)) {
    throw new AppError(409, 'INVALID_STATE', 'Das ist im aktuellen Status dieses Platzes nicht möglich. Bitte lade den Plan neu.');
  }
}

/**
 * READ COMMITTED statt MySQL-Standard REPEATABLE READ: Wer auf `lockPerson` warten musste, soll danach die
 * inzwischen bestätigten Eintragungen der anderen Transaktion sehen. Mit REPEATABLE READ gilt der Schnappschuss
 * des ersten Lesezugriffs (z. B. `loadSlot` vor `lockPerson`), dann bliebe eine parallele Doppelbelegung unbemerkt.
 */
const run = <T>(fn: (tx: Tx) => Promise<T>) =>
  prisma.$transaction(fn, { maxWait: 10_000, timeout: 15_000, isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted });

// ---------- Aktionen von Helfern ----------

/** Helfer trägt sich in einen freien Platz ein → „angefragt“, Admins werden informiert. Keine Überschneidung erlaubt. */
export function requestSlot(actor: Actor, slotId: number) {
  return run(async (tx) => {
    if (actor.personId === null) throw new AppError(403, 'NO_PERSON', 'Für dieses Event gibt es keine Person zu deinem Account.');
    // Pflichtangaben fehlen: Helfer dürfen sich erst eintragen, wenn sie vollständig sind (Admins sind ausgenommen)
    if (actor.role !== 'admin') await assertProfileComplete(tx, actor.eventId, actor.personId);
    await lockPerson(tx, actor.personId);
    const slot = await loadSlot(tx, actor.eventId, slotId);
    if (slot.status !== 'free') throw new AppError(409, 'SLOT_TAKEN', 'Dieser Platz ist nicht mehr frei.');
    await assertNoOverlap(tx, actor.personId, slot, false);
    const person = await tx.person.findUniqueOrThrow({ where: { id: actor.personId } });
    const result = await setState(tx, slot, { status: 'requested_by_helper', personId: person.id, requestedById: actor.userId });
    await notify(tx, {
      eventId: actor.eventId,
      personIds: await adminPersonIds(tx, actor.eventId),
      type: 'slot_requested',
      payload: payload(slot, person),
      excludePersonId: person.id,
    });
    return result;
  });
}

/** Helfer zieht die eigene Anfrage oder Eintragung zurück. Admins werden informiert. */
export function withdrawSlot(actor: Actor, slotId: number) {
  return run(async (tx) => {
    const slot = await loadSlot(tx, actor.eventId, slotId);
    if (slot.personId === null || slot.personId !== actor.personId) {
      throw new AppError(403, 'FORBIDDEN', 'Du kannst nur eigene Eintragungen zurückziehen.');
    }
    expectStatus(slot, 'requested_by_helper', 'confirmed');
    const person = slot.person!;
    const previousStatus = slot.status;
    const result = await setState(tx, slot, { status: 'free', personId: null, requestedById: null });
    await notify(tx, {
      eventId: actor.eventId,
      personIds: await adminPersonIds(tx, actor.eventId),
      type: 'slot_withdrawn',
      payload: { ...payload(slot, person), previousStatus },
      excludePersonId: person.id,
    });
    return result;
  });
}

/** Admin-Anfrage annehmen (Person selbst oder Admin stellvertretend für eine Person ohne Account). */
export function acceptSlot(actor: Actor, slotId: number, allowOverlap = false) {
  return run(async (tx) => {
    const slot = await loadSlot(tx, actor.eventId, slotId);
    const { onBehalf } = assertCanActFor(actor, slot);
    expectStatus(slot, 'requested_by_admin');
    if (!onBehalf && actor.role !== 'admin') await assertProfileComplete(tx, actor.eventId, slot.personId!);
    await lockPerson(tx, slot.personId!);
    await assertNoOverlap(tx, slot.personId!, slot, onBehalf && allowOverlap);
    const person = slot.person!;
    const result = await setState(tx, slot, { status: 'confirmed', personId: person.id, requestedById: slot.requestedById });
    await markSlotNotificationsRead(tx, { eventId: actor.eventId, type: 'slot_offered', slotId: slot.id, personId: person.id });
    await notify(tx, {
      eventId: actor.eventId,
      personIds: await adminPersonIds(tx, actor.eventId),
      type: 'slot_offer_accepted',
      payload: payload(slot, person),
      excludePersonId: actor.personId,
    });
    return result;
  });
}

export function declineSlot(actor: Actor, slotId: number) {
  return run(async (tx) => {
    const slot = await loadSlot(tx, actor.eventId, slotId);
    assertCanActFor(actor, slot);
    expectStatus(slot, 'requested_by_admin');
    const person = slot.person!;
    const result = await setState(tx, slot, { status: 'free', personId: null, requestedById: null });
    await markSlotNotificationsRead(tx, { eventId: actor.eventId, type: 'slot_offered', slotId: slot.id, personId: person.id });
    await notify(tx, {
      eventId: actor.eventId,
      personIds: await adminPersonIds(tx, actor.eventId),
      type: 'slot_offer_declined',
      payload: payload(slot, person),
      excludePersonId: actor.personId,
    });
    return result;
  });
}

// ---------- Aktionen von Admins ----------

/**
 * Admin trägt eine Person in einen freien Platz ein:
 * `confirm` = sofort bestätigt, `request` = Anfrage, die die Person annehmen muss.
 * Doppelbelegung wird abgelehnt; mit `allowOverlap` (nach Rückfrage im UI) darf der Admin sie bewusst erlauben.
 */
export function assignSlot(
  actor: Actor,
  slotId: number,
  input: { personId: number; mode: 'request' | 'confirm'; allowOverlap?: boolean; allowRuleWarnings?: boolean },
) {
  return run((tx) => assignInTx(tx, actor, slotId, input));
}

/** Kern von `assignSlot`, auch für das Anwenden der automatischen Zuordnung (mehrere Plätze in einer Transaktion). */
export async function assignInTx(
  tx: Tx,
  actor: Actor,
  slotId: number,
  input: { personId: number; mode: 'request' | 'confirm'; allowOverlap?: boolean; allowRuleWarnings?: boolean },
) {
  {
    requireAdmin(actor);
    const person = await requirePerson(tx, actor.eventId, input.personId);
    await lockPerson(tx, person.id);
    const slot = await loadSlot(tx, actor.eventId, slotId);
    if (slot.status !== 'free') throw new AppError(409, 'SLOT_TAKEN', 'Dieser Platz ist nicht mehr frei.');
    await assertNoOverlap(tx, person.id, slot, input.allowOverlap === true);
    await assertRuleWarnings(tx, actor.eventId, person.id, slot, input.allowRuleWarnings === true);
    const status = input.mode === 'confirm' ? 'confirmed' : 'requested_by_admin';
    const result = await setState(tx, slot, { status, personId: person.id, requestedById: actor.userId });
    await notify(tx, {
      eventId: actor.eventId,
      personIds: [person.id],
      type: input.mode === 'confirm' ? 'slot_assigned' : 'slot_offered',
      payload: payload(slot, person),
      excludePersonId: actor.personId,
    });
    return result;
  }
}

/** Mehrere Zuordnungen in einer Transaktion (automatische Zuordnung). Scheitert eine, wird nichts übernommen. */
export function assignMany(actor: Actor, items: { slotId: number; personId: number }[], mode: 'request' | 'confirm') {
  return prisma.$transaction(
    async (tx) => {
      const results = [];
      for (const item of [...items].sort((a, b) => a.personId - b.personId || a.slotId - b.slotId)) {
        try {
          // Regelwarnungen hat der Admin im Vorschlag gesehen; Überlappung bleibt verboten
          results.push(await assignInTx(tx, actor, item.slotId, { personId: item.personId, mode, allowRuleWarnings: true }));
        } catch (err) {
          if (err instanceof AppError) {
            throw new AppError(err.status, err.code, `${err.message} (Platz ${item.slotId}). Es wurde nichts übernommen, bitte den Vorschlag neu berechnen.`, {
              slotId: item.slotId,
              personId: item.personId,
              cause: err.details ?? null,
            });
          }
          throw err;
        }
      }
      return results;
    },
    { maxWait: 10_000, timeout: 60_000, isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted },
  );
}

/** Admin trägt aus. Die Person wird zwingend informiert (auch Personen ohne Account sehen es nach der Verknüpfung). */
export function unassignSlot(actor: Actor, slotId: number) {
  return run(async (tx) => {
    requireAdmin(actor);
    const slot = await loadSlot(tx, actor.eventId, slotId);
    if (slot.status === 'free' || slot.personId === null) {
      throw new AppError(409, 'INVALID_STATE', 'Dieser Platz ist bereits frei.');
    }
    const person = slot.person!;
    const previousStatus = slot.status;
    const result = await setState(tx, slot, { status: 'free', personId: null, requestedById: null });
    await tx.notification.create({
      data: {
        eventId: actor.eventId,
        personId: person.id,
        type: 'slot_unassigned',
        payload: { ...payload(slot, person), previousStatus },
      },
    });
    return result;
  });
}

export function approveSlot(actor: Actor, slotId: number, allowOverlap = false, allowRuleWarnings = false) {
  return run(async (tx) => {
    requireAdmin(actor);
    const slot = await loadSlot(tx, actor.eventId, slotId);
    expectStatus(slot, 'requested_by_helper');
    await lockPerson(tx, slot.personId!);
    await assertNoOverlap(tx, slot.personId!, slot, allowOverlap);
    await assertRuleWarnings(tx, actor.eventId, slot.personId!, slot, allowRuleWarnings);
    const person = slot.person!;
    const result = await setState(tx, slot, { status: 'confirmed', personId: person.id, requestedById: slot.requestedById });
    await markSlotNotificationsRead(tx, { eventId: actor.eventId, type: 'slot_requested', slotId: slot.id, personId: person.id });
    await notify(tx, {
      eventId: actor.eventId,
      personIds: [person.id],
      type: 'slot_request_approved',
      payload: payload(slot, person),
      excludePersonId: actor.personId,
    });
    return result;
  });
}

export function rejectSlot(actor: Actor, slotId: number) {
  return run(async (tx) => {
    requireAdmin(actor);
    const slot = await loadSlot(tx, actor.eventId, slotId);
    expectStatus(slot, 'requested_by_helper');
    const person = slot.person!;
    const result = await setState(tx, slot, { status: 'free', personId: null, requestedById: null });
    await markSlotNotificationsRead(tx, { eventId: actor.eventId, type: 'slot_requested', slotId: slot.id, personId: person.id });
    await notify(tx, {
      eventId: actor.eventId,
      personIds: [person.id],
      type: 'slot_request_rejected',
      payload: payload(slot, person),
      excludePersonId: actor.personId,
    });
    return result;
  });
}

// ---------- Anwesenheit ----------

/**
 * Anwesenheit und Kurznotiz erfassen. Admins dürfen das für alle bestätigten Plätze, eine bestätigte Schichtleitung
 * für Helfer derselben Kategorie, deren Schicht sich mit ihrer überschneidet (Leitung und Helfer haben oft
 * getrennte Raster). `personId` stellt sicher, dass der Eintrag nicht bei einer inzwischen anderen Person landet.
 */
export function setAttendance(
  actor: Actor,
  slotId: number,
  input: { personId: number; status: 'present' | 'absent' | null; note: string | null },
) {
  return run(async (tx) => {
    const slot = await loadSlot(tx, actor.eventId, slotId);
    if (actor.role !== 'admin') {
      const leading =
        !slot.isLead && actor.personId !== null && slot.personId !== actor.personId
          ? await tx.shiftSlot.findFirst({
              where: {
                personId: actor.personId,
                isLead: true,
                status: 'confirmed',
                block: { ...overlapFilter(slot.block), grid: { categoryId: slot.block.grid.categoryId } },
              },
            })
          : null;
      if (!leading) {
        throw new AppError(403, 'FORBIDDEN', 'Nur Admins und die zuständige Schichtleitung dürfen die Anwesenheit erfassen.');
      }
    }
    expectStatus(slot, 'confirmed');
    // Die Version bleibt gleich: Die Anwesenheit ändert nicht, wer eingetragen ist
    const result = await tx.shiftSlot.updateMany({
      where: { id: slot.id, version: slot.version, personId: input.personId, status: 'confirmed' },
      data: { attendance: input.status, attendanceNote: input.note },
    });
    if (result.count !== 1) {
      throw new AppError(409, 'SLOT_CHANGED', 'Der Platz wurde gerade von jemand anderem geändert. Bitte lade den Plan neu.');
    }
    return { slotId: slot.id, attendance: { status: input.status, note: input.note } };
  });
}

// ---------- Zusammenführen von Personen ----------

registerPersonMergeHook({
  name: 'schichtplan',
  async findConflicts(tx, ctx) {
    const sourceSlots = await tx.shiftSlot.findMany({
      where: { personId: ctx.sourcePersonId, status: { not: 'free' } },
      include: { block: { include: { grid: { include: { category: true } } } } },
    });
    const conflicts = [];
    for (const s of sourceSlots) {
      const clash = await tx.shiftSlot.findFirst({
        where: {
          personId: ctx.targetPersonId,
          status: { not: 'free' },
          block: overlapFilter(s.block),
        },
        include: { block: { include: { grid: { include: { category: true } } } } },
      });
      if (clash) {
        conflicts.push({
          code: 'SHIFT_OVERLAP',
          message: `„${s.block.grid.category.name}“ überschneidet sich mit „${clash.block.grid.category.name}“.`,
          details: {
            sourceSlotId: s.id,
            targetSlotId: clash.id,
            sourceStartAt: s.block.startAt,
            sourceEndAt: s.block.endAt,
            targetStartAt: clash.block.startAt,
            targetEndAt: clash.block.endAt,
          },
        });
      }
    }
    return conflicts;
  },
  async move(tx, ctx) {
    await tx.shiftSlot.updateMany({
      where: { personId: ctx.sourcePersonId },
      data: { personId: ctx.targetPersonId, version: { increment: 1 } },
    });
  },
});
