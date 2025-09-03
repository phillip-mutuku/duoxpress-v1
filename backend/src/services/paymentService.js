const stripe = require('stripe')(process.env.STRIPE_SECRET_KEY);
const logger = require('../utils/logger');
const { executeQuery, update } = require('../config/database');

/**
 * Payment Service
 * Handles payment processing using Stripe
 * Can be extended to support multiple payment providers
 */

// Create payment intent
const createPaymentIntent = async (orderData) => {
  try {
    const { amount, currency = 'usd', orderId, customerId, metadata = {} } = orderData;

    const paymentIntent = await stripe.paymentIntents.create({
      amount: Math.round(amount * 100), // Convert to cents
      currency: currency.toLowerCase(),
      automatic_payment_methods: {
        enabled: true,
      },
      metadata: {
        orderId: orderId.toString(),
        customerId: customerId?.toString(),
        ...metadata
      },
      description: `Order #${orderId}`,
    });

    logger.logPayment('payment_intent_created', orderId, amount, currency, 'stripe', true, {
      paymentIntentId: paymentIntent.id,
      clientSecret: paymentIntent.client_secret
    });

    return {
      paymentIntentId: paymentIntent.id,
      clientSecret: paymentIntent.client_secret,
      status: paymentIntent.status
    };

  } catch (error) {
    logger.logPayment('payment_intent_failed', orderData.orderId, orderData.amount, orderData.currency, 'stripe', false, {
      error: error.message
    });
    throw new Error(`Payment intent creation failed: ${error.message}`);
  }
};

// Confirm payment
const confirmPayment = async (paymentIntentId, paymentMethodId = null) => {
  try {
    const confirmationData = {};
    
    if (paymentMethodId) {
      confirmationData.payment_method = paymentMethodId;
    }

    const paymentIntent = await stripe.paymentIntents.confirm(
      paymentIntentId,
      confirmationData
    );

    const orderId = paymentIntent.metadata.orderId;

    if (paymentIntent.status === 'succeeded') {
      logger.logPayment('payment_confirmed', orderId, paymentIntent.amount / 100, paymentIntent.currency, 'stripe', true, {
        paymentIntentId,
        transactionId: paymentIntent.charges.data[0]?.id
      });

      // Update order payment status
      await update('orders', orderId, {
        payment_status: 'paid',
        payment_reference: paymentIntent.charges.data[0]?.id || paymentIntentId,
        status: 'processing'
      });

      return {
        success: true,
        status: paymentIntent.status,
        transactionId: paymentIntent.charges.data[0]?.id
      };
    } else {
      logger.logPayment('payment_failed', orderId, paymentIntent.amount / 100, paymentIntent.currency, 'stripe', false, {
        status: paymentIntent.status,
        lastPaymentError: paymentIntent.last_payment_error
      });

      return {
        success: false,
        status: paymentIntent.status,
        error: paymentIntent.last_payment_error?.message
      };
    }

  } catch (error) {
    logger.logPayment('payment_confirmation_failed', null, null, null, 'stripe', false, {
      paymentIntentId,
      error: error.message
    });
    throw new Error(`Payment confirmation failed: ${error.message}`);
  }
};

// Process refund
const processRefund = async (chargeId, amount = null, reason = 'requested_by_customer') => {
  try {
    const refundData = {
      charge: chargeId,
      reason
    };

    if (amount) {
      refundData.amount = Math.round(amount * 100); // Convert to cents
    }

    const refund = await stripe.refunds.create(refundData);

    logger.logPayment('refund_processed', null, refund.amount / 100, refund.currency, 'stripe', true, {
      refundId: refund.id,
      chargeId,
      reason
    });

    return {
      success: true,
      refundId: refund.id,
      amount: refund.amount / 100,
      status: refund.status
    };

  } catch (error) {
    logger.logPayment('refund_failed', null, amount, null, 'stripe', false, {
      chargeId,
      error: error.message
    });
    throw new Error(`Refund processing failed: ${error.message}`);
  }
};

// Create customer in Stripe
const createCustomer = async (customerData) => {
  try {
    const { email, name, phone, metadata = {} } = customerData;

    const customer = await stripe.customers.create({
      email,
      name,
      phone,
      metadata
    });

    logger.info('Stripe customer created:', {
      customerId: customer.id,
      email
    });

    return {
      customerId: customer.id,
      email: customer.email
    };

  } catch (error) {
    logger.error('Customer creation failed:', error);
    throw new Error(`Customer creation failed: ${error.message}`);
  }
};

