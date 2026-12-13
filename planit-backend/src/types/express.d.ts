import type { Role } from '@prisma/client';

declare global {
  namespace Express {
    interface Request {
      /** Gesetzt von requireAuth */
      user?: { id: number };
      /** Gesetzt von loadMembership (Rolle im Event aus der URL) */
      membership?: { eventId: number; role: Role; personId: number | null };
    }
  }
}

export {};
