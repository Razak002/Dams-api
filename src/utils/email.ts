import { Resend } from 'resend'
import { env } from '../config/db.js'

interface EmailMessage {
  to: string
  subject: string
  html: string
  text: string
}

let client: Resend | null = null
let clientKey: string | undefined

const getClient = (): Resend | null => {
  if (!env.RESEND_API_KEY) return null
  // Workers hydrate env per request, so rebuild the client if the key changes.
  if (!client || clientKey !== env.RESEND_API_KEY) {
    client = new Resend(env.RESEND_API_KEY)
    clientKey = env.RESEND_API_KEY
  }
  return client
}

export const escapeHtml = (value: string): string =>
  value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')

/** Sends an email via Resend. Never throws; returns whether the send succeeded. */
export const sendEmail = async (message: EmailMessage): Promise<boolean> => {
  const resend = getClient()
  if (!resend || !env.EMAIL_FROM) {
    console.info(`[Email] Not configured; skipped "${message.subject}" to ${message.to}`)
    return false
  }

  try {
    const { error } = await resend.emails.send({
      from: env.EMAIL_FROM,
      to: message.to,
      subject: message.subject,
      html: message.html,
      text: message.text,
    })
    if (error) {
      console.error(`[Email] Resend rejected "${message.subject}" to ${message.to}:`, error)
      return false
    }
    return true
  } catch (err) {
    console.error(`[Email] Failed to send "${message.subject}" to ${message.to}:`, err)
    return false
  }
}
