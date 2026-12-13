import type { RequestHandler } from 'express';
import { prisma } from './prisma';
import { AppError } from './errors';
import { parseId } from './http';

/**
 * Lädt die Mitgliedschaft des angemeldeten Users für das Event aus `:eventId`.
 * Nicht-Mitglieder erhalten 404, damit die Existenz fremder Events nicht preisgegeben wird.
 */
export const loadMembership: RequestHandler = async (req, _res, next) => {
  const eventId = parseId(req.params.eventId, 'Event-ID');
  const userId = req.user!.id;
  const [membership, person] = await Promise.all([
    prisma.eventMembership.findUnique({ where: { eventId_userId: { eventId, userId } } }),
    prisma.person.findUnique({ where: { eventId_userId: { eventId, userId } } }),
  ]);
  if (!membership) {
    throw new AppError(404, 'EVENT_NOT_FOUND', 'Event nicht gefunden.');
  }
  req.membership = { eventId, role: membership.role, personId: person?.id ?? null };
  next();
};

export const requireAdmin: RequestHandler = (req, _res, next) => {
  if (req.membership?.role !== 'admin') {
    throw new AppError(403, 'FORBIDDEN', 'Dafür sind Event-Admin-Rechte nötig.');
  }
  next();
};

/** Für spätere Module: sperrt Routen, wenn das Modul im Event nicht aktiviert ist. */
export const requireModule =
  (moduleKey: string): RequestHandler =>
  async (req, _res, next) => {
    const eventId = req.membership!.eventId;
    const mod = await prisma.eventModule.findUnique({
      where: { eventId_moduleKey: { eventId, moduleKey } },
    });
    if (!mod?.enabled) {
      throw new AppError(404, 'MODULE_DISABLED', 'Dieses Modul ist für das Event nicht aktiviert.');
    }
    next();
  };
