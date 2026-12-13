import crypto from 'node:crypto';
import bcrypt from 'bcryptjs';
import request from 'supertest';
import type { Role } from '@prisma/client';
import { createApp } from '../src/app';
import { prisma } from '../src/common/prisma';
import { issueTokens } from '../src/modules/core/auth/auth.service';
import { createEvent } from '../src/modules/core/events/events.service';
import { splitName } from '../src/modules/core/profile/names';

export const app = createApp();
export const api = () => request(app);
export { prisma };

export const TEST_PASSWORD = 'test-passwort-123';
// Geringe Kosten, damit die Tests schnell sind; bcrypt.compare funktioniert unabhängig davon
const TEST_HASH = bcrypt.hashSync(TEST_PASSWORD, 4);

export interface TestUser {
  id: number;
  email: string;
  displayName: string;
  token: string;
  refreshToken: string;
  auth: { Authorization: string };
}

export async function createUser(displayName = 'Test Person'): Promise<TestUser> {
  const email = `${crypto.randomUUID()}@test.planit`;
  const user = await prisma.user.create({ data: { email, displayName, ...splitName(displayName), passwordHash: TEST_HASH } });
  const tokens = await issueTokens(user.id, crypto.randomUUID());
  return {
    id: user.id,
    email,
    displayName,
    token: tokens.accessToken,
    refreshToken: tokens.refreshToken,
    auth: { Authorization: `Bearer ${tokens.accessToken}` },
  };
}

/** Event mit Zeitraum; der Ersteller ist Admin. */
export async function createTestEvent(admin: TestUser, period = { startAt: '2026-07-10T08:00:00Z', endAt: '2026-07-12T22:00:00Z' }) {
  return createEvent(admin.id, { name: `Testevent ${crypto.randomUUID().slice(0, 8)}`, startAt: new Date(period.startAt), endAt: new Date(period.endAt) });
}

/** Fügt einen User als Mitglied hinzu und liefert seine Person-ID. */
export async function addMember(eventId: number, user: TestUser, role: Role = 'helper'): Promise<number> {
  await prisma.eventMembership.create({ data: { eventId, userId: user.id, role } });
  const person = await prisma.person.create({ data: { eventId, userId: user.id, displayName: user.displayName } });
  return person.id;
}

export async function createCategory(admin: TestUser, eventId: number, name = 'Bar'): Promise<number> {
  const res = await api().post(`/api/v1/events/${eventId}/schichtplan/categories`).set(admin.auth).send({ name }).expect(201);
  return res.body.id;
}

export function createGrid(
  admin: TestUser,
  eventId: number,
  categoryId: number,
  body: { startAt: string; endAt: string; slotMinutes: number; seatsPerBlock: number; leadSeats?: number },
) {
  return api().post(`/api/v1/events/${eventId}/schichtplan/categories/${categoryId}/grids`).set(admin.auth).send(body);
}

/** Alle Plätze eines Rasters, nach Beginn und Position sortiert. */
export function slotsOfGrid(gridId: number) {
  return prisma.shiftSlot.findMany({
    where: { block: { gridId } },
    include: { block: true },
    orderBy: [{ block: { startAt: 'asc' } }, { position: 'asc' }],
  });
}
