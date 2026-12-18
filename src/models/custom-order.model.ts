import { Schema, model, type InferSchemaType } from 'mongoose'

export const COMMISSION_STATUSES = [
  'NEW',
  'REVIEWING',
  'QUOTED',
  'IN_PRODUCTION',
  'READY_FOR_DISPATCH',
  'DELIVERED',
  'DECLINED',
] as const

export type CommissionStatus = (typeof COMMISSION_STATUSES)[number]

/** AMOUNT_MISMATCH: paid amount differs from the link's amount. DUPLICATE_PAYMENT: a second link was also paid (refund one). */
export const DEPOSIT_ISSUES = ['AMOUNT_MISMATCH', 'DUPLICATE_PAYMENT'] as const

const customOrderSchema = new Schema(
  {
    referenceId: { type: String, required: true, unique: true, immutable: true },
    commissionStatus: {
      type: String,
      enum: COMMISSION_STATUSES,
      default: 'NEW',
      index: true,
    },
    description: { type: String, required: true, trim: true },
    preferredMaterial: { type: String, required: true, trim: true },
    size: { type: Number, required: true, min: 37, max: 46 },
    budgetNGN: { type: Number, required: true, min: 20000 },
    quotedPriceNGN: { type: Number, min: 0, default: null },
    workshopNotes: { type: String, default: '' },
    locationState: { type: String, required: true, trim: true },
    locationCity: { type: String, required: true, trim: true },
    fullName: { type: String, required: true, trim: true },
    email: { type: String, required: true, trim: true, lowercase: true, index: true },
    phone: { type: String, required: true, trim: true, index: true },
    sampleImageName: { type: String, default: null },
    sampleImageUrl: { type: String, default: null },
    depositAmountNGN: { type: Number, min: 0, default: null },
    depositReference: { type: String, unique: true, sparse: true },
    depositPaymentUrl: { type: String, default: null },
    depositPaid: { type: Boolean, default: false },
    depositPaidAt: { type: Date, default: null },
    depositPaidReference: { type: String, default: null },
    // Every link ever issued stays payable at Flutterwave, so each is kept to match late payments.
    depositAttempts: {
      type: [
        new Schema(
          {
            reference: { type: String, required: true },
            amountNGN: { type: Number, required: true, min: 0 },
            createdAt: { type: Date, required: true, default: Date.now },
          },
          { _id: false }
        ),
      ],
      default: [],
    },
    depositIssue: {
      type: String,
      enum: DEPOSIT_ISSUES,
      default: null,
      index: true,
    },
  },
  {
    timestamps: true,
    toJSON: {
      transform: (_doc, ret: Record<string, unknown>) => {
        delete ret._id
        delete ret.__v
        return ret
      },
    },
  }
)

// Settlement looks payments up by any link ever issued, not only the current one.
// Not unique: references are random, and a unique multikey index would collide on orders with no attempts.
customOrderSchema.index({ 'depositAttempts.reference': 1 })

export type ICustomOrder = InferSchemaType<typeof customOrderSchema>
export const CustomOrder = model<ICustomOrder>('CustomOrder', customOrderSchema)
