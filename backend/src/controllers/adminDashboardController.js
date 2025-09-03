const { executeQuery, findOne, findMany, update } = require('../config/database');
const { cache } = require('../config/redis');
const logger = require('../utils/logger');
const { validateInput } = require('../utils/validation');
const { NotFoundError, ValidationError, ForbiddenError } = require('../middleware/errorHandler');

/**
 * Admin Dashboard Controller
 * Provides comprehensive admin management APIs for the e-commerce platform
 */

// Get dashboard overview statistics
const getDashboardOverview = async (req, res) => {
  try {
    const { period = '30' } = req.query; // days
    const days = parseInt(period);

    // Check cache first
    const cacheKey = `admin_overview:${days}`;
    const cached = await cache.get(cacheKey);
    
    if (cached) {
      return res.json(cached);
    }

    // Get current date range
    const endDate = new Date();
    const startDate = new Date();
    startDate.setDate(startDate.getDate() - days);

    // Sales overview
    const salesQuery = `
      SELECT 
        COUNT(*) as total_orders,
        COUNT(CASE WHEN status = 'delivered' THEN 1 END) as completed_orders,
        COUNT(CASE WHEN status = 'pending' THEN 1 END) as pending_orders,
        COUNT(CASE WHEN status = 'cancelled' THEN 1 END) as cancelled_orders,
        SUM(CASE WHEN payment_status = 'paid' THEN total_amount ELSE 0 END) as total_revenue,
        AVG(CASE WHEN payment_status = 'paid' THEN total_amount ELSE NULL END) as avg_order_value,
        COUNT(DISTINCT user_id) as unique_customers
      FROM orders
      WHERE created_at >= ? AND created_at <= ?
    `;

    const salesData = await executeQuery(salesQuery, [startDate, endDate]);

    // Product statistics
    const productQuery = `
      SELECT 
        COUNT(*) as total_products,
        COUNT(CASE WHEN status = 'active' THEN 1 END) as active_products,
        COUNT(CASE WHEN status = 'inactive' THEN 1 END) as inactive_products,
        COUNT(CASE WHEN featured = true THEN 1 END) as featured_products,
        AVG(price) as avg_product_price
      FROM products
      WHERE deleted_at IS NULL
    `;

    const productData = await executeQuery(productQuery);

    // Inventory alerts
    const inventoryQuery = `
      SELECT 
        COUNT(*) as low_stock_products,
        COUNT(CASE WHEN i.quantity = 0 THEN 1 END) as out_of_stock_products
      FROM inventory i
      JOIN products p ON i.product_id = p.id
      WHERE i.quantity <= i.reorder_point 
      AND p.status = 'active' 
      AND p.deleted_at IS NULL
    `;

    const inventoryData = await executeQuery(inventoryQuery);

    // Customer statistics
    const customerQuery = `
      SELECT 
        COUNT(*) as total_customers,
        COUNT(CASE WHEN created_at >= ? THEN 1 END) as new_customers,
        COUNT(CASE WHEN is_active = true THEN 1 END) as active_customers
      FROM users
      WHERE role = 'customer' AND deleted_at IS NULL
    `;

    const customerData = await executeQuery(customerQuery, [startDate]);

    // Review statistics
    const reviewQuery = `
      SELECT 
        COUNT(*) as total_reviews,
        COUNT(CASE WHEN is_approved = false THEN 1 END) as pending_reviews,
        AVG(rating) as avg_rating
      FROM reviews
      WHERE created_at >= ? AND created_at <= ?
    `;

    const reviewData = await executeQuery(reviewQuery, [startDate, endDate]);

    // Recent activity
    const recentOrdersQuery = `
      SELECT 
        o.id,
        o.order_number,
        o.status,
        o.total_amount,
        o.created_at,
        CONCAT(u.first_name, ' ', u.last_name) as customer_name
      FROM orders o
      JOIN users u ON o.user_id = u.id
      ORDER BY o.created_at DESC
      LIMIT 10
    `;

    const recentOrders = await executeQuery(recentOrdersQuery);

    // Top selling products
    const topProductsQuery = `
      SELECT 
        p.id,
        p.name,
        p.sku,
        SUM(oi.quantity) as total_sold,
        SUM(oi.total) as total_revenue
      FROM products p
      JOIN order_items oi ON p.id = oi.product_id
      JOIN orders o ON oi.order_id = o.id
      WHERE o.created_at >= ? AND o.created_at <= ?
      AND o.payment_status = 'paid'
      GROUP BY p.id, p.name, p.sku
      ORDER BY total_sold DESC
      LIMIT 10
    `;

    const topProducts = await executeQuery(topProductsQuery, [startDate, endDate]);

    // Daily sales trend
    const salesTrendQuery = `
      SELECT 
        DATE(created_at) as date,
        COUNT(*) as order_count,
        SUM(CASE WHEN payment_status = 'paid' THEN total_amount ELSE 0 END) as daily_revenue
      FROM orders
      WHERE created_at >= ? AND created_at <= ?
      GROUP BY DATE(created_at)
      ORDER BY date ASC
    `;

    const salesTrend = await executeQuery(salesTrendQuery, [startDate, endDate]);

    const overview = {
      sales: {
        totalOrders: salesData[0].total_orders || 0,
        completedOrders: salesData[0].completed_orders || 0,
        pendingOrders: salesData[0].pending_orders || 0,
        cancelledOrders: salesData[0].cancelled_orders || 0,
        totalRevenue: parseFloat(salesData[0].total_revenue) || 0,
        avgOrderValue: parseFloat(salesData[0].avg_order_value) || 0,
        uniqueCustomers: salesData[0].unique_customers || 0,
        conversionRate: salesData[0].total_orders > 0 ? 
          ((salesData[0].completed_orders / salesData[0].total_orders) * 100).toFixed(2) : 0
      },
      products: {
        totalProducts: productData[0].total_products || 0,
        activeProducts: productData[0].active_products || 0,
        inactiveProducts: productData[0].inactive_products || 0,
        featuredProducts: productData[0].featured_products || 0,
        avgProductPrice: parseFloat(productData[0].avg_product_price) || 0
    },
    inventory: {
      lowStockProducts: inventoryData[0].low_stock_products || 0,
      outOfStockProducts: inventoryData[0].out_of_stock_products || 0
    },
    customers: {
      totalCustomers: customerData[0].total_customers || 0,
      newCustomers: customerData[0].new_customers || 0,
      activeCustomers: customerData[0].active_customers || 0
    },
    reviews: {
      totalReviews: reviewData[0].total_reviews || 0,
      pendingReviews: reviewData[0].pending_reviews || 0,
      avgRating: parseFloat(reviewData[0].avg_rating) || 0
    },
    recentActivity: {
      recentOrders: recentOrders.map(order => ({
        id: order.id,
        orderNumber: order.order_number,
        status: order.status,
        totalAmount: parseFloat(order.total_amount),
        customerName: order.customer_name,
        createdAt: order.created_at
      })),
      topProducts: topProducts.map(product => ({
        id: product.id,
        name: product.name,
        sku: product.sku,
        totalSold: product.total_sold,
        totalRevenue: parseFloat(product.total_revenue)
      }))
    },
    trends: {
      salesTrend: salesTrend.map(trend => ({
        date: trend.date,
        orderCount: trend.order_count,
        dailyRevenue: parseFloat(trend.daily_revenue)
      }))
    },
    period: {
      startDate: startDate.toISOString().split('T')[0],
      endDate: endDate.toISOString().split('T')[0],
      days
    }
  };

  // Cache for 15 minutes
  await cache.set(cacheKey, overview, 900);

  res.json(overview);

} catch (error) {
  logger.error('Get dashboard overview error:', error);
  res.status(500).json({
    error: 'Failed to retrieve dashboard overview',
    code: 'GET_OVERVIEW_ERROR'
  });
}
};

