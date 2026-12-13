/**
 * Regel-Pool (Etappe 13): Katalog, Standardwerte und Prüfung eines Schichtplans einer Person.
 * Reine Funktionen ohne Datenbank; genutzt für Warnungen beim manuellen Eintragen, den Personenvorschlag
 * und die automatische Zuordnung.
 */

export type RuleKey =
  | 'noOverlap'
  | 'unavailability'
  | 'maxContinuous'
  | 'minBreak'
  | 'maxPerDay'
  | 'minRest'
  | 'maxTotal'
  | 'leadSkill'
  | 'preferWish'
  | 'targetTime'
  | 'nightFair'
  | 'contiguous'
  | 'evenHours';

/** fixed = immer an und hart; limit = Grenze, hart oder weich; preference = Vorliebe mit Gewicht */
export type RuleKind = 'fixed' | 'limit' | 'preference';

export interface RuleSetting {
  enabled: boolean;
  hard: boolean;
  /** Gewicht 1–10 für weiche Regeln */
  weight: number;
  /** Minuten (limit) oder Text (Skill) */
  value: number | string | null;
}

export interface RuleDef {
  key: RuleKey;
  label: string;
  description: string;
  kind: RuleKind;
  unit: 'minutes' | 'text' | null;
  min?: number;
  max?: number;
  defaults: RuleSetting;
}

const fixed = (key: RuleKey, label: string, description: string): RuleDef => ({
  key,
  label,
  description,
  kind: 'fixed',
  unit: null,
  defaults: { enabled: true, hard: true, weight: 5, value: null },
});
const pref = (key: RuleKey, label: string, description: string, weight: number): RuleDef => ({
  key,
  label,
  description,
  kind: 'preference',
  unit: null,
  defaults: { enabled: true, hard: false, weight, value: null },
});

export const RULES: readonly RuleDef[] = [
  fixed('noOverlap', 'Keine überlappenden Schichten', 'Eine Person ist nie gleichzeitig in zwei Schichten. Nur Admins können das beim Eintragen bewusst erlauben.'),
  fixed('unavailability', 'Nicht in Nichtverfügbarkeiten', 'Zeiträume, die eine Person unter „Meine Wünsche“ ausgeschlossen hat.'),
  {
    key: 'maxContinuous',
    label: 'Höchstens am Stück arbeiten',
    description: 'Danach braucht es eine Pause (Mindestlänge siehe nächste Regel).',
    kind: 'limit',
    unit: 'minutes',
    min: 60,
    max: 1440,
    defaults: { enabled: true, hard: true, weight: 5, value: 360 },
  },
  {
    key: 'minBreak',
    label: 'Mindestlänge der Pause',
    description: 'Kürzere Lücken zwischen zwei Schichten zählen als durchgehende Arbeit.',
    kind: 'limit',
    unit: 'minutes',
    min: 5,
    max: 240,
    defaults: { enabled: true, hard: true, weight: 5, value: 30 },
  },
  {
    key: 'maxPerDay',
    label: 'Höchstens pro Festivaltag',
    description: 'Summe der Schichten, die an einem Festivaltag beginnen (Tagesbeginn laut Event).',
    kind: 'limit',
    unit: 'minutes',
    min: 60,
    max: 1440,
    defaults: { enabled: true, hard: true, weight: 5, value: 600 },
  },
  {
    key: 'minRest',
    label: 'Mindest-Ruhezeit',
    description: 'Ruhe am Stück zwischen zwei Arbeitsblöcken, innerhalb von 24 Stunden (Schlafen, Erholen).',
    kind: 'limit',
    unit: 'minutes',
    min: 0,
    max: 720,
    defaults: { enabled: true, hard: true, weight: 5, value: 480 },
  },
  {
    key: 'maxTotal',
    label: 'Höchstens insgesamt pro Person',
    description: 'Gesamtzeit einer Person im ganzen Event.',
    kind: 'limit',
    unit: 'minutes',
    min: 60,
    max: 31 * 1440,
    defaults: { enabled: false, hard: false, weight: 5, value: null },
  },
  {
    key: 'leadSkill',
    label: 'Skill-Pflicht für die Schichtleitung',
    description: 'Nur Personen mit diesem Skill (aus den Angaben) übernehmen Leitungsplätze.',
    kind: 'limit',
    unit: 'text',
    defaults: { enabled: false, hard: true, weight: 5, value: 'Erste Hilfe' },
  },
  pref('preferWish', 'Wunschkategorie bevorzugen', 'Personen kommen bevorzugt in ihre Wunschkategorien, in der gewünschten Reihenfolge.', 5),
  pref('targetTime', 'Gewünschte Gesamtzeit treffen', 'Möglichst nah an der Wunschzeit, nicht über dem gewünschten Maximum.', 5),
  pref('nightFair', 'Nachtschichten fair verteilen', 'Schichten zwischen 00:00 und 06:00 gleichmäßig verteilen, keine zwei Nächte in Folge.', 3),
  pref('contiguous', 'Zusammenhängende Schichten', 'Lieber ein längerer Block als viele kurze Einsätze.', 2),
  pref('evenHours', 'Stunden gleichmäßig verteilen', 'Wer wenig hat, kommt zuerst dran.', 3),
];

