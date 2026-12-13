import nodemailer, { type Transporter } from 'nodemailer';
import { env } from '../config/env';

export interface Mail {
  to: string | string[];
  subject: string;
  text: string;
}

/** In Tests und ohne SMTP: zuletzt „versendete“ Mails (nur im Speicher, für Tests). */
export const outbox: Mail[] = [];

let transporter: Transporter | null = null;
function smtp(): Transporter | null {
  if (!env.SMTP_HOST) return null;
  transporter ??= nodemailer.createTransport({
    host: env.SMTP_HOST,
    port: env.SMTP_PORT,
    secure: env.SMTP_SECURE === 'true',
    auth: env.SMTP_USER ? { user: env.SMTP_USER, pass: env.SMTP_PASS } : undefined,
  });
  return transporter;
}

/**
 * Mail versenden. Ohne SMTP-Zugang (Entwicklung, Tests) wird sie nur protokolliert; in Tests nicht einmal das.
 * Nur Klartext, keine personenbezogenen Inhalte über das Nötige hinaus.
 */
export async function sendMail(mail: Mail): Promise<void> {
  const t = smtp();
  if (!t) {
    outbox.push(mail);
    if (outbox.length > 100) outbox.shift();
    if (env.NODE_ENV === 'development') {
      console.log(`[Mail] An: ${[mail.to].flat().join(', ')}\n[Mail] Betreff: ${mail.subject}\n${mail.text}\n[Mail] ---`);
    } else if (env.NODE_ENV === 'production') {
      // Keine Adressen und keine Links (z. B. Passwort-Token) ins Produktionslog
      console.warn('[Mail] SMTP_HOST fehlt, Mail nicht versendet.');
    }
    return;
  }
  await t.sendMail({ from: env.MAIL_FROM, to: mail.to, subject: mail.subject, text: mail.text });
}

/** Versand ohne Warten (z. B. nach einer Transaktion); Fehler werden nur protokolliert. */
export function sendMailLater(mail: Mail): void {
  sendMail(mail).catch((err) => console.error('[Mail] Versand fehlgeschlagen:', err instanceof Error ? err.message : err));
}
