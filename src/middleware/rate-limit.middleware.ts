import { createMiddleware } from 'hono/factory'
import { env } from '../config/db.js'
import { RateLimit } from '../models/rate-limit.model.js'
import { isDuplicateKeyError } from '../utils/ids.js'

interface RateLimitOptions {
  windowMs: number
  max: number
  keyPrefix: string
}

/** Atomically counts a hit in the shared store; returns the count for this window. */
const recordHit = async (id: string, expiresAt: Date): Promise<number> => {
  const hit = () =>
    RateLimit.findOneAndUpdate(
      { _id: id },
      { $inc: { count: 1 }, $setOnInsert: { expiresAt } },
      { upsert: true, new: true, lean: true }
    )

  try {
    return (await hit())!.count
  } catch (err) {
    // Two first hits can race on the upsert; the loser retries as a plain increment.
    if (!isDuplicateKeyError(err)) throw err
    return (await hit())!.count
  }
}

/** Fixed-window limiter backed by MongoDB, so limits hold across processes and Worker isolates. */
export const rateLimit = ({ windowMs, max, keyPrefix }: RateLimitOptions) =>
  createMiddleware(async (c, next) => {
    const cfIp = c.req.header('cf-connecting-ip')
    const forwardedFor = env.TRUST_PROXY
      ? c.req.header('x-forwarded-for')?.split(',')[0]?.trim() || c.req.header('x-real-ip')
      : undefined
    const clientIp = cfIp || forwardedFor || 'local'

    const now = Date.now()
    const windowStart = Math.floor(now / windowMs) * windowMs
    const resetAt = windowStart + windowMs

    let count: number
    try {
      count = await recordHit(`${keyPrefix}:${clientIp}:${windowStart}`, new Date(resetAt))
    } catch (err) {
      // Fail open: a store hiccup must not take checkout or login down.
      console.error(`[RateLimit] ${keyPrefix} store error; allowing request:`, err)
      await next()
      return
    }

    if (count > max) {
      c.header('Retry-After', String(Math.max(1, Math.ceil((resetAt - now) / 1000))))
      return c.json({ status: 'error', message: 'Too many requests, please try again later' }, 429)
    }

    await next()
  })

/** Removes ended windows; a fallback for when the TTL index has not been built. */
export const purgeExpiredRateLimits = async () => {
  const result = await RateLimit.deleteMany({ expiresAt: { $lt: new Date() } })
  return result.deletedCount
}
