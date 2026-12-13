import { Router, type Request } from 'express';
import { requireAuth } from '../../common/auth';
import { parseId } from '../../common/http';
import { loadMembership, requireModule } from '../../common/rbac';
import { sensitiveLimiter, userLimiter } from '../../common/rate-limit';
import { env } from '../../config/env';
import { subscribe, write } from './chat.hub';
import { createChannelSchema, messagesQuerySchema, readSchema, sendMessageSchema, settingsSchema, unsubscribeSchema } from './chat.schemas';
import * as chat from './chat.service';

// Eingehängt unter /events/:eventId/chat
export const chatRouter = Router({ mergeParams: true });
chatRouter.use(requireAuth, loadMembership, requireModule('chat'));

const viewer = (req: Request): chat.ChatViewer => ({
  eventId: req.membership!.eventId,
  userId: req.user!.id,
  role: req.membership!.role,
  personId: req.membership!.personId,
});
const channelId = (req: Request) => parseId((req.params as Record<string, string>).channelId, 'Kanal-ID');

chatRouter.get('/channels', async (req, res) => {
  res.json(await chat.listChannels(viewer(req)));
});

chatRouter.get('/unread', async (req, res) => {
  res.json({ total: await chat.unreadTotal(viewer(req)) });
});

chatRouter.post('/channels', async (req, res) => {
  const body = createChannelSchema.parse(req.body);
  res.status(201).json(await chat.createChannel(viewer(req), body));
});

chatRouter.get('/channels/:channelId/messages', async (req, res) => {
  res.json(await chat.listMessages(viewer(req), channelId(req), messagesQuerySchema.parse(req.query)));
});

chatRouter.post(
  '/channels/:channelId/messages',
  userLimiter(60 * 1000, env.CHAT_RATE_LIMIT_MAX, 'Zu viele Nachrichten in kurzer Zeit. Bitte kurz warten.'),
  async (req, res) => {
    const body = sendMessageSchema.parse(req.body);
    res.status(201).json(await chat.sendMessage(viewer(req), channelId(req), body.text));
  },
);

chatRouter.delete('/channels/:channelId/messages/:messageId', async (req, res) => {
  await chat.deleteMessage(viewer(req), channelId(req), parseId((req.params as Record<string, string>).messageId, 'Nachrichten-ID'));
  res.status(204).end();
});

chatRouter.post('/channels/:channelId/read', async (req, res) => {
  const body = readSchema.parse(req.body);
  await chat.markRead(viewer(req), channelId(req), body.messageId);
  res.status(204).end();
});

chatRouter.put('/channels/:channelId/settings', async (req, res) => {
  const body = settingsSchema.parse(req.body);
  res.json(await chat.updateSettings(viewer(req), channelId(req), body.emailNotify));
});

/**
 * Echtzeit (Server-Sent Events). Ereignisse: `ready`, `message` {channelId, messageId}, `deleted` {channelId, messageId}.
 * Nach einem Verbindungsabbruch lädt der Client Kanäle und Nachrichten neu und verbindet sich erneut.
 */
chatRouter.get('/stream', (req, res) => {
  const v = viewer(req);
  res.writeHead(200, {
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-cache, no-transform',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no',
  });
  res.flushHeaders();
  write(res, 'ready', { eventId: v.eventId });
  const unsubscribe = subscribe(v.eventId, { userId: v.userId, res, canSee: (id) => chat.canSee(v, id) });
  const heartbeat = setInterval(() => res.write(': ping\n\n'), 25_000);
  req.on('close', () => {
    clearInterval(heartbeat);
    unsubscribe();
  });
});

// Eingehängt unter /chat (ohne Event, ohne Anmeldung): Abmeldelink aus der Mail
export const chatPublicRouter = Router();
chatPublicRouter.post('/unsubscribe', sensitiveLimiter, async (req, res) => {
  const body = unsubscribeSchema.parse(req.body);
  res.json(await chat.unsubscribe(body.token));
});
