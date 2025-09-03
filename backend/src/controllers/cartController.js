const { executeQuery, findOne } = require('../config/database');
const { cart, cache } = require('../config/redis');
const logger = require('../utils/logger');
const { validateInput } = require('../utils/validation');
const { NotFoundError, ValidationError, ConflictError } = require('../middleware/errorHandler');


// Get user's cart
const getCart = async (req, res) => {
  try {
    const userId = req.user.id;

    // Get cart items from database with product details
    const cartItems = await executeQuery(`
      SELECT 
        ci.id,
        ci.product_id,
        ci.variation_id,
        ci.quantity,
        ci.added_at,
        p.name as product_name,
        p.slug as product_slug,
        p.price as product_price,
        p.status as product_status,
        pv.price as variation_price,
        pv.sku as variation_sku,
        pv.is_active as variation_active,
        COALESCE(pv.sku, p.sku) as sku,
        COALESCE(pv.price, p.price) as price,
        i.quantity as stock_quantity,
        i.reserved_quantity,
        pi.image_url,
        p.weight,
        p.is_digital,
        p.requires_shipping
      FROM cart_items ci
      JOIN products p ON ci.product_id = p.id
      LEFT JOIN product_variations pv ON ci.variation_id = pv.id
      LEFT JOIN inventory i ON (
        (ci.variation_id IS NULL AND i.product_id = p.id AND i.variation_id IS NULL) OR
        (ci.variation_id IS NOT NULL AND i.variation_id = ci.variation_id)
      )
      LEFT JOIN product_images pi ON p.id = pi.product_id AND pi.is_primary = true
      WHERE ci.user_id = ?
      ORDER BY ci.added_at DESC
    `, [userId]);

    // Calculate totals and check availability
    let subtotal = 0;
    let totalItems = 0;
    let totalWeight = 0;
    let hasUnavailableItems = false;

    const items = cartItems.map(item => {
      const availableStock = (item.stock_quantity || 0) - (item.reserved_quantity || 0);
      const isAvailable = item.product_status === 'active' && 
                         (!item.variation_id || item.variation_active) && 
                         availableStock >= item.quantity;

      if (!isAvailable) {
        hasUnavailableItems = true;
      }

      const itemTotal = isAvailable ? item.price * item.quantity : 0;
      subtotal += itemTotal;
      totalItems += item.quantity;
      
      if (item.weight && item.requires_shipping) {
        totalWeight += item.weight * item.quantity;
      }

      return {
        id: item.id,
        productId: item.product_id,
        variationId: item.variation_id,
        productName: item.product_name,
        productSlug: item.product_slug,
        sku: item.sku,
        price: parseFloat(item.price),
        quantity: item.quantity,
        total: parseFloat(itemTotal.toFixed(2)),
        imageUrl: item.image_url,
        stockQuantity: availableStock,
        isAvailable,
        isDigital: item.is_digital,
        requiresShipping: item.requires_shipping,
        weight: item.weight,
        addedAt: item.added_at
      };
    });

    // Calculate shipping estimate (simplified)
    const requiresShipping = items.some(item => item.requiresShipping && item.isAvailable);
    const estimatedShipping = requiresShipping ? (subtotal >= 100 ? 0 : 10) : 0;

    // Calculate estimated tax (8% - should come from settings)
    const estimatedTax = subtotal * 0.08;
    const estimatedTotal = subtotal + estimatedShipping + estimatedTax;

    res.json({
      items,
      summary: {
        itemCount: items.length,
        totalQuantity: totalItems,
        subtotal: parseFloat(subtotal.toFixed(2)),
        estimatedShipping: parseFloat(estimatedShipping.toFixed(2)),
        estimatedTax: parseFloat(estimatedTax.toFixed(2)),
        estimatedTotal: parseFloat(estimatedTotal.toFixed(2)),
        totalWeight: parseFloat(totalWeight.toFixed(2)),
        hasUnavailableItems,
        requiresShipping
      }
    });

  } catch (error) {
    logger.error('Get cart error:', error);
    res.status(500).json({
      error: 'Failed to retrieve cart',
      code: 'GET_CART_ERROR'
    });
  }
};

