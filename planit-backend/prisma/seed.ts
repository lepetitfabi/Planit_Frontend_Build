import bcrypt from 'bcryptjs';
import { PrismaClient } from '@prisma/client';
import { createEvent } from '../src/modules/core/events/events.service';
import { createCategory, createGrid } from '../src/modules/schichtplan/schichtplan.service';
import { splitName } from '../src/modules/core/profile/names';

const prisma = new PrismaClient();
const PASSWORD = 'planit123';

const USERS = [
  { email: 'yony@example.com', displayName: 'Yony Martens' },
  { email: 'nils@example.com', displayName: 'Nils Bergmann' },
  { email: 'elias@example.com', displayName: 'Elias Bollow' },
  { email: 'oskar@example.com', displayName: 'Oskar Huber' },
];

const EVENTS = ['Festival am Waldrand', 'Silvesterparty', 'Flightmode Festival', 'Stadtfest Vaihingen'];

async function main() {
  const hash = await bcrypt.hash(PASSWORD, 12);
  const users = [];
  for (const u of USERS) {
    users.push(
      await prisma.user.upsert({
        where: { email: u.email },
        update: {},
        create: { ...u, ...splitName(u.displayName), passwordHash: hash },
      }),
    );
  }
  const [yony, ...helpers] = users;

  for (const name of EVENTS) {
    const existing = await prisma.event.findFirst({ where: { name, createdById: yony.id } });
    if (existing) continue;
    const ev = await createEvent(yony.id, { name });
    // Nur im Hauptevent sind die anderen als Helfer dabei
    if (name === EVENTS[0]) {
      for (const h of helpers) {
        await prisma.eventMembership.create({ data: { eventId: ev.id, userId: h.id, role: 'helper' } });
        await prisma.person.create({ data: { eventId: ev.id, userId: h.id, displayName: h.displayName } });
      }
    }
  }
  // Verwaltete Helfer ohne Account (zum Testen der Einladungslinks und des Zusammenführens)
  const waldrand = await prisma.event.findFirst({ where: { name: EVENTS[0], createdById: yony.id } });
  if (waldrand) {
    for (const displayName of ['Anna Keller', 'Ben Fischer']) {
      const exists = await prisma.person.findFirst({ where: { eventId: waldrand.id, displayName } });
      if (!exists) await prisma.person.create({ data: { eventId: waldrand.id, displayName } });
    }
  }

  // Eventzeitraum und Ort des Hauptevents (Zeiten in MEZ)
  if (waldrand && !waldrand.startAt) {
    await prisma.event.update({
      where: { id: waldrand.id },
      data: {
        startAt: new Date('2026-12-12T07:00:00+01:00'),
        endAt: new Date('2026-12-13T22:00:00+01:00'),
        location: 'Festplatz am Waldrand, Stuttgart-Vaihingen',
        description: 'Aufbau ab 07:00 Uhr. Helferzelt und Verpflegung am Haupteingang.',
      },
    });
  }

  // Beispiel-Schichtplan im Hauptevent (Sa 12.12.2026 und So 13.12.2026, Zeiten in MEZ).
  // Die Schichtleitung ist Teil jeder Schicht (leadSeats), keine eigene Kategorie.
  if (waldrand && (await prisma.shiftCategory.count({ where: { eventId: waldrand.id } })) === 0) {
    const eventId = waldrand.id;
    const at = (day: string, time: string) => new Date(`${day}T${time}:00+01:00`);
    const grid = async (
      categoryId: number,
      day: string,
      start: string,
      end: string,
      slotMinutes: number,
      seatsPerBlock: number,
      leadSeats = 0,
    ) => createGrid(eventId, categoryId, { startAt: at(day, start), endAt: at(day, end), slotMinutes, seatsPerBlock, leadSeats });

    const einlass = await createCategory(eventId, 'Einlass');
    const awareness = await createCategory(eventId, 'Awareness');
    const bar = await createCategory(eventId, 'Bar');

    await grid(einlass.id, '2026-12-12', '08:00', '12:00', 60, 5, 1); // 4 Blöcke × (1 Schichtleitung + 4 Helfer) = 20 Plätze
    await grid(awareness.id, '2026-12-12', '10:00', '14:00', 120, 4, 0); // ohne Schichtleitung
    await grid(bar.id, '2026-12-12', '14:00', '22:00', 240, 5, 1);
    await grid(bar.id, '2026-12-13', '16:00', '20:00', 240, 5, 1);

    // Ein paar Beispielzustände
    const people = await prisma.person.findMany({ where: { eventId } });
    const idOf = (name: string) => people.find((p) => p.displayName === name)!.id;
    const slot = (category: string, start: Date, position: number) =>
      prisma.shiftSlot.findFirstOrThrow({
        where: { position, block: { startAt: start, grid: { category: { eventId, name: category } } } },
      });
    const set = async (category: string, start: Date, position: number, name: string, status: 'confirmed' | 'requested_by_helper' | 'requested_by_admin') => {
      const s = await slot(category, start, position);
      await prisma.shiftSlot.update({ where: { id: s.id }, data: { personId: idOf(name), status, version: { increment: 1 } } });
    };
    const barStart = at('2026-12-12', '14:00');
    await set('Bar', barStart, 1, 'Nils Bergmann', 'confirmed'); // Schichtleitung Bar
    await set('Bar', barStart, 2, 'Elias Bollow', 'confirmed');
    await set('Bar', barStart, 3, 'Oskar Huber', 'requested_by_helper');
    const einlassStart = at('2026-12-12', '08:00');
    await set('Einlass', einlassStart, 1, 'Yony Martens', 'confirmed'); // Schichtleitung Einlass
    await set('Einlass', einlassStart, 2, 'Elias Bollow', 'requested_by_admin');
  }

  console.log(`Seed fertig. Login: yony@example.com / ${PASSWORD} (Admin), nils@example.com u. a. (Helfer). Verwaltete Personen ohne Account: Anna Keller, Ben Fischer.`);
}

main()
  .catch((e) => {
    console.error(e);
    process.exit(1);
  })
  .finally(() => prisma.$disconnect());
