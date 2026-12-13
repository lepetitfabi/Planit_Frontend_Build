/** Anzeigename aus Vor- und Nachname, z. B. „Anna Keller“. */
export function joinName(firstName: string, lastName: string): string {
  return `${firstName.trim()} ${lastName.trim()}`.trim().slice(0, 100);
}

/** Teilt einen Namen am letzten Leerzeichen (gleiche Regel wie die Migration): „Anna Maria Keller“ → „Anna Maria“ + „Keller“. */
export function splitName(displayName: string): { firstName: string; lastName: string } {
  const name = displayName.trim().replace(/\s+/g, ' ');
  const i = name.lastIndexOf(' ');
  if (i < 0) return { firstName: name.slice(0, 50), lastName: '' };
  return { firstName: name.slice(0, i).slice(0, 50), lastName: name.slice(i + 1).slice(0, 50) };
}
