import { describe, expect, it } from 'vitest';
import { addMember, api, createCategory, createGrid, createTestEvent, createUser, prisma, slotsOfGrid } from './helpers';

const url = (eventId: number, personId: number) => `/api/v1/events/${eventId}/schichtplan/persons/${personId}/preferences`;

describe('Wünsche der Helfer (Etappe 12)', () => {
  it('Helfer pflegen ihre Wünsche, sehen fremde nicht; Admins ändern und die Person sieht das', async () => {
    const admin = await createUser('Ada Admin');
    const helper = await createUser('Hugo Helfer');
    const other = await createUser('Olga Other');
    const event = await createTestEvent(admin);
    const helperPerson = await addMember(event.id, helper);
    const otherPerson = await addMember(event.id, other);
    const bar = await createCategory(admin, event.id, 'Bar');
    const einlass = await createCategory(admin, event.id, 'Einlass');

    const empty = (await api().get(url(event.id, helperPerson)).set(helper.auth).expect(200)).body;
    expect(empty).toMatchObject({ categoryIds: [], targetMinutes: null, unavailability: [], adminChange: null, isSelf: true });

    const saved = (
      await api()
        .put(url(event.id, helperPerson))
        .set(helper.auth)
        .send({
          categoryIds: [einlass, bar, einlass],
          targetMinutes: 480,
          maxMinutes: 600,
          unavailability: [{ startAt: '2026-07-11T08:00:00Z', endAt: '2026-07-11T12:00:00Z', reason: 'Anreise' }],
        })
        .expect(200)
    ).body;
    expect(saved.categoryIds).toEqual([einlass, bar]);
    expect(saved.unavailability).toHaveLength(1);

    await api().get(url(event.id, helperPerson)).set(other.auth).expect(403);
    await api().put(url(event.id, otherPerson)).set(helper.auth).send({}).expect(403);

    // Ungültig: Wunsch über Maximum, Ende vor Beginn, fremde Kategorie
    await api().put(url(event.id, helperPerson)).set(helper.auth).send({ targetMinutes: 700, maxMinutes: 600 }).expect(400);
    await api()
      .put(url(event.id, helperPerson))
      .set(helper.auth)
      .send({ unavailability: [{ startAt: '2026-07-11T12:00:00Z', endAt: '2026-07-11T08:00:00Z' }] })
      .expect(400);
    await api().put(url(event.id, helperPerson)).set(helper.auth).send({ categoryIds: [999999] }).expect(404);

    // Admin ändert: Person sieht den Hinweis und bekommt eine Benachrichtigung
    await api().put(url(event.id, helperPerson)).set(admin.auth).send({ categoryIds: [bar], targetMinutes: 240 }).expect(200);
    const seen = (await api().get(url(event.id, helperPerson)).set(helper.auth).expect(200)).body;
    expect(seen.categoryIds).toEqual([bar]);
    expect(seen.adminChange).toMatchObject({ byName: 'Ada Admin' });
    const notes = await prisma.notification.findMany({ where: { personId: helperPerson, type: 'preferences_changed' } });
    expect(notes).toHaveLength(1);

    // Speichert die Person selbst, verschwindet der Hinweis
    await api().put(url(event.id, helperPerson)).set(helper.auth).send({ categoryIds: [bar] }).expect(200);
    expect((await api().get(url(event.id, helperPerson)).set(helper.auth).expect(200)).body.adminChange).toBeNull();
  });

  it('Personenvorschlag nutzt Wunschkategorie und Nichtverfügbarkeit', async () => {
    const admin = await createUser('Ada Admin');
    const event = await createTestEvent(admin);
    const bar = await createCategory(admin, event.id, 'Bar');
    const fan = await prisma.person.create({ data: { eventId: event.id, displayName: 'Zora Fan' } });
    const away = await prisma.person.create({ data: { eventId: event.id, displayName: 'Anton Weg' } });
    await api().put(url(event.id, fan.id)).set(admin.auth).send({ categoryIds: [bar] }).expect(200);
    await api()
      .put(url(event.id, away.id))
      .set(admin.auth)
      .send({ unavailability: [{ startAt: '2026-07-10T09:00:00Z', endAt: '2026-07-10T11:00:00Z' }] })
      .expect(200);
    const grid = (await createGrid(admin, event.id, bar, { startAt: '2026-07-10T10:00:00Z', endAt: '2026-07-10T12:00:00Z', slotMinutes: 120, seatsPerBlock: 1 }).expect(201)).body;
    const [slot] = await slotsOfGrid(grid.id);
    const res = (await api().get(`/api/v1/events/${event.id}/schichtplan/slots/${slot.id}/candidates`).set(admin.auth).expect(200)).body;
    expect(res.items[0]).toMatchObject({ personId: fan.id, group: 'available' });
    expect(res.items[0].reasons).toContain('Wunschkategorie');
    expect(res.items.find((c: { personId: number }) => c.personId === away.id)).toMatchObject({ group: 'busy', warnings: ['Nicht verfügbar'] });
  });

  it('Zusammenführen übernimmt die Wünsche der verwalteten Person', async () => {
    const admin = await createUser('Ada Admin');
    const helper = await createUser('Hugo Helfer');
    const event = await createTestEvent(admin);
    const bar = await createCategory(admin, event.id, 'Bar');
    const helperPerson = await addMember(event.id, helper);
    const managed = await prisma.person.create({ data: { eventId: event.id, displayName: 'Hugo (verwaltet)' } });
    await api()
      .put(url(event.id, helperPerson))
      .set(helper.auth)
      .send({ categoryIds: [bar], unavailability: [{ startAt: '2026-07-11T08:00:00Z', endAt: '2026-07-11T10:00:00Z' }] })
      .expect(200);
    await api().post(`/api/v1/events/${event.id}/persons/${managed.id}/merge`).set(admin.auth).send({ sourcePersonId: helperPerson }).expect(200);
    const merged = (await api().get(url(event.id, managed.id)).set(admin.auth).expect(200)).body;
    expect(merged.categoryIds).toEqual([bar]);
    expect(merged.unavailability).toHaveLength(1);
  });
});
