import 'dotenv/config'
import { connectDB, disconnectDB, hydrateEnv } from '../config/db.js'
import { Order } from '../models/order.model.js'

hydrateEnv(process.env)

// Each migration is idempotent: safe to run again on any database.
const MIGRATIONS: { name: string; run: () => Promise<string> }[] = [
  {
    name: 'orders: backfill fulfilmentMethod = delivery',
    run: async () => {
      const result = await Order.updateMany(
        { fulfilmentMethod: { $exists: false } },
        { $set: { fulfilmentMethod: 'delivery' } }
      )
      return `${result.modifiedCount} order(s) updated`
    },
  },
  {
    name: 'orders: backfill deliveryNotes = ""',
    run: async () => {
      const result = await Order.updateMany(
        { deliveryNotes: { $exists: false } },
        { $set: { deliveryNotes: '' } }
      )
      return `${result.modifiedCount} order(s) updated`
    },
  },
]

const run = async () => {
  await connectDB()
  for (const migration of MIGRATIONS) {
    console.log(`[Migrate] ${migration.name}: ${await migration.run()}`)
  }
}

run()
  .catch((err) => {
    console.error('[Migrate] Failed:', err)
    process.exitCode = 1
  })
  .finally(() => disconnectDB())
