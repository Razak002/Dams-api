import { Hono } from 'hono'
import { handleFlutterwaveWebhook } from '../controllers/commerce/webhook.controller.js'

export const webhooksRouter = new Hono()

webhooksRouter.post('/flutterwave', handleFlutterwaveWebhook)
