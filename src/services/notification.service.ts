import type { FulfilmentMethod, OrderStatus } from '../models/order.model.js'
import { escapeHtml, sendEmail } from '../utils/email.js'

interface NotifiableOrder {
  orderId: string
  status: string
  customerEmail: string
  customerName?: string | null
  fulfilmentMethod?: FulfilmentMethod | null
  shippingAddress?: { street?: string | null; city?: string | null; state?: string | null } | null
  subtotal: number
  shippingFee: number
  totalAmount: number
  trackingNote?: string | null
  dispatch?: { riderName?: string | null; riderPhone?: string | null; waybillNumber?: string | null } | null
}

type StatusMessage = { subject: string; body: string }

const PICKUP_LINE = 'Pickup at Abuja atelier'

const STATUS_MESSAGES: Record<FulfilmentMethod, Partial<Record<OrderStatus, StatusMessage>>> = {
  delivery: {
    IN_WORKSHOP: {
      subject: 'is being prepared',
      body: 'Your order is being inspected and prepared in our Abuja workshop.',
    },
    DISPATCHED: { subject: 'has been dispatched', body: 'Your order is on its way to you.' },
    DELIVERED: {
      subject: 'has been delivered',
      body: 'Your order has been delivered. Thank you for shopping with us.',
    },
    CANCELLED: {
      subject: 'has been cancelled',
      body: 'Your order has been cancelled. If you already paid, our team will contact you about your refund.',
    },
  },
  pickup: {
    IN_WORKSHOP: {
      subject: 'is being prepared',
      body: "Your order is being inspected and prepared in our Abuja workshop. We'll email you when it's ready to collect.",
    },
    READY_FOR_PICKUP: {
      subject: 'is ready for pickup',
      body: 'Your order is ready for pickup at our Abuja atelier. Please bring your order number when you collect it.',
    },
    DELIVERED: {
      subject: 'has been collected',
      body: 'Your order has been collected. Thank you for shopping with us.',
    },
    CANCELLED: {
      subject: 'has been cancelled',
      body: 'Your order has been cancelled. If you already paid, our team will contact you about your refund.',
    },
  },
}

const methodOf = (order: NotifiableOrder): FulfilmentMethod => order.fulfilmentMethod ?? 'delivery'

const formatNaira = (amount: number) =>
  `₦${amount.toLocaleString('en-NG', { minimumFractionDigits: 0, maximumFractionDigits: 2 })}`

const greeting = (order: NotifiableOrder) => `Hi ${order.customerName?.trim() || 'there'},`

const formatAddress = (order: NotifiableOrder) =>
  [order.shippingAddress?.street, order.shippingAddress?.city, order.shippingAddress?.state]
    .map((part) => part?.trim())
    .filter(Boolean)
    .join(', ')

const layout = (paragraphs: string[]) =>
  `<div style="font-family:Arial,sans-serif;font-size:15px;line-height:1.5;color:#222;max-width:560px">${paragraphs
    .map((p) => `<p>${p}</p>`)
    .join('')}</div>`

/** Plain-text lines describing how the order reaches the patron. Pickup: no address, no delivery fee. */
const fulfilmentLines = (order: NotifiableOrder): string[] => {
  if (methodOf(order) === 'pickup') return [PICKUP_LINE]
  const address = formatAddress(order)
  return [
    ...(address ? [`Delivery to: ${address}`] : []),
    `Delivery fee: ${order.shippingFee === 0 ? 'Free' : formatNaira(order.shippingFee)}`,
  ]
}

export const notifyOrderPaid = async (order: NotifiableOrder) => {
  const id = order.orderId
  const total = formatNaira(order.totalAmount)
  const pickup = methodOf(order) === 'pickup'
  const next = pickup
    ? "We'll email you when your order is ready to collect."
    : "We'll email you as your order moves along."
  const details = fulfilmentLines(order)

  await sendEmail({
    to: order.customerEmail,
    subject: `Payment confirmed for order ${id}`,
    text: [
      greeting(order),
      '',
      `We've received your payment of ${total} for order ${id}.`,
      '',
      ...details,
      '',
      next,
      '',
      'Thank you.',
    ].join('\n'),
    html: layout([
      escapeHtml(greeting(order)),
      `We've received your payment of <strong>${escapeHtml(total)}</strong> for order <strong>${escapeHtml(id)}</strong>.`,
      details.map(escapeHtml).join('<br>'),
      escapeHtml(next),
      'Thank you.',
    ]),
  })
}

export const notifyOrderStatusChanged = async (order: NotifiableOrder) => {
  const method = methodOf(order)
  const message = STATUS_MESSAGES[method][order.status as OrderStatus]
  if (!message) return

  const id = order.orderId
  const details: string[] = []
  const dispatch = order.dispatch
  if (method === 'delivery' && order.status === 'DISPATCHED' && dispatch) {
    if (dispatch.riderName) details.push(`Rider: ${dispatch.riderName}`)
    if (dispatch.riderPhone) details.push(`Rider phone: ${dispatch.riderPhone}`)
    if (dispatch.waybillNumber) details.push(`Waybill number: ${dispatch.waybillNumber}`)
  }
  if (order.trackingNote) details.push(`Note: ${order.trackingNote}`)

  await sendEmail({
    to: order.customerEmail,
    subject: `Your order ${id} ${message.subject}`,
    text: [greeting(order), '', `Order ${id}: ${message.body}`, ...(details.length ? ['', ...details] : [])].join('\n'),
    html: layout([
      escapeHtml(greeting(order)),
      `Order <strong>${escapeHtml(id)}</strong>: ${escapeHtml(message.body)}`,
      ...(details.length ? [details.map(escapeHtml).join('<br>')] : []),
    ]),
  })
}