export const LEGAL_NOTE =
  'Die Standardwerte für Pausen und Ruhezeit orientieren sich am Arbeitszeitgesetz (§ 4 Ruhepausen, § 5 Ruhezeit) und sind hier Empfehlungen für Ehrenamtliche. ' +
  'Für bezahlte Kräfte und Jugendliche gelten gesetzliche Vorgaben, die Planit nicht rechtlich prüft.';

export type RuleSet = Record<RuleKey, RuleSetting>;

const DEF = new Map(RULES.map((r) => [r.key, r]));

/** Gespeicherte Einstellungen (JSON am Event) mit den Standardwerten zusammenführen; Unbekanntes wird ignoriert. */
export function resolveRules(stored: unknown): RuleSet {
  const raw = stored && typeof stored === 'object' ? (stored as Record<string, Partial<RuleSetting>>) : {};
  const out = {} as RuleSet;
  for (const def of RULES) {
    const s = def.kind === 'fixed' ? {} : (raw[def.key] ?? {});
    out[def.key] = {
      enabled: typeof s.enabled === 'boolean' ? s.enabled : def.defaults.enabled,
      hard: def.kind === 'preference' ? false : def.kind === 'fixed' ? true : typeof s.hard === 'boolean' ? s.hard : def.defaults.hard,
      weight: typeof s.weight === 'number' ? Math.min(10, Math.max(1, Math.round(s.weight))) : def.defaults.weight,
      value: s.value !== undefined ? s.value : def.defaults.value,
    };
  }
  return out;
}

export function ruleDef(key: RuleKey): RuleDef {
  return DEF.get(key)!;
}

// ---------- Zeit ----------

const MIN = 60_000;
const formatters = new Map<string, Intl.DateTimeFormat>();
function wall(instant: number, timeZone: string): { date: string; minutes: number } {
  let f = formatters.get(timeZone);
  if (!f) {
    f = new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
    formatters.set(timeZone, f);
  }
  const p = Object.fromEntries(f.formatToParts(new Date(instant)).map((x) => [x.type, x.value]));
  return { date: `${p.year}-${p.month}-${p.day}`, minutes: Number(p.hour) * 60 + Number(p.minute) };
}

const dayNo = (date: string) => Date.UTC(Number(date.slice(0, 4)), Number(date.slice(5, 7)) - 1, Number(date.slice(8, 10))) / 86_400_000;
const dateOf = (n: number) => new Date(n * 86_400_000).toISOString().slice(0, 10);

/** Festivaltag eines Zeitpunkts: vor dem Tagesbeginn (z. B. 16:00) zählt er zum Vortag. */
export function festivalDay(instant: number, timeZone: string, dayStartMinutes: number): string {
  const w = wall(instant, timeZone);
  return w.minutes < dayStartMinutes ? dateOf(dayNo(w.date) - 1) : w.date;
}

