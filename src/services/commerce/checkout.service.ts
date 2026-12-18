import mongoose from 'mongoose'
import { Order, PAID_ORDER_STATUSES } from '../../models/order.model.js'
import { generateOrderId, generatePaymentReference, isDuplicateKeyError } from '../../utils/ids.js'
import {
  initializeFlutterwavePayment,
  nairaToKobo,
  verifyFlutterwaveTransaction,
} from '../../utils/flutterwave.js'
import { normalizePhone } from '../../utils/phone.js'
import type { InitializeCheckoutInput } from '../../validators/checkout.validators.js'
import { verifyBespokeDeposit } from '../admin/admin-custom-order.service.js'
import { notifyOrderPaid } from '../notification.service.js'
import { buildOrderLines } from './order-lines.service.js'
import { resolveFulfilment } from './shipping.service.js'
import { deductStock, StockConflictError } from './stock.service.js'

const PENDING_ORDER_TTL_MS = 2 * 60 * 60 * 1000

type OrderDoc = NonNullable<Awaited<ReturnType<typeof Order.findOne>>>

const toReceipt = (order: OrderDoc) => ({
  orderId: order.orderId,
  reference: order.paymentReference,
  status: order.status,
  fulfilmentIssue: order.fulfilmentIssue ?? null,
  fulfilmentMethod: order.fulfilmentMethod,
  deliveryNotes: order.deliveryNotes,
  items: order.items,
  subtotal: order.subtotal,
  shippingFee: order.shippingFee,
  totalAmount: order.totalAmount,
  timeline: order.timeline,
})

const toCheckoutSummary = (order: OrderDoc) => ({
  orderId: order.orderId,
  reference: order.paymentReference,
  authorizationUrl: order.status === 'PENDING' ? order.authorizationUrl : null,
  fulfilmentMethod: order.fulfilmentMethod,
  subtotal: order.subtotal,
  shippingFee: order.shippingFee,
  totalAmount: order.totalAmount,
  status: order.status,
})

const isClaimable = (order: OrderDoc) =>
  order.status === 'PENDING' || (order.status === 'CANCELLED' && order.cancelReason === 'EXPIRED')

export const initializeCheckout = async (
  input: InitializeCheckoutInput,
  { userId, idempotencyKey }: { userId?: string; idempotencyKey?: string }
) => {
  const findReplay = () =>
    idempotencyKey ? Order.findOne({ idempotencyKey, customerEmail: input.customerEmail }) : null

  const replay = await findReplay()
  if (replay) return { ok: true as const, data: toCheckoutSummary(replay) }

  const built = await buildOrderLines(input.items, { activeOnly: true })
  if (!built.ok) return built

  const fulfilment = await resolveFulfilment(input.fulfilmentMethod, input.shippingAddress, built.subtotal)

  let order: OrderDoc
  try {
    order = await Order.create({
      orderId: generateOrderId(),
      paymentReference: generatePaymentReference('DAMS'),
      userId: userId ?? null,
      idempotencyKey,
      customerName: input.customerName ?? '',
      customerEmail: input.customerEmail,
      customerPhone: input.customerPhone ? normalizePhone(input.customerPhone) : '',
      fulfilmentMethod: input.fulfilmentMethod,
      shippingAddress: fulfilment.shippingAddress,
      deliveryNotes: input.deliveryNotes ?? '',
      items: built.lines,
      subtotal: built.subtotal,
      shippingFee: fulfilment.shippingFee,
      totalAmount: built.subtotal + fulfilment.shippingFee,
      status: 'PENDING',
      timeline: [{ stage: 'PENDING', label: 'Order Created', completedAt: new Date() }],
    })
  } catch (err) {
    const concurrent = isDuplicateKeyError(err) ? await findReplay() : null
    if (concurrent) return { ok: true as const, data: toCheckoutSummary(concurrent) }
    throw err
  }

  try {
    const payment = await initializeFlutterwavePayment({
      email: order.customerEmail,
      name: order.customerName || undefined,
      phone: order.customerPhone || undefined,
      amountNGN: order.totalAmount,
      reference: order.paymentReference,
      meta: { orderId: order.orderId },
    })
    order.authorizationUrl = payment.paymentUrl
    await order.save()
    return { ok: true as const, data: toCheckoutSummary(order) }
  } catch (err) {
    console.error(`[Checkout] Flutterwave initialization failed for ${order.orderId}:`, err)
    order.status = 'FAILED'
    order.timeline.push({ stage: 'FAILED', label: 'Payment initialization failed', completedAt: new Date() })
    await order.save()
    return {
      ok: false as const,
      status: 502 as const,
      message: 'Unable to initialize payment. Please try again shortly.',
    }
  }
}

