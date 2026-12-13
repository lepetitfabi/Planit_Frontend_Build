import type { Response } from 'express';

/**
 * Echtzeit per Server-Sent Events: eine offene Verbindung pro Gerät und Event.
 * Jede Verbindung prüft selbst, ob sie einen Kanal sehen darf (`canSee`), damit nichts an Unbefugte geht.
 */
export interface Subscriber {
  userId: number;
  res: Response;
  canSee: (channelId: number) => Promise<boolean>;
}

const subscribers = new Map<number, Set<Subscriber>>();

export function subscribe(eventId: number, sub: Subscriber): () => void {
  let set = subscribers.get(eventId);
  if (!set) {
    set = new Set();
    subscribers.set(eventId, set);
  }
  set.add(sub);
  return () => {
    set!.delete(sub);
    if (set!.size === 0) subscribers.delete(eventId);
  };
}

export function write(res: Response, event: string, data: unknown): void {
  res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
}

/** An alle Verbindungen des Events, die den Kanal sehen dürfen. */
export async function publish(eventId: number, channelId: number, event: string, data: unknown): Promise<void> {
  const set = subscribers.get(eventId);
  if (!set) return;
  await Promise.all(
    [...set].map(async (sub) => {
      try {
        if (await sub.canSee(channelId)) write(sub.res, event, data);
      } catch {
        // Verbindung oder Prüfung fehlgeschlagen: die Verbindung räumt sich beim Schließen selbst auf
      }
    }),
  );
}

export function subscriberCount(eventId: number): number {
  return subscribers.get(eventId)?.size ?? 0;
}