/** Kalendertage, deren Nacht (00:00–06:00 Ortszeit) die Schicht berührt. */
export function nightsOf(startAt: number, endAt: number, timeZone: string): string[] {
  const out = new Set<string>();
  for (let t = startAt; t < endAt; t += 15 * MIN) {
    const w = wall(t, timeZone);
    if (w.minutes < 6 * 60) out.add(w.date);
  }
  return [...out].sort();
}

export function parseDayStart(hhmm: string): number {
  const m = /^(\d{2}):(\d{2})$/.exec(hhmm);
  return m ? Number(m[1]) * 60 + Number(m[2]) : 0;
}

// ---------- Schichten und Personen ----------

export interface RuleShift {
  /** Eindeutig innerhalb eines Laufs (Slot-ID) */
  id: number;
  blockId: number;
  categoryId: number;
  startAt: number;
  endAt: number;
  isLead: boolean;
  /** Vorberechnet über `prepareShift` */
  day: string;
  nights: string[];
}

export interface RulePerson {
  id: number;
  name: string;
  skills: string[];
  /** Wunschkategorien in Rangfolge */
  wishes: number[];
  targetMinutes: number | null;
  maxMinutes: number | null;
  unavailability: { startAt: number; endAt: number }[];
}

export interface RuleEnv {
  rules: RuleSet;
  timeZone: string;
  dayStartMinutes: number;
}

export function prepareShift(
  s: { id: number; blockId: number; categoryId: number; startAt: Date | number; endAt: Date | number; isLead: boolean },
  env: Pick<RuleEnv, 'timeZone' | 'dayStartMinutes'>,
): RuleShift {
  const startAt = typeof s.startAt === 'number' ? s.startAt : s.startAt.getTime();
  const endAt = typeof s.endAt === 'number' ? s.endAt : s.endAt.getTime();
  return {
    id: s.id,
    blockId: s.blockId,
    categoryId: s.categoryId,
    startAt,
    endAt,
    isLead: s.isLead,
    day: festivalDay(startAt, env.timeZone, env.dayStartMinutes),
    nights: nightsOf(startAt, endAt, env.timeZone),
  };
}

export interface Violation {
  rule: RuleKey;
  hard: boolean;
  /** Ohne Namen, z. B. „arbeitet damit 7 h am Stück ohne Pause“ */
  text: string;
}

const dur = (m: number) => m / MIN;
export function hoursText(minutes: number): string {
  if (minutes < 60) return `${Math.round(minutes)} Min`;
  const h = Math.round((minutes / 60) * 10) / 10;
  return `${String(h).replace('.', ',')} h`;
}

const byStart = (a: RuleShift, b: RuleShift) => a.startAt - b.startAt || a.endAt - b.endAt || a.id - b.id;

/** Zusammenhängende Gruppen: Lücken unter `gapMinutes` verbinden zwei Schichten. */
function groupContaining(shifts: readonly RuleShift[], target: RuleShift, gapMinutes: number): { startAt: number; endAt: number; minutes: number } {
  const sorted = [...shifts].sort(byStart);
  let groupStart = -1;
  let groupEnd = -1;
  let worked = 0;
  let found: { startAt: number; endAt: number; minutes: number } | null = null;
  const close = () => {
    if (found === null && groupStart >= 0 && target.startAt >= groupStart && target.endAt <= groupEnd) {
      found = { startAt: groupStart, endAt: groupEnd, minutes: worked };
    }
  };
  for (const s of sorted) {
    if (groupStart < 0 || s.startAt - groupEnd >= gapMinutes * MIN) {
      close();
      groupStart = s.startAt;
      groupEnd = s.endAt;
      worked = dur(s.endAt - s.startAt);
    } else {
      worked += dur(Math.max(0, s.endAt - Math.max(s.startAt, groupEnd)));
      groupEnd = Math.max(groupEnd, s.endAt);
    }
  }
  close();
  return found ?? { startAt: target.startAt, endAt: target.endAt, minutes: dur(target.endAt - target.startAt) };
}

