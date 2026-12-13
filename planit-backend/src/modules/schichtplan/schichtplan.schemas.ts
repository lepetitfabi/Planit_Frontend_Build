import { z } from 'zod';
import { floorToMinute, remainderText, splitPeriod } from './time';

const dateTime = z
  .string()
  .datetime({ offset: true, message: 'Ungültiges Datum (ISO 8601, z. B. 2024-09-14T08:00:00+02:00)' })
  .transform((s) => floorToMinute(new Date(s)));

const MAX_BLOCKS_PER_GRID = 200;
const MAX_SLOTS_PER_GRID = 2000;

export const createCategorySchema = z.object({ name: z.string().trim().min(1, 'Name fehlt').max(100) });

export const updateCategorySchema = z
  .object({ name: z.string().trim().min(1).max(100).optional(), sortOrder: z.number().int().min(0).max(10000).optional() })
  .refine((v) => Object.keys(v).length > 0, 'Mindestens ein Feld angeben');

export const createGridSchema = z
  .object({
    startAt: dateTime,
    endAt: dateTime,
    slotMinutes: z.number().int().min(5, 'Mindestens 5 Minuten').max(1440),
    seatsPerBlock: z.number().int().min(1, 'Mindestens 1 Platz').max(100),
    leadSeats: z.number().int().min(0).max(100).default(0),
    /** Umgang mit einem Rest: Standard `reject` (ablehnen, mit Vorschau in der Meldung) */
    remainder: z.enum(['reject', 'shortenLast', 'shortenFirst', 'ignore']).default('reject'),
  })
  .superRefine((v, ctx) => {
    const totalMs = v.endAt.getTime() - v.startAt.getTime();
    if (totalMs <= 0) {
      ctx.addIssue({ code: 'custom', path: ['endAt'], message: 'Das Ende muss nach dem Beginn liegen' });
      return;
    }
    const { full, restMinutes } = splitPeriod(v.startAt, v.endAt, v.slotMinutes);
    if (restMinutes > 0 && v.remainder === 'reject') {
      ctx.addIssue({
        code: 'custom',
        path: ['remainder'],
        message: `Der Zeitraum geht nicht auf: ${remainderText(full, v.slotMinutes, restMinutes)}. Wähle „Letzte Schicht kürzen“, „Erste Schicht kürzen“ oder „Restzeit ignorieren“.`,
        params: { fullBlocks: full, restMinutes },
      });
      return;
    }
    if (full === 0 && v.remainder === 'ignore') {
      ctx.addIssue({ code: 'custom', path: ['slotMinutes'], message: 'Ohne Rest bliebe keine einzige Schicht übrig' });
      return;
    }
    const blocks = full + (restMinutes > 0 && v.remainder !== 'ignore' ? 1 : 0);
    if (blocks > MAX_BLOCKS_PER_GRID) {
      ctx.addIssue({ code: 'custom', path: ['slotMinutes'], message: `Höchstens ${MAX_BLOCKS_PER_GRID} Schichtblöcke pro Raster` });
    }
    if (blocks * v.seatsPerBlock > MAX_SLOTS_PER_GRID) {
      ctx.addIssue({ code: 'custom', path: ['seatsPerBlock'], message: `Höchstens ${MAX_SLOTS_PER_GRID} Plätze pro Raster` });
    }
    if (v.leadSeats > v.seatsPerBlock) {
      ctx.addIssue({ code: 'custom', path: ['leadSeats'], message: 'Es können nicht mehr Leitungsplätze als Plätze existieren' });
    }
  });

export const updateBlockSchema = z
  .object({
    startAt: dateTime.optional(),
    endAt: dateTime.optional(),
    seatCount: z.number().int().min(1).max(100).optional(),
    leadSeats: z.number().int().min(0).max(100).optional(),
  })
  .refine((v) => Object.keys(v).length > 0, 'Mindestens ein Feld angeben');

