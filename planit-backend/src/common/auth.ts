import type { RequestHandler } from 'express';
import jwt from 'jsonwebtoken';
import { env } from '../config/env';
import { AppError } from './errors';

export const requireAuth: RequestHandler = (req, _res, next) => {
  const header = req.headers.authorization;
  if (!header || !header.startsWith('Bearer ')) {
    throw new AppError(401, 'UNAUTHENTICATED', 'Anmeldung erforderlich.');
  }
  let userId: number;
  try {
    const payload = jwt.verify(header.slice(7), env.JWT_ACCESS_SECRET, { algorithms: ['HS256'] });
    userId = Number(typeof payload === 'string' ? NaN : payload.sub);
  } catch {
    throw new AppError(401, 'TOKEN_INVALID', 'Token ungültig oder abgelaufen.');
  }
  if (!Number.isInteger(userId)) {
    throw new AppError(401, 'TOKEN_INVALID', 'Token ungültig oder abgelaufen.');
  }
  req.user = { id: userId };
  next();
};
