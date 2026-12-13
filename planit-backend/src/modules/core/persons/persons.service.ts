import type { Person, Prisma } from '@prisma/client';
import { prisma } from '../../../common/prisma';
import { AppError } from '../../../common/errors';
import { scrubNotificationNames } from '../privacy/anonymize';
import { getPersonMergeHooks, type MergeConflict } from '../merge-hooks';

export interface MergeResult {
  personId: number;
  userId: number | null;
}

/**
 * Führt die Person `sourceId` in `targetId` zusammen. Das Ergebnis ist die Ziel-Person.
 * Ein evtl. vorhandener Account der Quell-Person geht auf die Ziel-Person über; die Quell-Person wird gelöscht.
 * Läuft innerhalb einer übergebenen Transaktion, damit Aufrufer (z. B. Einladung annehmen) alles atomar ausführen.
 */
export async function mergePersons(
  tx: Prisma.TransactionClient,
  eventId: number,
  targetId: number,
  sourceId: number,
): Promise<MergeResult> {
  if (targetId === sourceId) {
    throw new AppError(400, 'MERGE_SAME_PERSON', 'Eine Person kann nicht mit sich selbst zusammengeführt werden.');
  }
  const [target, source] = await Promise.all([
    tx.person.findFirst({ where: { id: targetId, eventId } }),
    tx.person.findFirst({ where: { id: sourceId, eventId } }),
  ]);
  if (!target || !source) {
    throw new AppError(404, 'PERSON_NOT_FOUND', 'Person nicht gefunden.');
  }
  if (target.userId && source.userId) {
    throw new AppError(
      409,
      'MERGE_BOTH_ACCOUNTS',
      'Beide Personen haben bereits einen Account und können nicht zusammengeführt werden.',
    );
  }

  const ctx = { eventId, sourcePersonId: source.id, targetPersonId: target.id };
  const hooks = getPersonMergeHooks();
  const conflicts: MergeConflict[] = (await Promise.all(hooks.map((h) => h.findConflicts(tx, ctx)))).flat();
  if (conflicts.length > 0) {
    throw new AppError(
      409,
      'MERGE_CONFLICTS',
      'Zusammenführen nicht möglich: Es gibt Konflikte, die ein Admin zuerst lösen muss.',
      conflicts,
    );
  }
  for (const hook of hooks) {
    await hook.move(tx, ctx);
  }

  const userId = target.userId ?? source.userId;
  // Quelle zuerst löschen, damit der Unique-Index (eventId, userId) frei wird
  await tx.person.delete({ where: { id: source.id } });
  if (userId !== null && userId !== target.userId) {
    await tx.person.update({ where: { id: target.id }, data: { userId } });
    // Die Person hat jetzt einen Account: offene personenbezogene Links sind hinfällig
    await tx.invitation.updateMany({
      where: { personId: target.id, type: 'person', revokedAt: null, usedAt: null },
      data: { revokedAt: new Date() },
    });
  }
  return { personId: target.id, userId };
}

export async function listPersons(eventId: number, viewer: { userId: number; isAdmin: boolean }) {
  const now = new Date();
  const event = await prisma.event.findUniqueOrThrow({ where: { id: eventId }, select: { showEmailToMembers: true } });
  const [persons, memberships, invitations] = await Promise.all([
    prisma.person.findMany({
      where: { eventId },
      orderBy: { displayName: 'asc' },
      include: { user: { select: { email: true, phone: true } } },
    }),
    viewer.isAdmin ? prisma.eventMembership.findMany({ where: { eventId } }) : Promise.resolve([]),
    viewer.isAdmin
      ? prisma.invitation.findMany({
          where: { eventId, type: 'person', revokedAt: null, usedAt: null, expiresAt: { gt: now } },
        })
      : Promise.resolve([]),
  ]);
  const roleByUser = new Map(memberships.map((m) => [m.userId, m.role]));
  const inviteByPerson = new Map(invitations.map((i) => [i.personId, i]));

  return persons.map((p) => ({
    id: p.id,
    displayName: p.displayName,
    hasAccount: p.userId !== null,
    isMe: p.userId === viewer.userId,
    ...(!viewer.isAdmin && event.showEmailToMembers ? { email: p.user?.email ?? null } : {}),
    ...(viewer.isAdmin
      ? {
          userId: p.userId,
          email: p.user?.email ?? null,
          phone: p.user?.phone ?? null,
          role: p.userId !== null ? (roleByUser.get(p.userId) ?? null) : null,
          invitation: inviteByPerson.has(p.id)
            ? { id: inviteByPerson.get(p.id)!.id, expiresAt: inviteByPerson.get(p.id)!.expiresAt }
            : null,
        }
      : {}),
  }));
}

export async function createPerson(eventId: number, displayName: string): Promise<Person> {
  return prisma.person.create({ data: { eventId, displayName } });
}

export async function renamePerson(eventId: number, personId: number, displayName: string): Promise<Person> {
  const person = await prisma.person.findFirst({ where: { id: personId, eventId } });
  if (!person) throw new AppError(404, 'PERSON_NOT_FOUND', 'Person nicht gefunden.');
  return prisma.person.update({ where: { id: personId }, data: { displayName } });
}

/**
 * Löscht eine verwaltete Person (ohne Account). Mitglieder mit Account müssen zuerst aus dem Event entfernt werden.

 * Belegte Plätze der Person werden dabei wieder frei.
 */
export async function deletePerson(eventId: number, personId: number): Promise<void> {
  const person = await prisma.person.findFirst({ where: { id: personId, eventId } });
  if (!person) throw new AppError(404, 'PERSON_NOT_FOUND', 'Person nicht gefunden.');
  if (person.userId !== null) {
    throw new AppError(
      409,
      'PERSON_HAS_ACCOUNT',
      'Diese Person hat einen Account. Entferne sie zuerst als Mitglied aus dem Event.',
    );
  }
  await prisma.$transaction(async (tx) => {
    // Belegte Plätze der Person werden wieder frei
    await tx.shiftSlot.updateMany({
      where: { personId },
      data: {
        personId: null,
        status: 'free',
        requestedById: null,
        attendance: null,
        attendanceNote: null,
        version: { increment: 1 },
      },
    });
    // Namenskopien in Benachrichtigungen anderer nicht stehen lassen
    await scrubNotificationNames(tx, eventId, personId, 'Gelöschte Person');
    await tx.person.delete({ where: { id: personId } });
  });
}

export async function mergePersonsInEvent(eventId: number, targetId: number, sourceId: number) {
  return prisma.$transaction((tx) => mergePersons(tx, eventId, targetId, sourceId));
}
