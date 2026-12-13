import { describe, expect, it } from 'vitest';
import {
  TEST_PASSWORD,
  addMember,
  api,
  createCategory,
  createGrid,
  createTestEvent,
  createUser,
  prisma,
  slotsOfGrid,
} from './helpers';

describe('Profil ändern', () => {
  it('ändert Namen und Telefon; der Name gilt auch in den Events', async () => {
    const user = await createUser('Alter Name');
    const event = await createTestEvent(user);
    const res = await api().patch('/api/v1/me').set(user.auth).send({ firstName: 'Neuer', lastName: 'Name', phone: '+49 170 1234567' }).expect(200);
    expect(res.body.user).toMatchObject({ firstName: 'Neuer', lastName: 'Name', displayName: 'Neuer Name', phone: '+49 170 1234567' });
    const person = await prisma.person.findFirstOrThrow({ where: { eventId: event.id, userId: user.id } });
    expect(person.displayName).toBe('Neuer Name');
  });

  it('lehnt leere Änderungen ab', async () => {
    const user = await createUser();
    const res = await api().patch('/api/v1/me').set(user.auth).send({}).expect(400);
    expect(res.body.code).toBe('VALIDATION_ERROR');
  });
});

describe('E-Mail ändern', () => {
  it('braucht das richtige Passwort', async () => {
    const user = await createUser();
    const res = await api().put('/api/v1/me/email').set(user.auth).send({ email: 'neu@test.planit', password: 'falsch' }).expect(403);
    expect(res.body.code).toBe('WRONG_PASSWORD');
  });

  it('ändert die Adresse und verhindert Dubletten', async () => {
    const user = await createUser();
    const other = await createUser();
    const taken = await api().put('/api/v1/me/email').set(user.auth).send({ email: other.email, password: TEST_PASSWORD }).expect(409);
    expect(taken.body.code).toBe('EMAIL_TAKEN');
    const email = `NEU-${user.id}@Test.Planit`;
    const res = await api().put('/api/v1/me/email').set(user.auth).send({ email, password: TEST_PASSWORD }).expect(200);
    expect(res.body.user.email).toBe(email.toLowerCase());
  });
});

describe('Passwort ändern', () => {
  it('beendet alle anderen Sitzungen und liefert neue Tokens', async () => {
    const user = await createUser();
    const res = await api()
      .put('/api/v1/me/password')
      .set(user.auth)
      .send({ currentPassword: TEST_PASSWORD, newPassword: 'ganz-neues-passwort' })
      .expect(200);
    expect(res.body.refreshToken).toBeTruthy();
    // Alte Sitzung ist beendet …
    await api().post('/api/v1/auth/refresh').send({ refreshToken: user.refreshToken }).expect(401);
    // … die neue funktioniert, ebenso der Login mit dem neuen Passwort
    await api().post('/api/v1/auth/refresh').send({ refreshToken: res.body.refreshToken }).expect(200);
    await api().post('/api/v1/auth/login').send({ email: user.email, password: 'ganz-neues-passwort' }).expect(200);
    await api().post('/api/v1/auth/login').send({ email: user.email, password: TEST_PASSWORD }).expect(401);
  });

  it('prüft das aktuelle Passwort und die Länge des neuen', async () => {
    const user = await createUser();
    await api().put('/api/v1/me/password').set(user.auth).send({ currentPassword: 'falsch', newPassword: 'ganz-neues-passwort' }).expect(403);
    await api().put('/api/v1/me/password').set(user.auth).send({ currentPassword: TEST_PASSWORD, newPassword: 'kurz' }).expect(400);
  });
});

