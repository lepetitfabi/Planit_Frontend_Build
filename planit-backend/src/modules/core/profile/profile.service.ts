import type { EventProfileField, Prisma, ProfileFieldType, Role } from '@prisma/client';
import { prisma } from '../../../common/prisma';
import { AppError } from '../../../common/errors';
import { registerPersonMergeHook } from '../merge-hooks';

type Tx = Prisma.TransactionClient;

interface StandardField {
  key: string;
  label: string;
  type: ProfileFieldType;
  mode: 'hidden' | 'optional' | 'required';
  options?: string[];
}

/**
 * Standardfelder jedes Events. Gesundheitsdaten (Allergien, Ernährung, Medikamente) sind bewusst nicht dabei:
 * Sie gehören zu den besonderen Kategorien nach Art. 9 DSGVO.
 */
export const STANDARD_FIELDS: readonly StandardField[] = [
  { key: 'phone', label: 'Telefonnummer', type: 'text', mode: 'optional' },
  { key: 'skills', label: 'Skills', type: 'multiselect', mode: 'hidden', options: ['Zapfen', 'Erste Hilfe', 'Führerschein'] },
  { key: 'tshirt', label: 'T-Shirt-Größe', type: 'select', mode: 'hidden', options: ['XS', 'S', 'M', 'L', 'XL', 'XXL'] },
  { key: 'emergency', label: 'Notfallkontakt', type: 'text', mode: 'hidden' },
  { key: 'note', label: 'Notiz', type: 'text', mode: 'hidden' },
];

/** Bezeichnungen, die auf Gesundheitsdaten o. Ä. (Art. 9 DSGVO) hindeuten. */
const SENSITIVE_HINT =
  /allerg|unverträglich|ernährung|vegan|vegetar|diät|medikament|gesundheit|krank|diagnose|behinder|schwanger|religi|glaube|ethni|sexuell|gewerkschaft|blutgruppe|impf/i;

export function looksSensitive(label: string): boolean {
  return SENSITIVE_HINT.test(label);
}

/** Legt fehlende Standardfelder an (auch für Events, die vor Etappe 9 entstanden sind). */
export async function ensureStandardFields(eventId: number, db: Tx = prisma): Promise<void> {
  const existing = await db.eventProfileField.count({ where: { eventId, isStandard: true } });
  if (existing >= STANDARD_FIELDS.length) return;
  await db.eventProfileField.createMany({
    skipDuplicates: true,
    data: STANDARD_FIELDS.map((f, i) => ({
      eventId,
      key: f.key,
      label: f.label,
      type: f.type,
      mode: f.mode,
      visibility: 'admins' as const,
      options: f.options ?? undefined,
      sortOrder: i,
      isStandard: true,
    })),
  });
}

export function toFieldDto(f: EventProfileField) {
  return {
    id: f.id,
    key: f.key,
    label: f.label,
    type: f.type,
    mode: f.mode,
    visibility: f.visibility,
    options: (f.options as string[] | null) ?? null,
    sortOrder: f.sortOrder,
    isStandard: f.isStandard,
    sensitive: f.sensitive,
    consentPurpose: f.consentPurpose,
  };
}

async function fieldsOf(eventId: number, db: Tx = prisma) {
  await ensureStandardFields(eventId, db);
  return db.eventProfileField.findMany({ where: { eventId }, orderBy: [{ sortOrder: 'asc' }, { id: 'asc' }] });
}

/** Admins sehen alle Felder (auch ausgeblendete), alle anderen nur die abgefragten. */
export async function listFields(eventId: number, isAdmin: boolean) {
  const fields = await fieldsOf(eventId);
  return fields.filter((f) => isAdmin || f.mode !== 'hidden').map(toFieldDto);
}

