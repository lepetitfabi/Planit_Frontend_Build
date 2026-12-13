// Einmaliger Aufruf, z. B. per Cron: npm run cleanup
import { prisma } from '../common/prisma';
import { runCleanup } from './cleanup';

runCleanup()
  .then((r) => console.log('Aufräumen fertig:', r))
  .catch((err) => {
    console.error('Aufräumen fehlgeschlagen:', err instanceof Error ? err.message : err);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
