import type { Prisma } from '@prisma/client';

export interface MergeContext {
  eventId: number;
  sourcePersonId: number;
  targetPersonId: number;
}

export interface MergeConflict {
  code: string;
  message: string;
  details?: unknown;
}

/**
 * Module, die Daten an Personen hängen (Schichtplätze, Benachrichtigungen …), registrieren sich hier.
 * So kennt der Kern das Zusammenführen von Personen, ohne die Module zu kennen.
 */
export interface PersonMergeHook {
  name: string;
  /** Konflikte, die das Zusammenführen verhindern (z. B. zeitlich überlappende Schichten). */
  findConflicts(tx: Prisma.TransactionClient, ctx: MergeContext): Promise<MergeConflict[]>;
  /** Verschiebt alle Daten von der Quell- auf die Ziel-Person. */
  move(tx: Prisma.TransactionClient, ctx: MergeContext): Promise<void>;
}

const hooks: PersonMergeHook[] = [];

export function registerPersonMergeHook(hook: PersonMergeHook): void {
  hooks.push(hook);
}

export function getPersonMergeHooks(): readonly PersonMergeHook[] {
  return hooks;
}