export async function createField(
  eventId: number,
  input: {
    label: string;
    type: ProfileFieldType;
    mode: 'hidden' | 'optional' | 'required';
    visibility: 'admins' | 'members';
    options?: string[];
    sensitive: boolean;
    consentPurpose?: string;
  },
) {
  if (!input.sensitive && looksSensitive(input.label)) {
    throw new AppError(
      400,
      'SENSITIVE_FIELD',
      'Diese Angabe kann Gesundheitsdaten oder andere besondere Daten (Art. 9 DSGVO) betreffen. ' +
        'Lege sie nur an, wenn sie wirklich nötig ist, markiere sie als sensibel und nenne den Zweck. Die Personen müssen dann ausdrücklich einwilligen.',
    );
  }
  await ensureStandardFields(eventId);
  const last = await prisma.eventProfileField.aggregate({ where: { eventId }, _max: { sortOrder: true } });
  const field = await prisma.eventProfileField.create({
    data: {
      eventId,
      key: `custom_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`,
      label: input.label,
      type: input.type,
      mode: input.mode,
      // Sensible Angaben sehen nie alle Mitglieder
      visibility: input.sensitive ? 'admins' : input.visibility,
      options: input.type === 'select' || input.type === 'multiselect' ? input.options : undefined,
      sortOrder: (last._max.sortOrder ?? 0) + 1,
      sensitive: input.sensitive,
      consentPurpose: input.sensitive ? input.consentPurpose : null,
    },
  });
  return toFieldDto(field);
}

async function loadField(eventId: number, fieldId: number) {
  const field = await prisma.eventProfileField.findFirst({ where: { id: fieldId, eventId } });
  if (!field) throw new AppError(404, 'FIELD_NOT_FOUND', 'Feld nicht gefunden.');
  return field;
}

export async function updateField(
  eventId: number,
  fieldId: number,
  input: { label?: string; mode?: 'hidden' | 'optional' | 'required'; visibility?: 'admins' | 'members'; options?: string[]; sortOrder?: number; consentPurpose?: string },
) {
  const field = await loadField(eventId, fieldId);
  if (input.label !== undefined && !field.sensitive && looksSensitive(input.label)) {
    throw new AppError(400, 'SENSITIVE_FIELD', 'Diese Bezeichnung deutet auf besondere Daten (Art. 9 DSGVO) hin. Lege dafür ein eigenes, als sensibel markiertes Feld an.');
  }
  if (input.options !== undefined && field.type !== 'select' && field.type !== 'multiselect') {
    throw new AppError(400, 'VALIDATION_ERROR', 'Nur Auswahlfelder haben Auswahlmöglichkeiten.');
  }
  if (input.visibility === 'members' && field.sensitive) {
    throw new AppError(400, 'VALIDATION_ERROR', 'Sensible Angaben sind nur für Admins sichtbar.');
  }
  if (input.consentPurpose !== undefined && !field.sensitive) {
    throw new AppError(400, 'VALIDATION_ERROR', 'Nur sensible Felder haben einen Einwilligungszweck.');
  }
  const updated = await prisma.eventProfileField.update({ where: { id: fieldId }, data: input });
  return toFieldDto(updated);
}

/** Nur eigene Felder lassen sich löschen (mit allen Werten); Standardfelder werden ausgeblendet. */
export async function deleteField(eventId: number, fieldId: number) {
  const field = await loadField(eventId, fieldId);
  if (field.isStandard) {
    throw new AppError(409, 'FIELD_IS_STANDARD', 'Standardfelder lassen sich nicht löschen. Blende sie stattdessen aus.');
  }
  await prisma.eventProfileField.delete({ where: { id: fieldId } });
}

// ---------- Werte ----------

export interface Viewer {
  userId: number;
  role: Role;
  personId: number | null;
}

const isEmpty = (v: unknown) => v === null || v === undefined || v === '' || (Array.isArray(v) && v.length === 0);

/** Pflichtfelder der Person ohne Wert. */
export async function missingRequired(eventId: number, personId: number, db: Tx = prisma) {
  const fields = await fieldsOf(eventId, db);
  const required = fields.filter((f) => f.mode === 'required');
  if (required.length === 0) return [];
  const [values, person] = await Promise.all([
    db.eventProfileValue.findMany({ where: { personId, fieldId: { in: required.map((f) => f.id) } } }),
    db.person.findUnique({ where: { id: personId }, select: { user: { select: { phone: true } } } }),
  ]);
  const filled = new Set(values.filter((v) => !isEmpty(v.value)).map((v) => v.fieldId));
  const phoneField = required.find((f) => f.key === 'phone');
  if (phoneField && person?.user?.phone) filled.add(phoneField.id);
  return required.filter((f) => !filled.has(f.id)).map((f) => ({ id: f.id, label: f.label }));
}

