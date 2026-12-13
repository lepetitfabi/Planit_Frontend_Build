import type { Prisma, Role } from '@prisma/client';
import { prisma } from '../../common/prisma';
import { AppError } from '../../common/errors';
import { gridBlocks, overlaps, type Remainder } from './time';

type Tx = Prisma.TransactionClient;

const TX_OPTIONS = { maxWait: 10_000, timeout: 30_000 } as const;

// ---------- Hilfen ----------

async function assertCategory(eventId: number, categoryId: number) {
  const category = await prisma.shiftCategory.findFirst({ where: { id: categoryId, eventId } });
  if (!category) throw new AppError(404, 'CATEGORY_NOT_FOUND', 'Kategorie nicht gefunden.');
  return category;
}

/** Benachrichtigt alle Personen mit belegten Plätzen in den Blöcken (eine Meldung pro belegtem Platz). */
async function notifyAffected(
  tx: Tx,
  eventId: number,
  where: Prisma.ShiftSlotWhereInput,
  type: 'shift_removed' | 'shift_changed',
  extra: Prisma.InputJsonObject = {},
) {
  const slots = await tx.shiftSlot.findMany({
    where: { ...where, status: { not: 'free' }, personId: { not: null } },
    include: { block: { include: { grid: { include: { category: true } } } } },
  });
  if (slots.length === 0) return;
  await tx.notification.createMany({
    data: slots.map((s) => ({
      eventId,
      personId: s.personId!,
      type,
      payload: {
        slotId: s.id,
        category: s.block.grid.category.name,
        startAt: s.block.startAt.toISOString(),
        endAt: s.block.endAt.toISOString(),
        ...extra,
      },
    })),
  });
}

async function countAssigned(where: Prisma.ShiftSlotWhereInput) {
  return prisma.shiftSlot.count({ where: { ...where, status: { not: 'free' } } });
}

/** Schichten dürfen nur im Eventzeitraum liegen (sofern der Admin einen festgelegt hat). */
async function assertWithinEvent(eventId: number, startAt: Date, endAt: Date): Promise<void> {
  const event = await prisma.event.findUniqueOrThrow({
    where: { id: eventId },
    select: { startAt: true, endAt: true },
  });
  if (event.startAt && event.endAt && (startAt.getTime() < event.startAt.getTime() || endAt.getTime() > event.endAt.getTime())) {
    throw new AppError(400, 'OUTSIDE_EVENT_PERIOD', 'Die Schichten müssen innerhalb des Eventzeitraums liegen.', {
      eventStartAt: event.startAt,
      eventEndAt: event.endAt,
    });
  }
}

// ---------- Kategorien ----------

export async function createCategory(eventId: number, name: string) {
  const existing = await prisma.shiftCategory.findFirst({ where: { eventId, name } });
  if (existing) throw new AppError(409, 'CATEGORY_EXISTS', 'Eine Kategorie mit diesem Namen gibt es schon.');
  const last = await prisma.shiftCategory.aggregate({ where: { eventId }, _max: { sortOrder: true } });
  const category = await prisma.shiftCategory.create({
    data: { eventId, name, sortOrder: (last._max.sortOrder ?? -1) + 1 },
  });
  return { id: category.id, name: category.name, sortOrder: category.sortOrder };
}

export async function updateCategory(eventId: number, categoryId: number, data: { name?: string; sortOrder?: number }) {
  await assertCategory(eventId, categoryId);
  if (data.name) {
    const clash = await prisma.shiftCategory.findFirst({ where: { eventId, name: data.name, id: { not: categoryId } } });
    if (clash) throw new AppError(409, 'CATEGORY_EXISTS', 'Eine Kategorie mit diesem Namen gibt es schon.');
  }
  const category = await prisma.shiftCategory.update({ where: { id: categoryId }, data });
  return { id: category.id, name: category.name, sortOrder: category.sortOrder };
}

/** Mit Schichten braucht das Löschen eine Bestätigung (`confirm`); betroffene Helfer werden informiert. */
export async function deleteCategory(eventId: number, categoryId: number, confirm: boolean) {
  await assertCategory(eventId, categoryId);
  const where: Prisma.ShiftSlotWhereInput = { block: { grid: { categoryId } } };
  const blocks = await prisma.shiftBlock.count({ where: { grid: { categoryId } } });
  if (blocks > 0 && !confirm) {
    throw new AppError(409, 'CATEGORY_HAS_SHIFTS', 'Diese Kategorie enthält Schichten. Beim Löschen gehen sie verloren.', {
      blocks,
      assigned: await countAssigned(where),
    });
  }
  await prisma.$transaction(async (tx) => {
    await notifyAffected(tx, eventId, where, 'shift_removed');
    await tx.shiftCategory.delete({ where: { id: categoryId } });
  }, TX_OPTIONS);
}

