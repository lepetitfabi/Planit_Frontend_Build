import { describe, expect, it } from 'vitest';
import { gridBlocks, overlaps, remainderText, splitPeriod } from '../src/modules/schichtplan/time';

describe('gridBlocks', () => {
  it('zerlegt den Zeitraum in lückenlose Blöcke', () => {
    const blocks = gridBlocks(new Date('2026-07-10T16:00:00Z'), new Date('2026-07-10T20:00:00Z'), 60);
    expect(blocks.map((b) => b.startAt.toISOString())).toEqual([
      '2026-07-10T16:00:00.000Z',
      '2026-07-10T17:00:00.000Z',
      '2026-07-10T18:00:00.000Z',
      '2026-07-10T19:00:00.000Z',
    ]);
    expect(blocks[3].endAt.toISOString()).toBe('2026-07-10T20:00:00.000Z');
  });

  it('rechnet in echten Minuten über die Zeitumstellung (Nacht zum 25.10. mit 9 Stunden)', () => {
    // 22:00 MESZ bis 06:00 MEZ
    const blocks = gridBlocks(new Date('2026-10-24T20:00:00Z'), new Date('2026-10-25T05:00:00Z'), 60);
    expect(blocks).toHaveLength(9);
  });

  it('direkt anschließende Blöcke überschneiden sich nicht', () => {
    const [a, b] = gridBlocks(new Date('2026-07-10T16:00:00Z'), new Date('2026-07-10T18:00:00Z'), 60);
    expect(overlaps(a, b)).toBe(false);
  });
});

describe('Restschicht', () => {
  const at = (iso: string) => new Date(iso);
  const iso = (blocks: { startAt: Date; endAt: Date }[]) => blocks.map((b) => [b.startAt.toISOString().slice(11, 16), b.endAt.toISOString().slice(11, 16)]);

  it('splitPeriod zählt volle Schichten und Rest', () => {
    expect(splitPeriod(at('2026-07-10T08:00:00Z'), at('2026-07-10T15:30:00Z'), 60)).toEqual({ full: 7, restMinutes: 30 });
    expect(splitPeriod(at('2026-07-10T08:00:00Z'), at('2026-07-10T16:00:00Z'), 60)).toEqual({ full: 8, restMinutes: 0 });
    expect(remainderText(7, 60, 30)).toBe('7 Schichten à 1 h, plus eine Restschicht von 30 Min');
  });

  it('kürzt die letzte oder erste Schicht oder ignoriert den Rest', () => {
    const [s, e] = [at('2026-07-10T08:00:00Z'), at('2026-07-10T11:30:00Z')];
    expect(iso(gridBlocks(s, e, 60, 'shortenLast'))).toEqual([['08:00', '09:00'], ['09:00', '10:00'], ['10:00', '11:00'], ['11:00', '11:30']]);
    expect(iso(gridBlocks(s, e, 60, 'shortenFirst'))).toEqual([['08:00', '08:30'], ['08:30', '09:30'], ['09:30', '10:30'], ['10:30', '11:30']]);
    expect(iso(gridBlocks(s, e, 60, 'ignore'))).toEqual([['08:00', '09:00'], ['09:00', '10:00'], ['10:00', '11:00']]);
    // Ohne Rest ändert die Variante nichts
    expect(gridBlocks(s, at('2026-07-10T11:00:00Z'), 60, 'shortenFirst')).toHaveLength(3);
  });

  it('rechnet über die Sommerzeitumstellung in echten Stunden', () => {
    // 22:00–06:00 Europe/Berlin in der Nacht auf den 29.03.2026 dauert nur 7 Stunden (21:00Z–04:00Z)
    const blocks = gridBlocks(at('2026-03-28T21:00:00Z'), at('2026-03-29T04:00:00Z'), 120, 'shortenLast');
    expect(blocks).toHaveLength(4);
    expect(blocks.at(-1)!.endAt.getTime() - blocks.at(-1)!.startAt.getTime()).toBe(60 * 60_000);
    // Winterzeit: 22:00–06:00 in der Nacht auf den 25.10.2026 dauert 9 Stunden
    expect(splitPeriod(at('2026-10-24T20:00:00Z'), at('2026-10-25T05:00:00Z'), 120)).toEqual({ full: 4, restMinutes: 60 });
  });
});