export const assignSchema = z.object({
  personId: z.number().int().positive(),
  mode: z.enum(['request', 'confirm']),
  allowOverlap: z.boolean().optional(),
  /** Regelwarnungen (Etappe 13) nach Rückfrage bewusst übergehen */
  allowRuleWarnings: z.boolean().optional(),
});

export const attendanceSchema = z.object({
  personId: z.number().int().positive(),
  status: z.enum(['present', 'absent']).nullable(),
  note: z
    .string()
    .trim()
    .max(300, 'Die Notiz darf höchstens 300 Zeichen lang sein')
    .nullable()
    .transform((v) => v || null),
});

export const overlapSchema = z.object({ allowOverlap: z.boolean().optional(), allowRuleWarnings: z.boolean().optional() });

export const confirmQuerySchema = z.object({
  confirm: z
    .enum(['true', 'false'])
    .optional()
    .transform((v) => v === 'true'),
});

export const candidatesQuerySchema = z.object({
  q: z.string().trim().max(100).optional(),
  offset: z.coerce.number().int().min(0).default(0),
  limit: z.coerce.number().int().min(1).max(100).default(30),
});

const minutesField = z.number().int().min(0).max(31 * 24 * 60).nullable().optional();

/** Wünsche einer Person (Etappe 12): Alles optional, PUT ersetzt den gesamten Stand inklusive Nichtverfügbarkeiten. */
export const putPreferencesSchema = z
  .object({
    categoryIds: z.array(z.number().int().positive()).max(50).default([]),
    targetMinutes: minutesField,
    minMinutes: minutesField,
    maxMinutes: minutesField,
    note: z.string().trim().max(500).nullable().optional(),
    unavailability: z
      .array(
        z
          .object({ startAt: dateTime, endAt: dateTime, reason: z.string().trim().max(200).nullable().optional() })
          .refine((u) => u.endAt.getTime() > u.startAt.getTime(), { message: 'Das Ende muss nach dem Beginn liegen.', path: ['endAt'] }),
      )
      .max(50)
      .default([]),
  })
  .superRefine((p, ctx) => {
    const { minMinutes: min, targetMinutes: target, maxMinutes: max } = p;
    if (min != null && max != null && min > max) ctx.addIssue({ code: 'custom', path: ['minMinutes'], message: 'Minimum liegt über dem Maximum.' });
    if (target != null && min != null && target < min) ctx.addIssue({ code: 'custom', path: ['targetMinutes'], message: 'Wunschzeit liegt unter dem Minimum.' });
    if (target != null && max != null && target > max) ctx.addIssue({ code: 'custom', path: ['targetMinutes'], message: 'Wunschzeit liegt über dem Maximum.' });
  });
export type PutPreferencesInput = z.infer<typeof putPreferencesSchema>;

const ruleSettingSchema = z
  .object({
    enabled: z.boolean().optional(),
    hard: z.boolean().optional(),
    weight: z.number().int().min(1).max(10).optional(),
    value: z.union([z.number().int().min(0), z.string().trim().max(100), z.null()]).optional(),
  })
  .strict();

/** Regel-Pool (Etappe 13): nur die geänderten Regeln senden */
export const putRulesSchema = z.record(
  z.enum(['maxContinuous', 'minBreak', 'maxPerDay', 'minRest', 'maxTotal', 'leadSkill', 'preferWish', 'targetTime', 'nightFair', 'contiguous', 'evenHours']),
  ruleSettingSchema,
);

export const autoassignPreviewSchema = z.object({
  scope: z.discriminatedUnion('type', [
    z.object({ type: z.literal('event') }),
    z.object({ type: z.literal('day'), day: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Tag im Format JJJJ-MM-TT') }),
    z.object({ type: z.literal('category'), categoryId: z.number().int().positive() }),
  ]),
});

export const autoassignApplySchema = z.object({
  assignments: z.array(z.object({ slotId: z.number().int().positive(), personId: z.number().int().positive() })).min(1).max(2000),
  mode: z.enum(['request', 'confirm']),
});