// Add item to cart
const addToCart = async (req, res) => {
  try {
    const userId = req.user.id;
    const { productId, variationId, quantity = 1 } = req.body;

    // Validate input
    const validation = validateInput(req.body, {
      productId: 'required|integer',
      variationId: 'integer',
      quantity: 'required|integer|min:1|max:100'
    });

    if (!validation.isValid) {
      throw new ValidationError('Validation failed', validation.errors);
    }

    // Check if product exists and is active
    const product = await findOne('products', { 
      id: productId, 
      status: 'active', 
      deleted_at: null 
    });

    if (!product) {
      throw new NotFoundError('Product not found or unavailable');
    }

    // If variation is specified, validate it
    if (variationId) {
      const variation = await findOne('product_variations', {
        id: variationId,
        product_id: productId,
        is_active: true
      });

      if (!variation) {
        throw new NotFoundError('Product variation not found or unavailable');
      }
    }

    // Check stock availability
    const stockQuery = `
      SELECT quantity, reserved_quantity
      FROM inventory
      WHERE product_id = ? 
      AND ${variationId ? 'variation_id = ?' : 'variation_id IS NULL'}
    `;
    
    const stockParams = variationId ? [productId, variationId] : [productId];
    const stockResult = await executeQuery(stockQuery, stockParams);
    
    if (stockResult.length === 0) {
      throw new ValidationError('Product is out of stock');
    }

    const availableStock = stockResult[0].quantity - stockResult[0].reserved_quantity;
    if (availableStock < quantity) {
      throw new ValidationError(`Insufficient stock. Available: ${availableStock}`);
    }

    // Check if item already exists in cart
    const existingItem = await executeQuery(`
      SELECT id, quantity FROM cart_items 
      WHERE user_id = ? AND product_id = ? 
      AND ${variationId ? 'variation_id = ?' : 'variation_id IS NULL'}
    `, variationId ? [userId, productId, variationId] : [userId, productId]);

    if (existingItem.length > 0) {
      // Update existing item
      const newQuantity = existingItem[0].quantity + quantity;
      
      // Check if new quantity exceeds stock
      if (newQuantity > availableStock) {
        throw new ValidationError(`Cannot add ${quantity} items. Maximum available: ${availableStock - existingItem[0].quantity}`);
      }

      await executeQuery(
        'UPDATE cart_items SET quantity = ?, updated_at = NOW() WHERE id = ?',
        [newQuantity, existingItem[0].id]
      );

      // Update Redis cache
      await cart.updateItem(userId, productId, newQuantity);

    } else {
      // Add new item to cart
      await executeQuery(`
        INSERT INTO cart_items (user_id, product_id, variation_id, quantity)
        VALUES (?, ?, ?, ?)
      `, [userId, productId, variationId, quantity]);

      // Update Redis cache
      await cart.addItem(userId, productId, quantity);
    }

    logger.info('Item added to cart:', {
      userId,
      productId,
      variationId,
      quantity
    });

    // Get updated cart
    const updatedCart = await getCartData(userId);

    res.status(201).json({
      message: 'Item added to cart successfully',
      cart: updatedCart
    });

  } catch (error) {
    logger.error('Add to cart error:', error);
    
    if (error instanceof ValidationError || error instanceof NotFoundError) {
      throw error;
    }
    
    res.status(500).json({
      error: 'Failed to add item to cart',
      code: 'ADD_TO_CART_ERROR'
    });
  }
};

