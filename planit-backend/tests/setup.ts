import { testDatabaseUrl } from './test-db';

// Vor dem ersten Import von src/: Prisma und env.ts lesen diese Werte beim Laden
process.env.DATABASE_URL = testDatabaseUrl();
process.env.NODE_ENV = 'test';
process.env.AUTH_RATE_LIMIT_MAX = '100000';