// Save payment method for future use
const savePaymentMethod = async (customerId, paymentMethodId) => {
  try {
    await stripe.paymentMethods.attach(paymentMethodId, {
      customer: customerId,
    });

    logger.info('Payment method saved:', {
      customerId,
      paymentMethodId
    });

    return { success: true };

  } catch (error) {
    logger.error('Save payment method failed:', error);
    throw new Error(`Save payment method failed: ${error.message}`);
  }
};

// Get customer payment methods
const getCustomerPaymentMethods = async (customerId) => {
  try {
    const paymentMethods = await stripe.paymentMethods.list({
      customer: customerId,
      type: 'card',
    });

    return paymentMethods.data.map(pm => ({
      id: pm.id,
      type: pm.type,
      card: pm.card ? {
        brand: pm.card.brand,
        last4: pm.card.last4,
        expMonth: pm.card.exp_month,
        expYear: pm.card.exp_year
      } : null,
      created: pm.created
    }));

  } catch (error) {
    logger.error('Get payment methods failed:', error);
    throw new Error(`Get payment methods failed: ${error.message}`);
  }
};

// Delete payment method
const deletePaymentMethod = async (paymentMethodId) => {
  try {
    await stripe.paymentMethods.detach(paymentMethodId);

    logger.info('Payment method deleted:', { paymentMethodId });

    return { success: true };

  } catch (error) {
    logger.error('Delete payment method failed:', error);
    throw new Error(`Delete payment method failed: ${error.message}`);
  }
};

// Handle webhook events
const handleWebhook = async (event, signature) => {
  try {
    // Verify webhook signature
    const webhookSecret = process.env.STRIPE_WEBHOOK_SECRET;
    
    if (webhookSecret) {
      try {
        stripe.webhooks.constructEvent(event, signature, webhookSecret);
      } catch (err) {
        logger.error('Webhook signature verification failed:', err);
        throw new Error('Webhook signature verification failed');
      }
    }

    const eventData = typeof event === 'string' ? JSON.parse(event) : event;

    logger.info('Webhook event received:', {
      type: eventData.type,
      id: eventData.id
    });

    switch (eventData.type) {
      case 'payment_intent.succeeded':
        await handlePaymentSucceeded(eventData.data.object);
        break;

      case 'payment_intent.payment_failed':
        await handlePaymentFailed(eventData.data.object);
        break;

      case 'charge.dispute.created':
        await handleChargeDispute(eventData.data.object);
        break;

      case 'invoice.payment_succeeded':
        await handleInvoicePaymentSucceeded(eventData.data.object);
        break;

      case 'customer.subscription.deleted':
        await handleSubscriptionDeleted(eventData.data.object);
        break;

      default:
        logger.info('Unhandled webhook event type:', eventData.type);
    }

    return { received: true };

  } catch (error) {
    logger.error('Webhook handling failed:', error);
    throw error;
  }
};

// Handle successful payment
const handlePaymentSucceeded = async (paymentIntent) => {
  try {
    const orderId = paymentIntent.metadata.orderId;
    
    if (orderId) {
      await update('orders', orderId, {
        payment_status: 'paid',
        payment_reference: paymentIntent.charges.data[0]?.id || paymentIntent.id,
        status: 'processing'
      });

      logger.logPayment('webhook_payment_succeeded', orderId, paymentIntent.amount / 100, paymentIntent.currency, 'stripe', true, {
        paymentIntentId: paymentIntent.id
      });
    }

  } catch (error) {
    logger.error('Handle payment succeeded failed:', error);
  }
};

// Handle failed payment
const handlePaymentFailed = async (paymentIntent) => {
  try {
    const orderId = paymentIntent.metadata.orderId;
    
    if (orderId) {
      await update('orders', orderId, {
        payment_status: 'failed'
      });

      logger.logPayment('webhook_payment_failed', orderId, paymentIntent.amount / 100, paymentIntent.currency, 'stripe', false, {
        paymentIntentId: paymentIntent.id,
        error: paymentIntent.last_payment_error?.message
      });
    }

  } catch (error) {
    logger.error('Handle payment failed failed:', error);
  }
};

