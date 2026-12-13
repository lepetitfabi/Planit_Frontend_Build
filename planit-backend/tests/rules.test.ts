import { describe, expect, it } from 'vitest';
import { autoassign, type AutoPerson } from '../src/modules/schichtplan/autoassign';
import { festivalDay, prepareShift, resolveRules, violationsFor, type RuleEnv, type RuleShift } from '../src/modules/schichtplan/rules';

const TZ = 'Europe/Berlin';
const env = (patch: Parameters<typeof resolveRules>[0] = {}): RuleEnv => ({ rules: resolveRules(patch), timeZone: TZ, dayStartMinutes: 16 * 60 });
// Sommerzeit: Berlin = UTC+2
const t = (day: number, hour: number, minute = 0) => Date.UTC(2026, 6, day, hour - 2, minute);
let nextId = 1;
const shift = (day: number, from: number, to: number, extra: Partial<{ categoryId: number; isLead: boolean; id: number }> = {}): RuleShift => {
  const id = extra.id ?? nextId++;
  const end = to > from ? t(day, to) : t(day + 1, to);
  return prepareShift({ id, blockId: id, categoryId: extra.categoryId ?? 1, startAt: t(day, from), endAt: end, isLead: extra.isLead ?? false }, { timeZone: TZ, dayStartMinutes: 16 * 60 });
};
const person = (id: number, extra: Partial<AutoPerson> = {}): AutoPerson => ({
  id,
  name: `P${id}`,
  skills: [],
  wishes: [],
  targetMinutes: null,
  maxMinutes: null,
  unavailability: [],
  existing: [],
  ...extra,
});

describe('Regeln (rein)', () => {
  it('Standardwerte laut Tabelle', () => {
    const r = resolveRules(null);
    expect(r.maxContinuous).toMatchObject({ enabled: true, hard: true, value: 360 });
    expect(r.minBreak.value).toBe(30);
    expect(r.maxPerDay.value).toBe(600);
    expect(r.minRest.value).toBe(480);
    expect(r.maxTotal.enabled).toBe(false);
    expect(r.leadSkill.enabled).toBe(false);
    expect(r.preferWish).toMatchObject({ enabled: true, hard: false });
    // Feste Regeln lassen sich nicht abschalten
    expect(resolveRules({ noOverlap: { enabled: false } }).noOverlap.enabled).toBe(true);
  });

  it('Festivaltag beginnt um 16:00', () => {
    expect(festivalDay(t(11, 15), TZ, 16 * 60)).toBe('2026-07-10');
    expect(festivalDay(t(11, 16), TZ, 16 * 60)).toBe('2026-07-11');
  });

  it('zu lange am Stück: kurze Lücke zählt nicht als Pause', () => {
    const p = person(1);
    const v = violationsFor(p, [shift(10, 10, 14)], shift(10, 14, 17, { id: 900 }), env());
    expect(v.map((x) => x.text)).toEqual(['arbeitet damit 7 h am Stück ohne Pause von 30 Min (höchstens 6 h)']);
    // 20 Minuten Lücke < 30 Minuten Mindestpause
    expect(violationsFor(p, [shift(10, 10, 14)], prepareShift({ id: 901, blockId: 901, categoryId: 1, startAt: t(10, 14, 20), endAt: t(10, 17), isLead: false }, env()), env())[0]?.rule).toBe(
      'maxContinuous',
    );
    // 30 Minuten Pause reichen
    expect(violationsFor(p, [shift(10, 10, 14)], prepareShift({ id: 902, blockId: 902, categoryId: 1, startAt: t(10, 14, 30), endAt: t(10, 17), isLead: false }, env()), env())).toEqual([]);
  });

  it('Tageshöchstzeit, Ruhezeit, Gesamtzeit, Skill-Pflicht', () => {
    const p = person(1);
    // Festivaltag 10.07. (ab 16:00): 16–20 und 21–01 und 02–05 = 11 h > 10 h; Pausen dazwischen 1 h
    const day = violationsFor(p, [shift(10, 16, 20), shift(10, 21, 1)], shift(11, 2, 5, { id: 910 }), env());
    expect(day.map((v) => v.rule)).toContain('maxPerDay');
    // Ruhezeit: 08–12, 13–17, 18–22, 23–03 → Block von 19 h, keine 8 h Ruhe
    const rest = violationsFor(p, [shift(10, 8, 12), shift(10, 13, 17), shift(10, 18, 22)], shift(10, 23, 3, { id: 911 }), env({ maxPerDay: { enabled: false } }));
    expect(rest.map((v) => v.rule)).toContain('minRest');
    const total = violationsFor(p, [shift(10, 8, 12)], shift(11, 8, 12, { id: 912 }), env({ maxTotal: { enabled: true, value: 420 } }));
    expect(total).toEqual([{ rule: 'maxTotal', hard: false, text: 'kommt damit auf 8 h insgesamt (höchstens 7 h)' }]);
    const lead = violationsFor(p, [], shift(10, 8, 12, { id: 913, isLead: true }), env({ leadSkill: { enabled: true } }));
    expect(lead[0]).toMatchObject({ rule: 'leadSkill', hard: true });
    expect(violationsFor(person(2, { skills: ['erste hilfe'] }), [], shift(10, 8, 12, { id: 914, isLead: true }), env({ leadSkill: { enabled: true } }))).toEqual([]);
  });
});

