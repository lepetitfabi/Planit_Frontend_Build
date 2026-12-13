import { Router } from 'express';
import { requireAuth } from '../../../common/auth';
import { parseId } from '../../../common/http';
import { loadMembership, requireAdmin } from '../../../common/rbac';
import { createPersonSchema, mergePersonSchema, updatePersonSchema } from './persons.schemas';
import * as persons from './persons.service';

// Eingehängt unter /events/:eventId/persons
export const personsRouter = Router({ mergeParams: true });
personsRouter.use(requireAuth, loadMembership);

personsRouter.get('/', async (req, res) => {
  res.json(
    await persons.listPersons(req.membership!.eventId, {
      userId: req.user!.id,
      isAdmin: req.membership!.role === 'admin',
    }),
  );
});

personsRouter.post('/', requireAdmin, async (req, res) => {
  const body = createPersonSchema.parse(req.body);
  const person = await persons.createPerson(req.membership!.eventId, body.displayName);
  res.status(201).json({ id: person.id, displayName: person.displayName, hasAccount: false, isMe: false });
});

personsRouter.patch('/:personId', requireAdmin, async (req, res) => {
  const body = updatePersonSchema.parse(req.body);
  const person = await persons.renamePerson(
    req.membership!.eventId,
    parseId(req.params.personId, 'Personen-ID'),
    body.displayName,
  );
  res.json({ id: person.id, displayName: person.displayName });
});

personsRouter.delete('/:personId', requireAdmin, async (req, res) => {
  await persons.deletePerson(req.membership!.eventId, parseId(req.params.personId, 'Personen-ID'));
  res.status(204).end();
});

/** Führt `sourcePersonId` in die Person aus der URL zusammen (z. B. neuen Account einer verwalteten Person zuordnen). */
personsRouter.post('/:personId/merge', requireAdmin, async (req, res) => {
  const body = mergePersonSchema.parse(req.body);
  const result = await persons.mergePersonsInEvent(
    req.membership!.eventId,
    parseId(req.params.personId, 'Personen-ID'),
    body.sourcePersonId,
  );
  res.json(result);
});