// Update cart item quantity
const updateCartItem = async (req, res) => {
  try {
    const userId = req.user.id;
    const { id } = req.params;
    const { quantity } = req.body;

    // Validate input
    const validation = validateInput(req.body, {
      quantity: 'required|integer|min:1|max:100'
    });

    if (!validation.isValid) {
      throw new ValidationError('Validation failed', validation.errors);
    }

    // Check if cart item exists and belongs to user
    const cartItem = await executeQuery(`
      SELECT ci.*, p.status as product_status, pv.is_active as variation_active
      FROM cart_items ci
      JOIN products p ON ci.product_id = p.id
      LEFT JOIN product_variations pv ON ci.variation_id = pv.id
      WHERE ci.id = ? AND ci.user_id = ?
    `, [id, userId]);

    if (cartItem.length === 0) {
      throw new NotFoundError('Cart item not found');
    }

    const item = cartItem[0];

    // Check if product/variation is still active
    if (item.product_status !== 'active' || (item.variation_id && !item.variation_active)) {
      throw new ValidationError('Product is no longer available');
    }

    // Check stock availability
    const stockQuery = `
      SELECT quantity, reserved_quantity
      FROM inventory
      WHERE product_id = ? 
      AND ${item.variation_id ? 'variation_id = ?' : 'variation_id IS NULL'}
    `;
    
    const stockParams = item.variation_id ? [item.product_id, item.variation_id] : [item.product_id];
    const stockResult = await executeQuery(stockQuery, stockParams);
    
    if (stockResult.length === 0) {
      throw new ValidationError('Product is out of stock');
    }

    const availableStock = stockResult[0].quantity - stockResult[0].reserved_quantity;
    if (availableStock < quantity) {
      throw new ValidationError(`Insufficient stock. Available: ${availableStock}`);
    }

    // Update cart item
    await executeQuery(
      'UPDATE cart_items SET quantity = ?, updated_at = NOW() WHERE id = ?',
      [quantity, id]
    );

    // Update Redis cache
    await cart.updateItem(userId, item.product_id, quantity);

    logger.info('Cart item updated:', {
      userId,
      cartItemId: id,
      newQuantity: quantity
    });

    // Get updated cart
    const updatedCart = await getCartData(userId);

    res.json({
      message: 'Cart item updated successfully',
      cart: updatedCart
    });

  } catch (error) {
    logger.error('Update cart item error:', error);
    
    if (error instanceof ValidationError || error instanceof NotFoundError) {
      throw error;
    }
    
    res.status(500).json({
      error: 'Failed to update cart item',
      code: 'UPDATE_CART_ERROR'
    });
  }
};

// Remove item from cart
const removeFromCart = async (req, res) => {
  try {
    const userId = req.user.id;
    const { id } = req.params;

    // Check if cart item exists and belongs to user
    const cartItem = await executeQuery(
      'SELECT product_id FROM cart_items WHERE id = ? AND user_id = ?',
      [id, userId]
    );

    if (cartItem.length === 0) {
      throw new NotFoundError('Cart item not found');
    }

    // Remove from database
    await executeQuery('DELETE FROM cart_items WHERE id = ?', [id]);

    // Update Redis cache
    await cart.removeItem(userId, cartItem[0].product_id);

    logger.info('Item removed from cart:', {
      userId,
      cartItemId: id
    });

    // Get updated cart
    const updatedCart = await getCartData(userId);

    res.json({
      message: 'Item removed from cart successfully',
      cart: updatedCart
    });

  } catch (error) {
    logger.error('Remove from cart error:', error);
    
    if (error instanceof NotFoundError) {
      throw error;
    }
    
    res.status(500).json({
      error: 'Failed to remove item from cart',
      code: 'REMOVE_FROM_CART_ERROR'
    });
  }
};

// Clear entire cart
const clearCart = async (req, res) => {
  try {
    const userId = req.user.id;

    // Remove all items from database
    await executeQuery('DELETE FROM cart_items WHERE user_id = ?', [userId]);

    // Clear Redis cache
    await cart.clear(userId);

    logger.info('Cart cleared:', { userId });

    res.json({
      message: 'Cart cleared successfully',
      cart: {
        items: [],
        summary: {
          itemCount: 0,
          totalQuantity: 0,
          subtotal: 0,
          estimatedShipping: 0,
          estimatedTax: 0,
          estimatedTotal: 0,
          totalWeight: 0,
          hasUnavailableItems: false,
          requiresShipping: false
        }
      }
    });

  } catch (error) {
    logger.error('Clear cart error:', error);
    res.status(500).json({
      error: 'Failed to clear cart',
      code: 'CLEAR_CART_ERROR'
    });
  }
};

// Get cart item count
const getCartCount = async (req, res) => {
  try {
    const userId = req.user.id;

    const result = await executeQuery(
      'SELECT SUM(quantity) as total_items FROM cart_items WHERE user_id = ?',
      [userId]
    );

    const count = result[0].total_items || 0;

    res.json({
      count: parseInt(count)
    });

  } catch (error) {
    logger.error('Get cart count error:', error);
    res.status(500).json({
      error: 'Failed to get cart count',
      code: 'GET_CART_COUNT_ERROR'
    });
  }
};

