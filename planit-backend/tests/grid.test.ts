import { beforeAll, describe, expect, it } from 'vitest';
import { TestUser, api, createCategory, createGrid, createTestEvent, createUser, prisma, slotsOfGrid } from './helpers';

describe('Raster anlegen (gebündelt)', () => {
  let admin: TestUser;
  let eventId: number;
  let categoryId: number;

  beforeAll(async () => {
    admin = await createUser('Ada Admin');
    eventId = (await createTestEvent(admin, { startAt: '2026-07-01T00:00:00Z', endAt: '2026-07-20T00:00:00Z' })).id;
    categoryId = await createCategory(admin, eventId);
  });

  it('legt Blöcke und Plätze mit richtigen Zeiten, Positionen und Leitungsplätzen an', async () => {
    const res = await createGrid(admin, eventId, categoryId, {
      startAt: '2026-07-10T16:00:00+02:00',
      endAt: '2026-07-10T22:00:00+02:00',
      slotMinutes: 120,
      seatsPerBlock: 3,
      leadSeats: 1,
    }).expect(201);
    expect(res.body).toMatchObject({ blocks: 3, slots: 9 });

    const slots = await slotsOfGrid(res.body.id);
    expect(slots).toHaveLength(9);
    expect(slots.map((s) => s.block.startAt.toISOString()).filter((v, i, a) => a.indexOf(v) === i)).toEqual([
      '2026-07-10T14:00:00.000Z',
      '2026-07-10T16:00:00.000Z',
      '2026-07-10T18:00:00.000Z',
    ]);
    expect(slots.slice(0, 3).map((s) => [s.position, s.isLead, s.status])).toEqual([
      [1, true, 'free'],
      [2, false, 'free'],
      [3, false, 'free'],
    ]);
    expect(slots.every((s) => s.block.seatCount === 3)).toBe(true);
  });

  it('schafft das größte erlaubte Raster (200 Blöcke, 2000 Plätze) zügig in einer Transaktion', async () => {
    const started = Date.now();
    const res = await createGrid(admin, eventId, categoryId, {
      startAt: '2026-07-11T00:00:00Z',
      endAt: '2026-07-13T02:00:00Z', // 200 × 15 Minuten = 50 Stunden
      slotMinutes: 15,
      seatsPerBlock: 10,
    }).expect(201);
    const elapsed = Date.now() - started;
    expect(res.body).toMatchObject({ blocks: 200, slots: 2000 });
    expect(await prisma.shiftSlot.count({ where: { block: { gridId: res.body.id } } })).toBe(2000);
    // Vorher eine Abfrage pro Block (200 Roundtrips + verschachtelte Inserts); jetzt drei Statements
    expect(elapsed).toBeLessThan(10_000);
  });

  it('lehnt Raster außerhalb des Eventzeitraums ab', async () => {
    const res = await createGrid(admin, eventId, categoryId, {
      startAt: '2026-07-19T22:00:00Z',
      endAt: '2026-07-20T02:00:00Z',
      slotMinutes: 60,
      seatsPerBlock: 1,
    }).expect(400);
    expect(res.body.code).toBe('OUTSIDE_EVENT_PERIOD');
  });
});

describe('Raster mit Rest', () => {
  it('lehnt standardmäßig mit Vorschau ab und legt mit shortenLast eine kürzere Schicht an', async () => {
    const admin = await createUser('Rest Admin');
    const event = await createTestEvent(admin);
    const categoryId = await createCategory(admin, event.id);
    const body = { startAt: '2026-07-10T08:00:00Z', endAt: '2026-07-10T15:30:00Z', slotMinutes: 60, seatsPerBlock: 2 };
    const rejected = await createGrid(admin, event.id, categoryId, body).expect(400);
    expect(JSON.stringify(rejected.body)).toContain('7 Schichten à 1 h, plus eine Restschicht von 30 Min');

    const created = await api()
      .post(`/api/v1/events/${event.id}/schichtplan/categories/${categoryId}/grids`)
      .set(admin.auth)
      .send({ ...body, remainder: 'shortenLast' })
      .expect(201);
    expect(created.body).toMatchObject({ blocks: 8, slots: 16 });
    const plan = (await api().get(`/api/v1/events/${event.id}/schichtplan/plan`).set(admin.auth).expect(200)).body;
    const grid = plan.categories[0].grids[0];
    expect(grid.remainder).toBe('shortenLast');
    const last = grid.blocks.at(-1);
    expect([last.startAt, last.endAt]).toEqual(['2026-07-10T15:00:00.000Z', '2026-07-10T15:30:00.000Z']);
  });

  it('ignore lässt den Rest frei und kürzt das Raster', async () => {
    const admin = await createUser('Rest Admin');
    const event = await createTestEvent(admin);
    const categoryId = await createCategory(admin, event.id);
    await api()
      .post(`/api/v1/events/${event.id}/schichtplan/categories/${categoryId}/grids`)
      .set(admin.auth)
      .send({ startAt: '2026-07-10T08:00:00Z', endAt: '2026-07-10T10:45:00Z', slotMinutes: 60, seatsPerBlock: 1, remainder: 'ignore' })
      .expect(201);
    const grid = (await api().get(`/api/v1/events/${event.id}/schichtplan/plan`).set(admin.auth)).body.categories[0].grids[0];
    expect(grid.blocks).toHaveLength(2);
    expect(grid.endAt).toBe('2026-07-10T10:00:00.000Z');
  });
});
