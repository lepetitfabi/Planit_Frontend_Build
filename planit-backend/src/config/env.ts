import 'dotenv/config';
import { z } from 'zod';

const schema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().positive().default(3000),
  DATABASE_URL: z.string().min(1, 'DATABASE_URL fehlt'),
  JWT_ACCESS_SECRET: z.string().min(32, 'JWT_ACCESS_SECRET braucht mindestens 32 Zeichen'),
  ACCESS_TOKEN_TTL_SECONDS: z.coerce.number().int().positive().default(900),
  REFRESH_TOKEN_TTL_DAYS: z.coerce.number().int().positive().default(30),
  CORS_ORIGINS: z.string().default('http://localhost:4200'),
  FRONTEND_URL: z.string().url().default('http://localhost:4200'),
  AUTH_RATE_LIMIT_MAX: z.coerce.number().int().positive().default(50),
  // Mail (Etappe 14): ohne SMTP_HOST werden Mails nur in die Konsole geschrieben (Entwicklung, Tests)
  SMTP_HOST: z.string().optional(),
  SMTP_PORT: z.coerce.number().int().positive().default(587),
  SMTP_SECURE: z.enum(['true', 'false']).default('false'),
  SMTP_USER: z.string().optional(),
  SMTP_PASS: z.string().optional(),
  MAIL_FROM: z.string().default('Planit <no-reply@planit.local>'),
  // Plattform-Rolle „Entwickler“ (Feedback-Liste): komma-getrennte E-Mail-Adressen
  DEVELOPER_EMAILS: z.string().default(''),
  // Feedback: höchstens so viele Meldungen pro Nutzer und Stunde
  FEEDBACK_RATE_LIMIT_MAX: z.coerce.number().int().positive().default(5),
  // Chat: höchstens so viele Nachrichten pro Nutzer und Minute
  CHAT_RATE_LIMIT_MAX: z.coerce.number().int().positive().default(30),
  // Löschkonzept (Etappe 15): Aufbewahrungsfristen in Tagen
  RETENTION_CHAT_DAYS_AFTER_EVENT: z.coerce.number().int().min(0).default(30),
  RETENTION_NOTIFICATION_DAYS: z.coerce.number().int().min(1).default(90),
  RETENTION_FEEDBACK_DAYS: z.coerce.number().int().min(1).default(365),
  /** Abgelaufene oder gesperrte Refresh-Tokens, Einladungen und Passwort-Links */
  RETENTION_TOKEN_DAYS: z.coerce.number().int().min(1).default(30),
  /** Aufräum-Job im Server alle n Stunden; 0 = aus (dann extern `npm run cleanup` aufrufen) */
  CLEANUP_INTERVAL_HOURS: z.coerce.number().min(0).default(24),
});

const parsed = schema.safeParse(process.env);
if (!parsed.success) {
  console.error('Ungültige Umgebungsvariablen:', parsed.error.flatten().fieldErrors);
  process.exit(1);
}

export const env = {
  ...parsed.data,
  developerEmails: parsed.data.DEVELOPER_EMAILS.split(',')
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean),
  corsOrigins: parsed.data.CORS_ORIGINS.split(',')
    .map((s) => s.trim())
    .filter(Boolean),
};
