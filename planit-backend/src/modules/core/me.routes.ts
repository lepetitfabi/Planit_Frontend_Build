import { Router } from 'express';
import { requireAuth } from '../../common/auth';
import { prisma } from '../../common/prisma';
import { AppError } from '../../common/errors';
import { sensitiveLimiter } from '../../common/rate-limit';
import { toUserDto } from './auth/auth.service';
import {
  changeEmailSchema,
  changePasswordSchema,
  deleteAccountQuerySchema,
  deleteAccountSchema,
  updateMeSchema,
} from './account/account.schemas';
import * as account from './account/account.service';

export const meRouter = Router();
meRouter.use(requireAuth);

meRouter.get('/', async (req, res) => {
  const user = await prisma.user.findUnique({ where: { id: req.user!.id } });
  if (!user) throw new AppError(401, 'TOKEN_INVALID', 'Benutzer existiert nicht mehr.');
  res.json({ user: toUserDto(user) });
});

meRouter.patch('/', async (req, res) => {
  const body = updateMeSchema.parse(req.body);
  res.json({ user: await account.updateProfile(req.user!.id, body) });
});

// Heikle Aktionen mit Passwortbestätigung: gleiches Rate-Limit wie Login
meRouter.put('/email', sensitiveLimiter, async (req, res) => {
  const body = changeEmailSchema.parse(req.body);
  res.json({ user: await account.changeEmail(req.user!.id, body) });
});

meRouter.put('/password', sensitiveLimiter, async (req, res) => {
  const body = changePasswordSchema.parse(req.body);
  res.json(await account.changePassword(req.user!.id, body));
});

// ----- Touren und Hinweise (Etappe 14): „gesehen“ pro Nutzer, geräteübergreifend -----
const onboardingKey = (raw: string) => {
  if (!/^[a-z0-9:._-]{1,100}$/i.test(raw)) throw new AppError(400, 'VALIDATION_ERROR', 'Ungültiger Schlüssel.');
  return raw;
};

meRouter.get('/onboarding', async (req, res) => {
  const rows = await prisma.userOnboarding.findMany({ where: { userId: req.user!.id }, orderBy: { seenAt: 'asc' } });
  res.json({ seen: rows.map((r) => ({ key: r.key, seenAt: r.seenAt })) });
});

meRouter.put('/onboarding/:key', async (req, res) => {
  const key = onboardingKey(req.params.key);
  await prisma.userOnboarding.upsert({
    where: { userId_key: { userId: req.user!.id, key } },
    create: { userId: req.user!.id, key },
    update: {},
  });
  res.status(204).end();
});

meRouter.delete('/onboarding/:key', async (req, res) => {
  await prisma.userOnboarding.deleteMany({ where: { userId: req.user!.id, key: onboardingKey(req.params.key) } });
  res.status(204).end();
});

/** Alle Touren zurücksetzen */
meRouter.delete('/onboarding', async (req, res) => {
  await prisma.userOnboarding.deleteMany({ where: { userId: req.user!.id } });
  res.status(204).end();
});

meRouter.get('/export', async (req, res) => {
  const data = await account.exportData(req.user!.id);
  res.setHeader('Content-Disposition', `attachment; filename="planit-daten-${new Date().toISOString().slice(0, 10)}.json"`);
  res.setHeader('Cache-Control', 'no-store');
  res.json(data);
});

meRouter.delete('/', sensitiveLimiter, async (req, res) => {
  const body = deleteAccountSchema.parse(req.body);
  const { confirm } = deleteAccountQuerySchema.parse(req.query);
  res.json(await account.deleteAccount(req.user!.id, { ...body, confirm }));
});
