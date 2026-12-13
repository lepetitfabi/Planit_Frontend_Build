import { z } from 'zod';
import { email, firstName, lastName, password, phone } from '../auth/auth.schemas';

/** Name und/oder Telefon ändern (mindestens eines). */
export const updateMeSchema = z
  .object({
    firstName: firstName.optional(),
    lastName: lastName.optional(),
    phone: phone.nullable().optional(),
  })
  .refine((v) => Object.values(v).some((x) => x !== undefined), 'Mindestens ein Feld angeben');

/** Zur Bestätigung heikler Änderungen; bewusst ohne Längenprüfung des neuen Passworts. */
const currentPassword = z.string().min(1, 'Bitte gib dein aktuelles Passwort ein').max(200);

export const changeEmailSchema = z.object({ email, password: currentPassword });

export const changePasswordSchema = z
  .object({ currentPassword, newPassword: password })
  .refine((v) => v.currentPassword !== v.newPassword, { path: ['newPassword'], message: 'Das neue Passwort muss sich vom alten unterscheiden' });

export const deleteAccountSchema = z.object({ password: currentPassword });

export const deleteAccountQuerySchema = z.object({
  confirm: z
    .enum(['true', 'false'])
    .optional()
    .transform((v) => v === 'true'),
});
