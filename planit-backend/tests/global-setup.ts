import { execSync } from 'node:child_process';
import { testDatabaseUrl } from './test-db';

/**
 * Bringt die Testdatenbank auf den Stand aller Migrationen (`prisma migrate deploy`, nicht destruktiv).
 * Beim ersten Lauf entsteht sie dabei aus dem Nichts. Die Tests legen nur eigene, zufällig benannte
 * Daten an und brauchen daher keine leere Datenbank.
 */
export default function setup(): void {
  execSync('npx prisma migrate deploy', {
    stdio: ['ignore', 'ignore', 'inherit'],
    env: { ...process.env, DATABASE_URL: testDatabaseUrl() },
  });
}
