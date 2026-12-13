import { describe, expect, it } from 'vitest';
import { addMember, api, createCategory, createGrid, createTestEvent, createUser, prisma, slotsOfGrid } from './helpers';
import { joinName, splitName } from '../src/modules/core/profile/names';

describe('Namen', () => {
  it('teilt am letzten Leerzeichen wie die Migration', () => {
    expect(splitName('Anna Maria Keller')).toEqual({ firstName: 'Anna Maria', lastName: 'Keller' });
    expect(splitName('  Cher ')).toEqual({ firstName: 'Cher', lastName: '' });
    expect(joinName('Anna', 'Keller')).toBe('Anna Keller');
    expect(joinName('Cher', '')).toBe('Cher');
  });

  it('Registrierung mit Vor- und Nachname leitet den Anzeigenamen ab', async () => {
    const email = `${crypto.randomUUID()}@test.planit`;
    const res = await api()
      .post('/api/v1/auth/register')
      .send({ email, password: 'sicheres-passwort', firstName: 'Pia', lastName: 'Sommer' })
      .expect(201);
    expect(res.body.user).toMatchObject({ firstName: 'Pia', lastName: 'Sommer', displayName: 'Pia Sommer' });
  });

  it('ältere Clients mit displayName funktionieren weiter', async () => {
    const res = await api()
      .post('/api/v1/auth/register')
      .send({ email: `${crypto.randomUUID()}@test.planit`, password: 'sicheres-passwort', displayName: 'Anna Maria Keller' })
      .expect(201);
    expect(res.body.user).toMatchObject({ firstName: 'Anna Maria', lastName: 'Keller', displayName: 'Anna Maria Keller' });
  });

  it('ohne Namen wird abgelehnt', async () => {
    await api().post('/api/v1/auth/register').send({ email: `${crypto.randomUUID()}@test.planit`, password: 'sicheres-passwort' }).expect(400);
  });
});

async function setup() {
  const admin = await createUser('Ada Admin');
  const helper = await createUser('Hugo Helfer');
  const other = await createUser('Olga Andere');
  const event = await createTestEvent(admin);
  const helperPerson = await addMember(event.id, helper);
  const otherPerson = await addMember(event.id, other);
  const managed = await prisma.person.create({ data: { eventId: event.id, displayName: 'Verwaltete Vera' } });
  const fields = (await api().get(`/api/v1/events/${event.id}/profile-fields`).set(admin.auth).expect(200)).body as { id: number; key: string }[];
  const byKey = Object.fromEntries(fields.map((f) => [f.key, f.id]));
  return { admin, helper, other, event, helperPerson, otherPerson, managed, byKey };
}

describe('Zusatzfelder', () => {
  it('legt Standardfelder an, ohne Gesundheitsdaten', async () => {
    const { admin, event } = await setup();
    const fields = (await api().get(`/api/v1/events/${event.id}/profile-fields`).set(admin.auth).expect(200)).body;
    expect(fields.map((f: { key: string }) => f.key)).toEqual(['phone', 'skills', 'tshirt', 'emergency', 'note']);
    expect(fields.every((f: { visibility: string }) => f.visibility === 'admins')).toBe(true);
  });

  it('Helfer sehen keine ausgeblendeten Felder und dürfen keine Felder anlegen', async () => {
    const { helper, event, admin, byKey } = await setup();
    await api().patch(`/api/v1/events/${event.id}/profile-fields/${byKey.tshirt}`).set(admin.auth).send({ mode: 'optional' }).expect(200);
    const fields = (await api().get(`/api/v1/events/${event.id}/profile-fields`).set(helper.auth).expect(200)).body;
    expect(fields.map((f: { key: string }) => f.key).sort()).toEqual(['phone', 'tshirt']);
    await api().post(`/api/v1/events/${event.id}/profile-fields`).set(helper.auth).send({ label: 'X', type: 'text' }).expect(403);
  });

  it('warnt bei Gesundheitsfeldern und verlangt Kennzeichnung mit Zweck', async () => {
    const { admin, event } = await setup();
    const warn = await api().post(`/api/v1/events/${event.id}/profile-fields`).set(admin.auth).send({ label: 'Allergien', type: 'text' }).expect(400);
    expect(warn.body.code).toBe('SENSITIVE_FIELD');
    await api().post(`/api/v1/events/${event.id}/profile-fields`).set(admin.auth).send({ label: 'Allergien', type: 'text', sensitive: true }).expect(400);
    const ok = await api()
      .post(`/api/v1/events/${event.id}/profile-fields`)
      .set(admin.auth)
      .send({ label: 'Allergien', type: 'text', sensitive: true, consentPurpose: 'Damit das Catering sicher planen kann', visibility: 'members' })
      .expect(201);
    expect(ok.body).toMatchObject({ sensitive: true, visibility: 'admins' });
  });
});

