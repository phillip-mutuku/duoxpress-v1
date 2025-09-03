const { v4: uuidv4 } = require('uuid');
const { 
  executeQuery, 
  executeTransaction,
  findOne, 
  findMany,
  create, 
  update 
} = require('../config/database');
const { cart, cache } = require('../config/redis');
const emailService = require('../services/emailService');
const paymentService = require('../services/paymentService');
const logger = require('../utils/logger');
const { validateInput } = require('../utils/validation');

// Create new order
const createOrder = async (req, res) => {
  try {
    const userId = req.user.id;
    const {
      billingAddress,
      shippingAddress,
      paymentMethod,
      couponCode,
      notes
    } = req.body;

    // Validate addresses
    const validation = validateInput({ billingAddress, shippingAddress }, {
      'billingAddress.firstName': 'required|string|max:100',
      'billingAddress.lastName': 'required|string|max:100',
      'billingAddress.addressLine1': 'required|string|max:255',
      'billingAddress.city': 'required|string|max:100',
      'billingAddress.state': 'required|string|max:100',
      'billingAddress.postalCode': 'required|string|max:20',
      'billingAddress.country': 'required|string|max:100',
      'shippingAddress.firstName': 'required|string|max:100',
      'shippingAddress.lastName': 'required|string|max:100',
      'shippingAddress.addressLine1': 'required|string|max:255',
      'shippingAddress.city': 'required|string|max:100',
      'shippingAddress.state': 'required|string|max:100',
      'shippingAddress.postalCode': 'required|string|max:20',
      'shippingAddress.country': 'required|string|max:100'
    });

    if (!validation.isValid) {
      return res.status(400).json({
        error: 'Validation failed',
        details: validation.errors
      });
    }

    // Get cart items
    const cartItems = await executeQuery(`
      SELECT 
        ci.*,
        p.name as product_name,
        p.sku,
        p.price,
        p.weight,
        p.is_digital,
        p.requires_shipping,
        pv.price as variation_price,
        pv.sku as variation_sku,
        i.quantity as stock_quantity
      FROM cart_items ci
      JOIN products p ON ci.product_id = p.id
      LEFT JOIN product_variations pv ON ci.variation_id = pv.id
      LEFT JOIN inventory i ON (
        (ci.variation_id IS NULL AND i.product_id = p.id AND i.variation_id IS NULL) OR
        (ci.variation_id IS NOT NULL AND i.variation_id = ci.variation_id)
      )
      WHERE ci.user_id = ? AND p.status = 'active' AND p.deleted_at IS NULL
    `, [userId]);

    if (cartItems.length === 0) {
      return res.status(400).json({
        error: 'Cart is empty',
        code: 'EMPTY_CART'
      });
    }

    // Validate stock availability
    for (const item of cartItems) {
      const availableStock = item.stock_quantity || 0;
      if (item.quantity > availableStock) {
        return res.status(400).json({
          error: `Insufficient stock for ${item.product_name}. Available: ${availableStock}, Requested: ${item.quantity}`,
          code: 'INSUFFICIENT_STOCK'
        });
      }
    }

    // Calculate order totals
    let subtotal = 0;
    const orderItems = cartItems.map(item => {
      const itemPrice = item.variation_price || item.price;
      const itemTotal = itemPrice * item.quantity;
      subtotal += itemTotal;

      return {
        product_id: item.product_id,
        variation_id: item.variation_id,
        product_name: item.product_name,
        product_sku: item.variation_sku || item.sku,
        price: itemPrice,
        quantity: item.quantity,
        total: itemTotal,
        product_data: JSON.stringify({
          weight: item.weight,
          isDigital: item.is_digital,
          requiresShipping: item.requires_shipping
        })
      };
    });

    // Apply coupon discount
    let discountAmount = 0;
    let couponId = null;
    
    if (couponCode) {
      const coupon = await findOne('coupons', {
        code: couponCode,
        is_active: true
      });

      if (!coupon) {
        return res.status(400).json({
          error: 'Invalid coupon code',
          code: 'INVALID_COUPON'
        });
      }

      // Check coupon validity
      const now = new Date();
      if (coupon.starts_at && new Date(coupon.starts_at) > now) {
        return res.status(400).json({
          error: 'Coupon is not yet active',
          code: 'COUPON_NOT_ACTIVE'
        });
      }

      if (coupon.expires_at && new Date(coupon.expires_at) < now) {
        return res.status(400).json({
          error: 'Coupon has expired',
          code: 'COUPON_EXPIRED'
        });
      }

      if (coupon.usage_limit && coupon.usage_count >= coupon.usage_limit) {
        return res.status(400).json({
          error: 'Coupon usage limit exceeded',
          code: 'COUPON_LIMIT_EXCEEDED'
        });
      }

      // Check minimum amount
      if (coupon.minimum_amount && subtotal < coupon.minimum_amount) {
        return res.status(400).json({
          error: `Minimum order amount of $${coupon.minimum_amount} required for this coupon`,
          code: 'MINIMUM_AMOUNT_NOT_MET'
        });
      }

      // Calculate discount
      if (coupon.type === 'percentage') {
        discountAmount = subtotal * (coupon.value / 100);
      } else if (coupon.type === 'fixed_amount') {
        discountAmount = coupon.value;
      }

      // Apply maximum discount limit
      if (coupon.maximum_amount && discountAmount > coupon.maximum_amount) {
        discountAmount = coupon.maximum_amount;
      }

      // Ensure discount doesn't exceed subtotal
      discountAmount = Math.min(discountAmount, subtotal);
      couponId = coupon.id;
    }

    // Calculate tax (simplified - you might want to integrate with a tax service)
    const taxRate = 0.08; // 8% tax rate - should come from settings
    const taxableAmount = subtotal - discountAmount;
    const taxAmount = taxableAmount * taxRate;

    // Calculate shipping (simplified - you might want to integrate with shipping API)
    const hasPhysicalItems = orderItems.some(item => {
      const productData = JSON.parse(item.product_data);
      return productData.requiresShipping;
    });
    
    const shippingAmount = hasPhysicalItems ? 
      (subtotal - discountAmount >= 100 ? 0 : 10) : 0; // Free shipping over $100

    const totalAmount = subtotal + taxAmount + shippingAmount - discountAmount;

    // Generate order number
    const orderNumber = `ORD-${Date.now()}-${Math.random().toString(36).substr(2, 9).toUpperCase()}`;

    // Create order
    const orderData = {
      uuid: uuidv4(),
      user_id: userId,
      order_number: orderNumber,
      status: 'pending',
      payment_status: 'pending',
      payment_method: paymentMethod,
      subtotal,
      tax_amount: taxAmount,
      shipping_amount: shippingAmount,
      discount_amount: discountAmount,
      total_amount: totalAmount,
      currency: 'USD',
      notes,
      // Billing address
      billing_first_name: billingAddress.firstName,
      billing_last_name: billingAddress.lastName,
      billing_company: billingAddress.company,
      billing_address_line_1: billingAddress.addressLine1,
      billing_address_line_2: billingAddress.addressLine2,
      billing_city: billingAddress.city,
      billing_state: billingAddress.state,
      billing_postal_code: billingAddress.postalCode,
      billing_country: billingAddress.country,
      billing_phone: billingAddress.phone,
      // Shipping address
      shipping_first_name: shippingAddress.firstName,
      shipping_last_name: shippingAddress.lastName,
      shipping_company: shippingAddress.company,
      shipping_address_line_1: shippingAddress.addressLine1,
      shipping_address_line_2: shippingAddress.addressLine2,
      shipping_city: shippingAddress.city,
      shipping_state: shippingAddress.state,
      shipping_postal_code: shippingAddress.postalCode,
      shipping_country: shippingAddress.country,
      shipping_phone: shippingAddress.phone
    };

    // Start transaction
    const queries = [];

    // Insert order
    queries.push({
      query: `INSERT INTO orders (${Object.keys(orderData).join(', ')}) VALUES (${Object.keys(orderData).map(() => '?').join(', ')})`,
      params: Object.values(orderData)
    });

    const results = await executeTransaction(queries);
    const orderId = results[0].insertId;

    // Insert order items
    const itemQueries = orderItems.map(item => ({
      query: 'INSERT INTO order_items (order_id, product_id, variation_id, product_name, product_sku, price, quantity, total, product_data) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
      params: [orderId, item.product_id, item.variation_id, item.product_name, item.product_sku, item.price, item.quantity, item.total, item.product_data]
    }));

    await executeTransaction(itemQueries);

    // Record coupon usage if applicable
    if (couponId) {
      await executeQuery(
        'INSERT INTO coupon_usage (coupon_id, user_id, order_id) VALUES (?, ?, ?)',
        [couponId, userId, orderId]
      );
    }

    // Clear user's cart
    await executeQuery('DELETE FROM cart_items WHERE user_id = ?', [userId]);
    await cart.clear(userId);

    // Send order confirmation email
    try {
      const user = await findOne('users', { id: userId });
      const orderDetails = {
        orderNumber,
        items: orderItems,
        subtotal,
        taxAmount,
        shippingAmount,
        discountAmount,
        totalAmount,
        billingAddress,
        shippingAddress
      };
      
      await emailService.sendOrderConfirmation(user.email, user.first_name, orderDetails);
    } catch (emailError) {
      logger.error('Failed to send order confirmation email:', emailError);
    }

    logger.logOrder('create', orderId, userId, totalAmount, 'pending');

    // Get complete order details for response
    const completeOrder = await getOrderDetails(orderId);

    res.status(201).json({
      message: 'Order created successfully',
      order: completeOrder
    });

  } catch (error) {
    logger.error('Create order error:', error);
    res.status(500).json({
      error: 'Failed to create order',
      code: 'CREATE_ORDER_ERROR'
    });
  }
};

