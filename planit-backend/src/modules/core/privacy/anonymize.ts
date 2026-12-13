import type { Prisma } from '@prisma/client';

type Tx = Prisma.TransactionClient;

/**
 * Anonymisiert eine Person im Event (Konto gelöscht oder Mitglied entfernt):
 * - künftige Schichten werden frei, vergangene bleiben anonym gezählt
 * - Angaben, Wünsche, Nichtverfügbarkeiten und eigene Benachrichtigungen werden gelöscht
 * - Namenskopien in Benachrichtigungen anderer werden ersetzt
 * - Chat: Kanalmitgliedschaften und Lesestände im Event werden entfernt
 * Liefert die Zahl der frei gewordenen Schichten.
 */
export async function anonymizePerson(
  tx: Tx,
  person: { id: number; eventId: number; userId: number | null },
  label: string,
  now = new Date(),
): Promise<number> {
  const future = await tx.shiftSlot.findMany({
    where: { personId: person.id, status: { not: 'free' }, block: { endAt: { gt: now } } },
    select: { id: true },
  });
  if (future.length > 0) {
    await tx.shiftSlot.updateMany({
      where: { id: { in: future.map((s) => s.id) } },
      data: { status: 'free', personId: null, requestedById: null, attendance: null, attendanceNote: null, version: { increment: 1 } },
    });
  }
  // Notizen zur Anwesenheit vergangener Schichten sind personenbezogen
  await tx.shiftSlot.updateMany({ where: { personId: person.id }, data: { attendanceNote: null } });
  await tx.notification.deleteMany({ where: { personId: person.id } });
  await tx.eventProfileValue.deleteMany({ where: { personId: person.id } });
  await tx.personPreference.deleteMany({ where: { personId: person.id } });
  await tx.personUnavailability.deleteMany({ where: { personId: person.id } });
  await scrubNotificationNames(tx, person.eventId, person.id, label);
  if (person.userId !== null) {
    await tx.chatChannelMember.deleteMany({ where: { userId: person.userId, channel: { eventId: person.eventId } } });
    await tx.chatReadState.deleteMany({ where: { userId: person.userId, channel: { eventId: person.eventId } } });
  }
  await tx.person.update({ where: { id: person.id }, data: { userId: null, displayName: label } });
  return future.length;
}

/** Ersetzt `personName` in Benachrichtigungs-Payloads, die sich auf diese Person beziehen. */
export async function scrubNotificationNames(tx: Tx, eventId: number, personId: number, label: string): Promise<number> {
  const rows = await tx.notification.findMany({
    where: { eventId, payload: { path: '$.personId', equals: personId } },
    select: { id: true, payload: true },
  });
  for (const row of rows) {
    const payload = { ...(row.payload as Prisma.JsonObject), personName: label };
    await tx.notification.update({ where: { id: row.id }, data: { payload } });
  }
  return rows.length;
}
