import crypto from 'node:crypto';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import type { Prisma, User } from '@prisma/client';
import { env } from '../../../config/env';
import { prisma } from '../../../common/prisma';
import { joinName, splitName } from '../profile/names';
import { AppError } from '../../../common/errors';

export const BCRYPT_COST = 12;
/** Aktuelle Fassung der Datenschutzhinweise (Frontend-Seite /datenschutz) */
export const PRIVACY_NOTICE_VERSION = '2026-12';
// Dummy-Hash, damit Login mit unbekannter E-Mail gleich lange dauert wie mit bekannter
const DUMMY_HASH = bcrypt.hashSync('planit-dummy-password', BCRYPT_COST);

// PrismaClient ist strukturell ein TransactionClient, daher passt beides (Union-Typen sind bei Prisma-Methoden heikel)
type Db = Prisma.TransactionClient;

export interface TokenPair {
  accessToken: string;
  refreshToken: string;
  tokenType: 'Bearer';
  expiresIn: number;
}

export const toUserDto = (u: Pick<User, 'id' | 'email' | 'firstName' | 'lastName' | 'displayName' | 'phone'>) => ({
  id: u.id,
  email: u.email,
  firstName: u.firstName,
  lastName: u.lastName,
  displayName: u.displayName,
  phone: u.phone,
  /** Plattform-Rolle „Entwickler“ (DEVELOPER_EMAILS): sieht die Feedback-Liste */
  isDeveloper: env.developerEmails.includes(u.email.toLowerCase()),
});

const sha256 = (value: string) => crypto.createHash('sha256').update(value).digest('hex');

function signAccessToken(userId: number): string {
  return jwt.sign({}, env.JWT_ACCESS_SECRET, {
    algorithm: 'HS256',
    subject: String(userId),
    expiresIn: env.ACCESS_TOKEN_TTL_SECONDS,
  });
}

export async function issueTokens(userId: number, familyId: string, db: Db = prisma): Promise<TokenPair> {
  const refreshToken = crypto.randomBytes(32).toString('base64url');
  await db.refreshToken.create({
    data: {
      userId,
      familyId,
      tokenHash: sha256(refreshToken),
      expiresAt: new Date(Date.now() + env.REFRESH_TOKEN_TTL_DAYS * 24 * 60 * 60 * 1000),
    },
  });
  return {
    accessToken: signAccessToken(userId),
    refreshToken,
    tokenType: 'Bearer',
    expiresIn: env.ACCESS_TOKEN_TTL_SECONDS,
  };
}

export async function register(input: {
  email: string;
  password: string;
  firstName?: string;
  lastName?: string;
  displayName?: string;
  phone?: string | null;
  privacyNoticeVersion?: string;
}) {
  const names =
    input.firstName && input.lastName
      ? { firstName: input.firstName, lastName: input.lastName }
      : splitName(input.displayName ?? '');
  const existing = await prisma.user.findUnique({ where: { email: input.email } });
  if (existing) {
    throw new AppError(409, 'EMAIL_TAKEN', 'Diese E-Mail-Adresse ist bereits registriert.');
  }
  const passwordHash = await bcrypt.hash(input.password, BCRYPT_COST);
  const user = await prisma.user.create({
    data: {
      email: input.email,
      passwordHash,
      ...names,
      displayName: joinName(names.firstName, names.lastName),
      phone: input.phone ?? null,
      // Nachweis, dass die Datenschutzhinweise angezeigt und bestätigt wurden (Art. 13 DSGVO, Transparenz)
      privacyNoticeAt: new Date(),
      privacyNoticeVersion: input.privacyNoticeVersion ?? PRIVACY_NOTICE_VERSION,
    },
  });
  const tokens = await issueTokens(user.id, crypto.randomUUID());
  return { user: toUserDto(user), ...tokens };
}

export async function login(input: { email: string; password: string }) {
  const user = await prisma.user.findUnique({ where: { email: input.email } });
  const ok = await bcrypt.compare(input.password, user?.passwordHash ?? DUMMY_HASH);
  if (!user || !ok) {
    throw new AppError(401, 'INVALID_CREDENTIALS', 'E-Mail oder Passwort ist falsch.');
  }
  const tokens = await issueTokens(user.id, crypto.randomUUID());
  return { user: toUserDto(user), ...tokens };
}

/** Rotiert das Refresh-Token. Wird ein bereits verbrauchtes Token erneut vorgelegt, wird die ganze Familie gesperrt. */
export async function refresh(refreshToken: string): Promise<TokenPair> {
  const record = await prisma.refreshToken.findUnique({ where: { tokenHash: sha256(refreshToken) } });
  if (!record) {
    throw new AppError(401, 'REFRESH_INVALID', 'Sitzung ungültig. Bitte neu anmelden.');
  }
  if (record.revokedAt) {
    await prisma.refreshToken.updateMany({
      where: { familyId: record.familyId, revokedAt: null },
      data: { revokedAt: new Date() },
    });
    throw new AppError(401, 'REFRESH_REUSED', 'Sitzung beendet. Bitte neu anmelden.');
  }
  if (record.expiresAt.getTime() < Date.now()) {
    throw new AppError(401, 'REFRESH_EXPIRED', 'Sitzung abgelaufen. Bitte neu anmelden.');
  }
  return prisma.$transaction(async (tx) => {
    const rotated = await tx.refreshToken.updateMany({
      where: { id: record.id, revokedAt: null },
      data: { revokedAt: new Date() },
    });
    if (rotated.count !== 1) {
      throw new AppError(401, 'REFRESH_REUSED', 'Sitzung beendet. Bitte neu anmelden.');
    }
    return issueTokens(record.userId, record.familyId, tx);
  });
}

/** Beendet die Sitzung (gesamte Token-Familie). Unbekannte Tokens werden still ignoriert. */
export async function logout(refreshToken: string): Promise<void> {
  const record = await prisma.refreshToken.findUnique({ where: { tokenHash: sha256(refreshToken) } });
  if (!record) return;
  await prisma.refreshToken.updateMany({
    where: { familyId: record.familyId, revokedAt: null },
    data: { revokedAt: new Date() },
  });
}
