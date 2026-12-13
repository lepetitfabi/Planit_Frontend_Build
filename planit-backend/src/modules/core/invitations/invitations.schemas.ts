import { z } from 'zod';

export const createInvitationSchema = z
  .object({
    type: z.enum(['event', 'person']),
    personId: z.number().int().positive().optional(),
    expiresInDays: z.number().int().min(1).max(90).default(7),
  })
  .superRefine((v, ctx) => {
    if (v.type === 'person' && v.personId === undefined) {
      ctx.addIssue({ code: 'custom', path: ['personId'], message: 'Für einen personenbezogenen Link fehlt die Person' });
    }
    if (v.type === 'event' && v.personId !== undefined) {
      ctx.addIssue({ code: 'custom', path: ['personId'], message: 'Ein Event-Link gehört zu keiner Person' });
    }
  });

// Token: 32 Byte als base64url = 43 Zeichen. Großzügig begrenzt, um Müll früh abzulehnen.
export const tokenParamSchema = z.string().regex(/^[A-Za-z0-9_-]{20,100}$/);
