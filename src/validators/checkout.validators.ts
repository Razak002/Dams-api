import { z } from 'zod'
import { FULFILMENT_METHODS } from '../models/order.model.js'
import { cartItemInputSchema } from './cart.validators.js'

export const DELIVERY_NOTES_MAX = 500

const shippingAddressSchema = z.object({
  street: z.string().trim().max(250).optional(),
  city: z.string().trim().max(100).optional(),
  state: z.string().trim().max(100).optional(),
})

export const initializeCheckoutSchema = z
  .object({
    customerName: z.string().trim().min(1).max(120).optional(),
    customerEmail: z.email('Valid customerEmail is required').trim().toLowerCase(),
    customerPhone: z.string().trim().min(7).max(30).optional(),
    // Missing = 'delivery', so older site versions that don't send it keep working.
    fulfilmentMethod: z.enum(FULFILMENT_METHODS).default('delivery'),
    shippingAddress: shippingAddressSchema.optional(),
    deliveryNotes: z.string().trim().max(DELIVERY_NOTES_MAX).optional(),
    items: z.array(cartItemInputSchema).min(1, 'At least one item is required').max(50),
  })
  .superRefine((data, ctx) => {
    if (data.fulfilmentMethod !== 'delivery') return
    for (const field of ['street', 'city', 'state'] as const) {
      if (!data.shippingAddress?.[field]) {
        ctx.addIssue({
          code: 'custom',
          path: ['shippingAddress', field],
          message: `shippingAddress.${field} is required for delivery`,
        })
      }
    }
  })
  // Pickup orders ignore any address sent.
  .transform((data) =>
    data.fulfilmentMethod === 'pickup' ? { ...data, shippingAddress: undefined } : data
  )

export const verifyReferenceParamSchema = z.object({
  reference: z.string().trim().min(1, 'reference is required').max(120),
})

export const verifyPaymentQuerySchema = z.object({
  // Flutterwave appends `transaction_id` to the redirect URL; forwarding it pins the exact attempt.
  transaction_id: z.string().trim().regex(/^\d{1,20}$/, 'transaction_id must be numeric').optional(),
})

export type InitializeCheckoutInput = z.infer<typeof initializeCheckoutSchema>