// Get advanced analytics
const getAdvancedAnalytics = async (req, res) => {
try {
  const { 
    startDate, 
    endDate, 
    groupBy = 'day',
    metric = 'revenue' 
  } = req.query;

  // Validate date range
  if (!startDate || !endDate) {
    throw new ValidationError('Start date and end date are required');
  }

  const start = new Date(startDate);
  const end = new Date(endDate);

  if (start >= end) {
    throw new ValidationError('Start date must be before end date');
  }

  // Determine grouping format
  let dateFormat, groupClause;
  switch (groupBy) {
    case 'hour':
      dateFormat = '%Y-%m-%d %H:00:00';
      groupClause = 'DATE_FORMAT(created_at, "%Y-%m-%d %H:00:00")';
      break;
    case 'week':
      dateFormat = '%Y-%u';
      groupClause = 'YEARWEEK(created_at)';
      break;
    case 'month':
      dateFormat = '%Y-%m';
      groupClause = 'DATE_FORMAT(created_at, "%Y-%m")';
      break;
    default:
      dateFormat = '%Y-%m-%d';
      groupClause = 'DATE(created_at)';
  }

  // Base analytics query
  const analyticsQuery = `
    SELECT 
      ${groupClause} as period,
      COUNT(*) as order_count,
      COUNT(DISTINCT user_id) as unique_customers,
      SUM(CASE WHEN payment_status = 'paid' THEN total_amount ELSE 0 END) as revenue,
      AVG(CASE WHEN payment_status = 'paid' THEN total_amount ELSE NULL END) as avg_order_value,
      COUNT(CASE WHEN status = 'delivered' THEN 1 END) as completed_orders,
      COUNT(CASE WHEN status = 'cancelled' THEN 1 END) as cancelled_orders
    FROM orders
    WHERE created_at >= ? AND created_at <= ?
    GROUP BY ${groupClause}
    ORDER BY period ASC
  `;

  const analytics = await executeQuery(analyticsQuery, [start, end]);

  // Product performance analytics
  const productAnalyticsQuery = `
    SELECT 
      p.id,
      p.name,
      p.sku,
      COUNT(oi.id) as order_count,
      SUM(oi.quantity) as total_quantity,
      SUM(oi.total) as total_revenue,
      AVG(oi.price) as avg_price
    FROM products p
    JOIN order_items oi ON p.id = oi.product_id
    JOIN orders o ON oi.order_id = o.id
    WHERE o.created_at >= ? AND o.created_at <= ?
    AND o.payment_status = 'paid'
    GROUP BY p.id, p.name, p.sku
    ORDER BY total_revenue DESC
    LIMIT 20
  `;

  const productAnalytics = await executeQuery(productAnalyticsQuery, [start, end]);

  // Customer analytics
  const customerAnalyticsQuery = `
    SELECT 
      ${groupClause} as period,
      COUNT(DISTINCT CASE WHEN u.created_at >= ? AND u.created_at <= ? THEN u.id END) as new_customers,
      COUNT(DISTINCT o.user_id) as returning_customers
    FROM orders o
    LEFT JOIN users u ON o.user_id = u.id
    WHERE o.created_at >= ? AND o.created_at <= ?
    GROUP BY ${groupClause}
    ORDER BY period ASC
  `;

  const customerAnalytics = await executeQuery(customerAnalyticsQuery, [start, end, start, end]);

  // Category performance
  const categoryAnalyticsQuery = `
    SELECT 
      c.id,
      c.name,
      COUNT(DISTINCT oi.product_id) as unique_products,
      SUM(oi.quantity) as total_quantity,
      SUM(oi.total) as total_revenue
    FROM categories c
    JOIN product_categories pc ON c.id = pc.category_id
    JOIN order_items oi ON pc.product_id = oi.product_id
    JOIN orders o ON oi.order_id = o.id
    WHERE o.created_at >= ? AND o.created_at <= ?
    AND o.payment_status = 'paid'
    GROUP BY c.id, c.name
    ORDER BY total_revenue DESC
    LIMIT 10
  `;

  const categoryAnalytics = await executeQuery(categoryAnalyticsQuery, [start, end]);

  res.json({
    timeSeriesData: analytics.map(item => ({
      period: item.period,
      orderCount: item.order_count,
      uniqueCustomers: item.unique_customers,
      revenue: parseFloat(item.revenue) || 0,
      avgOrderValue: parseFloat(item.avg_order_value) || 0,
      completedOrders: item.completed_orders,
      cancelledOrders: item.cancelled_orders,
      conversionRate: item.order_count > 0 ? 
        ((item.completed_orders / item.order_count) * 100).toFixed(2) : 0
    })),
    productPerformance: productAnalytics.map(product => ({
      id: product.id,
      name: product.name,
      sku: product.sku,
      orderCount: product.order_count,
      totalQuantity: product.total_quantity,
      totalRevenue: parseFloat(product.total_revenue),
      avgPrice: parseFloat(product.avg_price)
    })),
    customerTrends: customerAnalytics.map(trend => ({
      period: trend.period,
      newCustomers: trend.new_customers || 0,
      returningCustomers: trend.returning_customers || 0
    })),
    categoryPerformance: categoryAnalytics.map(category => ({
      id: category.id,
      name: category.name,
      uniqueProducts: category.unique_products,
      totalQuantity: category.total_quantity,
      totalRevenue: parseFloat(category.total_revenue)
    })),
    filters: {
      startDate,
      endDate,
      groupBy,
      metric
    }
  });

} catch (error) {
  logger.error('Get advanced analytics error:', error);
  
  if (error instanceof ValidationError) {
    throw error;
  }
  
  res.status(500).json({
    error: 'Failed to retrieve advanced analytics',
    code: 'GET_ANALYTICS_ERROR'
  });
}
};