describe('Sichtbarkeit', () => {
  it('Helfer sieht nie ein Admin-Feld einer anderen Person, auch nicht direkt über die API', async () => {
    const { admin, helper, event, otherPerson, byKey } = await setup();
    await api().patch(`/api/v1/events/${event.id}/profile-fields/${byKey.tshirt}`).set(admin.auth).send({ mode: 'optional', visibility: 'members' }).expect(200);
    await api().patch(`/api/v1/events/${event.id}/profile-fields/${byKey.emergency}`).set(admin.auth).send({ mode: 'optional' }).expect(200);
    await api()
      .put(`/api/v1/events/${event.id}/persons/${otherPerson}/profile`)
      .set(admin.auth)
      .send({ values: { [byKey.tshirt]: 'M', [byKey.emergency]: 'Mama 0170 1111111' } })
      .expect(200);

    const asHelper = await api().get(`/api/v1/events/${event.id}/persons/${otherPerson}/profile`).set(helper.auth).expect(200);
    const keys = asHelper.body.fields.map((f: { key: string }) => f.key);
    expect(keys).toEqual(['tshirt']);
    expect(JSON.stringify(asHelper.body)).not.toContain('Mama');
    expect(asHelper.body.email).toBeUndefined();
    expect(asHelper.body.canEdit).toBe(false);

    const asAdmin = await api().get(`/api/v1/events/${event.id}/persons/${otherPerson}/profile`).set(admin.auth).expect(200);
    expect(JSON.stringify(asAdmin.body)).toContain('Mama');
    expect(asAdmin.body.email).toContain('@test.planit');
  });

  it('Helfer darf fremde Angaben nicht ändern, eigene schon', async () => {
    const { admin, helper, event, helperPerson, otherPerson, byKey } = await setup();
    await api().patch(`/api/v1/events/${event.id}/profile-fields/${byKey.tshirt}`).set(admin.auth).send({ mode: 'optional' }).expect(200);
    await api().put(`/api/v1/events/${event.id}/persons/${otherPerson}/profile`).set(helper.auth).send({ values: { [byKey.tshirt]: 'S' } }).expect(403);
    const own = await api().put(`/api/v1/events/${event.id}/persons/${helperPerson}/profile`).set(helper.auth).send({ values: { [byKey.tshirt]: 'L' } }).expect(200);
    expect(own.body.fields.find((f: { key: string }) => f.key === 'tshirt').value).toBe('L');
    const bad = await api().put(`/api/v1/events/${event.id}/persons/${helperPerson}/profile`).set(helper.auth).send({ values: { [byKey.tshirt]: 'XXXL' } }).expect(400);
    expect(bad.body.code).toBe('VALIDATION_ERROR');
    const hidden = await api().put(`/api/v1/events/${event.id}/persons/${helperPerson}/profile`).set(helper.auth).send({ values: { [byKey.note]: 'x' } }).expect(400);
    expect(hidden.body.code).toBe('FIELD_HIDDEN');
  });

  it('E-Mail für Nicht-Admins nur nach Freigabe', async () => {
    const { admin, helper, event } = await setup();
    const before = (await api().get(`/api/v1/events/${event.id}/persons`).set(helper.auth).expect(200)).body;
    expect(before.some((p: { email?: string }) => p.email)).toBe(false);
    const members = (await api().get(`/api/v1/events/${event.id}/members`).set(helper.auth).expect(200)).body;
    expect(members.some((m: { email?: string }) => m.email)).toBe(false);
    await api().patch(`/api/v1/events/${event.id}`).set(admin.auth).send({ showEmailToMembers: true }).expect(200);
    const after = (await api().get(`/api/v1/events/${event.id}/persons`).set(helper.auth).expect(200)).body;
    expect(after.some((p: { email?: string }) => p.email?.endsWith('@test.planit'))).toBe(true);
  });

  it('sensible Felder nur mit Einwilligung der Person selbst', async () => {
    const { admin, helper, event, helperPerson } = await setup();
    const field = (
      await api()
        .post(`/api/v1/events/${event.id}/profile-fields`)
        .set(admin.auth)
        .send({ label: 'Allergien', type: 'text', sensitive: true, consentPurpose: 'Catering' })
        .expect(201)
    ).body;
    const byAdmin = await api().put(`/api/v1/events/${event.id}/persons/${helperPerson}/profile`).set(admin.auth).send({ values: { [field.id]: 'Nüsse' } }).expect(403);
    expect(byAdmin.body.code).toBe('CONSENT_REQUIRED');
    await api().put(`/api/v1/events/${event.id}/persons/${helperPerson}/profile`).set(helper.auth).send({ values: { [field.id]: 'Nüsse' } }).expect(400);
    const ok = await api()
      .put(`/api/v1/events/${event.id}/persons/${helperPerson}/profile`)
      .set(helper.auth)
      .send({ values: { [field.id]: 'Nüsse' }, consents: [field.id] })
      .expect(200);
    expect(ok.body.fields.find((f: { id: number }) => f.id === field.id).consentAt).toBeTruthy();
  });
});