// ---------- Raster ----------

export async function createGrid(
  eventId: number,
  categoryId: number,
  input: { startAt: Date; endAt: Date; slotMinutes: number; seatsPerBlock: number; leadSeats: number; remainder?: Remainder },
) {
  await assertCategory(eventId, categoryId);
  await assertWithinEvent(eventId, input.startAt, input.endAt);
  const remainder = input.remainder ?? 'reject';
  const blocks = gridBlocks(input.startAt, input.endAt, input.slotMinutes, remainder);
  // „Restzeit ignorieren“: Das Raster endet mit der letzten vollen Schicht
  const endAt = blocks.length > 0 ? blocks[blocks.length - 1].endAt : input.endAt;

  // Gebündelt statt Block für Block: drei Statements für Raster, Blöcke und Plätze, unabhängig von der Rastergröße
  return prisma.$transaction(async (tx) => {
    const grid = await tx.shiftGrid.create({
      data: {
        categoryId,
        startAt: input.startAt,
        endAt,
        slotMinutes: input.slotMinutes,
        seatsPerBlock: input.seatsPerBlock,
        leadSeats: input.leadSeats,
        remainder,
      },
    });
    await tx.shiftBlock.createMany({
      data: blocks.map((b) => ({ gridId: grid.id, startAt: b.startAt, endAt: b.endAt, seatCount: input.seatsPerBlock })),
    });
    // MySQL liefert bei createMany keine IDs, deshalb die neuen Blöcke einmal gesammelt nachladen
    const created = await tx.shiftBlock.findMany({ where: { gridId: grid.id }, select: { id: true } });
    await tx.shiftSlot.createMany({
      data: created.flatMap((block) =>
        Array.from({ length: input.seatsPerBlock }, (_, k) => ({ blockId: block.id, position: k + 1, isLead: k < input.leadSeats })),
      ),
    });
    return { id: grid.id, blocks: created.length, slots: created.length * input.seatsPerBlock };
  }, TX_OPTIONS);
}

export async function deleteGrid(eventId: number, gridId: number, confirm: boolean) {
  const grid = await prisma.shiftGrid.findFirst({ where: { id: gridId, category: { eventId } } });
  if (!grid) throw new AppError(404, 'GRID_NOT_FOUND', 'Raster nicht gefunden.');
  const where: Prisma.ShiftSlotWhereInput = { block: { gridId } };
  const assigned = await countAssigned(where);
  if (assigned > 0 && !confirm) {
    throw new AppError(409, 'GRID_HAS_ASSIGNMENTS', 'In diesem Raster sind Plätze belegt oder angefragt.', { assigned });
  }
  await prisma.$transaction(async (tx) => {
    await notifyAffected(tx, eventId, where, 'shift_removed');
    await tx.shiftGrid.delete({ where: { id: gridId } });
  }, TX_OPTIONS);
}

// ---------- Blöcke ----------

async function loadBlock(eventId: number, blockId: number) {
  const block = await prisma.shiftBlock.findFirst({
    where: { id: blockId, grid: { category: { eventId } } },
    include: { slots: { orderBy: { position: 'asc' } } },
  });
  if (!block) throw new AppError(404, 'BLOCK_NOT_FOUND', 'Schichtblock nicht gefunden.');
  return block;
}

