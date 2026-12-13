import { z } from 'zod';

const isValidTimezone = (tz: string) => {
  try {
    new Intl.DateTimeFormat('de-DE', { timeZone: tz });
    return true;
  } catch {
    return false;
  }
};

const dateTime = z
  .string()
  .datetime({ offset: true, message: 'Ungültiges Datum (ISO 8601)' })
  .transform((v) => new Date(v));
const optionalText = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .transform((v) => (v === '' ? null : v));

const name = z.string().trim().min(1, 'Eventname fehlt').max(120);
const timezone = z.string().refine(isValidTimezone, 'Ungültige Zeitzone (z. B. Europe/Berlin)');
const dayStartTime = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Format HH:mm (24 h)');

export const createEventSchema = z.object({
  name,
  timezone: timezone.optional(),
  dayStartTime: dayStartTime.optional(),
  startAt: dateTime.nullable().optional(),
  endAt: dateTime.nullable().optional(),
  location: optionalText(200).nullable().optional(),
  description: optionalText(2000).nullable().optional(),
});

export const updateEventSchema = z
  .object({
    name: name.optional(),
    timezone: timezone.optional(),
    dayStartTime: dayStartTime.optional(),
    startAt: dateTime.nullable().optional(),
    endAt: dateTime.nullable().optional(),
    location: optionalText(200).nullable().optional(),
    description: optionalText(2000).nullable().optional(),
    showEmailToMembers: z.boolean().optional(),
  })
  .refine((v) => Object.keys(v).length > 0, 'Mindestens ein Feld angeben');

export const updateModulesSchema = z.object({
  modules: z.array(z.object({ key: z.string().min(1).max(50), enabled: z.boolean() })).min(1),
});

export const updateMemberSchema = z.object({
  role: z.enum(['helper', 'admin']),
});