/** Für Schichteintragungen von Helfern: Pflichtangaben müssen vollständig sein (Standardentscheidung im Prompt). */
export async function assertProfileComplete(db: Tx, eventId: number, personId: number): Promise<void> {
  const missing = await missingRequired(eventId, personId, db);
  if (missing.length > 0) {
    throw new AppError(
      409,
      'PROFILE_INCOMPLETE',
      `Bitte ergänze zuerst deine Angaben für dieses Event: ${missing.map((m) => m.label).join(', ')}.`,
      { missing },
    );
  }
}

async function loadPerson(eventId: number, personId: number) {
  const person = await prisma.person.findFirst({
    where: { id: personId, eventId },
    include: { user: { select: { email: true, phone: true } }, event: { select: { showEmailToMembers: true } } },
  });
  if (!person) throw new AppError(404, 'PERSON_NOT_FOUND', 'Person nicht gefunden.');
  return person;
}

/**
 * Angaben einer Person, gefiltert nach Sichtbarkeit (serverseitig, damit auch direkte API-Aufrufe nichts preisgeben):
 * Admins und die Person selbst sehen alle abgefragten Felder, andere Mitglieder nur die für alle freigegebenen.
 * Die E-Mail sehen Nicht-Admins nur, wenn ein Admin sie freigegeben hat.
 */
export async function getProfile(eventId: number, personId: number, viewer: Viewer) {
  const person = await loadPerson(eventId, personId);
  const isAdmin = viewer.role === 'admin';
  const isSelf = viewer.personId === personId;
  const full = isAdmin || isSelf;
  const fields = (await fieldsOf(eventId)).filter((f) => f.mode !== 'hidden' && (full || f.visibility === 'members'));
  const values = await prisma.eventProfileValue.findMany({ where: { personId, fieldId: { in: fields.map((f) => f.id) } } });
  const byField = new Map(values.map((v) => [v.fieldId, v]));
  const showEmail = full || person.event.showEmailToMembers;
  return {
    person: { id: person.id, displayName: person.displayName, hasAccount: person.userId !== null },
    email: showEmail ? (person.user?.email ?? null) : undefined,
    canEdit: full,
    isSelf,
    fields: fields.map((f) => ({
      ...toFieldDto(f),
      // Die Telefonnummer aus dem Konto gilt als Vorbelegung, solange für das Event keine eigene angegeben ist
      value: byField.get(f.id)?.value ?? (f.key === 'phone' ? (person.user?.phone ?? null) : null),
      consentAt: byField.get(f.id)?.consentAt ?? null,
    })),
    missing: full ? await missingRequired(eventId, personId) : [],
  };
}

function validateValue(field: EventProfileField, value: unknown): Prisma.InputJsonValue {
  const options = (field.options as string[] | null) ?? [];
  const bad = (msg: string) => new AppError(400, 'VALIDATION_ERROR', `${field.label}: ${msg}`);
  switch (field.type) {
    case 'text':
      if (typeof value !== 'string') throw bad('Bitte Text eingeben.');
      return value.trim();
    case 'boolean':
      if (typeof value !== 'boolean') throw bad('Bitte Ja oder Nein wählen.');
      return value;
    case 'select':
      if (typeof value !== 'string' || !options.includes(value)) throw bad('Bitte eine der Möglichkeiten wählen.');
      return value;
    case 'multiselect': {
      if (!Array.isArray(value) || value.some((v) => typeof v !== 'string' || !options.includes(v))) {
        throw bad('Bitte nur angebotene Möglichkeiten wählen.');
      }
      return [...new Set(value as string[])];
    }
  }
}

/**
 * Angaben speichern. Erlaubt für die Person selbst und für Admins (auch stellvertretend für Personen ohne Account).
 * Sensible Felder (Art. 9) kann nur die Person selbst ausfüllen, und nur mit ausdrücklicher Einwilligung.
 */