export async function updateBlock(
  eventId: number,
  blockId: number,
  input: { startAt?: Date; endAt?: Date; seatCount?: number; leadSeats?: number },
) {
  const block = await loadBlock(eventId, blockId);
  const startAt = input.startAt ?? block.startAt;
  const endAt = input.endAt ?? block.endAt;
  if (endAt.getTime() <= startAt.getTime()) {
    throw new AppError(400, 'VALIDATION_ERROR', 'Das Ende muss nach dem Beginn liegen.');
  }
  await assertWithinEvent(eventId, startAt, endAt);
  const seatCount = input.seatCount ?? block.seatCount;
  if (input.leadSeats !== undefined && input.leadSeats > seatCount) {
    throw new AppError(400, 'VALIDATION_ERROR', 'Es können nicht mehr Leitungsplätze als Plätze existieren.');
  }
  const timeChanged = startAt.getTime() !== block.startAt.getTime() || endAt.getTime() !== block.endAt.getTime();

  await prisma.$transaction(async (tx) => {
    let slots = block.slots;

    if (seatCount < slots.length) {
      // Verkleinern: nur freie Plätze (von hinten) dürfen entfallen
      const remove = slots.length - seatCount;
      const removable = [...slots].filter((s) => s.status === 'free').reverse().slice(0, remove);
      if (removable.length < remove) {
        throw new AppError(
          409,
          'BLOCK_SEATS_OCCUPIED',
          'Es sind zu viele Plätze belegt, um die Platzanzahl zu verringern. Trage zuerst Helfer aus.',
        );
      }
      await tx.shiftSlot.deleteMany({ where: { id: { in: removable.map((s) => s.id) } } });
      slots = slots.filter((s) => !removable.some((r) => r.id === s.id));
    } else if (seatCount > slots.length) {
      const maxPos = slots.reduce((m, s) => Math.max(m, s.position), 0);
      await tx.shiftSlot.createMany({
        data: Array.from({ length: seatCount - slots.length }, (_, k) => ({ blockId, position: maxPos + k + 1 })),
      });
    }

    // Positionen lückenlos halten
    const remaining = await tx.shiftSlot.findMany({ where: { blockId }, orderBy: { position: 'asc' } });
    for (const [i, slot] of remaining.entries()) {
      const lead = input.leadSeats !== undefined ? i < input.leadSeats : slot.isLead;
      if (slot.position !== i + 1 || slot.isLead !== lead) {
        await tx.shiftSlot.update({ where: { id: slot.id }, data: { position: i + 1, isLead: lead } });
      }
    }

    await tx.shiftBlock.update({ where: { id: blockId }, data: { startAt, endAt, seatCount } });

    if (timeChanged) {
      await notifyAffected(tx, eventId, { blockId }, 'shift_changed', {
        oldStartAt: block.startAt.toISOString(),
        oldEndAt: block.endAt.toISOString(),
      });
    }
  }, TX_OPTIONS);
}

export async function deleteBlock(eventId: number, blockId: number, confirm: boolean) {
  await loadBlock(eventId, blockId);
  const assigned = await countAssigned({ blockId });
  if (assigned > 0 && !confirm) {
    throw new AppError(409, 'BLOCK_HAS_ASSIGNMENTS', 'In diesem Schichtblock sind Plätze belegt oder angefragt.', { assigned });
  }
  await prisma.$transaction(async (tx) => {
    await notifyAffected(tx, eventId, { blockId }, 'shift_removed');
    await tx.shiftBlock.delete({ where: { id: blockId } });
  }, TX_OPTIONS);
}

// ---------- Gesamtplan ----------

/** Anwesenheit und Notizen sind nur für Admins und die zuständige Schichtleitung enthalten (gleiche Regel wie `setAttendance`). */
export async function getPlan(eventId: number, viewer: { personId: number | null; role: Role }) {
  const categories = await prisma.shiftCategory.findMany({
    where: { eventId },
    orderBy: [{ sortOrder: 'asc' }, { id: 'asc' }],
    include: {
      grids: {
        orderBy: [{ startAt: 'asc' }, { id: 'asc' }],
        include: {
          blocks: {
            orderBy: { startAt: 'asc' },
            include: { slots: { orderBy: { position: 'asc' }, include: { person: true } } },
          },
        },
      },
    },
  });
  const isMine = (personId: number | null) => personId !== null && personId === viewer.personId;
  const ledBlocks = new Map(
    categories.map((c) => [
      c.id,
      c.grids.flatMap((g) => g.blocks).filter((b) => b.slots.some((s) => s.isLead && s.status === 'confirmed' && isMine(s.personId))),
    ]),
  );
  return {
    meId: viewer.personId,
    categories: categories.map((c) => ({
      id: c.id,
      name: c.name,
      sortOrder: c.sortOrder,
      grids: c.grids.map((g) => ({
        id: g.id,
        startAt: g.startAt,
        endAt: g.endAt,
        slotMinutes: g.slotMinutes,
        seatsPerBlock: g.seatsPerBlock,
        leadSeats: g.leadSeats,
        remainder: g.remainder,
        blocks: g.blocks.map((b) => ({
          id: b.id,
          startAt: b.startAt,
          endAt: b.endAt,
          seatCount: b.seatCount,
          slots: b.slots.map((s) => {
            const canTrack =
              s.status === 'confirmed' &&
              (viewer.role === 'admin' ||
                (!s.isLead && !isMine(s.personId) && ledBlocks.get(c.id)!.some((led) => overlaps(led, b))));
            return {
              id: s.id,
              position: s.position,
              isLead: s.isLead,
              status: s.status,
              person: s.person ? { id: s.person.id, displayName: s.person.displayName } : null,
              // Fehlt, wenn der User die Anwesenheit dieses Platzes nicht erfassen darf
              ...(canTrack ? { attendance: { status: s.attendance, note: s.attendanceNote } } : {}),
            };
          }),
        })),
      })),
    })),
  };
}
