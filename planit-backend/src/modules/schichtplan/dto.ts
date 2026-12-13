import type { Prisma } from '@prisma/client';

export const slotInclude = {
  person: true,
  block: {
    include: {
      grid: { include: { category: true } },
      slots: { include: { person: true }, orderBy: { position: 'asc' } },
    },
  },
} satisfies Prisma.ShiftSlotInclude;

export type SlotWithContext = Prisma.ShiftSlotGetPayload<{ include: typeof slotInclude }>;

const personDto = (p: { id: number; displayName: string } | null) =>
  p ? { id: p.id, displayName: p.displayName } : null;

/** Ein Platz samt Schicht-Kontext und Team (alle Plätze des Blocks) für Dashboard-Karten. */
export function toSlotEntry(slot: SlotWithContext) {
  const { block } = slot;
  return {
    slotId: slot.id,
    blockId: block.id,
    category: { id: block.grid.category.id, name: block.grid.category.name },
    startAt: block.startAt,
    endAt: block.endAt,
    isLead: slot.isLead,
    status: slot.status,
    person: personDto(slot.person),
    team: block.slots.map((s) => ({
      slotId: s.id,
      position: s.position,
      isLead: s.isLead,
      status: s.status,
      person: personDto(s.person),
    })),
  };
}
