/**
 * Email, sent through Cloudflare Email Service. The site has it once the
 * domain has been onboarded to Email Sending and the Worker is given a
 * `send_email` binding named EMAIL; until then nothing offers to send any.
 */
import type { Env } from './index'

interface Address {
  email: string
  name?: string
}

/** The part of the `send_email` binding the site uses. */
export interface Mailer {
  send(message: {
    to: string
    from: string | Address
    subject: string
    text: string
    html?: string
  }): Promise<{ messageId: string }>
}

export const mailReady = (env: Env): boolean => !!env.EMAIL

/** Sent from MAIL_FROM, or no-reply at the site's own domain. */
export async function sendMail(request: Request, env: Env, to: string, subject: string, text: string, html: string): Promise<void> {
  if (!env.EMAIL) throw new Error('Email is not set up')
  const from = env.MAIL_FROM || `no-reply@${new URL(request.url).hostname}`
  await env.EMAIL.send({ to, from: { email: from, name: 'Hydracast' }, subject, text, html })
}
