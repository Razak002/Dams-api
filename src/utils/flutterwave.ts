import { timingSafeEqual } from 'node:crypto'
import { env } from '../config/db.js'

const FLUTTERWAVE_BASE_URL = 'https://api.flutterwave.com/v3'

const getSecretKey = (): string => {
  if (!env.FLUTTERWAVE_SECRET_KEY) {
    throw new Error('FLUTTERWAVE_SECRET_KEY is not configured')
  }
  return env.FLUTTERWAVE_SECRET_KEY
}

interface FlutterwaveApiResponse<T> {
  status: 'success' | 'error'
  message: string
  data: T
}

/** Flutterwave amounts are in naira (major units); internal comparisons use integer kobo. */
export const nairaToKobo = (naira: number) => Math.round(naira * 100)

export const initializeFlutterwavePayment = async (params: {
  email: string
  name?: string
  phone?: string
  amountNGN: number
  reference: string
  meta?: Record<string, string>
}) => {
  const res = await fetch(`${FLUTTERWAVE_BASE_URL}/payments`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${getSecretKey()}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      tx_ref: params.reference,
      amount: params.amountNGN,
      currency: 'NGN',
      ...(env.FLUTTERWAVE_REDIRECT_URL ? { redirect_url: env.FLUTTERWAVE_REDIRECT_URL } : {}),
      customer: {
        email: params.email,
        ...(params.name ? { name: params.name } : {}),
        ...(params.phone ? { phonenumber: params.phone } : {}),
      },
      customizations: { title: 'DÁMS' },
      ...(params.meta ? { meta: params.meta } : {}),
    }),
  })

  const json = (await res.json()) as FlutterwaveApiResponse<{ link: string }>

  if (!res.ok || json.status !== 'success' || !json.data?.link) {
    throw new Error(json.message || 'Flutterwave initialization failed')
  }

  return { paymentUrl: json.data.link }
}

export interface VerifiedTransaction {
  /** Flutterwave's status: 'successful' when paid; 'not_found' when no attempt exists yet. */
  status: string
  amountKobo: number
  currency: string
}

/**
 * Verifies a payment with Flutterwave. Pass `transactionId` when known (webhook `data.id`, redirect
 * `transaction_id`): it pins the exact attempt, whereas a tx_ref can have several attempts (e.g. a
 * failed card then a successful transfer). The result is always checked against `reference`.
 */
export const verifyFlutterwaveTransaction = async (
  reference: string,
  transactionId?: string | number
): Promise<VerifiedTransaction> => {
  const url =
    transactionId !== undefined
      ? `${FLUTTERWAVE_BASE_URL}/transactions/${encodeURIComponent(String(transactionId))}/verify`
      : `${FLUTTERWAVE_BASE_URL}/transactions/verify_by_reference?tx_ref=${encodeURIComponent(reference)}`
  const res = await fetch(url, { headers: { Authorization: `Bearer ${getSecretKey()}` } })

  // 400/404 = Flutterwave has no such transaction (checkout opened but never attempted, or an unknown
  // transaction id). Decided by HTTP status, not message wording. 'not_found' never settles anything.
  // 401/403/5xx stay errors, so a bad key or an outage surfaces as a gateway failure.
  if (res.status === 400 || res.status === 404) {
    return { status: 'not_found', amountKobo: 0, currency: 'NGN' }
  }

  const json = (await res.json()) as FlutterwaveApiResponse<{
    status: string
    tx_ref: string
    amount: number
    currency: string
  } | null>

  if (!res.ok || json.status !== 'success' || !json.data) {
    throw new Error(json.message || `Flutterwave verification failed (HTTP ${res.status})`)
  }

  // Blocks reusing a successful transaction id from one order to settle another.
  if (json.data.tx_ref !== reference) {
    throw new Error(`Flutterwave transaction tx_ref ${json.data.tx_ref} does not match ${reference}`)
  }

  return {
    status: json.data.status,
    amountKobo: nairaToKobo(json.data.amount),
    currency: json.data.currency,
  }
}

/** Flutterwave sends the dashboard "secret hash" verbatim in the `verif-hash` header. */
export const verifyFlutterwaveWebhook = (verifHash: string | undefined): boolean => {
  if (!verifHash || !env.FLUTTERWAVE_WEBHOOK_HASH) return false
  const a = Buffer.from(env.FLUTTERWAVE_WEBHOOK_HASH, 'utf8')
  const b = Buffer.from(verifHash, 'utf8')
  return a.length === b.length && timingSafeEqual(a, b)
}
