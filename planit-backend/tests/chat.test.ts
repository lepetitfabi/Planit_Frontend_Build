import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { describe, expect, it } from 'vitest';
import { outbox } from '../src/common/mail';
import { addMember, api, app, createCategory, createGrid, createTestEvent, createUser, prisma, slotsOfGrid } from './helpers';

const base = (eventId: number) => `/api/v1/events/${eventId}/chat`;

async function setup() {
  const admin = await createUser('Ada Admin');
  const helper = await createUser('Hugo Helfer');
  const other = await createUser('Olga Other');
  const event = await createTestEvent(admin);
  const helperPerson = await addMember(event.id, helper);
  const otherPerson = await addMember(event.id, other);
  return { admin, helper, other, event, helperPerson, otherPerson };
}

describe('Chat', () => {
  it('Kanäle: Alle, Kategorie nur für Eingetragene und Admins, eigene Gruppen, Ankündigung nur Admins schreiben', async () => {
    const { admin, helper, other, event, helperPerson, otherPerson } = await setup();
    const bar = await createCategory(admin, event.id, 'Bar');
    const grid = (await createGrid(admin, event.id, bar, { startAt: '2026-07-10T10:00:00Z', endAt: '2026-07-10T12:00:00Z', slotMinutes: 120, seatsPerBlock: 1 }).expect(201)).body;
    const [slot] = await slotsOfGrid(grid.id);
    await api().post(`/api/v1/events/${event.id}/schichtplan/slots/${slot.id}/assign`).set(admin.auth).send({ personId: helperPerson, mode: 'confirm' }).expect(200);

    const names = async (u: typeof admin) => (await api().get(`${base(event.id)}/channels`).set(u.auth).expect(200)).body.map((c: { name: string }) => c.name);
    expect(await names(helper)).toEqual(['Alle', 'Bar']);
    expect(await names(other)).toEqual(['Alle']);
    expect(await names(admin)).toEqual(['Alle', 'Bar']);

    const direct = (await api().post(`${base(event.id)}/channels`).set(helper.auth).send({ type: 'custom', personIds: [otherPerson] }).expect(201)).body;
    expect(direct.name).toBe('Hugo Helfer, Olga Other');
    expect(await names(admin)).not.toContain('Hugo Helfer, Olga Other');
    expect(await names(other)).toContain('Hugo Helfer, Olga Other');

    await api().post(`${base(event.id)}/channels`).set(helper.auth).send({ type: 'announcement', name: 'Info' }).expect(403);
    const ann = (await api().post(`${base(event.id)}/channels`).set(admin.auth).send({ type: 'announcement', name: 'Info' }).expect(201)).body;
    await api().post(`${base(event.id)}/channels/${ann.id}/messages`).set(helper.auth).send({ text: 'Hallo?' }).expect(403);
    await api().post(`${base(event.id)}/channels/${ann.id}/messages`).set(admin.auth).send({ text: 'Einlass ab 16 Uhr' }).expect(201);
    const restricted = (await api().post(`${base(event.id)}/channels`).set(admin.auth).send({ type: 'announcement', name: 'Nur Hugo', personIds: [helperPerson] }).expect(201)).body;
    expect(await names(helper)).toContain('Nur Hugo');
    expect(await names(other)).not.toContain('Nur Hugo');
    await api().get(`${base(event.id)}/channels/${restricted.id}/messages`).set(other.auth).expect(404);

    // Personen ohne Account können nicht hinzugefügt werden
    const managed = await prisma.person.create({ data: { eventId: event.id, displayName: 'Ohne Konto' } });
    const res = await api().post(`${base(event.id)}/channels`).set(helper.auth).send({ type: 'custom', personIds: [managed.id] }).expect(400);
    expect(res.body.code).toBe('PERSON_WITHOUT_ACCOUNT');
  });

  it('Nachrichten, Ungelesen, Lesen, Löschen; neue Mitglieder sehen nichts rückwirkend', async () => {
    const { admin, helper, other, event } = await setup();
    const channels = (await api().get(`${base(event.id)}/channels`).set(helper.auth)).body;
    const all = channels[0].id;
    const m1 = (await api().post(`${base(event.id)}/channels/${all}/messages`).set(helper.auth).send({ text: 'Moin zusammen' }).expect(201)).body;
    await api().post(`${base(event.id)}/channels/${all}/messages`).set(admin.auth).send({ text: 'Moin!' }).expect(201);
    expect((await api().get(`${base(event.id)}/unread`).set(other.auth)).body.total).toBe(2);
    expect((await api().get(`${base(event.id)}/unread`).set(helper.auth)).body.total).toBe(1);

    const msgs = (await api().get(`${base(event.id)}/channels/${all}/messages`).set(other.auth).expect(200)).body;
    expect(msgs.items.map((m: { text: string }) => m.text)).toEqual(['Moin zusammen', 'Moin!']);
    expect(msgs.items[0]).toMatchObject({ isMine: false, canDelete: false });
    await api().post(`${base(event.id)}/channels/${all}/read`).set(other.auth).send({ messageId: msgs.items[1].id }).expect(204);
    expect((await api().get(`${base(event.id)}/unread`).set(other.auth)).body.total).toBe(0);

    await api().delete(`${base(event.id)}/channels/${all}/messages/${m1.id}`).set(other.auth).expect(403);
    await api().delete(`${base(event.id)}/channels/${all}/messages/${m1.id}`).set(admin.auth).expect(204);
    const after = (await api().get(`${base(event.id)}/channels/${all}/messages`).set(other.auth)).body.items;
    expect(after[0]).toMatchObject({ deleted: true, text: null });
    expect((await prisma.chatMessage.findUniqueOrThrow({ where: { id: m1.id } })).text).toBe('');

    // Später beigetreten: sieht die alten Nachrichten nicht
    await new Promise((r) => setTimeout(r, 1100));
    const late = await createUser('Lena Later');
    await addMember(event.id, late);
    expect((await api().get(`${base(event.id)}/channels/${all}/messages`).set(late.auth)).body.items).toEqual([]);
    expect((await api().get(`${base(event.id)}/unread`).set(late.auth)).body.total).toBe(0);
  });

  it('Mail-Hinweis: Standard aus, höchstens eine je 15 Minuten, ohne Inhalt, mit Abmeldelink', async () => {
    const { admin, helper, event } = await setup();
    const all = (await api().get(`${base(event.id)}/channels`).set(helper.auth)).body[0].id;
    const count = () => outbox.filter((m) => m.subject.includes(event.name)).length;
    await api().post(`${base(event.id)}/channels/${all}/messages`).set(admin.auth).send({ text: 'Geheime Info' }).expect(201);
    await new Promise((r) => setTimeout(r, 50));
    expect(count()).toBe(0);

    await api().put(`${base(event.id)}/channels/${all}/settings`).set(helper.auth).send({ emailNotify: true }).expect(200);
    await api().post(`${base(event.id)}/channels/${all}/messages`).set(admin.auth).send({ text: 'Geheime Info 2' }).expect(201);
    await api().post(`${base(event.id)}/channels/${all}/messages`).set(admin.auth).send({ text: 'Geheime Info 3' }).expect(201);
    await new Promise((r) => setTimeout(r, 100));
    expect(count()).toBe(1);
    const mail = outbox.filter((m) => m.subject.includes(event.name)).at(-1)!;
    expect(mail.subject).toBe(`Neue Nachricht in „${event.name}“`);
    expect(mail.text).not.toContain('Geheime');
    const token = /token=([\w.-]+)/.exec(mail.text)![1];
    await api().post('/api/v1/chat/unsubscribe').send({ token: token + 'x' }).expect(400);
    await api().post('/api/v1/chat/unsubscribe').send({ token }).expect(200);
    const state = await prisma.chatReadState.findFirstOrThrow({ where: { channelId: all, userId: helper.id } });
    expect(state.emailNotify).toBe(false);
  });

  it('Modul pro Event abschaltbar', async () => {
    const { admin, event } = await setup();
    await prisma.eventModule.update({ where: { eventId_moduleKey: { eventId: event.id, moduleKey: 'chat' } }, data: { enabled: false } });
    const res = await api().get(`${base(event.id)}/channels`).set(admin.auth).expect(404);
    expect(res.body.code).toBe('MODULE_DISABLED');
    const events = (await api().get('/api/v1/events').set(admin.auth)).body;
    expect(events.find((e: { id: number }) => e.id === event.id).enabledModules).not.toContain('chat');
  });

  it('Echtzeit: Stream meldet neue Nachrichten nur an Berechtigte', async () => {
    const { admin, helper, other, event, otherPerson } = await setup();
    const direct = (await api().post(`${base(event.id)}/channels`).set(admin.auth).send({ type: 'custom', personIds: [otherPerson] }).expect(201)).body;
    const server = app.listen(0);
    const port = (server.address() as AddressInfo).port;
    const listen = (auth: Record<string, string>) => {
      let data = '';
      const req = http.get({ port, path: `${base(event.id)}/stream`, headers: auth }, (res) => res.on('data', (c) => (data += c)));
      return { get: () => data, close: () => req.destroy() };
    };
    const forOther = listen(other.auth);
    const forHelper = listen(helper.auth);
    try {
      await new Promise((r) => setTimeout(r, 200));
      expect(forOther.get()).toContain('event: ready');
      await api().post(`${base(event.id)}/channels/${direct.id}/messages`).set(admin.auth).send({ text: 'Nur für Olga' }).expect(201);
      await new Promise((r) => setTimeout(r, 200));
      expect(forOther.get()).toContain(`event: message\ndata: {"channelId":${direct.id}`);
      expect(forHelper.get()).not.toContain('event: message');
    } finally {
      forOther.close();
      forHelper.close();
      server.close();
    }
  });
});
