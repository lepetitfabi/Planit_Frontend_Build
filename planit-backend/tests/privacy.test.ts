import { describe, expect, it } from 'vitest';
import { env } from '../src/config/env';
import { runCleanup } from '../src/jobs/cleanup';
import { addMember, api, createCategory, createGrid, createTestEvent, createUser, prisma, slotsOfGrid, TEST_PASSWORD } from './helpers';

const DAY = 24 * 60 * 60 * 1000;

/** Event mit einer vergangenen und einer künftigen Schicht, beide mit der Person belegt; Helfer hat außerdem angefragt. */
async function setup() {
  const admin = await createUser('Ada Admin');
  const helper = await createUser('Hanna Helfer');
  const event = await createTestEvent(admin, { startAt: '2026-11-01T08:00:00Z', endAt: '2027-08-01T22:00:00Z' });
  const personId = await addMember(event.id, helper);
  const bar = await createCategory(admin, event.id, 'Bar');
  const past = (await createGrid(admin, event.id, bar, { startAt: '2026-11-02T10:00:00Z', endAt: '2026-11-02T12:00:00Z', slotMinutes: 120, seatsPerBlock: 1 }).expect(201)).body;
  const future = (await createGrid(admin, event.id, bar, { startAt: '2027-07-10T10:00:00Z', endAt: '2027-07-10T14:00:00Z', slotMinutes: 120, seatsPerBlock: 1 }).expect(201)).body;
  const [pastSlot] = await slotsOfGrid(past.id);
  const [futureSlot, requestSlot] = await slotsOfGrid(future.id);
  await prisma.shiftSlot.update({ where: { id: pastSlot.id }, data: { personId, status: 'confirmed', attendanceNote: 'kam 10 Min später' } });
  await prisma.shiftSlot.update({ where: { id: futureSlot.id }, data: { personId, status: 'confirmed' } });
  // Anfrage erzeugt eine Benachrichtigung an die Admins mit dem Namen der Person im Payload
  await api().post(`/api/v1/events/${event.id}/schichtplan/slots/${requestSlot.id}/request`).set(helper.auth).send({}).expect(200);
  const field = await prisma.eventProfileField.findFirstOrThrow({ where: { eventId: event.id } });
  await prisma.eventProfileValue.create({ data: { eventId: event.id, personId, fieldId: field.id, value: 'XL' } });
  await prisma.personPreference.create({ data: { eventId: event.id, personId, categoryIds: [bar], note: 'gern abends' } });
  return { admin, helper, event, personId, pastSlot, futureSlot, requestSlot };
}

async function adminNotificationNames(eventId: number, personId: number) {
  const rows = await prisma.notification.findMany({ where: { eventId, payload: { path: '$.personId', equals: personId } } });
  return rows.map((r) => (r.payload as { personName?: string }).personName);
}

describe('DSGVO: Anonymisieren', () => {
  it('Mitglied entfernen anonymisiert die Person, gibt künftige Schichten frei und bereinigt Namen in Benachrichtigungen', async () => {
    const { admin, helper, event, personId, pastSlot, futureSlot, requestSlot } = await setup();
    expect(await adminNotificationNames(event.id, personId)).toContain('Hanna Helfer');

    await api().delete(`/api/v1/events/${event.id}/members/${helper.id}`).set(admin.auth).expect(204);

    const person = await prisma.person.findUniqueOrThrow({ where: { id: personId } });
    expect(person).toMatchObject({ userId: null, displayName: 'Ehemaliges Mitglied' });
    expect(await prisma.eventProfileValue.count({ where: { personId } })).toBe(0);
    expect(await prisma.personPreference.count({ where: { personId } })).toBe(0);
    const slots = await prisma.shiftSlot.findMany({ where: { id: { in: [pastSlot.id, futureSlot.id, requestSlot.id] } } });
    const byId = new Map(slots.map((s) => [s.id, s]));
    expect(byId.get(pastSlot.id)).toMatchObject({ personId, status: 'confirmed', attendanceNote: null });
    expect(byId.get(futureSlot.id)).toMatchObject({ personId: null, status: 'free' });
    expect(byId.get(requestSlot.id)).toMatchObject({ personId: null, status: 'free' });
    const names = await adminNotificationNames(event.id, personId);
    expect(names.length).toBeGreaterThan(0);
    expect(names.every((n) => n === 'Ehemaliges Mitglied')).toBe(true);
  });

  it('Konto löschen bereinigt Namen in Benachrichtigungen anderer', async () => {
    const { helper, event, personId } = await setup();
    await api().delete('/api/v1/me').set(helper.auth).send({ password: TEST_PASSWORD }).expect(200);
    const names = await adminNotificationNames(event.id, personId);
    expect(names.length).toBeGreaterThan(0);
    expect(names).not.toContain('Hanna Helfer');
  });
});

