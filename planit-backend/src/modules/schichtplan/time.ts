import type { Prisma } from '@prisma/client';

const MINUTE_MS = 60_000;

export interface Span {
  startAt: Date;
  endAt: Date;
}

/** Schichtzeiten gelten auf die Minute genau (so zeigt sie auch die App); Sekunden werden abgeschnitten. */
export const floorToMinute = (d: Date) => new Date(Math.floor(d.getTime() / MINUTE_MS) * MINUTE_MS);

/**
 * Überschneiden sich zwei Schichten? Direkt anschließende (10–12 und 12–14 Uhr) tun es nicht,
 * auch wenn ältere Zeiten noch Sekunden enthalten.
 */
export function overlaps(a: Span, b: Span): boolean {
  return (
    floorToMinute(a.startAt).getTime() < floorToMinute(b.endAt).getTime() &&
    floorToMinute(a.endAt).getTime() > floorToMinute(b.startAt).getTime()
  );
}

export type Remainder = 'reject' | 'shortenLast' | 'shortenFirst' | 'ignore';

/** Volle Schichten und Rest (in Minuten) eines Zeitraums. Gerechnet wird in echten Minuten, auch über die Zeitumstellung. */
export function splitPeriod(startAt: Date, endAt: Date, slotMinutes: number): { full: number; restMinutes: number } {
  const totalMinutes = Math.round((endAt.getTime() - startAt.getTime()) / MINUTE_MS);
  return { full: Math.floor(totalMinutes / slotMinutes), restMinutes: totalMinutes % slotMinutes };
}

/**
 * Zerlegt den Zeitraum eines Rasters in aufeinanderfolgende Blöcke. Geht er nicht auf, entscheidet `remainder`:
 * `shortenLast`/`shortenFirst` ergänzen eine kürzere Schicht am Ende bzw. Anfang, `ignore` lässt den Rest frei,
 * `reject` liefert nur die vollen Schichten (das Schema lehnt einen Rest vorher ab).
 */
export function gridBlocks(startAt: Date, endAt: Date, slotMinutes: number, remainder: Remainder = 'reject'): Span[] {
  const stepMs = slotMinutes * MINUTE_MS;
  const { full, restMinutes } = splitPeriod(startAt, endAt, slotMinutes);
  const restMs = restMinutes * MINUTE_MS;
  const first = remainder === 'shortenFirst' && restMs > 0 ? restMs : 0;
  const blocks: Span[] = [];
  if (first > 0) blocks.push({ startAt: new Date(startAt), endAt: new Date(startAt.getTime() + first) });
  for (let i = 0; i < full; i++) {
    const from = startAt.getTime() + first + i * stepMs;
    blocks.push({ startAt: new Date(from), endAt: new Date(from + stepMs) });
  }
  if (remainder === 'shortenLast' && restMs > 0) {
    const from = startAt.getTime() + full * stepMs;
    blocks.push({ startAt: new Date(from), endAt: new Date(from + restMs) });
  }
  return blocks;
}

/** „7 Schichten à 1 h, plus eine Restschicht von 30 Min“ */
export function remainderText(full: number, slotMinutes: number, restMinutes: number): string {
  const dur = (m: number) => (m < 60 ? `${m} Min` : m % 60 === 0 ? `${m / 60} h` : `${Math.floor(m / 60)} h ${m % 60} Min`);
  return `${full} ${full === 1 ? 'Schicht' : 'Schichten'} à ${dur(slotMinutes)}, plus eine Restschicht von ${dur(restMinutes)}`;
}

/** Dieselbe Regel wie `overlaps` als Datenbankfilter für Blöcke. */
export function overlapFilter(span: Span): Prisma.ShiftBlockWhereInput {
  return {
    startAt: { lt: floorToMinute(span.endAt) },
    endAt: { gte: new Date(floorToMinute(span.startAt).getTime() + MINUTE_MS) },
  };
}
