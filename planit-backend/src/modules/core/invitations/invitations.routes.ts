import { Router } from 'express';
import { requireAuth } from '../../../common/auth';
import { parseId } from '../../../common/http';
import { sensitiveLimiter } from '../../../common/rate-limit';
import { loadMembership, requireAdmin } from '../../../common/rbac';
import { createInvitationSchema, tokenParamSchema } from './invitations.schemas';
import * as invitations from './invitations.service';

// Admin-Verwaltung, eingehängt unter /events/:eventId/invitations
export const eventInvitationsRouter = Router({ mergeParams: true });
eventInvitationsRouter.use(requireAuth, loadMembership, requireAdmin);

eventInvitationsRouter.get('/', async (req, res) => {
  res.json(await invitations.listInvitations(req.membership!.eventId));
});

eventInvitationsRouter.post('/', async (req, res) => {
  const body = createInvitationSchema.parse(req.body);
  res.status(201).json(await invitations.createInvitation(req.membership!.eventId, req.user!.id, body));
});

eventInvitationsRouter.delete('/:invitationId', async (req, res) => {
  await invitations.revokeInvitation(req.membership!.eventId, parseId(req.params.invitationId, 'Einladungs-ID'));
  res.status(204).end();
});

// Öffentlicher Teil, eingehängt unter /invitations
export const publicInvitationsRouter = Router();
publicInvitationsRouter.use(sensitiveLimiter);

publicInvitationsRouter.get('/:token', async (req, res) => {
  const token = tokenParamSchema.parse(req.params.token);
  res.json(await invitations.previewInvitation(token));
});

publicInvitationsRouter.post('/:token/accept', requireAuth, async (req, res) => {
  const token = tokenParamSchema.parse(req.params.token);
  res.json(await invitations.acceptInvitation(token, req.user!.id));
});