describe('Pflichtfelder', () => {
  it('Helfer kann sich erst eintragen, wenn Pflichtfelder ausgefüllt sind', async () => {
    const { admin, helper, event, helperPerson, byKey } = await setup();
    await api().patch(`/api/v1/events/${event.id}/profile-fields/${byKey.tshirt}`).set(admin.auth).send({ mode: 'required' }).expect(200);
    const status = (await api().get(`/api/v1/events/${event.id}/profile-fields/status`).set(helper.auth).expect(200)).body;
    expect(status).toMatchObject({ complete: false, missing: [{ label: 'T-Shirt-Größe' }] });

    const categoryId = await createCategory(admin, event.id);
    const grid = (await createGrid(admin, event.id, categoryId, { startAt: '2026-07-10T10:00:00Z', endAt: '2026-07-10T12:00:00Z', slotMinutes: 60, seatsPerBlock: 1 }).expect(201)).body;
    const [slot] = await slotsOfGrid(grid.id);
    const blocked = await api().post(`/api/v1/events/${event.id}/schichtplan/slots/${slot.id}/request`).set(helper.auth).send({}).expect(409);
    expect(blocked.body.code).toBe('PROFILE_INCOMPLETE');
    expect(blocked.body.details.missing[0].label).toBe('T-Shirt-Größe');

    await api().put(`/api/v1/events/${event.id}/persons/${helperPerson}/profile`).set(helper.auth).send({ values: { [byKey.tshirt]: 'M' } }).expect(200);
    await api().post(`/api/v1/events/${event.id}/schichtplan/slots/${slot.id}/request`).set(helper.auth).send({}).expect(200);
  });

  it('Admins können trotzdem direkt eintragen', async () => {
    const { admin, event, helperPerson, byKey } = await setup();
    await api().patch(`/api/v1/events/${event.id}/profile-fields/${byKey.tshirt}`).set(admin.auth).send({ mode: 'required' }).expect(200);
    const categoryId = await createCategory(admin, event.id);
    const grid = (await createGrid(admin, event.id, categoryId, { startAt: '2026-07-10T10:00:00Z', endAt: '2026-07-10T11:00:00Z', slotMinutes: 60, seatsPerBlock: 1 }).expect(201)).body;
    const [slot] = await slotsOfGrid(grid.id);
    await api().post(`/api/v1/events/${event.id}/schichtplan/slots/${slot.id}/assign`).set(admin.auth).send({ personId: helperPerson, mode: 'confirm' }).expect(200);
  });

  it('Telefonnummer aus dem Konto erfüllt das Pflichtfeld Telefon', async () => {
    const { admin, helper, event, byKey } = await setup();
    await api().patch(`/api/v1/events/${event.id}/profile-fields/${byKey.phone}`).set(admin.auth).send({ mode: 'required' }).expect(200);
    expect((await api().get(`/api/v1/events/${event.id}/profile-fields/status`).set(helper.auth)).body.complete).toBe(false);
    await api().patch('/api/v1/me').set(helper.auth).send({ phone: '+49 170 2222222' }).expect(200);
    expect((await api().get(`/api/v1/events/${event.id}/profile-fields/status`).set(helper.auth)).body.complete).toBe(true);
  });
});

