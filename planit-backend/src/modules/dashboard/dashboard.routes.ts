import { Router } from 'express';
import { z } from 'zod';
import { requireAuth } from '../../common/auth';
import { parseId } from '../../common/http';
import { loadMembership, requireModule } from '../../common/rbac';
import * as notifications from '../core/notifications/notifications.service';
import * as dashboard from './dashboard.service';

const personQuery = z.object({ personId: z.coerce.number().int().positive().optional() });

// Eingehängt unter /events/:eventId/dashboard
export const dashboardRouter = Router({ mergeParams: true });
dashboardRouter.use(requireAuth, loadMembership, requireModule('dashboard'));

dashboardRouter.get('/', async (req, res) => {
  const { personId } = personQuery.parse(req.query);
  res.json(await dashboard.getDashboard(req.membership!, personId));
});

dashboardRouter.get('/badge', async (req, res) => {
  res.json({ count: await dashboard.getBadge(req.membership!) });
});

// Eingehängt unter /events/:eventId/notifications
export const notificationsRouter = Router({ mergeParams: true });
notificationsRouter.use(requireAuth, loadMembership, requireModule('dashboard'));

notificationsRouter.get('/', async (req, res) => {
  const { personId } = personQuery.parse(req.query);
  const person = await dashboard.resolveViewPerson(req.membership!, personId);
  res.json(await notifications.listNotifications(person.id));
});

notificationsRouter.post('/read-all', async (req, res) => {
  const { personId } = personQuery.parse(req.query);
  const person = await dashboard.resolveViewPerson(req.membership!, personId);
  await notifications.markAllRead(person.id);
  res.status(204).end();
});

notificationsRouter.post('/:notificationId/read', async (req, res) => {
  const { personId } = personQuery.parse(req.query);
  const person = await dashboard.resolveViewPerson(req.membership!, personId);
  await notifications.markRead(person.id, parseId(req.params.notificationId, 'Benachrichtigungs-ID'));
  res.status(204).end();
});
