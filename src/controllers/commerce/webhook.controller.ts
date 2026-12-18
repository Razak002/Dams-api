import type { Context } from 'hono'
import { settleBespokeDeposit } from '../../services/admin/admin-custom-order.service.js'
import { settlePaidOrder } from '../../services/commerce/checkout.service.js'
import { verifyFlutterwaveTransaction, verifyFlutterwaveWebhook } from '../../utils/flutterwave.js'

interface FlutterwaveWebhookPayload {
  event?: string
  data?: { id?: number; tx_ref?: string; status?: string }
}

export const handleFlutterwaveWebhook = async (c: Context) => {
  if (!verifyFlutterwaveWebhook(c.req.header('verif-hash'))) {
    return c.json({ status: 'error', message: 'Invalid webhook signature' }, 401)
  }

  let payload: FlutterwaveWebhookPayload
  try {
    payload = await c.req.json()
  } catch {
    return c.json({ status: 'error', message: 'Invalid JSON payload' }, 400)
  }

  const { event, data } = payload
  if (event === 'charge.completed' && data?.status === 'successful' && typeof data.tx_ref === 'string') {
    const reference = data.tx_ref

    // Re-verify with Flutterwave instead of trusting the payload's amount/status.
    // Throws on gateway/infrastructure errors so Flutterwave retries; business outcomes are logged and flagged.
    const tx = await verifyFlutterwaveTransaction(
      reference,
      typeof data.id === 'number' ? data.id : undefined
    )
    if (tx.status === 'successful') {
      if (reference.startsWith('BESPOKE-DEP-')) {
        await settleBespokeDeposit({ reference, amountKobo: tx.amountKobo, currency: tx.currency })
      } else {
        await settlePaidOrder({
          reference,
          amountKobo: tx.amountKobo,
          currency: tx.currency,
          source: 'FLUTTERWAVE_WEBHOOK',
        })
      }
    }
  }

  return c.json({ status: 'success', received: true })
}
