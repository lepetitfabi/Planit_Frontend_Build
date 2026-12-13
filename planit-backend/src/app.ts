import fs from 'node:fs';
import path from 'node:path';
import cors from 'cors';
import express, { Router } from 'express';
import helmet from 'helmet';
import swaggerUi from 'swagger-ui-express';
import YAML from 'yaml';
import { env } from './config/env';
import { errorHandler, notFoundHandler } from './common/errors';
import { authRouter } from './modules/core/auth/auth.routes';
import { eventsRouter } from './modules/core/events/events.routes';
import { meRouter } from './modules/core/me.routes';
import { personsRouter } from './modules/core/persons/persons.routes';
import { personProfileRouter, profileFieldsRouter } from './modules/core/profile/profile.routes';
import { eventInvitationsRouter, publicInvitationsRouter } from './modules/core/invitations/invitations.routes';
import { dashboardRouter, notificationsRouter } from './modules/dashboard/dashboard.routes';
import { schichtplanRouter } from './modules/schichtplan/schichtplan.routes';
import { developerFeedbackRouter, feedbackRouter } from './modules/core/feedback/feedback.routes';
import { chatPublicRouter, chatRouter } from './modules/chat/chat.routes';

export function createApp() {
  const app = express();
  // Genau ein Reverse Proxy (z. B. nginx) davor: nötig, damit das Rate-Limit die echte Client-IP sieht
  app.set('trust proxy', 1);
  app.disable('x-powered-by');

  // Genau eine zentrale CORS-Konfiguration (Allowlist aus der Umgebung)
  app.use(
    cors({
      origin: env.corsOrigins,
      methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'],
      allowedHeaders: ['Content-Type', 'Authorization'],
    }),
  );
  app.use(express.json({ limit: '100kb' }));

  // OpenAPI-Doku (Swagger UI) und Rohdatei für Client-Generatoren
  const openapiDoc = YAML.parse(fs.readFileSync(path.join(__dirname, '../openapi.yaml'), 'utf8'));
  app.get('/api/openapi.json', (_req, res) => res.json(openapiDoc));
  app.use('/api/docs', swaggerUi.serve, swaggerUi.setup(openapiDoc));

  const v1 = Router();
  // Die API liefert nur JSON: strengste CSP, nicht einbettbar
  v1.use(
    helmet({
      contentSecurityPolicy: {
        useDefaults: false,
        directives: { defaultSrc: ["'none'"], frameAncestors: ["'none'"], baseUri: ["'none'"], formAction: ["'none'"] },
      },
    }),
  );
  v1.get('/health', (_req, res) => res.json({ status: 'ok' }));
  v1.use('/auth', authRouter);
  v1.use('/me', meRouter);
  v1.use('/events', eventsRouter);
  v1.use('/events/:eventId/persons/:personId/profile', personProfileRouter);
  v1.use('/events/:eventId/persons', personsRouter);
  v1.use('/events/:eventId/profile-fields', profileFieldsRouter);
  v1.use('/events/:eventId/invitations', eventInvitationsRouter);
  v1.use('/invitations', publicInvitationsRouter);
  v1.use('/feedback', feedbackRouter);
  v1.use('/dev/feedback', developerFeedbackRouter);
  // Module (pro Event aktivierbar, siehe modules/registry.ts)
  v1.use('/events/:eventId/dashboard', dashboardRouter);
  v1.use('/events/:eventId/notifications', notificationsRouter);
  v1.use('/events/:eventId/schichtplan', schichtplanRouter);
  v1.use('/events/:eventId/chat', chatRouter);
  v1.use('/chat', chatPublicRouter);
  // Weitere Module (kasse, fahrten …) werden analog eingehängt: eigener Router mit loadMembership + requireModule('<key>').
  app.use('/api/v1', v1);

  app.use(notFoundHandler);
  app.use(errorHandler);
  return app;
}
