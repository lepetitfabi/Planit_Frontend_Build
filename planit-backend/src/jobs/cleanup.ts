import { prisma } from '../common/prisma';
import { env } from '../config/env';

const DAY = 24 * 60 * 60 * 1000;

export interface CleanupResult {
  chatMessages: number;
  notifications: number;
  feedback: number;
  refreshTokens: number;
  invitations: number;
  passwordResets: number;
}

/**
 * Löschkonzept: entfernt Daten nach Ablauf ihrer Aufbewahrungsfrist (Fristen aus der `.env`).
 * - Chat: alle Nachrichten eines Events, dessen Ende länger als RETENTION_CHAT_DAYS_AFTER_EVENT zurückliegt
 * - Benachrichtigungen älter als RETENTION_NOTIFICATION_DAYS, Feedback älter als RETENTION_FEEDBACK_DAYS
 * - Refresh-Tokens, Einladungen und Passwort-Links, die seit RETENTION_TOKEN_DAYS abgelaufen oder gesperrt sind
 * Idempotent; kann beliebig oft laufen.
 */
export async function runCleanup(now = new Date()): Promise<CleanupResult> {
  const before = (days: number) => new Date(now.getTime() - days * DAY);
  const tokenCutoff = before(env.RETENTION_TOKEN_DAYS);

  const endedEvents = await prisma.event.findMany({
    where: { endAt: { lt: before(env.RETENTION_CHAT_DAYS_AFTER_EVENT) } },
    select: { id: true },
  });
  const eventIds = endedEvents.map((e) => e.id);

  const [chatMessages, notifications, feedback, refreshTokens, invitations, passwordResets] = await prisma.$transaction([
    prisma.chatMessage.deleteMany({ where: { eventId: { in: eventIds } } }),
    prisma.notification.deleteMany({ where: { createdAt: { lt: before(env.RETENTION_NOTIFICATION_DAYS) } } }),
    prisma.feedback.deleteMany({ where: { createdAt: { lt: before(env.RETENTION_FEEDBACK_DAYS) } } }),
    prisma.refreshToken.deleteMany({ where: { OR: [{ expiresAt: { lt: tokenCutoff } }, { revokedAt: { lt: tokenCutoff } }] } }),
    prisma.invitation.deleteMany({ where: { OR: [{ expiresAt: { lt: tokenCutoff } }, { revokedAt: { lt: tokenCutoff } }] } }),
    prisma.passwordReset.deleteMany({ where: { OR: [{ expiresAt: { lt: tokenCutoff } }, { usedAt: { lt: tokenCutoff } }] } }),
  ]);
  // Lesestände ohne Nachrichten sind wertlos, Mail-Einstellungen bleiben aber erhalten
  if (eventIds.length > 0) {
    await prisma.chatReadState.updateMany({ where: { channel: { eventId: { in: eventIds } } }, data: { lastReadMessageId: 0 } });
  }
  return {
    chatMessages: chatMessages.count,
    notifications: notifications.count,
    feedback: feedback.count,
    refreshTokens: refreshTokens.count,
    invitations: invitations.count,
    passwordResets: passwordResets.count,
  };
}

/** Startet den Job im Server (nach 1 Minute, dann alle CLEANUP_INTERVAL_HOURS). */
export function scheduleCleanup(): (() => void) | null {
  if (env.CLEANUP_INTERVAL_HOURS <= 0) return null;
  const run = () =>
    runCleanup()
      .then((r) => {
        const total = Object.values(r).reduce((a, b) => a + b, 0);
        if (total > 0) console.log('[Aufräumen]', r);
      })
      .catch((err) => console.error('[Aufräumen] fehlgeschlagen:', err instanceof Error ? err.message : err));
  const first = setTimeout(run, 60_000);
  const every = setInterval(run, env.CLEANUP_INTERVAL_HOURS * 60 * 60 * 1000);
  first.unref();
  every.unref();
  return () => {
    clearTimeout(first);
    clearInterval(every);
  };
}
