import { Router } from 'express';
import { sensitiveLimiter } from '../../../common/rate-limit';
import { loginSchema, passwordResetConfirmSchema, passwordResetRequestSchema, refreshSchema, registerSchema } from './auth.schemas';
import { confirmPasswordReset, requestPasswordReset } from './password-reset.service';
import * as authService from './auth.service';

export const authRouter = Router();
authRouter.use(sensitiveLimiter);

/** Passwort vergessen: immer 204, egal ob die Adresse bekannt ist */
authRouter.post('/password-reset/request', async (req, res) => {
  const body = passwordResetRequestSchema.parse(req.body);
  await requestPasswordReset(body.email);
  res.status(204).end();
});

authRouter.post('/password-reset/confirm', async (req, res) => {
  const body = passwordResetConfirmSchema.parse(req.body);
  await confirmPasswordReset(body.token, body.password);
  res.status(204).end();
});

authRouter.post('/register', async (req, res) => {
  const body = registerSchema.parse(req.body);
  res.status(201).json(await authService.register(body));
});

authRouter.post('/login', async (req, res) => {
  const body = loginSchema.parse(req.body);
  res.json(await authService.login(body));
});

authRouter.post('/refresh', async (req, res) => {
  const { refreshToken } = refreshSchema.parse(req.body);
  res.json(await authService.refresh(refreshToken));
});

authRouter.post('/logout', async (req, res) => {
  const { refreshToken } = refreshSchema.parse(req.body);
  await authService.logout(refreshToken);
  res.status(204).end();
});
