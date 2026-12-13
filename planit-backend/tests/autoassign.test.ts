import { describe, expect, it } from 'vitest';
import { addMember, api, createCategory, createGrid, createTestEvent, createUser, prisma, slotsOfGrid } from './helpers';

const base = (eventId: number) => `/api/v1/events/${eventId}/schichtplan`;

describe('Regel-Pool und automatische Zuordnung (API)', () => {
  it('Regeln lesen und ändern (nur Admins), Hinweis auf das Arbeitszeitgesetz', async () => {
    const admin = await createUser('Ada Admin');
    const helper = await createUser('Hugo Helfer');
    const event = await createTestEvent(admin);
    await addMember(event.id, helper);
    const res = (await api().get(`${base(event.id)}/rules`).set(admin.auth).expect(200)).body;
    expect(res.legalNote).toContain('Arbeitszeitgesetz');
    expect(res.rules.find((r: { key: string }) => r.key === 'maxContinuous')).toMatchObject({ value: 360, hard: true, kind: 'limit' });
    await api().get(`${base(event.id)}/rules`).set(helper.auth).expect(403);

    const saved = (await api().put(`${base(event.id)}/rules`).set(admin.auth).send({ minRest: { value: 660 }, maxTotal: { enabled: true, value: 1200 } }).expect(200)).body;
    expect(saved.rules.find((r: { key: string }) => r.key === 'minRest').value).toBe(660);
    expect(saved.rules.find((r: { key: string }) => r.key === 'maxTotal')).toMatchObject({ enabled: true, value: 1200 });
    await api().put(`${base(event.id)}/rules`).set(admin.auth).send({ minRest: { value: 5000 } }).expect(400);
    await api().put(`${base(event.id)}/rules`).set(admin.auth).send({ noOverlap: { enabled: false } }).expect(400);
  });

  it('manuelles Eintragen warnt bei Regelverstoß, nach Rückfrage erlaubt', async () => {
    const admin = await createUser('Ada Admin');
    const event = await createTestEvent(admin);
    const bar = await createCategory(admin, event.id, 'Bar');
    const pia = await prisma.person.create({ data: { eventId: event.id, displayName: 'Pia' } });
    const grid = (await createGrid(admin, event.id, bar, { startAt: '2026-07-10T08:00:00Z', endAt: '2026-07-10T15:00:00Z', slotMinutes: 420, seatsPerBlock: 1 }).expect(201)).body;
    const [slot] = await slotsOfGrid(grid.id);
    const res = await api().post(`${base(event.id)}/slots/${slot.id}/assign`).set(admin.auth).send({ personId: pia.id, mode: 'confirm' }).expect(409);
    expect(res.body.code).toBe('RULE_WARNING');
    expect(res.body.details.warnings).toEqual(['Pia arbeitet damit 7 h am Stück ohne Pause von 30 Min (höchstens 6 h)']);
    await api().post(`${base(event.id)}/slots/${slot.id}/assign`).set(admin.auth).send({ personId: pia.id, mode: 'confirm', allowRuleWarnings: true }).expect(200);
  });

  it('Vorschlag berechnen und anwenden: nichts wird vorab gespeichert, Anwenden in einer Transaktion', async () => {
    const admin = await createUser('Ada Admin');
    const helper = await createUser('Hugo Helfer');
    const event = await createTestEvent(admin);
    const helperPerson = await addMember(event.id, helper);
    const bar = await createCategory(admin, event.id, 'Bar');
    const einlass = await createCategory(admin, event.id, 'Einlass');
    const managed = await prisma.person.create({ data: { eventId: event.id, displayName: 'Mia' } });
    await api().put(`${base(event.id)}/persons/${managed.id}/preferences`).set(admin.auth).send({ categoryIds: [einlass] }).expect(200);
    await createGrid(admin, event.id, bar, { startAt: '2026-07-10T10:00:00Z', endAt: '2026-07-10T14:00:00Z', slotMinutes: 120, seatsPerBlock: 1 }).expect(201);
    await createGrid(admin, event.id, einlass, { startAt: '2026-07-10T10:00:00Z', endAt: '2026-07-10T12:00:00Z', slotMinutes: 120, seatsPerBlock: 1 }).expect(201);

    const preview = (await api().post(`${base(event.id)}/autoassign/preview`).set(admin.auth).send({ scope: { type: 'event' } }).expect(200)).body;
    expect(preview.freeSlots).toBe(3);
    expect(preview.assignments).toHaveLength(3);
    const einlassSlot = preview.assignments.find((a: { categoryId: number }) => a.categoryId === einlass);
    expect(einlassSlot.personName).toBe('Mia');
    expect(await prisma.shiftSlot.count({ where: { status: { not: 'free' }, block: { grid: { categoryId: { in: [bar, einlass] } } } } })).toBe(0);

    const second = (await api().post(`${base(event.id)}/autoassign/preview`).set(admin.auth).send({ scope: { type: 'event' } }).expect(200)).body;
    expect(second.assignments).toEqual(preview.assignments);

    const onlyBar = (await api().post(`${base(event.id)}/autoassign/preview`).set(admin.auth).send({ scope: { type: 'category', categoryId: bar } }).expect(200)).body;
    expect(onlyBar.freeSlots).toBe(2);
    const day = (await api().post(`${base(event.id)}/autoassign/preview`).set(admin.auth).send({ scope: { type: 'day', day: '2026-07-10' } }).expect(200)).body;
    expect(day.freeSlots).toBe(3);
    const otherDay = (await api().post(`${base(event.id)}/autoassign/preview`).set(admin.auth).send({ scope: { type: 'day', day: '2026-07-11' } }).expect(200)).body;
    expect(otherDay.freeSlots).toBe(0);

    // Admin entfernt einen Vorschlag und wendet als Anfrage an
    const pick = (x: { slotId: number; personId: number }) => ({ slotId: x.slotId, personId: x.personId });
    const chosen = [pick(einlassSlot), pick(preview.assignments.find((a: { categoryId: number }) => a.categoryId === bar))];
    const applied = (await api().post(`${base(event.id)}/autoassign/apply`).set(admin.auth).send({ assignments: chosen, mode: 'request' }).expect(200)).body;
    expect(applied.applied).toBe(2);
    expect(await prisma.shiftSlot.count({ where: { status: 'requested_by_admin', block: { grid: { categoryId: { in: [bar, einlass] } } } } })).toBe(2);
    // Benachrichtigt werden alle außer dem handelnden Admin selbst
    const adminPerson = await prisma.person.findFirst({ where: { eventId: event.id, userId: admin.id } });
    const offered = await prisma.notification.count({ where: { eventId: event.id, type: 'slot_offered' } });
    expect(offered).toBe(chosen.filter((c) => c.personId !== adminPerson!.id).length);
    expect(offered).toBeGreaterThan(0);

    // Alles oder nichts: ein schon belegter Platz bricht ab, der andere wird nicht übernommen
    const rest = preview.assignments.find((a: { slotId: number }) => !chosen.some((c) => c.slotId === a.slotId));
    const res = await api()
      .post(`${base(event.id)}/autoassign/apply`)
      .set(admin.auth)
      .send({ assignments: [{ slotId: rest.slotId, personId: helperPerson }, chosen[0]], mode: 'confirm' })
      .expect(409);
    expect(res.body.code).toBe('SLOT_TAKEN');
    expect((await prisma.shiftSlot.findUnique({ where: { id: rest.slotId } }))!.status).toBe('free');
    await api().post(`${base(event.id)}/autoassign/preview`).set(helper.auth).send({ scope: { type: 'event' } }).expect(403);
  });
});