describe('Zusammenführen', () => {
  it('übernimmt Angaben der verwalteten Person, ohne vorhandene zu überschreiben', async () => {
    const { admin, helper, event, helperPerson, managed, byKey } = await setup();
    for (const key of ['tshirt', 'emergency', 'note']) {
      await api().patch(`/api/v1/events/${event.id}/profile-fields/${byKey[key]}`).set(admin.auth).send({ mode: 'optional' }).expect(200);
    }
    await api()
      .put(`/api/v1/events/${event.id}/persons/${managed.id}/profile`)
      .set(admin.auth)
      .send({ values: { [byKey.tshirt]: 'XL', [byKey.emergency]: 'Opa' } })
      .expect(200);
    await api().put(`/api/v1/events/${event.id}/persons/${helperPerson}/profile`).set(helper.auth).send({ values: { [byKey.tshirt]: 'S', [byKey.note]: 'vegan' } }).expect(200);

    await api().post(`/api/v1/events/${event.id}/persons/${managed.id}/merge`).set(admin.auth).send({ sourcePersonId: helperPerson }).expect(200);
    const values = await prisma.eventProfileValue.findMany({ where: { personId: managed.id }, include: { field: true } });
    const byField = Object.fromEntries(values.map((v) => [v.field.key, v.value]));
    expect(byField).toEqual({ tshirt: 'XL', emergency: 'Opa', note: 'vegan' });
    expect(await prisma.eventProfileValue.count({ where: { personId: helperPerson } })).toBe(0);
  });
});

describe('Rollen', () => {
  it('letzter Admin kann nicht herabgestuft werden, Rollenwechsel benachrichtigt die Person', async () => {
    const { admin, helper, event, helperPerson } = await setup();
    const last = await api().patch(`/api/v1/events/${event.id}/members/${admin.id}`).set(admin.auth).send({ role: 'helper' }).expect(409);
    expect(last.body.code).toBe('LAST_ADMIN');
    await api().patch(`/api/v1/events/${event.id}/members/${helper.id}`).set(admin.auth).send({ role: 'admin' }).expect(200);
    const note = await prisma.notification.findFirst({ where: { personId: helperPerson, type: 'role_changed' } });
    expect(note?.payload).toEqual({ role: 'admin' });
    // Jetzt gibt es zwei Admins: Herabstufen geht
    await api().patch(`/api/v1/events/${event.id}/members/${admin.id}`).set(helper.auth).send({ role: 'helper' }).expect(200);
  });
});
