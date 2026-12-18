import { Schema, model } from 'mongoose'

/** One document per client per fixed window, shared by every Node process and Worker isolate. */
const rateLimitSchema = new Schema(
  {
    _id: { type: String, required: true }, // `${keyPrefix}:${clientIp}:${windowStart}`
    count: { type: Number, required: true, default: 0 },
    expiresAt: { type: Date, required: true },
  },
  { versionKey: false }
)

// MongoDB deletes each window's document once it ends (the cron also sweeps, in case the index is missing).
rateLimitSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 })

export const RateLimit = model('RateLimit', rateLimitSchema)
