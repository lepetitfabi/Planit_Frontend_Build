import { Router } from 'express';
import { requireAuth } from '../../../common/auth';
import { loadMembership, requireAdmin } from '../../../common/rbac';
import { parseId } from '../../../common/http';
import {
  createEventSchema,
  updateEventSchema,
  updateMemberSchema,
  updateModulesSchema,
} from './events.schemas';
import * as events from './events.service';

export const eventsRouter = Router();
eventsRouter.use(requireAuth);

eventsRouter.get('/', async (req, res) => {
  res.json(await events.listEventsForUser(req.user!.id));
});

eventsRouter.post('/', async (req, res) => {
  const body = createEventSchema.parse(req.body);
  res.status(201).json(await events.createEvent(req.user!.id, body));
});

eventsRouter.get('/:eventId', loadMembership, async (req, res) => {
  res.json(await events.getEventDetail(req.membership!.eventId, req.membership!));
});

eventsRouter.patch('/:eventId', loadMembership, requireAdmin, async (req, res) => {
  const body = updateEventSchema.parse(req.body);
  await events.updateEvent(req.membership!.eventId, body);
  res.json(await events.getEventDetail(req.membership!.eventId, req.membership!));
});

eventsRouter.get('/:eventId/modules', loadMembership, async (req, res) => {
  res.json(await events.getModules(req.membership!.eventId));
});

eventsRouter.put('/:eventId/modules', loadMembership, requireAdmin, async (req, res) => {
  const body = updateModulesSchema.parse(req.body);
  res.json(await events.updateModules(req.membership!.eventId, body.modules));
});

eventsRouter.get('/:eventId/members', loadMembership, async (req, res) => {
  res.json(await events.listMembers(req.membership!.eventId, req.membership!.role === 'admin'));
});

eventsRouter.patch('/:eventId/members/:userId', loadMembership, requireAdmin, async (req, res) => {
  const body = updateMemberSchema.parse(req.body);
  const userId = parseId(req.params.userId, 'User-ID');
  res.json(await events.changeMemberRole(req.membership!.eventId, userId, body.role));
});

eventsRouter.delete('/:eventId/members/:userId', loadMembership, requireAdmin, async (req, res) => {
  const userId = parseId(req.params.userId, 'User-ID');
  await events.removeMember(req.membership!.eventId, userId);
  res.status(204).end();
});