describe('DSGVO: Einwilligungen und Export', () => {
  it('speichert Zeitpunkt der Datenschutzhinweise und der Mail-Einwilligung; Export enthält Chat, Feedback, Touren', async () => {
    const email = `${crypto.randomUUID()}@test.planit`;
    const reg = await api()
      .post('/api/v1/auth/register')
      .send({ email, password: 'ein-gutes-passwort', firstName: 'Rosa', lastName: 'Regel', privacyNoticeVersion: '2026-12' })
      .expect(201);
    const user = await prisma.user.findUniqueOrThrow({ where: { email } });
    expect(user.privacyNoticeAt).not.toBeNull();
    expect(user.privacyNoticeVersion).toBe('2026-12');

    const auth = { Authorization: `Bearer ${reg.body.accessToken}` };
    const event = (await api().post('/api/v1/events').set(auth).send({ name: 'Datenschutz-Fest' }).expect(201)).body;
    const all = (await api().get(`/api/v1/events/${event.id}/chat/channels`).set(auth).expect(200)).body[0];
    await api().put(`/api/v1/events/${event.id}/chat/channels/${all.id}/settings`).set(auth).send({ emailNotify: true }).expect(200);
    const state = await prisma.chatReadState.findFirstOrThrow({ where: { channelId: all.id, userId: user.id } });
    expect(state.emailConsentAt).not.toBeNull();
    await api().post(`/api/v1/events/${event.id}/chat/channels/${all.id}/messages`).set(auth).send({ text: 'Hallo' }).expect(201);
    await api().put('/api/v1/me/onboarding/page:dashboard').set(auth).expect(204);

    const data = (await api().get('/api/v1/me/export').set(auth).expect(200)).body;
    expect(data.user.privacyNoticeVersion).toBe('2026-12');
    expect(data.chat.messages.map((m: { text: string }) => m.text)).toEqual(['Hallo']);
    expect(data.chat.settings[0]).toMatchObject({ emailNotify: true });
    expect(data.toursSeen.map((t: { key: string }) => t.key)).toEqual(['page:dashboard']);

    await api().put(`/api/v1/events/${event.id}/chat/channels/${all.id}/settings`).set(auth).send({ emailNotify: false }).expect(200);
    expect((await prisma.chatReadState.findFirstOrThrow({ where: { id: state.id } })).emailConsentAt).toBeNull();
  });
});

describe('DSGVO: Löschkonzept', () => {
  it('löscht nach Ablauf der Fristen und lässt Aktuelles stehen', async () => {
    const admin = await createUser('Clara Cleanup');
    const now = new Date();
    const old = await createTestEvent(admin, {
      startAt: new Date(now.getTime() - 60 * DAY).toISOString(),
      endAt: new Date(now.getTime() - (env.RETENTION_CHAT_DAYS_AFTER_EVENT + 1) * DAY).toISOString(),
    });
    const recent = await createTestEvent(admin, {
      startAt: new Date(now.getTime() - 10 * DAY).toISOString(),
      endAt: new Date(now.getTime() - 5 * DAY).toISOString(),
    });
    const send = async (eventId: number) => {
      const ch = (await api().get(`/api/v1/events/${eventId}/chat/channels`).set(admin.auth).expect(200)).body[0];
      await api().post(`/api/v1/events/${eventId}/chat/channels/${ch.id}/messages`).set(admin.auth).send({ text: 'Altes Zeug' }).expect(201);
    };
    await send(old.id);
    await send(recent.id);
    const person = await prisma.person.findFirstOrThrow({ where: { eventId: recent.id, userId: admin.id } });
    const oldNote = await prisma.notification.create({
      data: { eventId: recent.id, personId: person.id, type: 'test', payload: {}, createdAt: new Date(now.getTime() - (env.RETENTION_NOTIFICATION_DAYS + 1) * DAY) },
    });
    const newNote = await prisma.notification.create({ data: { eventId: recent.id, personId: person.id, type: 'test', payload: {} } });
    const oldFb = await prisma.feedback.create({ data: { kind: 'idea', text: 'alt', createdAt: new Date(now.getTime() - (env.RETENTION_FEEDBACK_DAYS + 1) * DAY) } });
    const newFb = await prisma.feedback.create({ data: { kind: 'idea', text: 'neu' } });
    const oldToken = await prisma.refreshToken.create({
      data: { userId: admin.id, tokenHash: crypto.randomUUID().replace(/-/g, '').padEnd(64, '0'), familyId: crypto.randomUUID(), expiresAt: new Date(now.getTime() - (env.RETENTION_TOKEN_DAYS + 1) * DAY) },
    });

    const result = await runCleanup(now);
    expect(result.chatMessages).toBeGreaterThanOrEqual(1);
    expect(await prisma.chatMessage.count({ where: { eventId: old.id } })).toBe(0);
    expect(await prisma.chatMessage.count({ where: { eventId: recent.id } })).toBe(1);
    expect(await prisma.notification.findUnique({ where: { id: oldNote.id } })).toBeNull();
    expect(await prisma.notification.findUnique({ where: { id: newNote.id } })).not.toBeNull();
    expect(await prisma.feedback.findUnique({ where: { id: oldFb.id } })).toBeNull();
    expect(await prisma.feedback.findUnique({ where: { id: newFb.id } })).not.toBeNull();
    expect(await prisma.refreshToken.findUnique({ where: { id: oldToken.id } })).toBeNull();
    // Zweiter Lauf: nichts mehr zu tun für diese Daten
    await runCleanup(now);
    expect(await prisma.chatMessage.count({ where: { eventId: recent.id } })).toBe(1);
  });
});