// Apply coupon to cart
const applyCoupon = async (req, res) => {
  try {
    const userId = req.user.id;
    const { code } = req.body;

    if (!code) {
      throw new ValidationError('Coupon code is required');
    }

    // Get cart total
    const cartData = await getCartData(userId);
    const subtotal = cartData.summary.subtotal;

    if (subtotal === 0) {
      throw new ValidationError('Cart is empty');
    }

    // Validate coupon
    const coupon = await findOne('coupons', {
      code: code.toUpperCase(),
      is_active: true
    });

    if (!coupon) {
      throw new ValidationError('Invalid coupon code');
    }

    // Check coupon validity
    const now = new Date();
    if (coupon.starts_at && new Date(coupon.starts_at) > now) {
      throw new ValidationError('Coupon is not yet active');
    }

    if (coupon.expires_at && new Date(coupon.expires_at) < now) {
      throw new ValidationError('Coupon has expired');
    }

    if (coupon.usage_limit && coupon.usage_count >= coupon.usage_limit) {
      throw new ValidationError('Coupon usage limit exceeded');
    }

    // Check minimum amount
    if (coupon.minimum_amount && subtotal < coupon.minimum_amount) {
      throw new ValidationError(`Minimum order amount of $${coupon.minimum_amount} required`);
    }

    // Check user usage limit
    const userUsage = await executeQuery(
      'SELECT COUNT(*) as usage_count FROM coupon_usage WHERE coupon_id = ? AND user_id = ?',
      [coupon.id, userId]
    );

    if (userUsage[0].usage_count >= coupon.user_limit) {
      throw new ValidationError('You have already used this coupon');
    }

    // Calculate discount
    let discountAmount = 0;
    if (coupon.type === 'percentage') {
      discountAmount = subtotal * (coupon.value / 100);
    } else if (coupon.type === 'fixed_amount') {
      discountAmount = coupon.value;
    } else if (coupon.type === 'free_shipping') {
      discountAmount = cartData.summary.estimatedShipping;
    }

    // Apply maximum discount limit
    if (coupon.maximum_amount && discountAmount > coupon.maximum_amount) {
      discountAmount = coupon.maximum_amount;
    }

    // Ensure discount doesn't exceed subtotal
    discountAmount = Math.min(discountAmount, subtotal);

    // Store coupon in session/cache for checkout
    await cache.set(`cart_coupon:${userId}`, {
      couponId: coupon.id,
      code: coupon.code,
      type: coupon.type,
      value: coupon.value,
      discountAmount,
      appliedAt: new Date().toISOString()
    }, 3600); // 1 hour expiry

    logger.info('Coupon applied to cart:', {
      userId,
      couponCode: code,
      discountAmount
    });

    // Return updated cart with discount
    const updatedSummary = {
      ...cartData.summary,
      discountAmount: parseFloat(discountAmount.toFixed(2)),
      estimatedTotal: parseFloat((cartData.summary.subtotal + cartData.summary.estimatedShipping + cartData.summary.estimatedTax - discountAmount).toFixed(2)),
      appliedCoupon: {
        code: coupon.code,
        type: coupon.type,
        discountAmount: parseFloat(discountAmount.toFixed(2))
      }
    };

    res.json({
      message: 'Coupon applied successfully',
      discount: {
        code: coupon.code,
        type: coupon.type,
        amount: parseFloat(discountAmount.toFixed(2))
      },
      cart: {
        ...cartData,
        summary: updatedSummary
      }
    });

  } catch (error) {
    logger.error('Apply coupon error:', error);
    
    if (error instanceof ValidationError) {
      throw error;
    }
    
    res.status(500).json({
      error: 'Failed to apply coupon',
      code: 'APPLY_COUPON_ERROR'
    });
  }
};

// Remove coupon from cart
const removeCoupon = async (req, res) => {
  try {
    const userId = req.user.id;

    // Remove coupon from cache
    await cache.del(`cart_coupon:${userId}`);

    logger.info('Coupon removed from cart:', { userId });

    // Get updated cart without discount
    const cartData = await getCartData(userId);

    res.json({
      message: 'Coupon removed successfully',
      cart: cartData
    });

  } catch (error) {
    logger.error('Remove coupon error:', error);
    res.status(500).json({
      error: 'Failed to remove coupon',
      code: 'REMOVE_COUPON_ERROR'
    });
  }
};

