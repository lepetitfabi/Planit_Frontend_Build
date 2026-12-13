/**
 * Personenvorschlag für einen Platz (reine Funktion, ohne Datenbank).
 * Gruppe „available“: keine überlappende, nicht freie Schicht und keine Regelverletzung.
 * Gruppe „busy“: schon verplant (Überschneidung) oder eine harte Regel/Nichtverfügbarkeit spricht dagegen; Auswahl
 * bleibt möglich, das Eintragen fragt wie bisher nach (`allowOverlap`).
 */

export interface CandidateAssignment {
  blockId: number;
  categoryId: number;
  category: string;
  startAt: Date;
  endAt: Date;
}

export interface CandidateInput {
  id: number;
  displayName: string;
  hasAccount: boolean;
  /** Nicht freie Plätze der Person im Event */
  assignments: CandidateAssignment[];
  skills: string[];
  /** Position der Kategorie in den Wünschen (0 = erster Wunsch), null = kein Wunsch (Etappe 12) */
  wishRank?: number | null;
  /** Gewünschte Gesamtzeit in Minuten (Etappe 12) */
  targetMinutes?: number | null;
  /** Gewünschte Höchstzeit in Minuten (Etappe 12) */
  maxMinutes?: number | null;
  /** Vorab geprüfte Regelverstöße und Nichtverfügbarkeiten (Etappe 13), z. B. „arbeitet damit 7 h am Stück“ */
  warnings?: string[];
}

export interface CandidateSlot {
  blockId: number;
  categoryId: number;
  startAt: Date;
  endAt: Date;
  isLead: boolean;
}

export interface Candidate {
  personId: number;
  displayName: string;
  hasAccount: boolean;
  group: 'available' | 'busy';
  plannedMinutes: number;
  /** Gründe für die Eignung (Wunschkategorie, Skills, Stunden) */
  reasons: string[];
  /** Überschneidende Schichten („Bar, 18:00–20:00“ baut das Frontend aus Kategorie und Zeiten) */
  conflicts: { category: string; startAt: Date; endAt: Date }[];
  warnings: string[];
  score: number;
}

const minutes = (a: { startAt: Date; endAt: Date }) => Math.round((a.endAt.getTime() - a.startAt.getTime()) / 60_000);
const overlapping = (a: { startAt: Date; endAt: Date }, b: { startAt: Date; endAt: Date }) =>
  a.startAt.getTime() < b.endAt.getTime() && a.endAt.getTime() > b.startAt.getTime();

function hoursText(m: number): string {
  const h = m / 60;
  return `${Number.isInteger(h) ? h : h.toFixed(1).replace('.', ',')} h geplant`;
}

/** Eignung: Wunschkategorie zuerst, dann Skills (bei Leitungsplätzen), dann wenig geplante Stunden bzw. Abstand zum Wunsch. */
export function scoreCandidate(p: CandidateInput, slot: CandidateSlot, plannedMinutes: number): { score: number; reasons: string[] } {
  const reasons: string[] = [];
  let score = 0;
  if (p.wishRank !== null && p.wishRank !== undefined) {
    score += 100 - Math.min(p.wishRank, 9) * 10;
    reasons.push(p.wishRank === 0 ? 'Wunschkategorie' : `Wunsch Nr. ${p.wishRank + 1}`);
  }
  if (slot.isLead && p.skills.length > 0) {
    score += 20;
    reasons.push(p.skills.slice(0, 2).join(', '));
  }
  if (p.targetMinutes) {
    // Wer unter seinem Wunsch liegt, kommt nach vorn
    const open = p.targetMinutes - plannedMinutes;
    score += Math.max(-40, Math.min(40, open / 15));
  } else {
    score -= plannedMinutes / 30;
  }
  reasons.push(plannedMinutes === 0 ? 'Noch keine Schicht' : hoursText(plannedMinutes));
  if (p.maxMinutes != null && plannedMinutes + minutes(slot) > p.maxMinutes) {
    score -= 60;
    reasons.push('über Wunsch-Maximum');
  }
  return { score, reasons };
}

export function rankCandidates(slot: CandidateSlot, persons: readonly CandidateInput[]): Candidate[] {
  const out = persons.map((p): Candidate => {
    const plannedMinutes = p.assignments.reduce((sum, a) => sum + minutes(a), 0);
    const conflicts = p.assignments
      .filter((a) => a.blockId === slot.blockId || overlapping(a, slot))
      .map((a) => ({ category: a.category, startAt: a.startAt, endAt: a.endAt }));
    const warnings = p.warnings ?? [];
    const { score, reasons } = scoreCandidate(p, slot, plannedMinutes);
    return {
      personId: p.id,
      displayName: p.displayName,
      hasAccount: p.hasAccount,
      group: conflicts.length === 0 && warnings.length === 0 ? 'available' : 'busy',
      plannedMinutes,
      reasons,
      conflicts,
      warnings,
      score,
    };
  });
  const byName = (a: Candidate, b: Candidate) => a.displayName.localeCompare(b.displayName, 'de');
  // Deterministisch: gleiche Eingabe, gleiche Reihenfolge
  return [
    ...out.filter((c) => c.group === 'available').sort((a, b) => b.score - a.score || byName(a, b) || a.personId - b.personId),
    ...out.filter((c) => c.group === 'busy').sort((a, b) => a.conflicts.length - b.conflicts.length || byName(a, b) || a.personId - b.personId),
  ];
}
