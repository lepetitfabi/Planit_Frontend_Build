/**
 * Zentrale Liste aller Module. Neue Module (z. B. kasse, fahrten) werden hier eingetragen
 * und bekommen einen eigenen Ordner unter src/modules/<key>/ mit Routen, Services und Models.
 * Ihre Router werden in app.ts unter /events/:eventId/<key> eingehängt,
 * geschützt mit loadMembership + requireModule('<key>').
 */
export interface ModuleDefinition {
  key: string;
  label: string;
  /** Pflichtmodule können pro Event nicht deaktiviert werden. */
  required: boolean;
}

export const MODULES: readonly ModuleDefinition[] = [
  { key: 'dashboard', label: 'Dashboard', required: true },
  { key: 'schichtplan', label: 'Schichtplan', required: false },
  { key: 'chat', label: 'Chat', required: false },
];

export const MODULE_KEYS = MODULES.map((m) => m.key);
