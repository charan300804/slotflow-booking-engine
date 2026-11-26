import { Router } from 'express';
import { WebhookSignatureError } from '../../core/errors';
import { asyncHandler, getRequestId, sendSuccess } from '../../core/http';
import { processRazorpayWebhook, processStripeWebhook } from './payments.service';

export function createWebhooksRouter(): Router {
  const router = Router();

  router.post(
    '/stripe',
    asyncHandler(async (req, res) => {
      if (!Buffer.isBuffer(req.body)) {
        throw new WebhookSignatureError('Webhook payload must be received as raw Buffer');
      }
      const result = await processStripeWebhook(req.body, req.headers, getRequestId(req, res));
      sendSuccess(res, result, 200);
    }),
  );

  router.post(
    '/razorpay',
    asyncHandler(async (req, res) => {
      if (!Buffer.isBuffer(req.body)) {
        throw new WebhookSignatureError('Webhook payload must be received as raw Buffer');
      }
      const result = await processRazorpayWebhook(req.body, req.headers, getRequestId(req, res));
      sendSuccess(res, result, 200);
    }),
  );

  return router;
}

export const webhooksRouter = createWebhooksRouter();
