import { z } from 'zod';

export const createChannelSchema = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('custom'),
    name: z.string().trim().max(100).optional(),
    /** Personen mit Account; ohne Namen entsteht ein Direkt- oder Gruppenchat mit den Namen der Beteiligten */
    personIds: z.array(z.number().int().positive()).min(1).max(100),
  }),
  z.object({
    type: z.literal('announcement'),
    name: z.string().trim().min(1, 'Name fehlt').max(100),
    /** Leer = an alle; sonst nur an diese Personen (mit Account) */
    personIds: z.array(z.number().int().positive()).max(1000).default([]),
  }),
]);

export const messagesQuerySchema = z.object({
  before: z.coerce.number().int().positive().optional(),
  after: z.coerce.number().int().min(0).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
});

export const sendMessageSchema = z.object({ text: z.string().trim().min(1, 'Nachricht ist leer').max(2000) });
export const readSchema = z.object({ messageId: z.number().int().min(0) });
export const settingsSchema = z.object({ emailNotify: z.boolean() });
export const unsubscribeSchema = z.object({ token: z.string().min(10).max(300) });
