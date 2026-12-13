import type { Prisma } from '@prisma/client';
import { prisma } from '../../../common/prisma';
import { AppError } from '../../../common/errors';
import { registerPersonMergeHook } from '../merge-hooks';

export async function listNotifications(personId: number, limit = 50) {
  const [items, unread] = await Promise.all([
    prisma.notification.findMany({ where: { personId }, orderBy: { createdAt: 'desc' }, take: limit }),
    prisma.notification.count({ where: { personId, readAt: null } }),
  ]);
  return {
    unread,
    items: items.map((n) => ({
      id: n.id,
      type: n.type,
      payload: n.payload,
      readAt: n.readAt,
      createdAt: n.createdAt,
    })),
  };
}

export async function markRead(personId: number, notificationId: number): Promise<void> {
  const n = await prisma.notification.findFirst({ where: { id: notificationId, personId } });
  if (!n) throw new AppError(404, 'NOTIFICATION_NOT_FOUND', 'Benachrichtigung nicht gefunden.');
  if (!n.readAt) await prisma.notification.update({ where: { id: n.id }, data: { readAt: new Date() } });
}

export async function markAllRead(personId: number): Promise<void> {
  await prisma.notification.updateMany({ where: { personId, readAt: null }, data: { readAt: new Date() } });
}

// Beim Zusammenführen von Personen wandern Benachrichtigungen mit
registerPersonMergeHook({
  name: 'notifications',
  async findConflicts() {
    return [];
  },
  async move(tx: Prisma.TransactionClient, ctx) {
    await tx.notification.updateMany({
      where: { personId: ctx.sourcePersonId },
      data: { personId: ctx.targetPersonId },
    });
  },
});
