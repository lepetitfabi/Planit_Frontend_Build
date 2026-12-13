import { env } from '../config/env';
import type { ErrorRequestHandler, RequestHandler } from 'express';
import { Prisma } from '@prisma/client';
import { ZodError } from 'zod';

/** Fachlicher Fehler mit stabilem Code, den Clients auswerten können. */
export class AppError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    message: string,
    public readonly details?: unknown,
  ) {
    super(message);
  }
}

export const notFoundHandler: RequestHandler = (_req, res) => {
  res.status(404).json({ code: 'NOT_FOUND', message: 'Route nicht gefunden.' });
};

export const errorHandler: ErrorRequestHandler = (err, _req, res, _next) => {
  if (err instanceof AppError) {
    res.status(err.status).json({ code: err.code, message: err.message, details: err.details });
    return;
  }
  if (err instanceof ZodError) {
    res.status(400).json({
      code: 'VALIDATION_ERROR',
      message: 'Ungültige Eingabe.',
      details: err.issues.map((i) => ({ path: i.path.join('.'), message: i.message })),
    });
    return;
  }
  if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') {
    res.status(409).json({ code: 'CONFLICT', message: 'Eintrag existiert bereits.' });
    return;
  }
  if (err?.type === 'entity.parse.failed') {
    res.status(400).json({ code: 'INVALID_JSON', message: 'Der Request-Body ist kein gültiges JSON.' });
    return;
  }
  // In Produktion keine Fehlermeldungstexte ins Log: Datenbankfehler können Eingabewerte (personenbezogene Daten) enthalten
  if (env.NODE_ENV === 'production') {
    const stack = typeof err?.stack === 'string' ? err.stack.split('\n').slice(1, 6).join('\n') : '';
    console.error(`[Fehler] ${err?.name ?? 'Error'}${err?.code ? ' ' + err.code : ''}\n${stack}`);
  } else {
    console.error(err);
  }
  res.status(500).json({ code: 'INTERNAL_ERROR', message: 'Interner Serverfehler.' });
};