describe('Automatische Zuordnung (rein)', () => {
  it('zu wenig Helfer: Rest bleibt frei mit Grund', () => {
    const slots = [shift(10, 10, 12, { id: 1 }), shift(10, 10, 12, { id: 2 }), shift(10, 10, 12, { id: 3 })];
    const r = autoassign(slots, [person(1), person(2)], env());
    expect(r.assignments).toHaveLength(2);
    expect(r.unfilled).toEqual([{ slotId: 3, reason: 'Niemand passt: 2× schon eingetragen.' }]);
    expect(autoassign(slots, [], env()).unfilled[0].reason).toBe('Keine Personen im Event.');
  });

  it('respektiert Nichtverfügbarkeit und Wunschkategorien', () => {
    const bar = shift(10, 10, 12, { id: 10, categoryId: 2 });
    const einlass = shift(10, 10, 12, { id: 11, categoryId: 3 });
    const r = autoassign(
      [bar, einlass],
      [person(1, { wishes: [3] }), person(2, { wishes: [2] }), person(3, { unavailability: [{ startAt: t(10, 9), endAt: t(10, 13) }] })],
      env(),
    );
    expect(r.assignments.map((a) => [a.slotId, a.personId])).toEqual([
      [10, 2],
      [11, 1],
    ]);
  });

  it('verletzt keine harten Regeln, auch wenn dann Plätze frei bleiben', () => {
    // Ein Helfer, 08–20 Uhr in 2-h-Schichten: höchstens 6 h am Stück
    const slots = [8, 10, 12, 14, 16, 18].map((h, i) => shift(10, h, h + 2, { id: 20 + i }));
    const r = autoassign(slots, [person(1)], env());
    // 08–14 Uhr (6 h), Pause 14–16 Uhr, 16–20 Uhr: nur 14–16 Uhr bleibt frei
    expect(r.assignments.map((x) => x.slotId)).toEqual([20, 21, 22, 24, 25]);
    expect(r.unfilled).toEqual([{ slotId: 23, reason: 'Niemand passt: 1× zu lange am Stück.' }]);
  });

  it('verteilt Nachtschichten fair und vermeidet zwei Nächte in Folge', () => {
    const nights = [10, 11, 12, 13].map((d, i) => shift(d, 0, 4, { id: 40 + i }));
    const r = autoassign(nights, [person(1), person(2)], env());
    const byPerson = new Map<number, number[]>();
    for (const a of r.assignments) byPerson.set(a.personId, [...(byPerson.get(a.personId) ?? []), a.slotId]);
    expect(byPerson.get(1)).toHaveLength(2);
    expect(byPerson.get(2)).toHaveLength(2);
    for (const list of byPerson.values()) {
      const sorted = [...list].sort();
      expect(sorted[1] - sorted[0]).toBeGreaterThan(1);
    }
  });

  it('gleichmäßige Stunden und Wunschzeit', () => {
    const slots = [8, 12, 16, 20].map((h, i) => shift(10 + i, h, h + 4, { id: 60 + i }));
    const even = autoassign(slots, [person(1), person(2)], env());
    expect(even.summary.map((s) => s.addedMinutes)).toEqual([480, 480]);
    const wish = autoassign(slots, [person(1, { targetMinutes: 960 }), person(2, { targetMinutes: 0 })], env());
    expect(wish.summary.find((s) => s.personId === 1)!.addedMinutes).toBeGreaterThan(wish.summary.find((s) => s.personId === 2)!.addedMinutes);
  });

  it('ist wiederholbar: gleiche Eingabe, gleicher Vorschlag (auch bei anderer Reihenfolge)', () => {
    const slots = Array.from({ length: 12 }, (_, i) => shift(10 + (i % 3), 8 + (i % 4) * 3, 10 + (i % 4) * 3, { id: 100 + i, categoryId: 1 + (i % 2) }));
    const persons = Array.from({ length: 5 }, (_, i) => person(i + 1, { wishes: i % 2 ? [1] : [2], targetMinutes: i === 0 ? 600 : null }));
    const a = autoassign(slots, persons, env());
    const b = autoassign([...slots].reverse(), [...persons].reverse(), env());
    expect(a).toEqual(b);
  });

  it('weiche Grenze: Verstoß möglich, aber mit Warnung', () => {
    const slots = [shift(10, 8, 14, { id: 70 }), shift(11, 8, 14, { id: 71 })];
    const r = autoassign(slots, [person(1)], env({ maxTotal: { enabled: true, value: 360, hard: false } }));
    expect(r.assignments).toHaveLength(2);
    expect(r.assignments.flatMap((a) => a.warnings)).toContain('P1 kommt damit auf 12 h insgesamt (höchstens 6 h)');
  });
});
