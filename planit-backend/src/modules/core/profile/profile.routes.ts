import { Router, type Request } from 'express';
import { requireAuth } from '../../../common/auth';
import { parseId } from '../../../common/http';
import { loadMembership, requireAdmin } from '../../../common/rbac';
import { createFieldSchema, putProfileSchema, updateFieldSchema } from './profile.schemas';
import * as profile from './profile.service';

// Eingehängt unter /events/:eventId/profile-fields
export const profileFieldsRouter = Router({ mergeParams: true });
profileFieldsRouter.use(requireAuth, loadMembership);

profileFieldsRouter.get('/', async (req, res) => {
  res.json(await profile.listFields(req.membership!.eventId, req.membership!.role === 'admin'));
});

/** Fehlende Pflichtangaben des angemeldeten Users (für die Aufforderung im Frontend). */
profileFieldsRouter.get('/status', async (req, res) => {
  const { eventId, personId } = req.membership!;
  const fields = await profile.listFields(eventId, false);
  const missing = personId ? await profile.missingRequired(eventId, personId) : [];
  res.json({ personId, askedFields: fields.length, missing, complete: missing.length === 0 });
});

profileFieldsRouter.post('/', requireAdmin, async (req, res) => {
  const body = createFieldSchema.parse(req.body);
  res.status(201).json(await profile.createField(req.membership!.eventId, body));
});

profileFieldsRouter.patch('/:fieldId', requireAdmin, async (req, res) => {
  const body = updateFieldSchema.parse(req.body);
  res.json(await profile.updateField(req.membership!.eventId, parseId(req.params.fieldId, 'Feld-ID'), body));
});

profileFieldsRouter.delete('/:fieldId', requireAdmin, async (req, res) => {
  await profile.deleteField(req.membership!.eventId, parseId(req.params.fieldId, 'Feld-ID'));
  res.status(204).end();
});

// Eingehängt unter /events/:eventId/persons/:personId/profile
export const personProfileRouter = Router({ mergeParams: true });
personProfileRouter.use(requireAuth, loadMembership);

const viewerOf = (req: Request) => ({
  userId: req.user!.id,
  role: req.membership!.role,
  personId: req.membership!.personId,
});

personProfileRouter.get('/', async (req, res) => {
  res.json(await profile.getProfile(req.membership!.eventId, parseId((req.params as Record<string, string>).personId, 'Personen-ID'), viewerOf(req)));
});

personProfileRouter.put('/', async (req, res) => {
  const body = putProfileSchema.parse(req.body);
  res.json(await profile.putProfile(req.membership!.eventId, parseId((req.params as Record<string, string>).personId, 'Personen-ID'), viewerOf(req), body));
});
