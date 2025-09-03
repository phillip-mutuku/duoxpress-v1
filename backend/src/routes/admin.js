const express = require('express');
const router = express.Router();
const Joi = require('joi');
const adminDashboardController = require('../controllers/adminDashboardController');
const adminProductController = require('../controllers/adminProductController');
const orderController = require('../controllers/orderController');
const authController = require('../controllers/authController');
const categoryController = require('../controllers/categoryController');
const { authenticate, requireAdmin, requireManager } = require('../middleware/auth');
const { validate, validateQuery, validateParams } = require('../middleware/validation');
const { commonSchemas } = require('../middleware/validation');

const { executeQuery } = require('../config/database');
const cache = require('../config/redis');
const logger = require('../utils/logger');


// Apply admin authentication to all routes
router.use(authenticate);
router.use(requireManager); // Manager or Admin can access these routes

router.get('/dashboard/overview', adminDashboardController.getDashboardOverview);

router.get('/analytics/advanced', adminDashboardController.getAdvancedAnalytics);

// Product Management Routes
router.post('/products/create', adminProductController.createProduct);

router.put('/products/:id', 
  validateParams(Joi.object({ id: commonSchemas.id.required() })),
  adminProductController.updateProduct
);

router.delete('/products/:id', 
  requireAdmin,
  validateParams(Joi.object({ id: commonSchemas.id.required() })),
  adminProductController.deleteProduct
);

router.post('/products/bulk-update', adminProductController.bulkUpdateProducts);

router.get('/products/analytics', requireAdmin, adminProductController.getProductAnalytics);

// Order Management Routes
router.get('/orders', orderController.getAllOrders);

router.put('/orders/:id/status', 
  validateParams(Joi.object({ id: commonSchemas.id.required() })),
  orderController.updateOrderStatus
);

router.get('/orders/analytics', requireAdmin, orderController.getOrderAnalytics);

// User Management Routes
router.get('/users', requireAdmin, authController.getAllUsers);

router.put('/users/:userId/status', 
  requireAdmin,
  validateParams(Joi.object({ userId: commonSchemas.id.required() })),
  authController.updateUserStatus
);

// Category Management Routes
router.post('/categories/create', categoryController.createCategory);

router.put('/categories/:id', 
  validateParams(Joi.object({ id: commonSchemas.id.required() })),
  categoryController.updateCategory
);

router.delete('/categories/:id', 
  validateParams(Joi.object({ id: commonSchemas.id.required() })),
  categoryController.deleteCategory
);

router.post('/categories/reorder', categoryController.reorderCategories);

router.get('/categories/statistics', categoryController.getCategoryStatistics);

// Review Management Routes

router.get('/reviews/pending', adminDashboardController.getPendingReviews);

router.post('/reviews/:id/moderate', 
  validateParams(Joi.object({ id: commonSchemas.id.required() })),
  adminDashboardController.moderateReview
);

// System Settings Routes
router.get('/settings', requireAdmin, adminDashboardController.getSystemSettings);

router.put('/settings', requireAdmin, adminDashboardController.updateSystemSettings);

// Inventory Management Routes
router.get('/inventory/low-stock', adminDashboardController.getLowStockAlerts);

router.post('/inventory/bulk-update', adminDashboardController.bulkUpdateInventory);

// Admin Activity Logs (Admin only)

router.get('/activity-logs', requireAdmin, async (req, res) => {
  try {
    const { 
      page = 1, 
      limit = 20, 
      adminId, 
      action, 
      resourceType, 
      startDate, 
      endDate 
    } = req.query;

    let whereClause = 'WHERE 1=1';
    const params = [];

    if (adminId) {
      whereClause += ' AND admin_id = ?';
      params.push(adminId);
    }

    if (action) {
      whereClause += ' AND action = ?';
      params.push(action);
    }

    if (resourceType) {
      whereClause += ' AND resource_type = ?';
      params.push(resourceType);
    }

    if (startDate && endDate) {
      whereClause += ' AND created_at BETWEEN ? AND ?';
      params.push(startDate, endDate);
    }

    const offset = (page - 1) * limit;

    const query = `
      SELECT 
        aal.*,
        u.first_name,
        u.last_name,
        u.email
      FROM admin_activity_logs aal
      JOIN users u ON aal.admin_id = u.id
      ${whereClause}
      ORDER BY aal.created_at DESC
      LIMIT ? OFFSET ?
    `;

    const logs = await executeQuery(query, [...params, parseInt(limit), parseInt(offset)]);

    const countQuery = `
      SELECT COUNT(*) as total
      FROM admin_activity_logs aal
      ${whereClause}
    `;
    const countResult = await executeQuery(countQuery, params);
    const totalCount = countResult[0].total;
    const totalPages = Math.ceil(totalCount / limit);

    const transformedLogs = logs.map(log => ({
      id: log.id,
      adminId: log.admin_id,
      adminName: `${log.first_name} ${log.last_name}`,
      adminEmail: log.email,
      action: log.action,
      resourceType: log.resource_type,
      resourceId: log.resource_id,
      oldValues: log.old_values ? JSON.parse(log.old_values) : null,
      newValues: log.new_values ? JSON.parse(log.new_values) : null,
      ipAddress: log.ip_address,
      userAgent: log.user_agent,
      createdAt: log.created_at
    }));

    res.json({
      logs: transformedLogs,
      pagination: {
        page: parseInt(page),
        limit: parseInt(limit),
        totalCount,
        totalPages,
        hasNextPage: page < totalPages,
        hasPreviousPage: page > 1
      }
    });

  } catch (error) {
    logger.error('Get activity logs error:', error);
    res.status(500).json({
      error: 'Failed to retrieve activity logs',
      code: 'GET_ACTIVITY_LOGS_ERROR'
    });
  }
});

// System Health Check (Admin only)
router.get('/system/health', requireAdmin, async (req, res) => {
  try {
    const { healthCheckError } = require('../middleware/errorHandler');
    const paymentService = require('../services/paymentService');
    const emailService = require('../services/emailService');

    // Check database connection
    let dbHealth;
    try {
      await executeQuery('SELECT 1 as test');
      dbHealth = { status: 'healthy', timestamp: new Date().toISOString() };
    } catch (error) {
      dbHealth = healthCheckError('database', error);
    }

    // Check Redis connection
    let redisHealth;
    try {
      await cache.set('health_check', 'ok', 10);
      await cache.get('health_check');
      redisHealth = { status: 'healthy', timestamp: new Date().toISOString() };
    } catch (error) {
      redisHealth = healthCheckError('redis', error);
    }

    // Check payment service
    const paymentHealth = await paymentService.healthCheck();

    // Check email service
    const emailHealth = await emailService.healthCheck();

    const overall = {
      status: [dbHealth, redisHealth, paymentHealth, emailHealth].every(h => h.status === 'healthy') 
        ? 'healthy' : 'degraded',
      timestamp: new Date().toISOString(),
      services: {
        database: dbHealth,
        redis: redisHealth,
        payment: paymentHealth,
        email: emailHealth
      }
    };

    res.json(overall);

  } catch (error) {
    logger.error('System health check error:', error);
    res.status(500).json({
      error: 'Health check failed',
      code: 'HEALTH_CHECK_ERROR'
    });
  }
});

module.exports = router;