export async function putProfile(
  eventId: number,
  personId: number,
  viewer: Viewer,
  input: { values: Record<string, string | string[] | boolean | null>; consents: number[] },
) {
  await loadPerson(eventId, personId);
  const isSelf = viewer.personId === personId;
  if (!isSelf && viewer.role !== 'admin') {
    throw new AppError(403, 'FORBIDDEN', 'Du kannst nur deine eigenen Angaben ändern.');
  }
  const fields = new Map((await fieldsOf(eventId)).map((f) => [f.id, f]));
  const consents = new Set(input.consents);

  await prisma.$transaction(async (tx) => {
    for (const [id, raw] of Object.entries(input.values)) {
      const field = fields.get(Number(id));
      if (!field) throw new AppError(404, 'FIELD_NOT_FOUND', 'Feld nicht gefunden.');
      if (field.mode === 'hidden') throw new AppError(400, 'FIELD_HIDDEN', `${field.label} wird in diesem Event nicht abgefragt.`);
      const where = { personId_fieldId: { personId, fieldId: field.id } };
      if (isEmpty(raw) || (typeof raw === 'string' && raw.trim() === '')) {
        await tx.eventProfileValue.deleteMany({ where: { personId, fieldId: field.id } });
        continue;
      }
      let consentAt: Date | null = null;
      if (field.sensitive) {
        if (!isSelf) {
          throw new AppError(403, 'CONSENT_REQUIRED', `${field.label} kann nur die Person selbst mit ihrer Einwilligung angeben.`);
        }
        if (!consents.has(field.id)) {
          throw new AppError(400, 'CONSENT_REQUIRED', `Für ${field.label} brauchen wir deine ausdrückliche Einwilligung.`);
        }
        consentAt = new Date();
      }
      const value = validateValue(field, raw);
      await tx.eventProfileValue.upsert({
        where,
        create: { eventId, personId, fieldId: field.id, value, consentAt, updatedById: viewer.userId },
        update: { value, ...(field.sensitive ? { consentAt } : {}), updatedById: viewer.userId },
      });
    }
  });
  return getProfile(eventId, personId, viewer);
}

/** Skills einer Person (Werte des Standardfeldes „skills“), z. B. für Regeln und Vorschläge. */
export async function skillsByPerson(eventId: number, db: Tx = prisma): Promise<Map<number, string[]>> {
  const field = await db.eventProfileField.findUnique({ where: { eventId_key: { eventId, key: 'skills' } } });
  if (!field || field.mode === 'hidden') return new Map();
  const values = await db.eventProfileValue.findMany({ where: { fieldId: field.id } });
  return new Map(values.map((v) => [v.personId, Array.isArray(v.value) ? (v.value as string[]) : []]));
}

// Beim Zusammenführen (z. B. Einladungslink einer verwalteten Person) gehen keine Angaben verloren:
// Angaben der Ziel-Person haben Vorrang, fehlende werden von der Quelle übernommen.
registerPersonMergeHook({
  name: 'profile',
  async findConflicts() {
    return [];
  },
  async move(tx, ctx) {
    const [source, target] = await Promise.all([
      tx.eventProfileValue.findMany({ where: { personId: ctx.sourcePersonId } }),
      tx.eventProfileValue.findMany({ where: { personId: ctx.targetPersonId } }),
    ]);
    const taken = new Set(target.filter((v) => !isEmpty(v.value)).map((v) => v.fieldId));
    const move = source.filter((v) => !taken.has(v.fieldId)).map((v) => v.id);
    if (move.length > 0) {
      await tx.eventProfileValue.deleteMany({ where: { personId: ctx.targetPersonId, fieldId: { in: source.filter((v) => move.includes(v.id)).map((v) => v.fieldId) } } });
      await tx.eventProfileValue.updateMany({ where: { id: { in: move } }, data: { personId: ctx.targetPersonId } });
    }
    await tx.eventProfileValue.deleteMany({ where: { personId: ctx.sourcePersonId } });
  },
});
