import { z } from 'zod';

const label = z.string().trim().min(1, 'Bezeichnung fehlt').max(80);
const options = z.array(z.string().trim().min(1).max(60)).max(50, 'Höchstens 50 Auswahlmöglichkeiten');
const mode = z.enum(['hidden', 'optional', 'required']);
const visibility = z.enum(['admins', 'members']);

export const createFieldSchema = z
  .object({
    label,
    type: z.enum(['text', 'select', 'multiselect', 'boolean']),
    mode: mode.default('optional'),
    visibility: visibility.default('admins'),
    options: options.optional(),
    sensitive: z.boolean().default(false),
    consentPurpose: z.string().trim().max(300).optional(),
  })
  .superRefine((v, ctx) => {
    if ((v.type === 'select' || v.type === 'multiselect') && (!v.options || v.options.length === 0)) {
      ctx.addIssue({ code: 'custom', path: ['options'], message: 'Bitte mindestens eine Auswahlmöglichkeit angeben' });
    }
    if (v.sensitive && !v.consentPurpose) {
      ctx.addIssue({ code: 'custom', path: ['consentPurpose'], message: 'Bitte den Zweck nennen, dem die Personen zustimmen' });
    }
  });

export const updateFieldSchema = z
  .object({
    label: label.optional(),
    mode: mode.optional(),
    visibility: visibility.optional(),
    options: options.optional(),
    sortOrder: z.number().int().min(0).max(1000).optional(),
    consentPurpose: z.string().trim().min(1).max(300).optional(),
  })
  .refine((v) => Object.keys(v).length > 0, 'Mindestens ein Feld angeben');

/** Werte je Feld-ID; `null` oder leer löscht den Wert. `consents` = Feld-IDs mit ausdrücklicher Einwilligung. */
export const putProfileSchema = z.object({
  values: z.record(z.string().regex(/^\d+$/), z.union([z.string().max(500), z.array(z.string().max(60)).max(50), z.boolean(), z.null()])),
  consents: z.array(z.number().int().positive()).default([]),
});
