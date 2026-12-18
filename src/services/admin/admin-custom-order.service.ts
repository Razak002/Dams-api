import { randomBytes } from 'node:crypto'
import type { QueryFilter } from 'mongoose'
import { CustomOrder, type ICustomOrder } from '../../models/custom-order.model.js'
import {
  initializeFlutterwavePayment,
  nairaToKobo,
  verifyFlutterwaveTransaction,
} from '../../utils/flutterwave.js'
import type {
  AdminListCustomOrdersQuery,
  AdminUpdateCustomOrderInput,
} from '../../validators/admin-custom-order.validators.js'

const escapeRegex = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

export const listAdminCustomOrders = async (query: AdminListCustomOrdersQuery) => {
  const { status, search, page, limit } = query
  const filter: QueryFilter<ICustomOrder> = {}

  if (status) filter.commissionStatus = status
  if (search) {
    const rx = new RegExp(escapeRegex(search), 'i')
    filter.$or = [
      { referenceId: rx },
      { fullName: rx },
      { email: rx },
      { phone: rx },
      { description: rx },
    ]
  }

  const [total, data] = await Promise.all([
    CustomOrder.countDocuments(filter),
    CustomOrder.find(filter)
      .sort({ createdAt: -1 })
      .skip((page - 1) * limit)
      .limit(limit),
  ])

  return {
    meta: { total, page, limit, totalPages: Math.ceil(total / limit) },
    data,
  }
}

export const getAdminCustomOrderById = async (id: string) => {
  return CustomOrder.findOne({ referenceId: id.trim().toUpperCase() })
}

export const updateAdminCustomOrder = async (
  id: string,
  input: AdminUpdateCustomOrderInput
) => {
  const order = await CustomOrder.findOne({ referenceId: id.trim().toUpperCase() })
  if (!order) return { state: 'not_found' as const }

  if (input.commissionStatus !== undefined) order.commissionStatus = input.commissionStatus
  if (input.workshopNotes !== undefined) order.workshopNotes = input.workshopNotes
  if (input.quotedPriceNGN !== undefined) order.quotedPriceNGN = input.quotedPriceNGN

  if (input.generateDepositLink) {
    if (!order.quotedPriceNGN || order.quotedPriceNGN <= 0) {
      return {
        state: 'bad_request' as const,
        status: 400 as const,
        message: 'quotedPriceNGN must be set before generating a deposit link',
      }
    }
    if (order.depositPaid) {
      return {
        state: 'bad_request' as const,
        status: 409 as const,
        message: 'Deposit has already been paid for this commission',
      }
    }

    const depositAmountNGN =
      input.depositAmountNGN ?? Math.round(order.quotedPriceNGN * 0.5)
    if (depositAmountNGN > order.quotedPriceNGN) {
      return {
        state: 'bad_request' as const,
        status: 400 as const,
        message: 'depositAmountNGN cannot exceed quotedPriceNGN',
      }
    }

    const shortId = order.referenceId.replace('BESPOKE-', '')
    const depositReference = `BESPOKE-DEP-${shortId}-${randomBytes(3).toString('hex').toUpperCase()}`

    try {
      const payment = await initializeFlutterwavePayment({
        email: order.email,
        amountNGN: depositAmountNGN,
        reference: depositReference,
        meta: { type: 'bespoke_deposit', referenceId: order.referenceId },
      })

      order.depositAmountNGN = depositAmountNGN
      order.depositReference = depositReference
      order.depositPaymentUrl = payment.paymentUrl
      order.depositPaid = false
      order.depositAttempts.push({ reference: depositReference, amountNGN: depositAmountNGN, createdAt: new Date() })
    } catch (err) {
      console.error(`[Bespoke] Flutterwave deposit init failed for ${order.referenceId}:`, err)
      return {
        state: 'bad_request' as const,
        status: 502 as const,
        message: 'Unable to initialize Flutterwave deposit link',
      }
    }
  }

  await order.save()
  return { state: 'updated' as const, data: order }
}

type CustomOrderDoc = NonNullable<Awaited<ReturnType<typeof CustomOrder.findOne>>>

const findByDepositReference = (reference: string) =>
  CustomOrder.findOne({
    $or: [{ depositReference: reference }, { 'depositAttempts.reference': reference }],
  })

