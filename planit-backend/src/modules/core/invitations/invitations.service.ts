import crypto from 'node:crypto';
import type { Invitation, Prisma } from '@prisma/client';
import { env } from '../../../config/env';
import { prisma } from '../../../common/prisma';
import { AppError } from '../../../common/errors';
import { mergePersons } from '../persons/persons.service';

export type InvitationStatus = 'active' | 'used' | 'revoked' | 'expired';

const sha256 = (value: string) => crypto.createHash('sha256').update(value).digest('hex');

export function statusOf(inv: Pick<Invitation, 'revokedAt' | 'usedAt' | 'expiresAt'>): InvitationStatus {
  if (inv.revokedAt) return 'revoked';
  if (inv.usedAt) return 'used';
  if (inv.expiresAt.getTime() <= Date.now()) return 'expired';
  return 'active';
}

/** Wirft den passenden 410-Fehler, wenn der Link nicht (mehr) gültig ist. */
function assertUsable(inv: Pick<Invitation, 'revokedAt' | 'usedAt' | 'expiresAt'>): void {
  switch (statusOf(inv)) {
    case 'revoked':
      throw new AppError(410, 'INVITE_REVOKED', 'Dieser Einladungslink wurde widerrufen.');
    case 'used':
      throw new AppError(410, 'INVITE_USED', 'Dieser Einladungslink wurde bereits benutzt.');
    case 'expired':
      throw new AppError(410, 'INVITE_EXPIRED', 'Dieser Einladungslink ist abgelaufen.');
    default:
      return;
  }
}

async function findByToken(token: string, db: Prisma.TransactionClient = prisma) {
  const inv = await db.invitation.findUnique({
    where: { tokenHash: sha256(token) },
    include: { event: true, person: true },
  });
  if (!inv) throw new AppError(404, 'INVITE_NOT_FOUND', 'Einladungslink nicht gefunden.');
  return inv;
}

// ---------- Admin: verwalten ----------

export async function createInvitation(
  eventId: number,
  adminUserId: number,
  input: { type: 'event' | 'person'; personId?: number; expiresInDays: number },
) {
  const token = crypto.randomBytes(32).toString('base64url');
  const expiresAt = new Date(Date.now() + input.expiresInDays * 24 * 60 * 60 * 1000);

  const inv = await prisma.$transaction(async (tx) => {
    if (input.type === 'person') {
      const person = await tx.person.findFirst({ where: { id: input.personId, eventId } });
      if (!person) throw new AppError(404, 'PERSON_NOT_FOUND', 'Person nicht gefunden.');
      if (person.userId !== null) {
        throw new AppError(409, 'PERSON_ALREADY_LINKED', 'Diese Person ist bereits mit einem Account verknüpft.');
      }
      // Pro Person gibt es höchstens einen aktiven Link: ältere werden widerrufen
      await tx.invitation.updateMany({
        where: { personId: person.id, type: 'person', revokedAt: null, usedAt: null },
        data: { revokedAt: new Date() },
      });
    }
    return tx.invitation.create({
      data: {
        eventId,
        type: input.type,
        personId: input.type === 'person' ? input.personId : null,
        tokenHash: sha256(token),
        expiresAt,
        createdById: adminUserId,
      },
      include: { person: true },
    });
  });

  return {
    ...toDto(inv),
    // Das Klartext-Token gibt es nur jetzt; in der Datenbank steht nur der Hash.
    token,
    url: `${env.FRONTEND_URL.replace(/\/$/, '')}/einladung/${token}`,
  };
}

function toDto(inv: Invitation & { person: { displayName: string } | null }) {
  return {
    id: inv.id,
    type: inv.type,
    personId: inv.personId,
    personName: inv.person?.displayName ?? null,
    status: statusOf(inv),
    expiresAt: inv.expiresAt,
    createdAt: inv.createdAt,
    usedAt: inv.usedAt,
  };
}

export async function listInvitations(eventId: number) {
  const rows = await prisma.invitation.findMany({
    where: { eventId },
    include: { person: true },
    orderBy: { createdAt: 'desc' },
    take: 200,
  });
  return rows.map(toDto);
}

