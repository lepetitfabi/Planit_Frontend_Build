import { beforeAll, describe, expect, it } from 'vitest';
import { TestUser, addMember, api, createCategory, createGrid, createTestEvent, createUser, prisma, slotsOfGrid } from './helpers';

/**
 * Doppelbelegung muss auch bei gleichzeitigen Anfragen verhindert werden.
 * Zwei überlappende Raster (Bar 18–20 Uhr und Kasse 19–21 Uhr), dieselbe Person, parallel abgeschickt.
 */
describe('Doppelbelegung bei parallelen Anfragen', () => {
  let admin: TestUser;
  let helper: TestUser;
  let helperPersonId: number;
  let eventId: number;
  let barCategory: number;
  let cashCategory: number;

  beforeAll(async () => {
    admin = await createUser('Ada Admin');
    helper = await createUser('Hugo Helfer');
    eventId = (await createTestEvent(admin)).id;
    helperPersonId = await addMember(eventId, helper);
    barCategory = await createCategory(admin, eventId, 'Bar');
    cashCategory = await createCategory(admin, eventId, 'Kasse');
  });

  /** Ein neues Paar überlappender, freier Plätze (jede Runde an einem anderen Tag). */
  async function overlappingPair(day: string): Promise<[number, number]> {
    const bar = await createGrid(admin, eventId, barCategory, {
      startAt: `${day}T18:00:00Z`,
      endAt: `${day}T20:00:00Z`,
      slotMinutes: 120,
      seatsPerBlock: 1,
    }).expect(201);
    const cash = await createGrid(admin, eventId, cashCategory, {
      startAt: `${day}T19:00:00Z`,
      endAt: `${day}T21:00:00Z`,
      slotMinutes: 120,
      seatsPerBlock: 1,
    }).expect(201);
    const [a] = await slotsOfGrid(bar.body.id);
    const [b] = await slotsOfGrid(cash.body.id);
    return [a.id, b.id];
  }

  async function bookedSlots(slotIds: number[]) {
    return prisma.shiftSlot.count({ where: { id: { in: slotIds }, personId: helperPersonId, status: { not: 'free' } } });
  }

  it('zwei gleichzeitige requestSlot derselben Person: genau eine gewinnt', async () => {
    for (const day of ['2026-07-10', '2026-07-11', '2026-07-12']) {
      const [a, b] = await overlappingPair(day);
      const results = await Promise.all(
        [a, b].map((id) => api().post(`/api/v1/events/${eventId}/schichtplan/slots/${id}/request`).set(helper.auth)),
      );
      const statuses = results.map((r) => r.status).sort();
      expect(statuses).toEqual([200, 409]);
      expect(results.find((r) => r.status === 409)!.body.code).toBe('SHIFT_OVERLAP');
      expect(await bookedSlots([a, b])).toBe(1);
    }
  });

  it('Admin trägt ein, während die Person sich selbst einträgt: keine Doppelbelegung', async () => {
    const [a, b] = await overlappingPair('2026-07-10');
    // Eintragungen aus dem vorigen Test freigeben, die zu denselben Zeiten liegen
    await prisma.shiftSlot.updateMany({ where: { personId: helperPersonId }, data: { status: 'free', personId: null } });
    const results = await Promise.all([
      api()
        .post(`/api/v1/events/${eventId}/schichtplan/slots/${a}/assign`)
        .set(admin.auth)
        .send({ personId: helperPersonId, mode: 'confirm' }),
      api().post(`/api/v1/events/${eventId}/schichtplan/slots/${b}/request`).set(helper.auth),
    ]);
    expect(results.map((r) => r.status).sort()).toEqual([200, 409]);
    expect(await bookedSlots([a, b])).toBe(1);
  });

  it('nacheinander: die zweite Anfrage wird mit SHIFT_OVERLAP abgelehnt, Admins dürfen bewusst überschreiben', async () => {
    await prisma.shiftSlot.updateMany({ where: { personId: helperPersonId }, data: { status: 'free', personId: null } });
    const [a, b] = await overlappingPair('2026-07-11');
    await api().post(`/api/v1/events/${eventId}/schichtplan/slots/${a}/request`).set(helper.auth).expect(200);
    const second = await api().post(`/api/v1/events/${eventId}/schichtplan/slots/${b}/request`).set(helper.auth).expect(409);
    expect(second.body.code).toBe('SHIFT_OVERLAP');
    await api()
      .post(`/api/v1/events/${eventId}/schichtplan/slots/${b}/assign`)
      .set(admin.auth)
      .send({ personId: helperPersonId, mode: 'confirm', allowOverlap: true })
      .expect(200);
    expect(await bookedSlots([a, b])).toBe(2);
  });
});