/** Amount the link `reference` was issued for (falls back to the current link for pre-history orders). */
const expectedDepositNGN = (order: CustomOrderDoc, reference: string): number | null =>
  order.depositAttempts.find((a) => a.reference === reference)?.amountNGN ??
  (order.depositReference === reference ? (order.depositAmountNGN ?? null) : null)

export const settleBespokeDeposit = async (params: {
  reference: string
  amountKobo: number
  currency: string
}) => {
  const order = await findByDepositReference(params.reference)
  const expectedNGN = order ? expectedDepositNGN(order, params.reference) : null
  if (!order || expectedNGN == null) {
    console.error(`[Bespoke] Deposit payment for unknown reference ${params.reference}`)
    return { state: 'not_found' as const }
  }

  if (params.currency !== 'NGN' || params.amountKobo !== nairaToKobo(expectedNGN)) {
    await CustomOrder.updateOne({ _id: order._id }, { $set: { depositIssue: 'AMOUNT_MISMATCH' } })
    console.error(`[Bespoke] Deposit amount/currency mismatch on ${order.referenceId} (${params.reference})`)
    return { state: 'amount_mismatch' as const }
  }

  const updated = await CustomOrder.findOneAndUpdate(
    { _id: order._id, depositPaid: false },
    {
      $set: {
        depositPaid: true,
        depositPaidAt: new Date(),
        depositPaidReference: params.reference,
        // An older link may be the one paid; record what was actually paid.
        depositReference: params.reference,
        depositAmountNGN: expectedNGN,
      },
    },
    { new: true }
  )
  if (updated) {
    // Conditional on the live status (not the earlier read), so a concurrent admin change is never overwritten.
    const advanced = await CustomOrder.findOneAndUpdate(
      { _id: order._id, commissionStatus: 'QUOTED' },
      { $set: { commissionStatus: 'IN_PRODUCTION' } },
      { new: true }
    )
    return { state: 'settled' as const, order: advanced ?? updated }
  }

  // Already paid: a payment on a different link is a second charge the customer must be refunded.
  const current = (await CustomOrder.findById(order._id)) ?? order
  const paidReference = current.depositPaidReference ?? current.depositReference
  if (paidReference !== params.reference) {
    await CustomOrder.updateOne({ _id: order._id }, { $set: { depositIssue: 'DUPLICATE_PAYMENT' } })
    console.error(
      `[Bespoke] Duplicate deposit on ${order.referenceId}: ${params.reference} paid after ${paidReference}; refund required`
    )
  }
  return { state: 'settled' as const, order: current }
}

export const verifyBespokeDeposit = async (reference: string, transactionId?: string) => {
  const existing = await findByDepositReference(reference)
  if (!existing || expectedDepositNGN(existing, reference) == null) return { state: 'not_found' as const }

  const toReceipt = (order: typeof existing) => ({
    orderId: order.referenceId,
    reference,
    type: 'bespoke_deposit' as const,
    status: 'PAID' as const,
    commissionStatus: order.commissionStatus,
    fulfilmentIssue: null,
    items: [
      {
        productId: order.referenceId,
        slug: '',
        name: `Bespoke Commission Deposit (${order.preferredMaterial})`,
        size: order.size,
        colour: order.preferredMaterial,
        quantity: 1,
        priceAtPurchase: order.depositAmountNGN ?? 0,
      },
    ],
    subtotal: order.depositAmountNGN ?? 0,
    shippingFee: 0,
    totalAmount: order.depositAmountNGN ?? 0,
    timeline: [
      {
        stage: 'PAID',
        label: 'Bespoke Deposit Confirmed',
        completedAt: order.depositPaidAt ?? new Date(),
      },
    ],
  })

  const paidReference = existing.depositPaidReference ?? existing.depositReference
  if (existing.depositPaid && paidReference === reference) {
    return { state: 'settled' as const, data: toReceipt(existing) }
  }

  let tx: Awaited<ReturnType<typeof verifyFlutterwaveTransaction>>
  try {
    tx = await verifyFlutterwaveTransaction(reference, transactionId)
  } catch (err) {
    console.error(`[Bespoke] Flutterwave verify failed for ${existing.referenceId}:`, err)
    return { state: 'gateway_error' as const }
  }

  if (tx.status !== 'successful') return { state: 'unpaid' as const, paymentStatus: tx.status }

  const settled = await settleBespokeDeposit({
    reference,
    amountKobo: tx.amountKobo,
    currency: tx.currency,
  })
  if (settled.state !== 'settled') return settled

  return { state: 'settled' as const, data: toReceipt(settled.order) }
}
