import { z } from 'zod';

const displayName = z.string().trim().min(1, 'Name fehlt').max(100);

export const createPersonSchema = z.object({ displayName });
export const updatePersonSchema = z.object({ displayName });
export const mergePersonSchema = z.object({
  sourcePersonId: z.number().int().positive(),
});