export async function revokeInvitation(eventId: number, invitationId: number): Promise<void> {
  const inv = await prisma.invitation.findFirst({ where: { id: invitationId, eventId } });
  if (!inv) throw new AppError(404, 'INVITATION_NOT_FOUND', 'Einladung nicht gefunden.');
  if (!inv.revokedAt) {
    await prisma.invitation.update({ where: { id: inv.id }, data: { revokedAt: new Date() } });
  }
}

// ---------- Link öffnen / annehmen ----------

/** Vorschau für die Einladungsseite (ohne Login): zeigt nur, was zum Annehmen nötig ist. */
export async function previewInvitation(token: string) {
  const inv = await findByToken(token);
  assertUsable(inv);
  return {
    type: inv.type,
    eventName: inv.event.name,
    personName: inv.person?.displayName ?? null,
    expiresAt: inv.expiresAt,
  };
}

export type AcceptOutcome = 'joined' | 'already_member' | 'linked' | 'merged' | 'already_linked';

export async function acceptInvitation(
  token: string,
  userId: number,
): Promise<{ eventId: number; personId: number; outcome: AcceptOutcome }> {
  return prisma.$transaction(async (tx) => {
    const inv = await findByToken(token, tx);
    assertUsable(inv);
    const eventId = inv.eventId;

    const membership = await tx.eventMembership.findUnique({ where: { eventId_userId: { eventId, userId } } });
    const ownPerson = await tx.person.findUnique({ where: { eventId_userId: { eventId, userId } } });

    // ----- Allgemeiner Event-Link -----
    if (inv.type === 'event') {
      if (membership && ownPerson) {
        return { eventId, personId: ownPerson.id, outcome: 'already_member' as const };
      }
      const user = await tx.user.findUniqueOrThrow({ where: { id: userId } });
      await tx.eventMembership.upsert({
        where: { eventId_userId: { eventId, userId } },
        create: { eventId, userId, role: 'helper' },
        update: {},
      });
      const person =
        ownPerson ?? (await tx.person.create({ data: { eventId, userId, displayName: user.displayName } }));
      return { eventId, personId: person.id, outcome: 'joined' as const };
    }

    // ----- Personenbezogener Link -----
    const person = inv.person;
    if (!person) throw new AppError(404, 'PERSON_NOT_FOUND', 'Die Person zu diesem Link existiert nicht mehr.');
    if (person.userId === userId) {
      return { eventId, personId: person.id, outcome: 'already_linked' as const };
    }
    if (person.userId !== null) {
      throw new AppError(409, 'PERSON_ALREADY_LINKED', 'Diese Person ist bereits mit einem anderen Account verknüpft.');
    }

    // Einmalig einlösen. Die Bedingung schützt vor zwei gleichzeitigen Annahmen desselben Links.
    const claimed = await tx.invitation.updateMany({
      where: { id: inv.id, usedAt: null, revokedAt: null },
      data: { usedAt: new Date(), usedByUserId: userId },
    });
    if (claimed.count !== 1) {
      throw new AppError(410, 'INVITE_USED', 'Dieser Einladungslink wurde bereits benutzt.');
    }

    if (ownPerson) {
      // Der User hatte sich schon selbst eingetragen (eigene Person): zusammenführen, Ziel ist die verwaltete Person.
      // Bei Konflikten (z. B. überlappende Schichten) bricht alles ab und der Link bleibt unbenutzt.
      await mergePersons(tx, eventId, person.id, ownPerson.id);
      if (!membership) {
        await tx.eventMembership.create({ data: { eventId, userId, role: 'helper' } });
      }
      return { eventId, personId: person.id, outcome: 'merged' as const };
    }

    await tx.person.update({ where: { id: person.id }, data: { userId } });
    if (!membership) {
      await tx.eventMembership.create({ data: { eventId, userId, role: 'helper' } });
    }
    return { eventId, personId: person.id, outcome: 'linked' as const };
  });
}
