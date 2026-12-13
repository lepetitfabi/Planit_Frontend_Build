import { z } from 'zod';

export const email = z.string().trim().toLowerCase().email('Ungültige E-Mail-Adresse').max(255);
// bcrypt verarbeitet maximal 72 Bytes
export const password = z
  .string()
  .min(8, 'Das Passwort braucht mindestens 8 Zeichen')
  .max(72, 'Das Passwort darf höchstens 72 Zeichen lang sein');

/** Freiwillig; leer = keine Nummer. */
export const phone = z
  .string()
  .trim()
  .regex(/^(?:\+?[0-9][0-9 ()/.-]{4,28})?$/, 'Bitte gib eine gültige Telefonnummer ein (z. B. +49 170 1234567)')
  .transform((v) => (v === '' ? null : v));

export const firstName = z.string().trim().min(1, 'Vorname fehlt').max(50);
export const lastName = z.string().trim().min(1, 'Nachname fehlt').max(50);

/** Vor- und Nachname sind Pflicht. `displayName` wird nur noch von älteren Clients gesendet und dann aufgeteilt. */
export const registerSchema = z
  .object({
    email,
    password,
    firstName: firstName.optional(),
    lastName: lastName.optional(),
    displayName: z.string().trim().min(1, 'Name fehlt').max(100).optional(),
    phone: phone.nullable().optional(),
    /** Version der Datenschutzhinweise, die bei der Registrierung angezeigt wurden */
    privacyNoticeVersion: z.string().trim().max(20).optional(),
  })
  .refine((v) => (v.firstName && v.lastName) || v.displayName, { message: 'Vor- und Nachname fehlen', path: ['firstName'] });

export const loginSchema = z.object({
  email,
  password: z.string().min(1, 'Passwort fehlt').max(200),
});

export const passwordResetRequestSchema = z.object({ email });
export const passwordResetConfirmSchema = z.object({ token: z.string().min(20).max(200), password });

export const refreshSchema = z.object({
  refreshToken: z.string().min(1).max(200),
});
