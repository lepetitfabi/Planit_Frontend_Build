import crypto from 'node:crypto';
import bcrypt from 'bcryptjs';
import { prisma } from '../../../common/prisma';
import { AppError } from '../../../common/errors';
import { sendMailLater } from '../../../common/mail';
import { env } from '../../../config/env';
import { BCRYPT_COST } from './auth.service';

const TTL_MS = 60 * 60 * 1000;
const sha256 = (value: string) => crypto.createHash('sha256').update(value).digest('hex');

/**
 * Link zum Zurücksetzen anfordern. Antwortet immer gleich, damit niemand herausfinden kann, ob eine Adresse
 * registriert ist. Das Token steht nur in der Mail und wird als Hash gespeichert.
 */
export async function requestPasswordReset(email: string): Promise<void> {
  const user = await prisma.user.findUnique({ where: { email } });
  if (!user) return;
  const token = crypto.randomBytes(32).toString('base64url');
  await prisma.$transaction([
    // Ältere, noch offene Links werden ungültig
    prisma.passwordReset.updateMany({ where: { userId: user.id, usedAt: null }, data: { usedAt: new Date() } }),
    prisma.passwordReset.create({ data: { userId: user.id, tokenHash: sha256(token), expiresAt: new Date(Date.now() + TTL_MS) } }),
  ]);
  sendMailLater({
    to: user.email,
    subject: 'Planit: Passwort zurücksetzen',
    text:
      `Hallo ${user.firstName || user.displayName},\n\n` +
      `jemand (hoffentlich du) möchte das Passwort für dein Planit-Konto zurücksetzen. Der Link gilt eine Stunde:\n\n` +
      `${env.FRONTEND_URL}/passwort-zuruecksetzen?token=${token}\n\n` +
      `Wenn du das nicht warst, ignoriere diese Mail. Dein Passwort bleibt dann unverändert.`,
  });
}

/** Neues Passwort setzen. Alle Sitzungen werden abgemeldet. */
export async function confirmPasswordReset(token: string, password: string): Promise<void> {
  const reset = await prisma.passwordReset.findUnique({ where: { tokenHash: sha256(token) } });
  if (!reset || reset.usedAt || reset.expiresAt < new Date()) {
    throw new AppError(400, 'RESET_TOKEN_INVALID', 'Der Link ist ungültig oder abgelaufen. Bitte fordere einen neuen an.');
  }
  const passwordHash = await bcrypt.hash(password, BCRYPT_COST);
  await prisma.$transaction(async (tx) => {
    const used = await tx.passwordReset.updateMany({ where: { id: reset.id, usedAt: null }, data: { usedAt: new Date() } });
    if (used.count !== 1) throw new AppError(400, 'RESET_TOKEN_INVALID', 'Der Link wurde schon verwendet.');
    await tx.user.update({ where: { id: reset.userId }, data: { passwordHash } });
    await tx.refreshToken.updateMany({ where: { userId: reset.userId, revokedAt: null }, data: { revokedAt: new Date() } });
  });
}
