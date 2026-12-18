import type { OrderStatus } from '../models/order.model.js'
import { escapeHtml, sendEmail } from '../utils/email.js'

interface NotifiableOrder {
  orderId: string
  status: string
  customerEmail: string
  customerName?: string | null
  totalAmount: number
  trackingNote?: string | null
  dispatch?: { riderName?: string | null; riderPhone?: string | null; waybillNumber?: string | null } | null
}

const STATUS_MESSAGES: Partial<Record<OrderStatus, { subject: string; body: string }>> = {
  IN_WORKSHOP: {
    subject: 'is being prepared',
    body: 'Your order is being inspected and prepared in our Abuja workshop.',
  },
  DISPATCHED: {
    subject: 'has been dispatched',
    body: 'Your order is on its way to you.',
  },
  DELIVERED: {
    subject: 'has been delivered',
    body: 'Your order has been delivered. Thank you for shopping with us.',
  },
  CANCELLED: {
    subject: 'has been cancelled',
    body: 'Your order has been cancelled. If you already paid, our team will contact you about your refund.',
  },
}

const formatNaira = (amount: number) =>
  `₦${amount.toLocaleString('en-NG', { minimumFractionDigits: 0, maximumFractionDigits: 2 })}`

const greeting = (order: NotifiableOrder) => `Hi ${order.customerName?.trim() || 'there'},`

const layout = (paragraphs: string[]) =>
  `<div style="font-family:Arial,sans-serif;font-size:15px;line-height:1.5;color:#222;max-width:560px">${paragraphs
    .map((p) => `<p>${p}</p>`)
    .join('')}</div>`

export const notifyOrderPaid = async (order: NotifiableOrder) => {
  const id = order.orderId
  const total = formatNaira(order.totalAmount)
  await sendEmail({
    to: order.customerEmail,
    subject: `Payment confirmed for order ${id}`,
    text: `${greeting(order)}\n\nWe've received your payment of ${total} for order ${id}. We'll email you as your order moves along.\n\nThank you.`,
    html: layout([
      escapeHtml(greeting(order)),
      `We've received your payment of <strong>${escapeHtml(total)}</strong> for order <strong>${escapeHtml(id)}</strong>.`,
      `We'll email you as your order moves along.`,
      'Thank you.',
    ]),
  })
}

export const notifyOrderStatusChanged = async (order: NotifiableOrder) => {
  const message = STATUS_MESSAGES[order.status as OrderStatus]
  if (!message) return

  const id = order.orderId
  const details: string[] = []
  const dispatch = order.dispatch
  if (order.status === 'DISPATCHED' && dispatch) {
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
