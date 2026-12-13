import type { Role } from '@prisma/client';
import { prisma } from '../../common/prisma';
import { AppError } from '../../common/errors';
import { slotInclude, toSlotEntry } from '../schichtplan/dto';
import { listNotifications } from '../core/notifications/notifications.service';

interface Membership {
  eventId: number;
  role: Role;
  personId: number | null;
}

/**
 * Welche Person soll das Dashboard/die Benachrichtigungen zeigen?
 * Standard: die eigene. Admins dürfen zusätzlich verwaltete Personen (ohne Account) öffnen.
 */
export async function resolveViewPerson(membership: Membership, personIdParam?: number) {
  const targetId = personIdParam ?? membership.personId;
  if (targetId === null || targetId === undefined) {
    throw new AppError(404, 'NO_PERSON', 'Für dieses Event gibt es keine Person zu deinem Account.');
  }
  const person = await prisma.person.findFirst({ where: { id: targetId, eventId: membership.eventId } });
  if (!person) throw new AppError(404, 'PERSON_NOT_FOUND', 'Person nicht gefunden.');
  if (person.id !== membership.personId) {
    if (membership.role !== 'admin') {
      throw new AppError(403, 'FORBIDDEN', 'Nur Event-Admins dürfen die Sicht einer anderen Person öffnen.');
    }
    if (person.userId !== null) {
      throw new AppError(403, 'VIEW_NOT_ALLOWED', 'Personen mit eigenem Account sehen ihr Dashboard selbst.');
    }
  }
  return person;
}

export async function getDashboard(membership: Membership, personIdParam?: number) {
  const eventId = membership.eventId;
  const person = await resolveViewPerson(membership, personIdParam);

  const mine = await prisma.shiftSlot.findMany({
    where: { personId: person.id, status: { not: 'free' }, block: { grid: { category: { eventId } } } },
    include: slotInclude,
    orderBy: { block: { startAt: 'asc' } },
  });
  const entries = mine.map(toSlotEntry);

  const isAdmin = membership.role === 'admin';
  const incoming = isAdmin
    ? (
        await prisma.shiftSlot.findMany({
          where: { status: 'requested_by_helper', block: { grid: { category: { eventId } } } },
          include: slotInclude,
          orderBy: { block: { startAt: 'asc' } },
        })
      ).map(toSlotEntry)
    : [];

  return {
    person: { id: person.id, displayName: person.displayName, hasAccount: person.userId !== null, isMe: person.id === membership.personId },
    shifts: entries.filter((e) => e.status === 'confirmed'),
    // offer = Admin hat angefragt (annehmen/ablehnen), pending = eigene Anfrage wartet auf Bestätigung
    requests: entries
      .filter((e) => e.status !== 'confirmed')
      .map((e) => ({ ...e, kind: e.status === 'requested_by_admin' ? ('offer' as const) : ('pending' as const) })),
    incoming,
    notifications: await listNotifications(person.id, 20),
  };
}

/** Zähler für das Dashboard-Icon: Admins sehen offene Helfer-Anfragen, alle ihre eigenen offenen Admin-Anfragen. */
export async function getBadge(membership: Membership): Promise<number> {
  const eventId = membership.eventId;
  const [offers, incoming] = await Promise.all([
    membership.personId !== null
      ? prisma.shiftSlot.count({
          where: { personId: membership.personId, status: 'requested_by_admin', block: { grid: { category: { eventId } } } },
        })
      : Promise.resolve(0),
    membership.role === 'admin'
      ? prisma.shiftSlot.count({
          where: { status: 'requested_by_helper', block: { grid: { category: { eventId } } } },
        })
      : Promise.resolve(0),
  ]);
  return offers + incoming;
}
