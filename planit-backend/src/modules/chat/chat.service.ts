import crypto from 'node:crypto';
import type { ChatChannel, Role } from '@prisma/client';
import { prisma } from '../../common/prisma';
import { AppError } from '../../common/errors';
import { sendMailLater } from '../../common/mail';
import { env } from '../../config/env';
import { publish } from './chat.hub';

export interface ChatViewer {
  eventId: number;
  userId: number;
  role: Role;
  personId: number | null;
}

const MAIL_INTERVAL_MS = 15 * 60 * 1000;

// ---------- Zugriff ----------

interface Access {
  canRead: boolean;
  canSend: boolean;
  /** Nachrichten erst ab diesem Zeitpunkt sichtbar (Beitritt), nicht rückwirkend */
  since: Date;
}

async function membershipSince(viewer: ChatViewer): Promise<Date> {
  const m = await prisma.eventMembership.findUnique({ where: { eventId_userId: { eventId: viewer.eventId, userId: viewer.userId } } });
  if (!m) throw new AppError(403, 'NOT_A_MEMBER', 'Du bist kein Mitglied dieses Events.');
  return m.createdAt;
}

/** Kategorien, in denen die Person eingetragen ist (nicht freie Plätze) */
async function myCategoryIds(viewer: ChatViewer): Promise<Set<number>> {
  if (!viewer.personId) return new Set();
  const slots = await prisma.shiftSlot.findMany({
    where: { personId: viewer.personId, status: { not: 'free' } },
    select: { block: { select: { grid: { select: { categoryId: true } } } } },
  });
  return new Set(slots.map((s) => s.block.grid.categoryId));
}

async function accessTo(
  viewer: ChatViewer,
  channel: ChatChannel,
  ctx: { since: Date; categories: Set<number>; memberSince: Map<number, Date> },
): Promise<Access> {
  const none = { canRead: false, canSend: false, since: ctx.since };
  const isAdmin = viewer.role === 'admin';
  switch (channel.type) {
    case 'event':
      return { canRead: true, canSend: true, since: ctx.since };
    case 'category': {
      const ok = isAdmin || (channel.categoryId !== null && ctx.categories.has(channel.categoryId));
      return ok ? { canRead: true, canSend: true, since: ctx.since } : none;
    }
    case 'custom': {
      const joined = ctx.memberSince.get(channel.id);
      return joined ? { canRead: true, canSend: true, since: joined } : none;
    }
    case 'announcement': {
      const joined = ctx.memberSince.get(channel.id);
      const ok = isAdmin || !channel.restricted || joined !== undefined;
      return ok ? { canRead: true, canSend: isAdmin, since: joined && joined > ctx.since ? joined : ctx.since } : none;
    }
  }
}

async function viewerContext(viewer: ChatViewer) {
  const [since, categories, memberships] = await Promise.all([
    membershipSince(viewer),
    myCategoryIds(viewer),
    prisma.chatChannelMember.findMany({ where: { userId: viewer.userId, channel: { eventId: viewer.eventId } } }),
  ]);
  return { since, categories, memberSince: new Map(memberships.map((m) => [m.channelId, m.joinedAt])) };
}

async function loadChannel(viewer: ChatViewer, channelId: number) {
  const channel = await prisma.chatChannel.findFirst({ where: { id: channelId, eventId: viewer.eventId } });
  if (!channel) throw new AppError(404, 'CHANNEL_NOT_FOUND', 'Kanal nicht gefunden.');
  const access = await accessTo(viewer, channel, await viewerContext(viewer));
  if (!access.canRead) throw new AppError(404, 'CHANNEL_NOT_FOUND', 'Kanal nicht gefunden.');
  return { channel, access };
}

/** Für die SSE-Verbindung: darf der Nutzer den Kanal sehen? */
export async function canSee(viewer: ChatViewer, channelId: number): Promise<boolean> {
  try {
    await loadChannel(viewer, channelId);
    return true;
  } catch {
    return false;
  }
}

// ---------- Kanäle ----------