// Handle charge dispute
const handleChargeDispute = async (dispute) => {
  try {
    const charge = await stripe.charges.retrieve(dispute.charge);
    const paymentIntent = await stripe.paymentIntents.retrieve(charge.payment_intent);
    const orderId = paymentIntent.metadata.orderId;

    if (orderId) {
      // Log the dispute
      logger.logPayment('dispute_created', orderId, dispute.amount / 100, dispute.currency, 'stripe', false, {
        disputeId: dispute.id,
        reason: dispute.reason,
        status: dispute.status
      });

      // You might want to notify administrators about the dispute
      // await notifyAdminOfDispute(orderId, dispute);
    }

  } catch (error) {
    logger.error('Handle charge dispute failed:', error);
  }
};

// Handle invoice payment succeeded (for subscriptions)
const handleInvoicePaymentSucceeded = async (invoice) => {
  try {
    logger.logPayment('invoice_payment_succeeded', null, invoice.amount_paid / 100, invoice.currency, 'stripe', true, {
      invoiceId: invoice.id,
      subscriptionId: invoice.subscription
    });

  } catch (error) {
    logger.error('Handle invoice payment succeeded failed:', error);
  }
};

// Handle subscription deleted
const handleSubscriptionDeleted = async (subscription) => {
  try {
    logger.info('Subscription deleted:', {
      subscriptionId: subscription.id,
      customerId: subscription.customer
    });

  } catch (error) {
    logger.error('Handle subscription deleted failed:', error);
  }
};

