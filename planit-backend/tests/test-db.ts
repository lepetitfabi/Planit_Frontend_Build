import 'dotenv/config';

/**
 * Verbindungs-URL der Testdatenbank. Aus Sicherheitsgründen muss der Datenbankname auf „_test“ enden,
 * damit ein Testlauf nie die Entwicklungsdaten löscht.
 */
export function testDatabaseUrl(): string {
  const raw = process.env.TEST_DATABASE_URL ?? process.env.DATABASE_URL;
  if (!raw) throw new Error('DATABASE_URL (oder TEST_DATABASE_URL) fehlt in der .env');
  const url = new URL(raw);
  if (!process.env.TEST_DATABASE_URL) url.pathname = `${url.pathname.replace(/\/$/, '')}_test`;
  if (!url.pathname.endsWith('_test')) throw new Error('Der Name der Testdatenbank muss auf „_test“ enden.');
  return url.toString();
}