const num = (v: number | string | null): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);

/**
 * Verstöße, die die Schicht `added` im Plan `others` (ohne `added`) der Person auslöst.
 * Überlappung und Nichtverfügbarkeit sind immer hart.
 */
export function violationsFor(person: RulePerson, others: readonly RuleShift[], added: RuleShift, env: RuleEnv): Violation[] {
  const { rules } = env;
  const out: Violation[] = [];
  const all = [...others, added];

  if (others.some((s) => s.blockId === added.blockId || (s.startAt < added.endAt && s.endAt > added.startAt))) {
    out.push({ rule: 'noOverlap', hard: true, text: 'ist zur gleichen Zeit schon eingetragen' });
  }
  if (person.unavailability.some((u) => u.startAt < added.endAt && u.endAt > added.startAt)) {
    out.push({ rule: 'unavailability', hard: true, text: 'ist in dieser Zeit laut Wünschen nicht verfügbar' });
  }

  const maxCont = rules.maxContinuous;
  const maxContValue = num(maxCont.value);
  if (maxCont.enabled && maxContValue !== null) {
    const breakMin = rules.minBreak.enabled ? (num(rules.minBreak.value) ?? 0) : 0;
    const stretch = groupContaining(all, added, Math.max(breakMin, 0.001));
    const span = dur(stretch.endAt - stretch.startAt);
    if (span > maxContValue) {
      const brk = breakMin > 0 ? ` ohne Pause von ${hoursText(breakMin)}` : ' ohne Pause';
      out.push({ rule: 'maxContinuous', hard: maxCont.hard, text: `arbeitet damit ${hoursText(span)} am Stück${brk} (höchstens ${hoursText(maxContValue)})` });
    }
  }

  const perDay = rules.maxPerDay;
  const perDayValue = num(perDay.value);
  if (perDay.enabled && perDayValue !== null) {
    const total = all.filter((s) => s.day === added.day).reduce((sum, s) => sum + dur(s.endAt - s.startAt), 0);
    if (total > perDayValue) {
      out.push({ rule: 'maxPerDay', hard: perDay.hard, text: `arbeitet damit ${hoursText(total)} an diesem Festivaltag (höchstens ${hoursText(perDayValue)})` });
    }
  }

  const rest = rules.minRest;
  const restValue = num(rest.value);
  if (rest.enabled && restValue !== null && restValue > 0) {
    const block = groupContaining(all, added, restValue);
    const span = dur(block.endAt - block.startAt);
    if (span > 24 * 60 - restValue) {
      out.push({ rule: 'minRest', hard: rest.hard, text: `kommt damit nicht auf ${hoursText(restValue)} Ruhe am Stück (Arbeitsblock von ${hoursText(span)})` });
    }
  }

  const total = rules.maxTotal;
  const totalValue = num(total.value);
  if (total.enabled && totalValue !== null) {
    const sum = all.reduce((acc, s) => acc + dur(s.endAt - s.startAt), 0);
    if (sum > totalValue) {
      out.push({ rule: 'maxTotal', hard: total.hard, text: `kommt damit auf ${hoursText(sum)} insgesamt (höchstens ${hoursText(totalValue)})` });
    }
  }

  const skill = rules.leadSkill;
  if (skill.enabled && added.isLead && typeof skill.value === 'string' && skill.value.trim() !== '') {
    const needed = skill.value.trim().toLowerCase();
    if (!person.skills.some((s) => s.trim().toLowerCase() === needed)) {
      out.push({ rule: 'leadSkill', hard: skill.hard, text: `hat den Skill „${skill.value.trim()}“ nicht (Pflicht für die Schichtleitung)` });
    }
  }
  return out;
}