// Get payment analytics
const getPaymentAnalytics = async (startDate, endDate) => {
  try {
    const query = `
      SELECT 
        DATE(created_at) as date,
        COUNT(*) as total_transactions,
        SUM(CASE WHEN payment_status = 'paid' THEN 1 ELSE 0 END) as successful_payments,
        SUM(CASE WHEN payment_status = 'failed' THEN 1 ELSE 0 END) as failed_payments,
        SUM(CASE WHEN payment_status = 'paid' THEN total_amount ELSE 0 END) as total_revenue,
        AVG(CASE WHEN payment_status = 'paid' THEN total_amount ELSE NULL END) as avg_transaction_value
      FROM orders
      WHERE created_at BETWEEN ? AND ?
      GROUP BY DATE(created_at)
      ORDER BY date DESC
    `;

    const analytics = await executeQuery(query, [startDate, endDate]);

    return analytics.map(row => ({
      date: row.date,
      totalTransactions: row.total_transactions,
      successfulPayments: row.successful_payments,
      failedPayments: row.failed_payments,
      successRate: row.total_transactions > 0 ? 
        ((row.successful_payments / row.total_transactions) * 100).toFixed(2) : 0,
      totalRevenue: parseFloat(row.total_revenue) || 0,
      avgTransactionValue: parseFloat(row.avg_transaction_value) || 0
    }));

  } catch (error) {
    logger.error('Get payment analytics failed:', error);
    throw new Error(`Payment analytics failed: ${// Continuing from: throw new Error(`Payment analytics failed: ${
        error.message}`);
      }
    };
    
    // Calculate processing fees
    const calculateProcessingFees = async (amount, paymentMethod = 'card') => {
      try {
        // Stripe fees (as of 2024 - should be configurable)
        const fees = {
          card: 0.029, // 2.9% + $0.30
          fixedFee: 0.30
        };
    
        const percentageFee = amount * fees.card;
        const totalFee = percentageFee + fees.fixedFee;
    
        return {
          amount,
          percentageFee: parseFloat(percentageFee.toFixed(2)),
          fixedFee: fees.fixedFee,
          totalFee: parseFloat(totalFee.toFixed(2)),
          netAmount: parseFloat((amount - totalFee).toFixed(2))
        };
    
      } catch (error) {
        logger.error('Calculate processing fees failed:', error);
        throw new Error(`Fee calculation failed: ${error.message}`);
      }
    };
    
    // Get payment method details
    const getPaymentMethodDetails = async (paymentMethodId) => {
      try {
        const paymentMethod = await stripe.paymentMethods.retrieve(paymentMethodId);
    
        return {
          id: paymentMethod.id,
          type: paymentMethod.type,
          card: paymentMethod.card ? {
            brand: paymentMethod.card.brand,
            last4: paymentMethod.card.last4,
            expMonth: paymentMethod.card.exp_month,
            expYear: paymentMethod.card.exp_year,
            funding: paymentMethod.card.funding,
            country: paymentMethod.card.country
          } : null,
          billingDetails: paymentMethod.billing_details,
          created: paymentMethod.created
        };
    
      } catch (error) {
        logger.error('Get payment method details failed:', error);
        throw new Error(`Get payment method details failed: ${error.message}`);
      }
    };
    
    // Create setup intent for saving payment methods
    const createSetupIntent = async (customerId, paymentMethodTypes = ['card']) => {
      try {
        const setupIntent = await stripe.setupIntents.create({
          customer: customerId,
          payment_method_types: paymentMethodTypes,
          usage: 'off_session'
        });
    
        return {
          setupIntentId: setupIntent.id,
          clientSecret: setupIntent.client_secret,
          status: setupIntent.status
        };
    
      } catch (error) {
        logger.error('Create setup intent failed:', error);
        throw new Error(`Setup intent creation failed: ${error.message}`);
      }
    };
    
    // Validate payment method
    const validatePaymentMethod = async (paymentMethodId) => {
      try {
        const paymentMethod = await stripe.paymentMethods.retrieve(paymentMethodId);
        
        // Check if payment method is valid and not expired
        if (paymentMethod.card) {
          const currentYear = new Date().getFullYear();
          const currentMonth = new Date().getMonth() + 1;
          
          if (paymentMethod.card.exp_year < currentYear || 
              (paymentMethod.card.exp_year === currentYear && paymentMethod.card.exp_month < currentMonth)) {
            return { valid: false, reason: 'Card has expired' };
          }
        }
    
        return { valid: true, paymentMethod };
    
      } catch (error) {
        logger.error('Validate payment method failed:', error);
        return { valid: false, reason: error.message };
      }
    };
    
    // Process recurring payment
    const processRecurringPayment = async (customerId, paymentMethodId, amount, currency = 'usd', description = '') => {
      try {
        const paymentIntent = await stripe.paymentIntents.create({
          amount: Math.round(amount * 100),
          currency: currency.toLowerCase(),
          customer: customerId,
          payment_method: paymentMethodId,
          confirmation_method: 'manual',
          confirm: true,
          off_session: true,
          description
        });
    
        if (paymentIntent.status === 'succeeded') {
          return {
            success: true,
            paymentIntentId: paymentIntent.id,
            transactionId: paymentIntent.charges.data[0]?.id
          };
        } else {
          return {
            success: false,
            status: paymentIntent.status,
            error: paymentIntent.last_payment_error?.message
          };
        }
    
      } catch (error) {
        logger.error('Process recurring payment failed:', error);
        throw new Error(`Recurring payment failed: ${error.message}`);
      }
    };
    
    // Generate payment report
    const generatePaymentReport = async (startDate, endDate, format = 'json') => {
      try {
        const query = `
          SELECT 
            o.id,
            o.order_number,
            o.payment_status,
            o.payment_method,
            o.payment_reference,
            o.total_amount,
            o.currency,
            o.created_at,
            CONCAT(u.first_name, ' ', u.last_name) as customer_name,
            u.email as customer_email
          FROM orders o
          JOIN users u ON o.user_id = u.id
          WHERE o.created_at BETWEEN ? AND ?
          AND o.payment_status IN ('paid', 'failed', 'refunded')
          ORDER BY o.created_at DESC
        `;
    
        const payments = await executeQuery(query, [startDate, endDate]);
    
        if (format === 'csv') {
          return generateCSVReport(payments);
        }
    
        return {
          reportPeriod: { startDate, endDate },
          totalPayments: payments.length,
          totalRevenue: payments
            .filter(p => p.payment_status === 'paid')
            .reduce((sum, p) => sum + parseFloat(p.total_amount), 0),
          payments: payments.map(payment => ({
            orderId: payment.id,
            orderNumber: payment.order_number,
            paymentStatus: payment.payment_status,
            paymentMethod: payment.payment_method,
            paymentReference: payment.payment_reference,
            amount: parseFloat(payment.total_amount),
            currency: payment.currency,
            customerName: payment.customer_name,
            customerEmail: payment.customer_email,
            createdAt: payment.created_at
          }))
        };
    
      } catch (error) {
        logger.error('Generate payment report failed:', error);
        throw new Error(`Payment report generation failed: ${error.message}`);
      }
    };
    
    // Generate CSV report
    const generateCSVReport = (payments) => {
      const headers = [
        'Order ID',
        'Order Number',
        'Payment Status',
        'Payment Method',
        'Payment Reference',
        'Amount',
        'Currency',
        'Customer Name',
        'Customer Email',
        'Created At'
      ];
    
      const rows = payments.map(payment => [
        payment.id,
        payment.order_number,
        payment.payment_status,
        payment.payment_method,
        payment.payment_reference,
        payment.total_amount,
        payment.currency,
        payment.customer_name,
        payment.customer_email,
        payment.created_at
      ]);
    
      const csvContent = [headers, ...rows]
        .map(row => row.map(field => `"${field}"`).join(','))
        .join('\n');
    
      return csvContent;
    };
    
    // Handle failed payment retry
    const retryFailedPayment = async (orderId, paymentMethodId = null) => {
      try {
        // Get order details
        const order = await executeQuery(
          'SELECT * FROM orders WHERE id = ? AND payment_status = "failed"',
          [orderId]
        );
    
        if (!order.length) {
          throw new Error('Order not found or payment not failed');
        }
    
        const orderData = order[0];
    
        // Create new payment intent
        const paymentIntentData = {
          amount: orderData.total_amount,
          currency: orderData.currency,
          orderId: orderData.id,
          customerId: orderData.user_id,
          metadata: {
            retryAttempt: 'true',
            originalOrderId: orderData.id
          }
        };
    
        if (paymentMethodId) {
          paymentIntentData.paymentMethodId = paymentMethodId;
        }
    
        const result = await createPaymentIntent(paymentIntentData);
    
        logger.logPayment('payment_retry', orderId, orderData.total_amount, orderData.currency, 'stripe', true, {
          newPaymentIntentId: result.paymentIntentId
        });
    
        return result;
    
      } catch (error) {
        logger.error('Retry failed payment error:', error);
        throw new Error(`Payment retry failed: ${error.message}`);
      }
    };
    
    // Get transaction details
    const getTransactionDetails = async (transactionId) => {
      try {
        let transaction;
    
        // Try to retrieve as charge first
        try {
          transaction = await stripe.charges.retrieve(transactionId);
          transaction.type = 'charge';
        } catch (err) {
          // If not a charge, try as payment intent
          try {
            transaction = await stripe.paymentIntents.retrieve(transactionId);
            transaction.type = 'payment_intent';
          } catch (err2) {
            // If not payment intent, try as refund
            transaction = await stripe.refunds.retrieve(transactionId);
            transaction.type = 'refund';
          }
        }
    
        return {
          id: transaction.id,
          type: transaction.type,
          amount: transaction.amount / 100,
          currency: transaction.currency,
          status: transaction.status,
          created: transaction.created,
          description: transaction.description,
          metadata: transaction.metadata,
          paymentMethod: transaction.payment_method_details || transaction.payment_method,
          receiptUrl: transaction.receipt_url
        };
    
      } catch (error) {
        logger.error('Get transaction details failed:', error);
        throw new Error(`Transaction details retrieval failed: ${error.message}`);
      }
    };
    
    // Health check for payment service
    const healthCheck = async () => {
      try {
        // Test Stripe connection by retrieving account info
        const account = await stripe.accounts.retrieve();
        
        return {
          status: 'healthy',
          provider: 'stripe',
          accountId: account.id,
          country: account.country,
          currency: account.default_currency,
          timestamp: new Date().toISOString()
        };
    
      } catch (error) {
        logger.error('Payment service health check failed:', error);
        return {
          status: 'unhealthy',
          provider: 'stripe',
          error: error.message,
          timestamp: new Date().toISOString()
        };
      }
    };
    
    module.exports = {
      createPaymentIntent,
      confirmPayment,
      processRefund,
      createCustomer,
      savePaymentMethod,
      getCustomerPaymentMethods,
      deletePaymentMethod,
      handleWebhook,
      getPaymentAnalytics,
      calculateProcessingFees,
      getPaymentMethodDetails,
      createSetupIntent,
      validatePaymentMethod,
      processRecurringPayment,
      generatePaymentReport,
      retryFailedPayment,
      getTransactionDetails,
      healthCheck
    };