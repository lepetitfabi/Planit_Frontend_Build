/**
 * Automatische Zuordnung (Etappe 13) als reine, deterministische Funktion:
 * 1. Greedy: schwer besetzbare Plätze zuerst (wenige zulässige Personen), je Platz die Person mit dem
 *    größten Zuwachs der Bewertung (`personScore`), Gleichstand nach wenig Stunden, dann ID.
 * 2. Lokale Verbesserung: Paare von Zuordnungen tauschen, solange das die Gesamtbewertung erhöht und
 *    keine harte Regel verletzt.
 * Kein Zufall, keine Datenbank, kein externer Solver: gleiche Eingabe, gleicher Vorschlag.
 */
import { type RuleEnv, type RuleKey, type RulePerson, type RuleShift, RULE_SHORT, personScore, scheduleViolations, violationsFor } from './rules';

export interface AutoPerson extends RulePerson {
  /** Schon vorhandene (nicht freie) Schichten der Person */
  existing: RuleShift[];
}

export interface AutoResult {
  assignments: { slotId: number; personId: number; warnings: string[] }[];
  unfilled: { slotId: number; reason: string }[];
  summary: { personId: number; beforeMinutes: number; addedMinutes: number; targetMinutes: number | null; maxMinutes: number | null }[];
}

const minutes = (s: RuleShift) => (s.endAt - s.startAt) / 60_000;
const total = (list: readonly RuleShift[]) => list.reduce((sum, s) => sum + minutes(s), 0);
const hardOk = (p: RulePerson, others: readonly RuleShift[], s: RuleShift, env: RuleEnv) => !violationsFor(p, others, s, env).some((v) => v.hard);

export function autoassign(slots: readonly RuleShift[], persons: readonly AutoPerson[], env: RuleEnv, options: { maxSwapPasses?: number } = {}): AutoResult {
  const people = [...persons].sort((a, b) => a.id - b.id);
  const plan = new Map<number, RuleShift[]>(people.map((p) => [p.id, [...p.existing]]));
  const scores = new Map<number, number>(people.map((p) => [p.id, personScore(p, p.existing, env)]));
  const assigned = new Map<number, number>(); // slotId -> personId

  // Schwierigkeit: Anzahl Personen, die den Platz ohne harte Regelverletzung übernehmen könnten
  const difficulty = new Map(slots.map((s) => [s.id, people.filter((p) => hardOk(p, p.existing, s, env)).length]));
  const order = [...slots].sort(
    (a, b) => difficulty.get(a.id)! - difficulty.get(b.id)! || Number(b.isLead) - Number(a.isLead) || a.startAt - b.startAt || a.id - b.id,
  );

  const unfilled: AutoResult['unfilled'] = [];
  for (const slot of order) {
    let best: { person: AutoPerson; gain: number; load: number } | null = null;
    const reasons = new Map<RuleKey, number>();
    for (const p of people) {
      const current = plan.get(p.id)!;
      const hard = violationsFor(p, current, slot, env).filter((v) => v.hard);
      if (hard.length > 0) {
        for (const v of hard) reasons.set(v.rule, (reasons.get(v.rule) ?? 0) + 1);
        continue;
      }
      const gain = personScore(p, [...current, slot], env) - scores.get(p.id)!;
      const load = total(current);
      if (!best || gain > best.gain + 1e-9 || (Math.abs(gain - best.gain) <= 1e-9 && (load < best.load || (load === best.load && p.id < best.person.id)))) {
        best = { person: p, gain, load };
      }
    }
    if (!best) {
      unfilled.push({ slotId: slot.id, reason: unfilledReason(people.length, reasons) });
      continue;
    }
    const list = plan.get(best.person.id)!;
    list.push(slot);
    scores.set(best.person.id, scores.get(best.person.id)! + best.gain);
    assigned.set(slot.id, best.person.id);
  }

  // Lokale Verbesserung durch Tausch
  const byId = new Map(people.map((p) => [p.id, p]));
  const slotById = new Map(slots.map((s) => [s.id, s]));
  const passes = options.maxSwapPasses ?? 3;
  for (let pass = 0; pass < passes; pass++) {
    let improved = false;
    const ids = [...assigned.keys()].sort((a, b) => a - b);
    for (let i = 0; i < ids.length; i++) {
      for (let j = i + 1; j < ids.length; j++) {
        const s1 = slotById.get(ids[i])!;
        const s2 = slotById.get(ids[j])!;
        const p1 = byId.get(assigned.get(s1.id)!)!;
        const p2 = byId.get(assigned.get(s2.id)!)!;
        if (p1.id === p2.id) continue;
        const rest1 = plan.get(p1.id)!.filter((s) => s !== s1);
        const rest2 = plan.get(p2.id)!.filter((s) => s !== s2);
        if (!hardOk(p1, rest1, s2, env) || !hardOk(p2, rest2, s1, env)) continue;
        const new1 = [...rest1, s2];
        const new2 = [...rest2, s1];
        const score1 = personScore(p1, new1, env);
        const score2 = personScore(p2, new2, env);
        if (score1 + score2 > scores.get(p1.id)! + scores.get(p2.id)! + 1e-6) {
          plan.set(p1.id, new1);
          plan.set(p2.id, new2);
          scores.set(p1.id, score1);
          scores.set(p2.id, score2);
          assigned.set(s1.id, p2.id);
          assigned.set(s2.id, p1.id);
          improved = true;
        }
      }
    }
    if (!improved) break;
  }

  // Warnungen (weiche Verstöße) und Bilanz
  const warnings = new Map<number, string[]>();
  for (const p of people) {
    const mine = plan.get(p.id)!;
    if (mine.length === p.existing.length) continue;
    for (const [slotId, list] of scheduleViolations(p, mine, env)) {
      if (assigned.get(slotId) === p.id) warnings.set(slotId, list.map((v) => `${p.name} ${v.text}`));
    }
  }
  const assignments = [...assigned.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([slotId, personId]) => ({ slotId, personId, warnings: warnings.get(slotId) ?? [] }));
  const summary = people
    .filter((p) => plan.get(p.id)!.length > p.existing.length || p.targetMinutes !== null)
    .map((p) => ({
      personId: p.id,
      beforeMinutes: total(p.existing),
      addedMinutes: total(plan.get(p.id)!) - total(p.existing),
      targetMinutes: p.targetMinutes,
      maxMinutes: p.maxMinutes,
    }));
  return { assignments, unfilled: unfilled.sort((a, b) => a.slotId - b.slotId), summary };
}

function unfilledReason(personCount: number, reasons: Map<RuleKey, number>): string {
  if (personCount === 0) return 'Keine Personen im Event.';
  const parts = [...reasons.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([rule, n]) => `${n}× ${RULE_SHORT[rule]}`);
  return `Niemand passt: ${parts.join(', ')}.`;
}