/** Kanäle „Alle“ und je Kategorie werden automatisch angelegt und umbenannt. */
async function ensureAutoChannels(eventId: number): Promise<void> {
  const [event, categories] = await Promise.all([
    prisma.event.findUnique({ where: { id: eventId }, select: { id: true } }),
    prisma.shiftCategory.findMany({ where: { eventId }, select: { id: true, name: true } }),
  ]);
  if (!event) return;
  const wanted = [
    { autoKey: `event:${eventId}`, type: 'event' as const, name: 'Alle', categoryId: null },
    ...categories.map((c) => ({ autoKey: `category:${c.id}`, type: 'category' as const, name: c.name, categoryId: c.id })),
  ];
  const existing = new Map((await prisma.chatChannel.findMany({ where: { eventId, autoKey: { not: null } } })).map((c) => [c.autoKey!, c]));
  for (const w of wanted) {
    const found = existing.get(w.autoKey);
    if (!found) {
      await prisma.chatChannel.upsert({ where: { autoKey: w.autoKey }, create: { eventId, ...w }, update: {} });
    } else if (found.name !== w.name) {
      await prisma.chatChannel.update({ where: { id: found.id }, data: { name: w.name } });
    }
  }
}

const TYPE_ORDER = { announcement: 0, event: 1, category: 2, custom: 3 } as const;

export async function listChannels(viewer: ChatViewer) {
  await ensureAutoChannels(viewer.eventId);
  const ctx = await viewerContext(viewer);
  const channels = await prisma.chatChannel.findMany({ where: { eventId: viewer.eventId }, orderBy: { id: 'asc' } });
  const states = new Map(
    (await prisma.chatReadState.findMany({ where: { userId: viewer.userId, channel: { eventId: viewer.eventId } } })).map((s) => [s.channelId, s]),
  );
  const out = [];
  for (const ch of channels) {
    const access = await accessTo(viewer, ch, ctx);
    if (!access.canRead) continue;
    const state = states.get(ch.id);
    const visible = { channelId: ch.id, deletedAt: null, createdAt: { gte: access.since } };
    const [unread, last] = await Promise.all([
      prisma.chatMessage.count({ where: { ...visible, id: { gt: state?.lastReadMessageId ?? 0 }, authorId: { not: viewer.userId } } }),
      prisma.chatMessage.findFirst({ where: visible, orderBy: { id: 'desc' }, select: { id: true, createdAt: true } }),
    ]);
    out.push({
      id: ch.id,
      type: ch.type,
      name: ch.name,
      categoryId: ch.categoryId,
      restricted: ch.restricted,
      canSend: access.canSend,
      unread,
      lastMessageAt: last?.createdAt ?? null,
      emailNotify: state?.emailNotify ?? false,
    });
  }
  return out.sort((a, b) => TYPE_ORDER[a.type] - TYPE_ORDER[b.type] || a.name.localeCompare(b.name, 'de') || a.id - b.id);
}

export async function unreadTotal(viewer: ChatViewer): Promise<number> {
  return (await listChannels(viewer)).reduce((sum, c) => sum + c.unread, 0);
}

/** Nur Personen mit Account können chatten */
async function usersOfPersons(eventId: number, personIds: number[]) {
  const persons = await prisma.person.findMany({
    where: { eventId, id: { in: personIds } },
    select: { id: true, userId: true, displayName: true },
  });
  if (persons.length !== new Set(personIds).size) throw new AppError(404, 'PERSON_NOT_FOUND', 'Person nicht gefunden.');
  const withoutAccount = persons.filter((p) => p.userId === null);
  if (withoutAccount.length > 0) {
    throw new AppError(400, 'PERSON_WITHOUT_ACCOUNT', `Ohne Account kein Chat: ${withoutAccount.map((p) => p.displayName).join(', ')}.`);
  }
  return persons as { id: number; userId: number; displayName: string }[];
}