// Get pending reviews for approval
const getPendingReviews = async (req, res) => {
try {
  const { page = 1, limit = 10, sortBy = 'newest' } = req.query;
  const offset = (page - 1) * limit;

  let orderClause = 'ORDER BY r.created_at DESC';
  if (sortBy === 'oldest') {
    orderClause = 'ORDER BY r.created_at ASC';
  } else if (sortBy === 'rating_high') {
    orderClause = 'ORDER BY r.rating DESC, r.created_at DESC';
  } else if (sortBy === 'rating_low') {
    orderClause = 'ORDER BY r.rating ASC, r.created_at DESC';
  }

  const reviewsQuery = `
    SELECT 
      r.*,
      u.first_name,
      u.last_name,
      u.email,
      p.name as product_name,
      p.slug as product_slug,
      pi.image_url as product_image
    FROM reviews r
    JOIN users u ON r.user_id = u.id
    JOIN products p ON r.product_id = p.id
    LEFT JOIN product_images pi ON p.id = pi.product_id AND pi.is_primary = true
    WHERE r.is_approved = false
    ${orderClause}
    LIMIT ? OFFSET ?
  `;

  const reviews = await executeQuery(reviewsQuery, [parseInt(limit), parseInt(offset)]);

  const countQuery = `
    SELECT COUNT(*) as total
    FROM reviews
    WHERE is_approved = false
  `;
  const countResult = await executeQuery(countQuery);
  const totalCount = countResult[0].total;
  const totalPages = Math.ceil(totalCount / limit);

  const transformedReviews = reviews.map(review => ({
    id: review.id,
    productId: review.product_id,
    productName: review.product_name,
    productSlug: review.product_slug,
    productImage: review.product_image,
    userId: review.user_id,
    userName: `${review.first_name} ${review.last_name}`,
    userEmail: review.email,
    rating: review.rating,
    title: review.title,
    comment: review.comment,
    isVerified: review.is_verified,
    createdAt: review.created_at
  }));

  res.json({
    reviews: transformedReviews,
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
  logger.error('Get pending reviews error:', error);
  res.status(500).json({
    error: 'Failed to retrieve pending reviews',
    code: 'GET_PENDING_REVIEWS_ERROR'
  });
}
};

// Approve or reject reviews
const moderateReview = async (req, res) => {
try {
  const { id } = req.params;
  const { action, reason } = req.body; // action: 'approve' | 'reject'

  if (!['approve', 'reject'].includes(action)) {
    throw new ValidationError('Action must be either "approve" or "reject"');
  }

  const review = await findOne('reviews', { id });
  if (!review) {
    throw new NotFoundError('Review not found');
  }

  if (action === 'approve') {
    await update('reviews', id, { is_approved: true });
    
    // Clear product cache to update ratings
    await cache.del(`product:${review.product_id}`);
    await cache.clearPattern(`reviews:product:${review.product_id}:*`);

    logger.logAdmin(req.user.id, 'approve_review', 'review', id, review, { action });

    res.json({
      message: 'Review approved successfully'
    });
  } else {
    // For rejection, we might want to soft delete or mark as rejected
    await update('reviews', id, { 
      is_approved: false,
      rejection_reason: reason || 'Rejected by admin'
    });

    logger.logAdmin(req.user.id, 'reject_review', 'review', id, review, { action, reason });

    res.json({
      message: 'Review rejected successfully'
    });
  }

} catch (error) {
  logger.error('Moderate review error:', error);
  
  if (error instanceof ValidationError || error instanceof NotFoundError) {
    throw error;
  }
  
  res.status(500).json({
    error: 'Failed to moderate review',
    code: 'MODERATE_REVIEW_ERROR'
  });
}
};

// Get system settings
const getSystemSettings = async (req, res) => {
try {
  const { category, isPublic } = req.query;

  let whereClause = '';
  const params = [];

  if (category) {
    whereClause += 'WHERE key_name LIKE ?';
    params.push(`${category}%`);
  }

  if (isPublic !== undefined) {
    const operator = whereClause ? ' AND ' : ' WHERE ';
    whereClause += `${operator}is_public = ?`;
    params.push(isPublic === 'true');
  }

  const query = `
    SELECT key_name, value, type, description, is_public
    FROM system_settings
    ${whereClause}
    ORDER BY key_name ASC
  `;

  const settings = await executeQuery(query, params);

  // Transform settings into a more usable format
  const transformedSettings = settings.reduce((acc, setting) => {
    let value = setting.value;
    
    // Convert value based on type
    switch (setting.type) {
      case 'number':
        value = parseFloat(value);
        break;
      case 'boolean':
        value = value === 'true';
        break;
      case 'json':
        try {
          value = JSON.parse(value);
        } catch (e) {
          value = null;
        }
        break;
    }

    acc[setting.key_name] = {
      value,
      type: setting.type,
      description: setting.description,
      isPublic: setting.is_public
    };

    return acc;
  }, {});

  res.json({
    settings: transformedSettings
  });

} catch (error) {
  logger.error('Get system settings error:', error);
  res.status(500).json({
    error: 'Failed to retrieve system settings',
    code: 'GET_SETTINGS_ERROR'
  });
}
};

// Update system settings
const updateSystemSettings = async (req, res) => {
try {
  const { settings } = req.body;

  if (!settings || typeof settings !== 'object') {
    throw new ValidationError('Settings object is required');
  }

  const updatedSettings = [];

  for (const [key, value] of Object.entries(settings)) {
    // Check if setting exists
    const existingSetting = await findOne('system_settings', { key_name: key });
    
    if (!existingSetting) {
      continue; // Skip non-existent settings
    }

    // Convert value to string for storage
    let stringValue;
    switch (existingSetting.type) {
      case 'json':
        stringValue = JSON.stringify(value);
        break;
      case 'boolean':
        stringValue = value ? 'true' : 'false';
        break;
      default:
        stringValue = String(value);
    }

    // Update setting
    await update('system_settings', existingSetting.id, {
      value: stringValue,
      updated_at: new Date()
    });

    updatedSettings.push({
      key: key,
      oldValue: existingSetting.value,
      newValue: stringValue
    });
  }

  // Clear settings cache
  await cache.clearPattern('settings:*');

  logger.logAdmin(req.user.id, 'update_settings', 'system', null, null, { updatedSettings });

  res.json({
    message: 'Settings updated successfully',
    updatedCount: updatedSettings.length,
    updatedSettings
  });

} catch (error) {
  logger.error('Update system settings error:', error);
  
  if (error instanceof ValidationError) {
    throw error;
  }
  
  res.status(500).json({
    error: 'Failed to update settings',
    code: 'UPDATE_SETTINGS_ERROR'
  });
}
};

// Get low stock alerts
const getLowStockAlerts = async (req, res) => {
try {
  const { threshold, limit = 20 } = req.query;

  let whereClause = 'WHERE i.quantity <= i.reorder_point';
  const params = [];

  if (threshold) {
    whereClause = 'WHERE i.quantity <= ?';
    params.push(parseInt(threshold));
  }

  const query = `
    SELECT 
      p.id,
      p.name,
      p.sku,
      p.price,
      i.quantity as current_stock,
      i.reorder_point,
      i.location,
      i.last_restocked,
      pi.image_url,
      (i.reorder_point - i.quantity) as shortage_amount
    FROM products p
    JOIN inventory i ON p.id = i.product_id
    LEFT JOIN product_images pi ON p.id = pi.product_id AND pi.is_primary = true
    ${whereClause}
    AND p.status = 'active'
    AND p.deleted_at IS NULL
    ORDER BY i.quantity ASC, (i.reorder_point - i.quantity) DESC
    LIMIT ?
  `;

  const lowStockProducts = await executeQuery(query, [...params, parseInt(limit)]);

  const alerts = lowStockProducts.map(product => ({
    productId: product.id,
    productName: product.name,
    sku: product.sku,
    price: parseFloat(product.price),
    currentStock: product.current_stock,
    reorderPoint: product.reorder_point,
    location: product.location,
    lastRestocked: product.last_restocked,
    imageUrl: product.image_url,
    shortageAmount: product.shortage_amount,
    urgency: product.current_stock === 0 ? 'critical' : 
             product.current_stock <= product.reorder_point * 0.5 ? 'high' : 'medium'
  }));

  res.json({
    alerts,
    summary: {
      totalAlerts: alerts.length,
      criticalAlerts: alerts.filter(a => a.urgency === 'critical').length,
      highPriorityAlerts: alerts.filter(a => a.urgency === 'high').length
    }
  });

} catch (error) {
  logger.error('Get low stock alerts error:', error);
  res.status(500).json({
    error: 'Failed to retrieve low stock alerts',
    code: 'GET_LOW_STOCK_ERROR'
  });
}
};

// Bulk update inventory
const bulkUpdateInventory = async (req, res) => {
try {
  const { updates } = req.body;

  if (!Array.isArray(updates) || updates.length === 0) {
    throw new ValidationError('Updates array is required');
  }

  const results = [];

  for (const updateItem of updates) {
    const { productId, variationId, quantity, reorderPoint, location } = updateItem;

    if (!productId || quantity === undefined) {
      results.push({
        productId,
        success: false,
        error: 'Product ID and quantity are required'
      });
      continue;
    }

    try {
      // Find inventory record
      const whereClause = variationId ? 
        'product_id = ? AND variation_id = ?' : 
        'product_id = ? AND variation_id IS NULL';
      const whereParams = variationId ? [productId, variationId] : [productId];

      const inventory = await executeQuery(
        `SELECT id FROM inventory WHERE ${whereClause}`,
        whereParams
      );

      const updateData = { quantity };
      if (reorderPoint !== undefined) updateData.reorder_point = reorderPoint;
      if (location !== undefined) updateData.location = location;

      if (inventory.length > 0) {
        // Update existing inventory
        await update('inventory', inventory[0].id, updateData);
      } else {
        // Create new inventory record
        await create('inventory', {
          product_id: productId,
          variation_id: variationId || null,
          ...updateData,
          reorder_point: reorderPoint || 10
        });
      }

      logger.logInventory('bulk_update', productId, quantity, location, {
        variationId,
        reorderPoint,
        adminId: req.user.id
      });

      results.push({
        productId,
        variationId,
        success: true
      });

    } catch (itemError) {
      logger.error('Bulk inventory update item error:', itemError);
      results.push({
        productId,
        variationId,
        success: false,
        error: itemError.message
      });
    }
  }

  const successCount = results.filter(r => r.success).length;
  const failCount = results.filter(r => !r.success).length;

  logger.logAdmin(req.user.id, 'bulk_inventory_update', 'inventory', null, null, {
    totalUpdates: updates.length,
    successCount,
    failCount
  });

  res.json({
    message: `Bulk inventory update completed: ${successCount} successful, ${failCount} failed`,
    results,
    summary: {
      total: updates.length,
      successful: successCount,
      failed: failCount
    }
  });

} catch (error) {
  logger.error('Bulk update inventory error:', error);
  
  if (error instanceof ValidationError) {
    throw error;
  }
  
  res.status(500).json({
    error: 'Failed to bulk update inventory',
    code: 'BULK_INVENTORY_UPDATE_ERROR'
  });
}
};

module.exports = {
getDashboardOverview,
getAdvancedAnalytics,
getPendingReviews,
moderateReview,
getSystemSettings,
updateSystemSettings,
getLowStockAlerts,
bulkUpdateInventory
};