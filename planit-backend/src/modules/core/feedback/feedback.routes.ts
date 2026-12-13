import { Router, type RequestHandler } from 'express';
import { requireAuth } from '../../../common/auth';
import { AppError } from '../../../common/errors';
import { parseId } from '../../../common/http';
import { prisma } from '../../../common/prisma';
import { userLimiter } from '../../../common/rate-limit';
import { env } from '../../../config/env';
import { createFeedbackSchema, listFeedbackQuerySchema, updateFeedbackSchema } from './feedback.schemas';
import * as feedback from './feedback.service';

// Eingehängt unter /feedback
export const feedbackRouter = Router();
feedbackRouter.use(requireAuth);

feedbackRouter.post(
  '/',
  userLimiter(60 * 60 * 1000, env.FEEDBACK_RATE_LIMIT_MAX, 'Du hast gerade viel Feedback gesendet. Bitte versuche es später erneut.'),
  async (req, res) => {
    const body = createFeedbackSchema.parse(req.body);
    res.status(201).json(await feedback.createFeedback(req.user!.id, body));
  },
);

/** Plattform-Rolle „Entwickler“ über DEVELOPER_EMAILS */
const requireDeveloper: RequestHandler = async (req, _res, next) => {
  const user = await prisma.user.findUnique({ where: { id: req.user!.id }, select: { email: true } });
  if (!user || !feedback.isDeveloper(user.email)) throw new AppError(403, 'FORBIDDEN', 'Nur für Entwickler.');
  next();
};

// Eingehängt unter /dev/feedback
export const developerFeedbackRouter = Router();
developerFeedbackRouter.use(requireAuth, requireDeveloper);

developerFeedbackRouter.get('/', async (req, res) => {
  res.json(await feedback.listFeedback(listFeedbackQuerySchema.parse(req.query)));
});

developerFeedbackRouter.patch('/:id', async (req, res) => {
  const body = updateFeedbackSchema.parse(req.body);
  res.json(await feedback.updateFeedback(parseId(req.params.id, 'Feedback-ID'), body.status));
});
