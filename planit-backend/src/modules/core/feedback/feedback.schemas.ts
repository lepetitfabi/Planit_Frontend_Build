import { z } from 'zod';

export const createFeedbackSchema = z.object({
  kind: z.enum(['bug', 'idea', 'other']),
  text: z.string().trim().min(5, 'Bitte beschreibe es in ein paar Worten.').max(5000),
  /** Event, in dem man gerade ist (optional) */
  eventId: z.number().int().positive().nullable().optional(),
  /** Ohne Account-Bezug senden (Standard: mit Account) */
  anonymous: z.boolean().default(false),
  /** Nur wenn „aktuelle Seite mitsenden“ angehakt ist */
  page: z.string().trim().max(300).nullable().optional(),
  /** Nur wenn „technische Infos mitsenden“ angehakt ist */
  tech: z
    .object({
      userAgent: z.string().max(500).optional(),
      appVersion: z.string().max(50).optional(),
      viewport: z.string().max(30).optional(),
      language: z.string().max(20).optional(),
    })
    .nullable()
    .optional(),
});

export const listFeedbackQuerySchema = z.object({
  status: z.enum(['new', 'seen', 'done']).optional(),
  offset: z.coerce.number().int().min(0).default(0),
  limit: z.coerce.number().int().min(1).max(100).default(50),
});

export const updateFeedbackSchema = z.object({ status: z.enum(['new', 'seen', 'done']) });
