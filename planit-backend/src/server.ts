import { createApp } from './app';
import { env } from './config/env';
import { prisma } from './common/prisma';
import { scheduleCleanup } from './jobs/cleanup';

const app = createApp();
const server = app.listen(env.PORT, () => {
  console.log(`Planit-API läuft auf http://localhost:${env.PORT}/api/v1`);
  console.log(`API-Doku:            http://localhost:${env.PORT}/api/docs`);
});

const stopCleanup = scheduleCleanup();

async function shutdown() {
  stopCleanup?.();
  server.close();
  await prisma.$disconnect();
  process.exit(0);
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
