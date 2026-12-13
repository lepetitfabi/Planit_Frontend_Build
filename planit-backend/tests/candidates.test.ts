import { describe, expect, it } from 'vitest';
import { rankCandidates, type CandidateInput } from '../src/modules/schichtplan/candidates';
import { addMember, api, createCategory, createGrid, createTestEvent, createUser, prisma, slotsOfGrid } from './helpers';

const at = (h: number) => new Date(Date.UTC(2026, 6, 10, h));
const slot = { blockId: 1, categoryId: 1, startAt: at(18), endAt: at(20), isLead: false };
const person = (id: number, name: string, extra: Partial<CandidateInput> = {}): CandidateInput => ({
  id,
  displayName: name,
  hasAccount: true,
  assignments: [],
  skills: [],
  ...extra,
});

describe('rankCandidates (rein)', () => {
  it('trennt verfügbar und schon verplant und nennt die Überschneidung', () => {
    const result = rankCandidates(slot, [
      person(1, 'Pia', { assignments: [{ blockId: 9, categoryId: 2, category: 'Bar', startAt: at(19), endAt: at(21) }] }),
      person(2, 'Ben'),
    ]);
    expect(result.map((c) => [c.displayName, c.group])).toEqual([
      ['Ben', 'available'],
      ['Pia', 'busy'],
    ]);
    expect(result[1].conflicts).toEqual([{ category: 'Bar', startAt: at(19), endAt: at(21) }]);
  });

  it('angrenzende Schichten sind keine Überschneidung', () => {
    const [c] = rankCandidates(slot, [person(1, 'Pia', { assignments: [{ blockId: 9, categoryId: 2, category: 'Bar', startAt: at(16), endAt: at(18) }] })]);
    expect(c.group).toBe('available');
    expect(c.plannedMinutes).toBe(120);
  });

  it('sortiert nach Wunschkategorie, dann wenig geplanten Stunden', () => {
    const busyDay = [{ blockId: 9, categoryId: 2, category: 'Bar', startAt: at(8), endAt: at(14) }];
    const result = rankCandidates(slot, [
      person(1, 'Anna', { assignments: busyDay }),
      person(2, 'Bert'),
      person(3, 'Cleo', { wishRank: 0, assignments: busyDay }),
    ]);
    expect(result.map((c) => c.displayName)).toEqual(['Cleo', 'Bert', 'Anna']);
    expect(result[0].reasons).toContain('Wunschkategorie');
  });

  it('Regelwarnungen schieben in „schon verplant“, Skills zählen bei Leitungsplätzen', () => {
    const result = rankCandidates({ ...slot, isLead: true }, [
      person(1, 'Anna'),
      person(2, 'Bert', { skills: ['Erste Hilfe'] }),
      person(3, 'Cleo', { warnings: ['Nicht verfügbar'] }),
    ]);
    expect(result.map((c) => [c.displayName, c.group])).toEqual([
      ['Bert', 'available'],
      ['Anna', 'available'],
      ['Cleo', 'busy'],
    ]);
  });

  it('ist deterministisch', () => {
    const input = [person(2, 'Ben'), person(1, 'Ben'), person(3, 'Anna')];
    expect(rankCandidates(slot, input)).toEqual(rankCandidates(slot, [...input].reverse()));
  });
});

describe('GET /slots/:id/candidates', () => {
  it('liefert die Einordnung serverseitig, mit Suche und Paginierung; nur für Admins', async () => {
    const admin = await createUser('Ada Admin');
    const helper = await createUser('Hugo Helfer');
    const event = await createTestEvent(admin);
    const helperPerson = await addMember(event.id, helper);
    for (let i = 0; i < 5; i++) await prisma.person.create({ data: { eventId: event.id, displayName: `Verwaltet ${i}` } });
    const categoryId = await createCategory(admin, event.id);
    const grid = (await createGrid(admin, event.id, categoryId, { startAt: '2026-07-10T10:00:00Z', endAt: '2026-07-10T12:00:00Z', slotMinutes: 120, seatsPerBlock: 2 }).expect(201)).body;
    const [first, second] = await slotsOfGrid(grid.id);
    await api().post(`/api/v1/events/${event.id}/schichtplan/slots/${first.id}/assign`).set(admin.auth).send({ personId: helperPerson, mode: 'confirm' }).expect(200);

    const url = `/api/v1/events/${event.id}/schichtplan/slots/${second.id}/candidates`;
    const all = (await api().get(url).set(admin.auth).expect(200)).body;
    expect(all.total).toBe(7);
    expect(all.busyCount).toBe(1);
    const hugo = all.items.find((c: { personId: number }) => c.personId === helperPerson);
    expect(hugo).toMatchObject({ group: 'busy', conflicts: [{ category: 'Bar' }] });
    expect(all.items.at(-1).personId).toBe(helperPerson);

    const page = (await api().get(`${url}?limit=2&offset=2`).set(admin.auth).expect(200)).body;
    expect(page.items).toHaveLength(2);
    expect(page.items[0].personId).toBe(all.items[2].personId);

    const search = (await api().get(`${url}?q=hugo`).set(admin.auth).expect(200)).body;
    expect(search.items.map((c: { personId: number }) => c.personId)).toEqual([helperPerson]);

    await api().get(url).set(helper.auth).expect(403);
  });
});
