import type { Prisma } from '@prisma/client';
import { prisma } from '../../../common/prisma';
import { AppError } from '../../../common/errors';
import { sendMailLater } from '../../../common/mail';
import { env } from '../../../config/env';
import type { z } from 'zod';
import type { createFeedbackSchema } from './feedback.schemas';

const KIND_LABEL = { bug: 'Fehler', idea: 'Idee', other: 'Sonstiges' } as const;

export async function createFeedback(userId: number, input: z.infer<typeof createFeedbackSchema>) {
  // Event nur übernehmen, wenn der Nutzer Mitglied ist
  let eventId: number | null = null;
  if (input.eventId) {
    const m = await prisma.eventMembership.findUnique({ where: { eventId_userId: { eventId: input.eventId, userId } } });
    eventId = m ? input.eventId : null;
  }
  const context: Prisma.InputJsonObject = {
    ...(input.page ? { page: input.page } : {}),
    ...(input.tech ? { tech: input.tech } : {}),
  };
  const fb = await prisma.feedback.create({
    data: {
      userId: input.anonymous ? null : userId,
      eventId: input.anonymous ? null : eventId,
      kind: input.kind,
      text: input.text,
      context: Object.keys(context).length > 0 ? context : undefined,
    },
  });
  if (env.developerEmails.length > 0) {
    sendMailLater({
      to: env.developerEmails,
      subject: `Planit-Feedback: ${KIND_LABEL[input.kind]} #${fb.id}`,
      text: `${KIND_LABEL[input.kind]} (${input.anonymous ? 'anonym' : 'mit Account'}):\n\n${input.text}\n\nDetails in der Entwicklerliste der App.`,
    });
  }
  return { id: fb.id, createdAt: fb.createdAt };
}

export function isDeveloper(email: string): boolean {
  return env.developerEmails.includes(email.toLowerCase());
}

export async function listFeedback(query: { status?: 'new' | 'seen' | 'done'; offset: number; limit: number }) {
  const where = query.status ? { status: query.status } : {};
  const [items, total] = await Promise.all([
    prisma.feedback.findMany({
      where,
      orderBy: { createdAt: 'desc' },
      skip: query.offset,
      take: query.limit,
      include: { user: { select: { displayName: true, email: true } }, event: { select: { name: true } } },
    }),
    prisma.feedback.count({ where }),
  ]);
  return {
    total,
    items: items.map((f) => ({
      id: f.id,
      kind: f.kind,
      status: f.status,
      text: f.text,
      context: f.context,
      createdAt: f.createdAt,
      user: f.user ? { displayName: f.user.displayName, email: f.user.email } : null,
      event: f.event ? { name: f.event.name } : null,
    })),
  };
}

export async function updateFeedback(id: number, status: 'new' | 'seen' | 'done') {
  const res = await prisma.feedback.updateMany({ where: { id }, data: { status } });
  if (res.count === 0) throw new AppError(404, 'FEEDBACK_NOT_FOUND', 'Feedback nicht gefunden.');
  return { id, status };
}