export async function createChannel(
  viewer: ChatViewer,
  input: { type: 'custom'; name?: string; personIds: number[] } | { type: 'announcement'; name: string; personIds: number[] },
) {
  if (input.type === 'announcement' && viewer.role !== 'admin') {
    throw new AppError(403, 'FORBIDDEN', 'Ankündigungen können nur Admins anlegen.');
  }
  const persons = await usersOfPersons(viewer.eventId, input.personIds);
  const me = await prisma.user.findUniqueOrThrow({ where: { id: viewer.userId }, select: { displayName: true } });
  const userIds = [...new Set([viewer.userId, ...persons.map((p) => p.userId)])];
  const name =
    input.name?.trim() ||
    [me.displayName, ...persons.filter((p) => p.userId !== viewer.userId).map((p) => p.displayName)].slice(0, 4).join(', ').slice(0, 100);
  const channel = await prisma.chatChannel.create({
    data: {
      eventId: viewer.eventId,
      type: input.type,
      name,
      restricted: input.type === 'announcement' && persons.length > 0,
      createdById: viewer.userId,
      members: input.type === 'custom' || persons.length > 0 ? { create: userIds.map((userId) => ({ userId })) } : undefined,
    },
  });
  return { id: channel.id, type: channel.type, name: channel.name };
}

// ---------- Nachrichten ----------

const messageDto = (m: { id: number; text: string; createdAt: Date; deletedAt: Date | null; authorId: number; author: { displayName: string } }, viewer: ChatViewer) => ({
  id: m.id,
  text: m.deletedAt ? null : m.text,
  deleted: m.deletedAt !== null,
  createdAt: m.createdAt,
  author: { userId: m.authorId, displayName: m.author.displayName },
  isMine: m.authorId === viewer.userId,
  canDelete: m.deletedAt === null && (m.authorId === viewer.userId || viewer.role === 'admin'),
});

export async function listMessages(viewer: ChatViewer, channelId: number, query: { before?: number; after?: number; limit: number }) {
  const { access } = await loadChannel(viewer, channelId);
  const where = {
    channelId,
    createdAt: { gte: access.since },
    ...(query.before ? { id: { lt: query.before } } : query.after !== undefined ? { id: { gt: query.after } } : {}),
  };
  const rows = await prisma.chatMessage.findMany({
    where,
    orderBy: { id: query.after !== undefined && !query.before ? 'asc' : 'desc' },
    take: query.limit + 1,
    include: { author: { select: { displayName: true } } },
  });
  const hasMore = rows.length > query.limit;
  const page = rows.slice(0, query.limit).sort((a, b) => a.id - b.id);
  return { items: page.map((m) => messageDto(m, viewer)), hasMore };
}

export async function sendMessage(viewer: ChatViewer, channelId: number, text: string) {
  const { channel, access } = await loadChannel(viewer, channelId);
  if (!access.canSend) throw new AppError(403, 'FORBIDDEN', 'In Ankündigungen schreiben nur Admins.');
  const msg = await prisma.chatMessage.create({
    data: { channelId, eventId: viewer.eventId, authorId: viewer.userId, text },
    include: { author: { select: { displayName: true } } },
  });
  // Eigene Nachricht gilt als gelesen
  await markRead(viewer, channelId, msg.id, false);
  void publish(viewer.eventId, channelId, 'message', { channelId, messageId: msg.id });
  void notifyByMail(channel, msg.id, viewer.userId).catch((err) => console.error('[Chat] Mail-Hinweis fehlgeschlagen:', err));
  return messageDto(msg, viewer);
}

export async function deleteMessage(viewer: ChatViewer, channelId: number, messageId: number) {
  await loadChannel(viewer, channelId);
  const msg = await prisma.chatMessage.findFirst({ where: { id: messageId, channelId } });
  if (!msg || msg.deletedAt) throw new AppError(404, 'MESSAGE_NOT_FOUND', 'Nachricht nicht gefunden.');
  if (msg.authorId !== viewer.userId && viewer.role !== 'admin') {
    throw new AppError(403, 'FORBIDDEN', 'Du kannst nur eigene Nachrichten löschen.');
  }
  // Inhalt wird entfernt, nur der Hinweis „gelöscht“ bleibt
  await prisma.chatMessage.update({ where: { id: msg.id }, data: { deletedAt: new Date(), deletedById: viewer.userId, text: '' } });
  void publish(viewer.eventId, channelId, 'deleted', { channelId, messageId });
}

export async function markRead(viewer: ChatViewer, channelId: number, messageId: number, check = true) {
  if (check) await loadChannel(viewer, channelId);
  const state = await prisma.chatReadState.findUnique({ where: { channelId_userId: { channelId, userId: viewer.userId } } });
  if (state && state.lastReadMessageId >= messageId) return;
  await prisma.chatReadState.upsert({
    where: { channelId_userId: { channelId, userId: viewer.userId } },
    create: { channelId, userId: viewer.userId, lastReadMessageId: messageId },
    update: { lastReadMessageId: messageId },
  });
}

