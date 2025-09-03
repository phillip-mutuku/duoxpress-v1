const express = require('express');
const router = express.Router();
const paymentService = require('../services/paymentService');
const logger = require('../utils/logger');

router.post('/stripe', express.raw({ type: 'application/json' }), async (req, res) => {
  try {
    const sig = req.headers['stripe-signature'];
    await paymentService.handleWebhook(req.body, sig);
    res.json({ received: true });
  } catch (error) {
    logger.error('Stripe webhook error:', error);
    res.status(400).json({ error: 'Webhook failed' });
  }
});

router.post('/paypal', express.json(), async (req, res) => {
  try {
    logger.info('PayPal webhook received:', req.body);
    res.json({ received: true });
  } catch (error) {
    logger.error('PayPal webhook error:', error);
    res.status(400).json({ error: 'Webhook failed' });
  }
});

module.exports = router;