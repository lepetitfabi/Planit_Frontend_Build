import { describe, expect, it } from 'vitest';
import { outbox } from '../src/common/mail';
import { env } from '../src/config/env';
import { TEST_PASSWORD, api, createUser, prisma } from './helpers';

describe('Passwort zurücksetzen', () => {
  it('Link per Mail, neues Passwort setzt alle Sitzungen zurück, Link nur einmal', async () => {
    const user = await createUser('Rita Reset');
    const dbUser = await prisma.user.findUniqueOrThrow({ where: { id: user.id } });
    // Unbekannte Adresse: gleiche Antwort, keine Mail
    const before = outbox.length;
    await api().post('/api/v1/auth/password-reset/request').send({ email: 'niemand@example.org' }).expect(204);
    expect(outbox.length).toBe(before);

    await api().post('/api/v1/auth/password-reset/request').send({ email: dbUser.email }).expect(204);
    await new Promise((r) => setTimeout(r, 20));
    const mail = outbox.at(-1)!;
    expect(mail.to).toBe(dbUser.email);
    const token = /token=([\w-]+)/.exec(mail.text)![1];

    await api().post('/api/v1/auth/password-reset/confirm').send({ token, password: 'kurz' }).expect(400);
    await api().post('/api/v1/auth/password-reset/confirm').send({ token, password: 'ganz-neues-passwort' }).expect(204);
    await api().post('/api/v1/auth/password-reset/confirm').send({ token, password: 'noch-ein-passwort' }).expect(400);
    await api().post('/api/v1/auth/login').send({ email: dbUser.email, password: TEST_PASSWORD }).expect(401);
    await api().post('/api/v1/auth/login').send({ email: dbUser.email, password: 'ganz-neues-passwort' }).expect(200);
    expect(await prisma.refreshToken.count({ where: { userId: user.id, revokedAt: null } })).toBe(1);
  });
});

describe('Touren (gesehen pro Nutzer)', () => {
  it('speichert, listet und setzt zurück', async () => {
    const user = await createUser();
    await api().put('/api/v1/me/onboarding/page:dashboard').set(user.auth).expect(204);
    await api().put('/api/v1/me/onboarding/page:dashboard').set(user.auth).expect(204);
    await api().put('/api/v1/me/onboarding/action:grid-create').set(user.auth).expect(204);
    const seen = (await api().get('/api/v1/me/onboarding').set(user.auth).expect(200)).body.seen;
    expect(seen.map((s: { key: string }) => s.key)).toEqual(['page:dashboard', 'action:grid-create']);
    await api().delete('/api/v1/me/onboarding/page:dashboard').set(user.auth).expect(204);
    expect((await api().get('/api/v1/me/onboarding').set(user.auth)).body.seen).toHaveLength(1);
    await api().delete('/api/v1/me/onboarding').set(user.auth).expect(204);
    expect((await api().get('/api/v1/me/onboarding').set(user.auth)).body.seen).toHaveLength(0);
    await api().put('/api/v1/me/onboarding/ungültig%20key').set(user.auth).expect(400);
  });
});

describe('Feedback', () => {
  it('mit Account oder anonym, Kontext nur auf Wunsch, Liste nur für Entwickler, Ratenbegrenzung', async () => {
    const user = await createUser('Fritz Feedback');
    const dev = await createUser('Dora Dev');
    const devEmail = (await prisma.user.findUniqueOrThrow({ where: { id: dev.id } })).email;
    env.developerEmails.push(devEmail);
    try {
      const a = (await api().post('/api/v1/feedback').set(user.auth).send({ kind: 'bug', text: 'Button reagiert nicht', page: '/schichtplan' }).expect(201)).body;
      const b = (await api().post('/api/v1/feedback').set(user.auth).send({ kind: 'idea', text: 'Dunkles Design wäre toll', anonymous: true }).expect(201)).body;
      const rowA = await prisma.feedback.findUniqueOrThrow({ where: { id: a.id } });
      const rowB = await prisma.feedback.findUniqueOrThrow({ where: { id: b.id } });
      expect(rowA.userId).toBe(user.id);
      expect(rowA.context).toEqual({ page: '/schichtplan' });
      expect(rowB.userId).toBeNull();
      expect(rowB.context).toBeNull();

      await api().get('/api/v1/dev/feedback').set(user.auth).expect(403);
      const me = (await api().get('/api/v1/me').set(dev.auth).expect(200)).body.user;
      expect(me.isDeveloper).toBe(true);
      const list = (await api().get('/api/v1/dev/feedback?status=new').set(dev.auth).expect(200)).body;
      expect(list.items.some((f: { id: number }) => f.id === a.id)).toBe(true);
      await api().patch(`/api/v1/dev/feedback/${a.id}`).set(dev.auth).send({ status: 'done' }).expect(200);
      expect((await prisma.feedback.findUniqueOrThrow({ where: { id: a.id } })).status).toBe('done');

      await api().post('/api/v1/feedback').set(user.auth).send({ kind: 'other', text: 'kurz' }).expect(400);
      for (let i = 0; i < env.FEEDBACK_RATE_LIMIT_MAX - 3; i++) {
        await api().post('/api/v1/feedback').set(user.auth).send({ kind: 'other', text: `Noch etwas ${i}` }).expect(201);
      }
      const limited = await api().post('/api/v1/feedback').set(user.auth).send({ kind: 'other', text: 'Zu viel des Guten' }).expect(429);
      expect(limited.body.code).toBe('RATE_LIMITED');
    } finally {
      env.developerEmails.splice(env.developerEmails.indexOf(devEmail), 1);
    }
  });
});