// Validate cart before checkout
const validateCart = async (req, res) => {
  try {
    const userId = req.user.id;

    // Get cart items with current product info
    const cartItems = await executeQuery(`
      SELECT 
        ci.id,
        ci.product_id,
        ci.variation_id,
        ci.quantity,
        p.name as product_name,
        p.status as product_status,
        p.price as product_price,
        pv.price as variation_price,
        pv.is_active as variation_active,
        COALESCE(pv.price, p.price) as current_price,
        i.quantity as stock_quantity,
        i.reserved_quantity
      FROM cart_items ci
      JOIN products p ON ci.product_id = p.id
      LEFT JOIN product_variations pv ON ci.variation_id = pv.id
      LEFT JOIN inventory i ON (
        (ci.variation_id IS NULL AND i.product_id = p.id AND i.variation_id IS NULL) OR
        (ci.variation_id IS NOT NULL AND i.variation_id = ci.variation_id)
      )
      WHERE ci.user_id = ?
    `, [userId]);

    if (cartItems.length === 0) {
      throw new ValidationError('Cart is empty');
    }

    const validationErrors = [];
    const unavailableItems = [];

    for (const item of cartItems) {
      const availableStock = (item.stock_quantity || 0) - (item.reserved_quantity || 0);
      
      // Check if product is still active
      if (item.product_status !== 'active') {
        unavailableItems.push({
          id: item.id,
          productName: item.product_name,
          reason: 'Product is no longer available'
        });
        continue;
      }

      // Check if variation is still active
      if (item.variation_id && !item.variation_active) {
        unavailableItems.push({
          id: item.id,
          productName: item.product_name,
          reason: 'Product variation is no longer available'
        });
        continue;
      }

      // Check stock availability
      if (availableStock < item.quantity) {
        validationErrors.push({
          id: item.id,
          productName: item.product_name,
          requestedQuantity: item.quantity,
          availableQuantity: availableStock,
          reason: `Insufficient stock. Available: ${availableStock}`
        });
      }
    }

    // Check applied coupon validity
    let couponValidation = null;
    const appliedCoupon = await cache.get(`cart_coupon:${userId}`);
    
    if (appliedCoupon) {
      const coupon = await findOne('coupons', {
        id: appliedCoupon.couponId,
        is_active: true
      });

      if (!coupon) {
        couponValidation = { valid: false, reason: 'Coupon is no longer valid' };
      } else {
        const now = new Date();
        if (coupon.expires_at && new Date(coupon.expires_at) < now) {
          couponValidation = { valid: false, reason: 'Coupon has expired' };
        } else if (coupon.usage_limit && coupon.usage_count >= coupon.usage_limit) {
          couponValidation = { valid: false, reason: 'Coupon usage limit exceeded' };
        } else {
          couponValidation = { valid: true };
        }
      }
    }

    const isValid = validationErrors.length === 0 && unavailableItems.length === 0 && 
                   (!couponValidation || couponValidation.valid);

    res.json({
      isValid,
      errors: validationErrors,
      unavailableItems,
      couponValidation,
      message: isValid ? 'Cart is valid for checkout' : 'Cart validation failed'
    });

  } catch (error) {
    logger.error('Validate cart error:', error);
    
    if (error instanceof ValidationError) {
      throw error;
    }
    
    res.status(500).json({
      error: 'Failed to validate cart',
      code: 'VALIDATE_CART_ERROR'
    });
  }
};

// Save cart for later (for guest users converting to registered)
const saveCartForLater = async (req, res) => {
  try {
    const userId = req.user.id;
    const { guestCartItems } = req.body;

    if (!Array.isArray(guestCartItems) || guestCartItems.length === 0) {
      return res.json({
        message: 'No guest cart items to save',
        mergedCount: 0
      });
    }

    let mergedCount = 0;

    for (const guestItem of guestCartItems) {
      const { productId, variationId, quantity } = guestItem;

      // Validate product exists
      const product = await findOne('products', {
        id: productId,
        status: 'active',
        deleted_at: null
      });

      if (!product) continue;

      // Check if item already exists in user's cart
      const existingItem = await executeQuery(`
        SELECT id, quantity FROM cart_items 
        WHERE user_id = ? AND product_id = ? 
        AND ${variationId ? 'variation_id = ?' : 'variation_id IS NULL'}
      `, variationId ? [userId, productId, variationId] : [userId, productId]);

      if (existingItem.length > 0) {
        // Update existing item (add quantities)
        const newQuantity = existingItem[0].quantity + quantity;
        await executeQuery(
          'UPDATE cart_items SET quantity = ?, updated_at = NOW() WHERE id = ?',
          [newQuantity, existingItem[0].id]
        );
      } else {
        // Add new item
        await executeQuery(`
          INSERT INTO cart_items (user_id, product_id, variation_id, quantity)
          VALUES (?, ?, ?, ?)
        `, [userId, productId, variationId, quantity]);
      }

      mergedCount++;
    }

    logger.info('Guest cart merged:', {
      userId,
      mergedItems: mergedCount
    });

    // Get updated cart
    const updatedCart = await getCartData(userId);

    res.json({
      message: `Successfully merged ${mergedCount} items from guest cart`,
      mergedCount,
      cart: updatedCart
    });

  } catch (error) {
    logger.error('Save cart for later error:', error);
    res.status(500).json({
      error: 'Failed to save guest cart',
      code: 'SAVE_CART_ERROR'
    });
  }
};

