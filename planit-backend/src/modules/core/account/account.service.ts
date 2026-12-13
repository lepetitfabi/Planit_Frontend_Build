import crypto from 'node:crypto';
import bcrypt from 'bcryptjs';
import type { Prisma } from '@prisma/client';
import { prisma } from '../../../common/prisma';
import { joinName } from '../profile/names';
import { AppError } from '../../../common/errors';
import { BCRYPT_COST, issueTokens, toUserDto } from '../auth/auth.service';
import { adminPersonIds, notify } from '../notifications/notify';
import { anonymizePerson } from '../privacy/anonymize';

type Tx = Prisma.TransactionClient;

/** Anzeigename einer Person, deren Konto gelöscht wurde (ersetzt den Klarnamen im Schichtplan). */
export const DELETED_PERSON_NAME = 'Gelöschtes Konto';

async function loadUser(userId: number) {
  const user = await prisma.user.findUnique({ where: { id: userId } });
  if (!user) throw new AppError(401, 'TOKEN_INVALID', 'Benutzer existiert nicht mehr.');
  return user;
}

/** Bewusst nicht 401: Das Frontend würde 401 als abgelaufene Sitzung behandeln und abmelden. */
async function assertPassword(passwordHash: string, password: string): Promise<void> {
  if (!(await bcrypt.compare(password, passwordHash))) {
    throw new AppError(403, 'WRONG_PASSWORD', 'Das Passwort ist falsch.');
  }
}

/** Name und Telefon ändern. Der Anzeigename wird abgeleitet und gilt auch für die Personen des Users in allen Events. */
export async function updateProfile(userId: number, input: { firstName?: string; lastName?: string; phone?: string | null }) {
  const current = await loadUser(userId);
  const firstName = input.firstName ?? current.firstName;
  const lastName = input.lastName ?? current.lastName;
  const displayName = joinName(firstName, lastName);
  const nameChanged = displayName !== current.displayName;
  const user = await prisma.$transaction(async (tx) => {
    const updated = await tx.user.update({
      where: { id: userId },
      data: { firstName, lastName, displayName, ...(input.phone !== undefined ? { phone: input.phone } : {}) },
    });
    if (nameChanged) {
      await tx.person.updateMany({ where: { userId }, data: { displayName } });
    }
    return updated;
  });
  return toUserDto(user);
}

export async function changeEmail(userId: number, input: { email: string; password: string }) {
  const user = await loadUser(userId);
  await assertPassword(user.passwordHash, input.password);
  if (input.email === user.email) return toUserDto(user);
  const taken = await prisma.user.findUnique({ where: { email: input.email } });
  if (taken) throw new AppError(409, 'EMAIL_TAKEN', 'Diese E-Mail-Adresse ist bereits registriert.');
  return toUserDto(await prisma.user.update({ where: { id: userId }, data: { email: input.email } }));
}

/** Neues Passwort: Alle Sitzungen (auch auf anderen Geräten) enden, dieses Gerät bekommt neue Tokens. */
export async function changePassword(userId: number, input: { currentPassword: string; newPassword: string }) {
  const user = await loadUser(userId);
  await assertPassword(user.passwordHash, input.currentPassword);
  const passwordHash = await bcrypt.hash(input.newPassword, BCRYPT_COST);
  return prisma.$transaction(async (tx) => {
    await tx.user.update({ where: { id: userId }, data: { passwordHash } });
    await tx.refreshToken.updateMany({ where: { userId, revokedAt: null }, data: { revokedAt: new Date() } });
    return issueTokens(userId, crypto.randomUUID(), tx);
  });
}