describe('Daten exportieren', () => {
  it('liefert alle eigenen Daten als JSON-Download, ohne Passwort-Hash', async () => {
    const user = await createUser('Export Person');
    const event = await createTestEvent(user);
    const res = await api().get('/api/v1/me/export').set(user.auth).expect(200);
    expect(res.headers['content-disposition']).toMatch(/attachment; filename="planit-daten-/);
    expect(res.body.user).toMatchObject({ email: user.email, displayName: 'Export Person' });
    expect(res.body.events).toEqual([expect.objectContaining({ eventId: event.id, role: 'admin', shifts: [] })]);
    expect(JSON.stringify(res.body)).not.toMatch(/passwordHash|password_hash|\$2[aby]\$/);
  });
});

describe('Konto löschen', () => {
  it('braucht das Passwort', async () => {
    const user = await createUser();
    await api().delete('/api/v1/me').set(user.auth).send({ password: 'falsch' }).expect(403);
  });

  it('der letzte Admin eines Events mit weiteren Mitgliedern kann nicht löschen', async () => {
    const admin = await createUser();
    const helper = await createUser();
    const event = await createTestEvent(admin);
    await addMember(event.id, helper);
    const res = await api().delete('/api/v1/me').set(admin.auth).send({ password: TEST_PASSWORD }).expect(409);
    expect(res.body.code).toBe('LAST_ADMIN');
    expect(res.body.details.events).toEqual([{ id: event.id, name: event.name }]);
  });

  it('eigene Events ohne weitere Mitglieder werden erst nach Bestätigung mitgelöscht', async () => {
    const user = await createUser();
    const event = await createTestEvent(user);
    const first = await api().delete('/api/v1/me').set(user.auth).send({ password: TEST_PASSWORD }).expect(409);
    expect(first.body.code).toBe('ACCOUNT_HAS_OWN_EVENTS');
    expect(await prisma.user.count({ where: { id: user.id } })).toBe(1);
    await api().delete('/api/v1/me?confirm=true').set(user.auth).send({ password: TEST_PASSWORD }).expect(200);
    expect(await prisma.user.count({ where: { id: user.id } })).toBe(0);
    expect(await prisma.event.count({ where: { id: event.id } })).toBe(0);
  });

  it('anonymisiert die Person, gibt künftige Schichten frei und informiert die Admins', async () => {
    const admin = await createUser('Ada Admin');
    const helper = await createUser('Hugo Klarname');
    const event = await createTestEvent(admin, { startAt: '2020-01-01T00:00:00Z', endAt: '2099-01-01T00:00:00Z' });
    const personId = await addMember(event.id, helper);
    const categoryId = await createCategory(admin, event.id);
    const past = await createGrid(admin, event.id, categoryId, { startAt: '2021-01-01T10:00:00Z', endAt: '2021-01-01T12:00:00Z', slotMinutes: 120, seatsPerBlock: 1 }).expect(201);
    const future = await createGrid(admin, event.id, categoryId, { startAt: '2098-01-01T10:00:00Z', endAt: '2098-01-01T12:00:00Z', slotMinutes: 120, seatsPerBlock: 1 }).expect(201);
    const [pastSlot] = await slotsOfGrid(past.body.id);
    const [futureSlot] = await slotsOfGrid(future.body.id);
    await prisma.shiftSlot.updateMany({ where: { id: { in: [pastSlot.id, futureSlot.id] } }, data: { personId, status: 'confirmed' } });

    // Ersteller-Konto darf gelöscht werden, wenn ein anderer Admin bleibt (Event.createdBy wird leer)
    await api().delete('/api/v1/me').set(helper.auth).send({ password: TEST_PASSWORD }).expect(200);

    const person = await prisma.person.findUniqueOrThrow({ where: { id: personId } });
    expect(person).toMatchObject({ userId: null, displayName: 'Gelöschtes Konto' });
    expect(await prisma.shiftSlot.findUniqueOrThrow({ where: { id: pastSlot.id } })).toMatchObject({ personId, status: 'confirmed' });
    expect(await prisma.shiftSlot.findUniqueOrThrow({ where: { id: futureSlot.id } })).toMatchObject({ personId: null, status: 'free' });
    expect(await prisma.refreshToken.count({ where: { userId: helper.id } })).toBe(0);
    const notice = await prisma.notification.findFirstOrThrow({ where: { eventId: event.id, type: 'account_deleted' } });
    expect(notice.payload).toEqual({ freedSlots: 1 });
    // Zugang ist weg
    await api().get('/api/v1/me').set(helper.auth).expect(401);
  });

  it('der Ersteller kann löschen, wenn es einen weiteren Admin gibt', async () => {
    const creator = await createUser();
    const second = await createUser();
    const event = await createTestEvent(creator);
    await addMember(event.id, second, 'admin');
    await api().delete('/api/v1/me').set(creator.auth).send({ password: TEST_PASSWORD }).expect(200);
    expect(await prisma.event.findUniqueOrThrow({ where: { id: event.id } })).toMatchObject({ createdById: null });
  });
});