/** Alle Verstöße eines Plans, jede Schicht gegen die übrigen geprüft (für Warnungen im Vorschlag). */
export function scheduleViolations(person: RulePerson, shifts: readonly RuleShift[], env: RuleEnv): Map<number, Violation[]> {
  const out = new Map<number, Violation[]>();
  for (const s of shifts) {
    const v = violationsFor(
      person,
      shifts.filter((x) => x !== s),
      s,
      env,
    );
    if (v.length > 0) out.set(s.id, v);
  }
  return out;
}

// ---------- Bewertung (weiche Regeln) ----------

const WISH_FACTORS = [1, 0.7, 0.5, 0.4];

function hasSoftLimits(rules: RuleSet): boolean {
  return RULES.some((r) => r.kind === 'limit' && rules[r.key].enabled && !rules[r.key].hard);
}

/**
 * Bewertung des gesamten Plans einer Person (höher = besser). Additiv über Personen, damit Greedy (Zuwachs)
 * und Tausch (Differenz zweier Personen) dieselbe Zielfunktion verwenden.
 */
export function personScore(person: RulePerson, shifts: readonly RuleShift[], env: RuleEnv): number {
  const { rules } = env;
  let score = 0;
  const totalMin = shifts.reduce((sum, s) => sum + dur(s.endAt - s.startAt), 0);

  if (rules.preferWish.enabled && person.wishes.length > 0) {
    const w = rules.preferWish.weight;
    for (const s of shifts) {
      const rank = person.wishes.indexOf(s.categoryId);
      const hours = dur(s.endAt - s.startAt) / 60;
      score += rank >= 0 ? w * hours * WISH_FACTORS[Math.min(rank, WISH_FACTORS.length - 1)] : -w * hours * 0.3;
    }
  }
  if (rules.targetTime.enabled) {
    const w = rules.targetTime.weight;
    if (person.targetMinutes !== null) score -= (w * Math.abs(totalMin - person.targetMinutes)) / 60;
    if (person.maxMinutes !== null && totalMin > person.maxMinutes) score -= (w * 3 * (totalMin - person.maxMinutes)) / 60;
  }
  if (rules.evenHours.enabled) {
    const h = totalMin / 60;
    score -= (rules.evenHours.weight * h * h) / 8;
  }
  if (rules.contiguous.enabled && shifts.length > 0) {
    // Anzahl getrennter Einsätze (Lücke > 0)
    const sorted = [...shifts].sort(byStart);
    let pieces = 1;
    let end = sorted[0].endAt;
    for (const s of sorted.slice(1)) {
      if (s.startAt > end) pieces++;
      end = Math.max(end, s.endAt);
    }
    score -= rules.contiguous.weight * 2 * pieces;
  }
  if (rules.nightFair.enabled) {
    const nights = [...new Set(shifts.flatMap((s) => s.nights))].sort();
    let consecutive = 0;
    for (let i = 1; i < nights.length; i++) if (dayNo(nights[i]) - dayNo(nights[i - 1]) === 1) consecutive++;
    score -= rules.nightFair.weight * (nights.length * nights.length * 2 + consecutive * 8);
  }
  // Weiche Grenzen: Strafe pro Verstoß (nur rechnen, wenn es überhaupt weiche Grenzen gibt)
  if (hasSoftLimits(rules)) {
    for (const [, list] of scheduleViolations(person, shifts, env)) {
      for (const v of list) if (!v.hard) score -= rules[v.rule].weight * 5;
    }
  }
  return score;
}

export const RULE_SHORT: Record<RuleKey, string> = {
  noOverlap: 'schon eingetragen',
  unavailability: 'nicht verfügbar',
  maxContinuous: 'zu lange am Stück',
  minBreak: 'Pause zu kurz',
  maxPerDay: 'Tageshöchstzeit',
  minRest: 'Ruhezeit',
  maxTotal: 'Gesamthöchstzeit',
  leadSkill: 'Skill fehlt',
  preferWish: 'Wunsch',
  targetTime: 'Wunschzeit',
  nightFair: 'Nachtschichten',
  contiguous: 'zusammenhängend',
  evenHours: 'Verteilung',
};