export async function updateSettings(viewer: ChatViewer, channelId: number, emailNotify: boolean) {
  await loadChannel(viewer, channelId);
  await prisma.chatReadState.upsert({
    where: { channelId_userId: { channelId, userId: viewer.userId } },
    // Einwilligungszeitpunkt speichern (und beim Abschalten entfernen)
    create: { channelId, userId: viewer.userId, emailNotify, emailConsentAt: emailNotify ? new Date() : null },
    update: { emailNotify, emailConsentAt: emailNotify ? new Date() : null },
  });
  return { channelId, emailNotify };
}

// ---------- Mail-Hinweise (Standard aus, höchstens eine Mail je Kanal und 15 Minuten, ohne Inhalt) ----------

function sign(value: string): string {
  return crypto.createHmac('sha256', env.JWT_ACCESS_SECRET).update(`chat-unsub:${value}`).digest('base64url');
}

export function unsubscribeToken(userId: number, channelId: number): string {
  return `${userId}.${channelId}.${sign(`${userId}.${channelId}`)}`;
}

export async function unsubscribe(token: string): Promise<{ channelName: string }> {
  const [userId, channelId, sig] = token.split('.');
  const expected = sign(`${userId}.${channelId}`);
  const valid = sig !== undefined && sig.length === expected.length && crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(expected));
  if (!valid) throw new AppError(400, 'TOKEN_INVALID', 'Der Abmeldelink ist ungültig.');
  const state = await prisma.chatReadState.findUnique({
    where: { channelId_userId: { channelId: Number(channelId), userId: Number(userId) } },
    include: { channel: { select: { name: true } } },
  });
  if (state) await prisma.chatReadState.update({ where: { id: state.id }, data: { emailNotify: false, emailConsentAt: null } });
  return { channelName: state?.channel.name ?? '' };
}

async function notifyByMail(channel: ChatChannel, messageId: number, authorId: number): Promise<void> {
  const cutoff = new Date(Date.now() - MAIL_INTERVAL_MS);
  const states = await prisma.chatReadState.findMany({
    where: {
      channelId: channel.id,
      emailNotify: true,
      userId: { not: authorId },
      lastReadMessageId: { lt: messageId },
      OR: [{ lastEmailAt: null }, { lastEmailAt: { lt: cutoff } }],
    },
    include: { user: { select: { id: true, email: true } } },
  });
  if (states.length === 0) return;
  const event = await prisma.event.findUniqueOrThrow({ where: { id: channel.eventId }, select: { name: true } });
  for (const s of states) {
    const membership = await prisma.eventMembership.findUnique({ where: { eventId_userId: { eventId: channel.eventId, userId: s.userId } } });
    if (!membership) continue;
    const person = await prisma.person.findFirst({ where: { eventId: channel.eventId, userId: s.userId }, select: { id: true } });
    const viewer: ChatViewer = { eventId: channel.eventId, userId: s.userId, role: membership.role, personId: person?.id ?? null };
    if (!(await canSee(viewer, channel.id))) continue;
    // Gleichzeitige Nachrichten: nur wer den Zeitstempel als Erster setzt, verschickt
    const claimed = await prisma.chatReadState.updateMany({
      where: { id: s.id, OR: [{ lastEmailAt: null }, { lastEmailAt: { lt: cutoff } }] },
      data: { lastEmailAt: new Date() },
    });
    if (claimed.count !== 1) continue;
    sendMailLater({
      to: s.user.email,
      subject: `Neue Nachricht in „${event.name}“`,
      text:
        `Im Chat von „${event.name}“ gibt es neue Nachrichten.\n\n` +
        `Öffnen: ${env.FRONTEND_URL}/chat/${channel.id}\n\n` +
        `Du bekommst höchstens eine Mail je Kanal und 15 Minuten. Keine Mails mehr für diesen Kanal:\n` +
        `${env.FRONTEND_URL}/chat/abmelden?token=${unsubscribeToken(s.userId, channel.id)}`,
    });
  }
}