export const settlePaidOrder = async (params: {
  reference: string
  amountKobo: number
  currency: string
  source: 'FLUTTERWAVE_VERIFY' | 'FLUTTERWAVE_WEBHOOK'
}) => {
  const order = await Order.findOne({ paymentReference: params.reference })
  if (!order) {
    console.error(`[Payments] ${params.source} for unknown reference ${params.reference}`)
    return { state: 'not_found' as const }
  }

  const logEntry = {
    event: params.source,
    reference: params.reference,
    amount: params.amountKobo / 100,
    recordedAt: new Date(),
  }

  if (params.currency !== 'NGN' || params.amountKobo !== nairaToKobo(order.totalAmount)) {
    await Order.updateOne(
      { _id: order._id },
      {
        $set: { fulfilmentIssue: 'AMOUNT_MISMATCH' },
        $push: { paymentLog: { ...logEntry, event: `${params.source}_AMOUNT_MISMATCH` } },
      }
    )
    console.error(`[Payments] Amount/currency mismatch on ${order.orderId}`)
    return { state: 'amount_mismatch' as const }
  }

  if (PAID_ORDER_STATUSES.includes(order.status)) return { state: 'settled' as const, order }

  if (!isClaimable(order)) {
    await Order.updateOne(
      { _id: order._id },
      { $set: { fulfilmentIssue: 'PAID_AFTER_CANCEL' }, $push: { paymentLog: logEntry } }
    )
    console.error(`[Payments] Payment received for ${order.status} order ${order.orderId}; refund required`)
    return { state: 'not_payable' as const, order }
  }

  const claimFilter = { _id: order._id, status: order.status, cancelReason: order.cancelReason }
  const paidTimeline = { stage: 'PAID', label: 'Payment Confirmed', completedAt: new Date() }

  try {
    let claimed: OrderDoc | null = null
    await mongoose.connection.transaction(async (session) => {
      claimed = await Order.findOneAndUpdate(
        claimFilter,
        {
          $set: { status: 'PAID', stockDeducted: true, cancelReason: null },
          $push: { timeline: paidTimeline, paymentLog: logEntry },
        },
        { new: true, session }
      )
      if (claimed) await deductStock(claimed.items, session)
    })

    if (!claimed) {
      const current = await Order.findById(order._id)
      return { state: 'settled' as const, order: current ?? order }
    }

    // Awaited so Workers don't cancel the send after the response; it never throws.
    await notifyOrderPaid(claimed)
    return { state: 'settled' as const, order: claimed as OrderDoc }
  } catch (err) {
    if (!(err instanceof StockConflictError)) throw err

    const flagged = await Order.findOneAndUpdate(
      claimFilter,
      {
        $set: { status: 'PAID', fulfilmentIssue: 'STOCK_CONFLICT', stockDeducted: false, cancelReason: null },
        $push: { timeline: paidTimeline, paymentLog: logEntry },
      },
      { new: true }
    )
    console.error(`[Payments] ${err.message} on paid order ${order.orderId}; manual resolution required`)
    return { state: 'settled' as const, order: flagged ?? order }
  }
}

export const verifyOrderPayment = async (reference: string, transactionId?: string) => {
  if (reference.startsWith('BESPOKE-DEP-')) {
    return verifyBespokeDeposit(reference, transactionId)
  }

  const order = await Order.findOne({ paymentReference: reference })
  if (!order) return { state: 'not_found' as const }
  if (!isClaimable(order)) return { state: 'settled' as const, data: toReceipt(order) }

  let tx: Awaited<ReturnType<typeof verifyFlutterwaveTransaction>>
  try {
    tx = await verifyFlutterwaveTransaction(reference, transactionId)
  } catch (err) {
    console.error(`[Payments] Flutterwave verify failed for ${order.orderId}:`, err)
    return { state: 'gateway_error' as const }
  }

  if (tx.status !== 'successful') return { state: 'unpaid' as const, paymentStatus: tx.status }

  const result = await settlePaidOrder({
    reference,
    amountKobo: tx.amountKobo,
    currency: tx.currency,
    source: 'FLUTTERWAVE_VERIFY',
  })

  if (result.state === 'settled' || result.state === 'not_payable') {
    return { state: 'settled' as const, data: toReceipt(result.order) }
  }
  return result
}

export const expireStalePendingOrders = async () => {
  const cutoff = new Date(Date.now() - PENDING_ORDER_TTL_MS)
  const result = await Order.updateMany(
    { status: 'PENDING', createdAt: { $lt: cutoff } },
    {
      $set: { status: 'CANCELLED', cancelReason: 'EXPIRED', authorizationUrl: null },
      $push: { timeline: { stage: 'CANCELLED', label: 'Payment window expired', completedAt: new Date() } },
    }
  )
  return result.modifiedCount
}