// Get user orders
const getUserOrders = async (req, res) => {
  try {
    const userId = req.user.id;
    const { 
      page = 1, 
      limit = 10, 
      status,
      startDate,
      endDate 
    } = req.query;

    let whereClause = 'WHERE o.user_id = ?';
    const params = [userId];

    if (status) {
      whereClause += ' AND o.status = ?';
      params.push(status);
    }

    if (startDate && endDate) {
      whereClause += ' AND o.created_at BETWEEN ? AND ?';
      params.push(startDate, endDate);
    }

    const offset = (page - 1) * limit;

    // Get orders
    const ordersQuery = `
      SELECT 
        o.*,
        COUNT(oi.id) as item_count
      FROM orders o
      LEFT JOIN order_items oi ON o.id = oi.order_id
      ${whereClause}
      GROUP BY o.id
      ORDER BY o.created_at DESC
      LIMIT ? OFFSET ?
    `;

    const orders = await executeQuery(ordersQuery, [...params, parseInt(limit), parseInt(offset)]);

    // Get total count
    const countQuery = `SELECT COUNT(*) as total FROM orders o ${whereClause}`;
    const countResult = await executeQuery(countQuery, params);
    const totalCount = countResult[0].total;

    const totalPages = Math.ceil(totalCount / limit);

    // Transform orders for response
    const transformedOrders = orders.map(order => ({
      id: order.id,
      uuid: order.uuid,
      orderNumber: order.order_number,
      status: order.status,
      paymentStatus: order.payment_status,
      subtotal: parseFloat(order.subtotal),
      taxAmount: parseFloat(order.tax_amount),
      shippingAmount: parseFloat(order.shipping_amount),
      discountAmount: parseFloat(order.discount_amount),
      totalAmount: parseFloat(order.total_amount),
      currency: order.currency,
      itemCount: order.item_count,
      createdAt: order.created_at,
      updatedAt: order.updated_at
    }));

    res.json({
      orders: transformedOrders,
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
    logger.error('Get user orders error:', error);
    res.status(500).json({
      error: 'Failed to retrieve orders',
      code: 'GET_ORDERS_ERROR'
    });
  }
};

// Get single order
const getOrder = async (req, res) => {
  try {
    const { id } = req.params;
    const userId = req.user.id;
    const userRole = req.user.role;

    // Check if user can access this order
    let whereClause = 'WHERE o.id = ?';
    const params = [id];

    if (userRole !== 'admin' && userRole !== 'manager') {
      whereClause += ' AND o.user_id = ?';
      params.push(userId);
    }

    const orderDetails = await getOrderDetails(id, whereClause, params);

    if (!orderDetails) {
      return res.status(404).json({
        error: 'Order not found',
        code: 'ORDER_NOT_FOUND'
      });
    }

    res.json({
      order: orderDetails
    });

  } catch (error) {
    logger.error('Get order error:', error);
    res.status(500).json({
      error: 'Failed to retrieve order',
      code: 'GET_ORDER_ERROR'
    });
  }
};

// Cancel order
const cancelOrder = async (req, res) => {
  try {
    const { id } = req.params;
    const userId = req.user.id;
    const userRole = req.user.role;

    // Get order
    let order;
    if (userRole === 'admin' || userRole === 'manager') {
      order = await findOne('orders', { id });
    } else {
      order = await findOne('orders', { id, user_id: userId });
    }

    if (!order) {
      return res.status(404).json({
        error: 'Order not found',
        code: 'ORDER_NOT_FOUND'
      });
    }

    // Check if order can be cancelled
    if (!['pending', 'processing'].includes(order.status)) {
      return res.status(400).json({
        error: 'Order cannot be cancelled in its current status',
        code: 'CANNOT_CANCEL_ORDER'
      });
    }

    // Update order status
    await update('orders', id, {
      status: 'cancelled',
      // Continuing from: updated_at
      updated_at: new Date()
    });

    // Process refund if payment was made
    if (order.payment_status === 'paid') {
      try {
        await paymentService.processRefund(order.payment_reference, order.total_amount);
        await update('orders', id, { payment_status: 'refunded' });
      } catch (refundError) {
        logger.error('Refund processing failed:', refundError);
        // Continue with cancellation even if refund fails
      }
    }

    // Send cancellation email
    try {
      const user = await findOne('users', { id: order.user_id });
      await emailService.sendOrderCancellation(user.email, user.first_name, {
        orderNumber: order.order_number,
        totalAmount: order.total_amount
      });
    } catch (emailError) {
      logger.error('Failed to send cancellation email:', emailError);
    }

    logger.logOrder('cancel', id, order.user_id, order.total_amount, 'cancelled');

    res.json({
      message: 'Order cancelled successfully'
    });

  } catch (error) {
    logger.error('Cancel order error:', error);
    res.status(500).json({
      error: 'Failed to cancel order',
      code: 'CANCEL_ORDER_ERROR'
    });
  }
};

// Update order status (Admin only)
const updateOrderStatus = async (req, res) => {
  try {
    const { id } = req.params;
    const { status, trackingNumber, notes } = req.body;

    // Validate status
    const validStatuses = ['pending', 'processing', 'shipped', 'delivered', 'cancelled', 'refunded'];
    if (!validStatuses.includes(status)) {
      return res.status(400).json({
        error: 'Invalid status',
        code: 'INVALID_STATUS'
      });
    }

    // Get order
    const order = await findOne('orders', { id });
    if (!order) {
      return res.status(404).json({
        error: 'Order not found',
        code: 'ORDER_NOT_FOUND'
      });
    }

    const updateData = { status };
    
    // Set timestamps based on status
    if (status === 'shipped' && order.status !== 'shipped') {
      updateData.shipped_at = new Date();
      if (trackingNumber) {
        updateData.tracking_number = trackingNumber;
      }
    } else if (status === 'delivered' && order.status !== 'delivered') {
      updateData.delivered_at = new Date();
      if (!order.shipped_at) {
        updateData.shipped_at = new Date();
      }
    }

    if (notes) {
      updateData.notes = notes;
    }

    // Update order
    await update('orders', id, updateData);

    // Send status update email
    try {
      const user = await findOne('users', { id: order.user_id });
      const orderDetails = {
        orderNumber: order.order_number,
        status,
        trackingNumber,
        totalAmount: order.total_amount
      };
      
      if (status === 'shipped') {
        await emailService.sendShippingNotification(user.email, user.first_name, orderDetails);
      } else if (status === 'delivered') {
        await emailService.sendDeliveryNotification(user.email, user.first_name, orderDetails);
      }
    } catch (emailError) {
      logger.error('Failed to send status update email:', emailError);
    }

    logger.logAdmin(req.user.id, 'update_order_status', 'order', id, 
      { status: order.status }, 
      { status, trackingNumber, notes }
    );

    res.json({
      message: 'Order status updated successfully'
    });

  } catch (error) {
    logger.error('Update order status error:', error);
    res.status(500).json({
      error: 'Failed to update order status',
      code: 'UPDATE_ORDER_STATUS_ERROR'
    });
  }
};

// Get all orders (Admin only)
const getAllOrders = async (req, res) => {
  try {
    const {
      page = 1,
      limit = 20,
      status,
      paymentStatus,
      startDate,
      endDate,
      search,
      sortBy = 'created_at',
      sortOrder = 'DESC'
    } = req.query;

    let whereClause = 'WHERE 1=1';
    const params = [];

    // Status filter
    if (status) {
      whereClause += ' AND o.status = ?';
      params.push(status);
    }

    // Payment status filter
    if (paymentStatus) {
      whereClause += ' AND o.payment_status = ?';
      params.push(paymentStatus);
    }

    // Date range filter
    if (startDate && endDate) {
      whereClause += ' AND o.created_at BETWEEN ? AND ?';
      params.push(startDate, endDate);
    }

    // Search filter
    if (search) {
      whereClause += ` AND (
        o.order_number LIKE ? OR
        CONCAT(u.first_name, ' ', u.last_name) LIKE ? OR
        u.email LIKE ?
      )`;
      params.push(`%${search}%`, `%${search}%`, `%${search}%`);
    }

    const offset = (page - 1) * limit;

    // Get orders with user info
    const ordersQuery = `
      SELECT 
        o.*,
        u.first_name,
        u.last_name,
        u.email,
        COUNT(oi.id) as item_count
      FROM orders o
      JOIN users u ON o.user_id = u.id
      LEFT JOIN order_items oi ON o.id = oi.order_id
      ${whereClause}
      GROUP BY o.id
      ORDER BY o.${sortBy} ${sortOrder}
      LIMIT ? OFFSET ?
    `;

    const orders = await executeQuery(ordersQuery, [...params, parseInt(limit), parseInt(offset)]);

    // Get total count
    const countQuery = `
      SELECT COUNT(*) as total 
      FROM orders o 
      JOIN users u ON o.user_id = u.id 
      ${whereClause}
    `;
    const countResult = await executeQuery(countQuery, params);
    const totalCount = countResult[0].total;

    const totalPages = Math.ceil(totalCount / limit);

    // Transform orders for response
    const transformedOrders = orders.map(order => ({
      id: order.id,
      uuid: order.uuid,
      orderNumber: order.order_number,
      status: order.status,
      paymentStatus: order.payment_status,
      paymentMethod: order.payment_method,
      customer: {
        name: `${order.first_name} ${order.last_name}`,
        email: order.email
      },
      subtotal: parseFloat(order.subtotal),
      taxAmount: parseFloat(order.tax_amount),
      shippingAmount: parseFloat(order.shipping_amount),
      discountAmount: parseFloat(order.discount_amount),
      totalAmount: parseFloat(order.total_amount),
      currency: order.currency,
      itemCount: order.item_count,
      shippedAt: order.shipped_at,
      deliveredAt: order.delivered_at,
      createdAt: order.created_at,
      updatedAt: order.updated_at
    }));

    res.json({
      orders: transformedOrders,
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
    logger.error('Get all orders error:', error);
    res.status(500).json({
      error: 'Failed to retrieve orders',
      code: 'GET_ALL_ORDERS_ERROR'
    });
  }
};

// Get order analytics (Admin only)
const getOrderAnalytics = async (req, res) => {
  try {
    const { startDate, endDate, period = 'daily' } = req.query;

    const dateFilter = startDate && endDate ? 
      'WHERE o.created_at BETWEEN ? AND ?' : 
      'WHERE o.created_at >= DATE_SUB(NOW(), INTERVAL 30 DAY)';
    
    const params = startDate && endDate ? [startDate, endDate] : [];

    // Get overall stats
    const statsQuery = `
      SELECT 
        COUNT(*) as total_orders,
        COUNT(CASE WHEN status = 'delivered' THEN 1 END) as completed_orders,
        COUNT(CASE WHEN status = 'cancelled' THEN 1 END) as cancelled_orders,
        COUNT(CASE WHEN payment_status = 'paid' THEN 1 END) as paid_orders,
        SUM(CASE WHEN payment_status = 'paid' THEN total_amount ELSE 0 END) as total_revenue,
        AVG(CASE WHEN payment_status = 'paid' THEN total_amount ELSE NULL END) as avg_order_value
      FROM orders o
      ${dateFilter}
    `;

    const stats = await executeQuery(statsQuery, params);

    // Get time series data
    let groupBy, dateFormat;
    if (period === 'hourly') {
      groupBy = 'DATE_FORMAT(o.created_at, "%Y-%m-%d %H:00:00")';
      dateFormat = '%Y-%m-%d %H:00:00';
    } else if (period === 'weekly') {
      groupBy = 'YEARWEEK(o.created_at)';
      dateFormat = '%Y-%u';
    } else if (period === 'monthly') {
      groupBy = 'DATE_FORMAT(o.created_at, "%Y-%m")';
      dateFormat = '%Y-%m';
    } else {
      groupBy = 'DATE(o.created_at)';
      dateFormat = '%Y-%m-%d';
    }

    const timeSeriesQuery = `
      SELECT 
        ${groupBy} as period,
        COUNT(*) as order_count,
        SUM(CASE WHEN payment_status = 'paid' THEN total_amount ELSE 0 END) as revenue,
        AVG(CASE WHEN payment_status = 'paid' THEN total_amount ELSE NULL END) as avg_order_value
      FROM orders o
      ${dateFilter}
      GROUP BY ${groupBy}
      ORDER BY period
    `;

    const timeSeries = await executeQuery(timeSeriesQuery, params);

    // Get top products
    const topProductsQuery = `
      SELECT 
        oi.product_name,
        oi.product_sku,
        SUM(oi.quantity) as total_quantity,
        SUM(oi.total) as total_revenue,
        COUNT(DISTINCT oi.order_id) as order_count
      FROM order_items oi
      JOIN orders o ON oi.order_id = o.id
      ${dateFilter} AND o.payment_status = 'paid'
      GROUP BY oi.product_id
      ORDER BY total_revenue DESC
      LIMIT 10
    `;

    const topProducts = await executeQuery(topProductsQuery, params);

    // Get status distribution
    const statusQuery = `
      SELECT 
        status,
        COUNT(*) as count,
        (COUNT(*) * 100.0 / (SELECT COUNT(*) FROM orders WHERE ${dateFilter.replace('WHERE ', '')})) as percentage
      FROM orders o
      ${dateFilter}
      GROUP BY status
    `;

    const statusDistribution = await executeQuery(statusQuery, params);

    res.json({
      overview: {
        totalOrders: stats[0].total_orders,
        completedOrders: stats[0].completed_orders,
        cancelledOrders: stats[0].cancelled_orders,
        paidOrders: stats[0].paid_orders,
        totalRevenue: parseFloat(stats[0].total_revenue) || 0,
        avgOrderValue: parseFloat(stats[0].avg_order_value) || 0,
        completionRate: stats[0].total_orders > 0 ? 
          ((stats[0].completed_orders / stats[0].total_orders) * 100).toFixed(2) : 0
      },
      timeSeries: timeSeries.map(item => ({
        period: item.period,
        orderCount: item.order_count,
        revenue: parseFloat(item.revenue) || 0,
        avgOrderValue: parseFloat(item.avg_order_value) || 0
      })),
      topProducts: topProducts.map(product => ({
        name: product.product_name,
        sku: product.product_sku,
        totalQuantity: product.total_quantity,
        totalRevenue: parseFloat(product.total_revenue),
        orderCount: product.order_count
      })),
      statusDistribution: statusDistribution.map(status => ({
        status: status.status,
        count: status.count,
        percentage: parseFloat(status.percentage).toFixed(2)
      }))
    });

  } catch (error) {
    logger.error('Get order analytics error:', error);
    res.status(500).json({
      error: 'Failed to retrieve order analytics',
      code: 'GET_ORDER_ANALYTICS_ERROR'
    });
  }
};

// Helper function to get complete order details
const getOrderDetails = async (orderId, whereClause = 'WHERE o.id = ?', params = null) => {
  try {
    const orderParams = params || [orderId];

    // Get order with user info
    const orderQuery = `
      SELECT 
        o.*,
        u.first_name as user_first_name,
        u.last_name as user_last_name,
        u.email as user_email
      FROM orders o
      JOIN users u ON o.user_id = u.id
      ${whereClause}
    `;

    const orders = await executeQuery(orderQuery, orderParams);
    const order = orders[0];

    if (!order) return null;

    // Get order items
    const itemsQuery = `
      SELECT 
        oi.*,
        p.name as current_product_name,
        p.slug as product_slug
      FROM order_items oi
      LEFT JOIN products p ON oi.product_id = p.id
      WHERE oi.order_id = ?
      ORDER BY oi.id
    `;

    const items = await executeQuery(itemsQuery, [orderId]);

    return {
      id: order.id,
      uuid: order.uuid,
      orderNumber: order.order_number,
      status: order.status,
      paymentStatus: order.payment_status,
      paymentMethod: order.payment_method,
      paymentReference: order.payment_reference,
      customer: {
        name: `${order.user_first_name} ${order.user_last_name}`,
        email: order.user_email
      },
      items: items.map(item => ({
        id: item.id,
        productId: item.product_id,
        variationId: item.variation_id,
        productName: item.product_name,
        currentProductName: item.current_product_name,
        productSlug: item.product_slug,
        sku: item.product_sku,
        price: parseFloat(item.price),
        quantity: item.quantity,
        total: parseFloat(item.total),
        productData: item.product_data ? JSON.parse(item.product_data) : null
      })),
      subtotal: parseFloat(order.subtotal),
      taxAmount: parseFloat(order.tax_amount),
      shippingAmount: parseFloat(order.shipping_amount),
      discountAmount: parseFloat(order.discount_amount),
      totalAmount: parseFloat(order.total_amount),
      currency: order.currency,
      billingAddress: {
        firstName: order.billing_first_name,
        lastName: order.billing_last_name,
        company: order.billing_company,
        addressLine1: order.billing_address_line_1,
        addressLine2: order.billing_address_line_2,
        city: order.billing_city,
        state: order.billing_state,
        postalCode: order.billing_postal_code,
        country: order.billing_country,
        phone: order.billing_phone
      },
      shippingAddress: {
        firstName: order.shipping_first_name,
        lastName: order.shipping_last_name,
        company: order.shipping_company,
        addressLine1: order.shipping_address_line_1,
        addressLine2: order.shipping_address_line_2,
        city: order.shipping_city,
        state: order.shipping_state,
        postalCode: order.shipping_postal_code,
        country: order.shipping_country,
        phone: order.shipping_phone
      },
      notes: order.notes,
      trackingNumber: order.tracking_number,
      shippedAt: order.shipped_at,
      deliveredAt: order.delivered_at,
      createdAt: order.created_at,
      updatedAt: order.updated_at
    };

  } catch (error) {
    logger.error('Get order details error:', error);
    return null;
  }
};

module.exports = {
  createOrder,
  getUserOrders,
  getOrder,
  cancelOrder,
  updateOrderStatus,
  getAllOrders,
  getOrderAnalytics
};