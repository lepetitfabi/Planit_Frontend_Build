import { defineConfig } from 'vitest/config';

/**
 * Tests laufen gegen eine eigene MySQL-Datenbank (Name der Entwicklungs-DB + „_test“, oder TEST_DATABASE_URL).
 * Sie wird vor jedem Lauf per `prisma migrate reset` aus den Migrationen neu aufgebaut (siehe tests/global-setup.ts).
 */
export default defineConfig({
  test: {
    include: ['tests/**/*.test.ts'],
    globalSetup: ['tests/global-setup.ts'],
    setupFiles: ['tests/setup.ts'],
    environment: 'node',
    // Gemeinsame Datenbank: Testdateien nacheinander ausführen
    fileParallelism: false,
    testTimeout: 30_000,
    hookTimeout: 120_000,
  },
});
