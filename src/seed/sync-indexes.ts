import 'dotenv/config'
import { connectDB, disconnectDB, hydrateEnv } from '../config/db.js'
import { Collection } from '../models/collection.model.js'
import { CustomOrder } from '../models/custom-order.model.js'
import { Enquiry } from '../models/enquiry.model.js'
import { NewsletterSubscriber } from '../models/newsletter.model.js'
import { Order } from '../models/order.model.js'
import { Product } from '../models/product.model.js'
import { RateLimit } from '../models/rate-limit.model.js'
import { ShippingSettings } from '../models/shipping-settings.model.js'
import { User } from '../models/user.model.js'

hydrateEnv(process.env)

// Production connects with autoIndex off, so schema indexes are only built by running this.
// createIndexes() adds missing indexes and never drops existing ones.
const MODELS = [
  Collection,
  CustomOrder,
  Enquiry,
  NewsletterSubscriber,
  Order,
  Product,
  RateLimit,
  ShippingSettings,
  User,
]

const run = async () => {
  await connectDB()
  for (const model of MODELS) {
    await model.createIndexes()
    console.log(`[Indexes] ${model.modelName}: ok`)
  }
}

run()
  .catch((err) => {
    console.error('[Indexes] Failed:', err)
    process.exitCode = 1
  })
  .finally(() => disconnectDB())