/** Alle gespeicherten Daten des Users als JSON (Art. 15 und 20 DSGVO). */
export async function exportData(userId: number) {
  const user = await loadUser(userId);
  const [memberships, persons, sessions, chatMessages, chatSettings, feedback, onboarding] = await Promise.all([
    prisma.eventMembership.findMany({ where: { userId }, include: { event: { select: { id: true, name: true } } } }),
    prisma.person.findMany({
      where: { userId },
      include: {
        event: { select: { id: true, name: true } },
        slots: {
          include: { block: { include: { grid: { include: { category: { select: { name: true } } } } } } },
          orderBy: { block: { startAt: 'asc' } },
        },
        notifications: { orderBy: { createdAt: 'asc' } },
        profileValues: { include: { field: { select: { label: true } } } },
        preference: true,
        unavailability: { orderBy: { startAt: 'asc' } },
      },
    }),
    prisma.refreshToken.findMany({
      where: { userId },
      select: { createdAt: true, expiresAt: true, revokedAt: true },
      orderBy: { createdAt: 'asc' },
    }),
    prisma.chatMessage.findMany({
      where: { authorId: userId, deletedAt: null },
      include: { channel: { select: { name: true, eventId: true } } },
      orderBy: { id: 'asc' },
    }),
    prisma.chatReadState.findMany({ where: { userId }, include: { channel: { select: { name: true, eventId: true } } } }),
    prisma.feedback.findMany({ where: { userId }, orderBy: { createdAt: 'asc' } }),
    prisma.userOnboarding.findMany({ where: { userId }, orderBy: { seenAt: 'asc' } }),
  ]);
  const roleByEvent = new Map(memberships.map((m) => [m.eventId, m]));
  return {
    exportedAt: new Date().toISOString(),
    format: 'planit-export-v1',
    user: {
      id: user.id,
      email: user.email,
      firstName: user.firstName,
      lastName: user.lastName,
      displayName: user.displayName,
      phone: user.phone,
      createdAt: user.createdAt,
      privacyNoticeAt: user.privacyNoticeAt,
      privacyNoticeVersion: user.privacyNoticeVersion,
    },
    events: persons.map((p) => ({
      eventId: p.event.id,
      eventName: p.event.name,
      role: roleByEvent.get(p.eventId)?.role ?? null,
      memberSince: roleByEvent.get(p.eventId)?.createdAt ?? null,
      person: { id: p.id, displayName: p.displayName },
      profile: p.profileValues.map((v) => ({ field: v.field.label, value: v.value, consentAt: v.consentAt, updatedAt: v.updatedAt })),
      preferences: p.preference
        ? {
            categoryIds: p.preference.categoryIds,
            targetMinutes: p.preference.targetMinutes,
            minMinutes: p.preference.minMinutes,
            maxMinutes: p.preference.maxMinutes,
            note: p.preference.note,
            updatedAt: p.preference.updatedAt,
          }
        : null,
      unavailability: p.unavailability.map((u) => ({ startAt: u.startAt, endAt: u.endAt, reason: u.reason })),
      shifts: p.slots.map((s) => ({
        category: s.block.grid.category.name,
        startAt: s.block.startAt,
        endAt: s.block.endAt,
        isLead: s.isLead,
        status: s.status,
        attendance: s.attendance,
        attendanceNote: s.attendanceNote,
      })),
      notifications: p.notifications.map((n) => ({ type: n.type, payload: n.payload, createdAt: n.createdAt, readAt: n.readAt })),
    })),
    sessions,
    chat: {
      messages: chatMessages.map((m) => ({ eventId: m.channel.eventId, channel: m.channel.name, text: m.text, createdAt: m.createdAt })),
      settings: chatSettings.map((s) => ({
        eventId: s.channel.eventId,
        channel: s.channel.name,
        emailNotify: s.emailNotify,
        emailConsentAt: s.emailConsentAt,
      })),
    },
    feedback: feedback.map((f) => ({ kind: f.kind, text: f.text, context: f.context, status: f.status, createdAt: f.createdAt })),
    toursSeen: onboarding.map((o) => ({ key: o.key, seenAt: o.seenAt })),
  };
}

async function lockEvent(tx: Tx, eventId: number): Promise<void> {
  await tx.$queryRaw`SELECT id FROM events WHERE id = ${eventId} FOR UPDATE`;
}

/**
 * Löscht das Konto.
 * - Events, in denen der User einziges Mitglied ist, werden mitgelöscht (nach Bestätigung mit `confirm`).
 * - Ist er in einem Event mit weiteren Mitgliedern der letzte Admin, wird abgelehnt (`LAST_ADMIN`).
 * - Seine Person in den übrigen Events wird anonymisiert. Künftige Schichten werden frei, die Admins informiert;
 *   vergangene bleiben anonym gezählt. Benachrichtigungen an die Person werden gelöscht.
 * - Namenskopien in Benachrichtigungen anderer werden ersetzt, Chat-Nachrichten gelöscht, Feedback anonymisiert.
 */
export async function deleteAccount(userId: number, input: { password: string; confirm: boolean }) {
  const user = await loadUser(userId);
  await assertPassword(user.passwordHash, input.password);

  return prisma.$transaction(
    async (tx) => {
      const memberships = await tx.eventMembership.findMany({
        where: { userId },
        include: { event: { select: { id: true, name: true } } },
        orderBy: { eventId: 'asc' },
      });
      const soleEvents: { id: number; name: string }[] = [];
      const lastAdmin: { id: number; name: string }[] = [];
      for (const m of memberships) {
        await lockEvent(tx, m.eventId);
        const members = await tx.eventMembership.count({ where: { eventId: m.eventId } });
        if (members === 1) {
          soleEvents.push(m.event);
          continue;
        }
        if (m.role === 'admin' && (await tx.eventMembership.count({ where: { eventId: m.eventId, role: 'admin' } })) === 1) {
          lastAdmin.push(m.event);
        }
      }
      if (lastAdmin.length > 0) {
        throw new AppError(
          409,
          'LAST_ADMIN',
          `Du bist der letzte Admin in: ${lastAdmin.map((e) => e.name).join(', ')}. Mache zuerst jemand anderen zum Admin.`,
          { events: lastAdmin },
        );
      }
      if (soleEvents.length > 0 && !input.confirm) {
        throw new AppError(
          409,
          'ACCOUNT_HAS_OWN_EVENTS',
          `Diese Events haben außer dir keine Mitglieder und werden mitgelöscht: ${soleEvents.map((e) => e.name).join(', ')}.`,
          { events: soleEvents },
        );
      }

      if (soleEvents.length > 0) {
        await tx.event.deleteMany({ where: { id: { in: soleEvents.map((e) => e.id) } } });
      }

      const now = new Date();
      const persons = await tx.person.findMany({ where: { userId } });
      for (const person of persons) {
        const freed = await anonymizePerson(tx, person, DELETED_PERSON_NAME, now);
        await notify(tx, {
          eventId: person.eventId,
          personIds: await adminPersonIds(tx, person.eventId),
          type: 'account_deleted',
          // Ohne Namen: Die Benachrichtigung soll keine Kopie der gelöschten Daten sein
          payload: { freedSlots: freed },
          excludePersonId: person.id,
        });
      }

      // Mitgliedschaften, Tokens, Touren, Chat-Nachrichten hängen per Cascade am User; Feedback wird anonym (SetNull)
      await tx.chatChannel.updateMany({ where: { createdById: userId }, data: { createdById: null } });
      await tx.user.delete({ where: { id: userId } });
      return { deletedEvents: soleEvents };
    },
    { maxWait: 10_000, timeout: 30_000 },
  );
}