// Helper function to get complete cart data
const getCartData = async (userId) => {
  const cartItems = await executeQuery(`
    SELECT 
      ci.id,
      ci.product_id,
      ci.variation_id,
      ci.quantity,
      ci.added_at,
      p.name as product_name,
      p.slug as product_slug,
      p.price as product_price,
      p.status as product_status,
      pv.price as variation_price,
      pv.sku as variation_sku,
      pv.is_active as variation_active,
      COALESCE(pv.sku, p.sku) as sku,
      COALESCE(pv.price, p.price) as price,
      i.quantity as stock_quantity,
      i.reserved_quantity,
      pi.image_url,
      p.weight,
      p.is_digital,
      p.requires_shipping
    FROM cart_items ci
    JOIN products p ON ci.product_id = p.id
    LEFT JOIN product_variations pv ON ci.variation_id = pv.id
    LEFT JOIN inventory i ON (
      (ci.variation_id IS NULL AND i.product_id = p.id AND i.variation_id IS NULL) OR
      (ci.variation_id IS NOT NULL AND i.variation_id = ci.variation_id)
    )
    LEFT JOIN product_images pi ON p.id = pi.product_id AND pi.is_primary = true
    WHERE ci.user_id = ?
    ORDER BY ci.added_at DESC
  `, [userId]);

  let subtotal = 0;
  let totalItems = 0;
  let totalWeight = 0;
  let hasUnavailableItems = false;

  const items = cartItems.map(item => {
    const availableStock = (item.stock_quantity || 0) - (item.reserved_quantity || 0);
    const isAvailable = item.product_status === 'active' && 
                       (!item.variation_id || item.variation_active) && 
                       availableStock >= item.quantity;

    if (!isAvailable) {
      hasUnavailableItems = true;
    }

    const itemTotal = isAvailable ? item.price * item.quantity : 0;
    subtotal += itemTotal;
    totalItems += item.quantity;
    
    if (item.weight && item.requires_shipping) {
      totalWeight += item.weight * item.quantity;
    }

    return {
      id: item.id,
      productId: item.product_id,
      variationId: item.variation_id,
      productName: item.product_name,
      productSlug: item.product_slug,
      sku: item.sku,
      price: parseFloat(item.price),
      quantity: item.quantity,
      total: parseFloat(itemTotal.toFixed(2)),
      imageUrl: item.image_url,
      stockQuantity: availableStock,
      isAvailable,
      isDigital: item.is_digital,
      requiresShipping: item.requires_shipping,
      weight: item.weight,
      addedAt: item.added_at
    };
  });

  const requiresShipping = items.some(item => item.requiresShipping && item.isAvailable);
  const estimatedShipping = requiresShipping ? (subtotal >= 100 ? 0 : 10) : 0;
  const estimatedTax = subtotal * 0.08;
  const estimatedTotal = subtotal + estimatedShipping + estimatedTax;

  return {
    items,
    summary: {
      itemCount: items.length,
      totalQuantity: totalItems,
      subtotal: parseFloat(subtotal.toFixed(2)),
      estimatedShipping: parseFloat(estimatedShipping.toFixed(2)),
      estimatedTax: parseFloat(estimatedTax.toFixed(2)),
      estimatedTotal: parseFloat(estimatedTotal.toFixed(2)),
      totalWeight: parseFloat(totalWeight.toFixed(2)),
      hasUnavailableItems,
      requiresShipping
    }
  };
};

module.exports = {
  getCart,
  addToCart,
  updateCartItem,
  removeFromCart,
  clearCart,
  getCartCount,
  applyCoupon,
  removeCoupon,
  validateCart,
  saveCartForLater
};
        