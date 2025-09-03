const { executeQuery, findOne } = require('../config/database');
const { analytics } = require('../config/redis');
const logger = require('../utils/logger');
const { NotFoundError, ValidationError, ConflictError } = require('../middleware/errorHandler');

// Get user's wishlist
const getWishlist = async (req, res) => {
  try {
    const userId = req.user.id;
    const { page = 1, limit = 12 } = req.query;
    const offset = (page - 1) * limit;

    // Get wishlist items with product details
    const wishlistItems = await executeQuery(`
      SELECT 
        w.id,
        w.product_id,
        w.added_at,
        p.name as product_name,
        p.slug as product_slug,
        p.price,
        p.compare_price,
        p.status,
        p.average_rating,
        p.review_count,
        pi.image_url,
        i.quantity as stock_quantity,
        i.reserved_quantity
      FROM wishlists w
      JOIN products p ON w.product_id = p.id
      LEFT JOIN inventory i ON p.id = i.product_id AND i.variation_id IS NULL
      LEFT JOIN product_images pi ON p.id = pi.product_id AND pi.is_primary = true
      WHERE w.user_id = ? AND p.deleted_at IS NULL
      ORDER BY w.added_at DESC
      LIMIT ? OFFSET ?
    `, [userId, parseInt(limit), parseInt(offset)]);

    // Get total count
    const countResult = await executeQuery(`
      SELECT COUNT(*) as total
      FROM wishlists w
      JOIN products p ON w.product_id = p.id
      WHERE w.user_id = ? AND p.deleted_at IS NULL
    `, [userId]);

    const totalCount = countResult[0].total;
    const totalPages = Math.ceil(totalCount / limit);

    // Transform wishlist items
    const items = wishlistItems.map(item => {
      const availableStock = (item.stock_quantity || 0) - (item.reserved_quantity || 0);
      const isAvailable = item.status === 'active' && availableStock > 0;

      return {
        id: item.id,
        productId: item.product_id,
        productName: item.product_name,
        productSlug: item.product_slug,
        price: parseFloat(item.price),
        comparePrice: item.compare_price ? parseFloat(item.compare_price) : null,
        imageUrl: item.image_url,
        isAvailable,
        stockQuantity: availableStock,
        averageRating: parseFloat(item.average_rating) || 0,
        reviewCount: item.review_count || 0,
        addedAt: item.added_at
      };
    });

    res.json({
      items,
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
    logger.error('Get wishlist error:', error);
    res.status(500).json({
      error: 'Failed to retrieve wishlist',
      code: 'GET_WISHLIST_ERROR'
    });
  }
};

// Add product to wishlist
const addToWishlist = async (req, res) => {
  try {
    const userId = req.user.id;
    const { productId } = req.body;

    if (!productId) {
      throw new ValidationError('Product ID is required');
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

    // Check if item already exists in wishlist
    const existingItem = await findOne('wishlists', {
      user_id: userId,
      product_id: productId
    });

    if (existingItem) {
      throw new ConflictError('Product is already in your wishlist');
    }

    // Add to wishlist
    const wishlistId = await executeQuery(
      'INSERT INTO wishlists (user_id, product_id) VALUES (?, ?)',
      [userId, productId]
    );

    // Track wishlist analytics
    await analytics.trackView(productId, userId, 'wishlist');

    logger.info('Product added to wishlist:', {
      userId,
      productId,
      wishlistId: wishlistId.insertId
    });

    // Get the added item details
    const addedItem = await executeQuery(`
      SELECT 
        w.id,
        w.product_id,
        w.added_at,
        p.name as product_name,
        p.slug as product_slug,
        p.price,
        p.compare_price,
        p.average_rating,
        p.review_count,
        pi.image_url,
        i.quantity as stock_quantity,
        i.reserved_quantity
      FROM wishlists w
      JOIN products p ON w.product_id = p.id
      LEFT JOIN inventory i ON p.id = i.product_id AND i.variation_id IS NULL
      LEFT JOIN product_images pi ON p.id = pi.product_id AND pi.is_primary = true
      WHERE w.id = ?
    `, [wishlistId.insertId]);

    const item = addedItem[0];
    const availableStock = (item.stock_quantity || 0) - (item.reserved_quantity || 0);

    res.status(201).json({
      message: 'Product added to wishlist successfully',
      item: {
        id: item.id,
        productId: item.product_id,
        productName: item.product_name,
        productSlug: item.product_slug,
        price: parseFloat(item.price),
        comparePrice: item.compare_price ? parseFloat(item.compare_price) : null,
        imageUrl: item.image_url,
        isAvailable: availableStock > 0,
        stockQuantity: availableStock,
        averageRating: parseFloat(item.average_rating) || 0,
        reviewCount: item.review_count || 0,
        addedAt: item.added_at
      }
    });

  } catch (error) {
    logger.error('Add to wishlist error:', error);
    
    if (error instanceof ValidationError || error instanceof NotFoundError || error instanceof ConflictError) {
      throw error;
    }
    
    res.status(500).json({
      error: 'Failed to add product to wishlist',
      code: 'ADD_TO_WISHLIST_ERROR'
    });
  }
};

// Remove product from wishlist
const removeFromWishlist = async (req, res) => {
  try {
    const userId = req.user.id;
    const { id } = req.params;

    // Check if wishlist item exists and belongs to user
    const wishlistItem = await findOne('wishlists', {
      id,
      user_id: userId
    });

    if (!wishlistItem) {
      throw new NotFoundError('Wishlist item not found');
    }

    // Remove from wishlist
    await executeQuery('DELETE FROM wishlists WHERE id = ?', [id]);

    logger.info('Product removed from wishlist:', {
      userId,
      wishlistItemId: id,
      productId: wishlistItem.product_id
    });

    res.json({
      message: 'Product removed from wishlist successfully'
    });

  } catch (error) {
    logger.error('Remove from wishlist error:', error);
    
    if (error instanceof NotFoundError) {
      throw error;
    }
    
    res.status(500).json({
      error: 'Failed to remove product from wishlist',
      code: 'REMOVE_FROM_WISHLIST_ERROR'
    });
  }
};

// Remove product from wishlist by product ID
const removeProductFromWishlist = async (req, res) => {
  try {
    const userId = req.user.id;
    const { productId } = req.params;

    // Check if product exists in user's wishlist
    const wishlistItem = await findOne('wishlists', {
      user_id: userId,
      product_id: productId
    });

    if (!wishlistItem) {
      throw new NotFoundError('Product not found in wishlist');
    }

    // Remove from wishlist
    await executeQuery('DELETE FROM wishlists WHERE user_id = ? AND product_id = ?', [userId, productId]);

    logger.info('Product removed from wishlist by product ID:', {
      userId,
      productId
    });

    res.json({
      message: 'Product removed from wishlist successfully'
    });

  } catch (error) {
    logger.error('Remove product from wishlist error:', error);
    
    if (error instanceof NotFoundError) {
      throw error;
    }
    
    res.status(500).json({
      error: 'Failed to remove product from wishlist',
      code: 'REMOVE_PRODUCT_FROM_WISHLIST_ERROR'
    });
  }
};

// Clear entire wishlist
const clearWishlist = async (req, res) => {
  try {
    const userId = req.user.id;

    // Remove all items from wishlist
    const result = await executeQuery('DELETE FROM wishlists WHERE user_id = ?', [userId]);

    logger.info('Wishlist cleared:', {
      userId,
      removedItems: result.affectedRows
    });

    res.json({
      message: 'Wishlist cleared successfully',
      removedItems: result.affectedRows
    });

  } catch (error) {
    logger.error('Clear wishlist error:', error);
    res.status(500).json({
      error: 'Failed to clear wishlist',
      code: 'CLEAR_WISHLIST_ERROR'
    });
  }
};

// Check if product is in wishlist
const checkWishlistStatus = async (req, res) => {
  try {
    const userId = req.user.id;
    const { productId } = req.params;

    const wishlistItem = await findOne('wishlists', {
      user_id: userId,
      product_id: productId
    });

    res.json({
      inWishlist: !!wishlistItem,
      wishlistItemId: wishlistItem ? wishlistItem.id : null
    });

  } catch (error) {
    logger.error('Check wishlist status error:', error);
    res.status(500).json({
      error: 'Failed to check wishlist status',
      code: 'CHECK_WISHLIST_ERROR'
    });
  }
};

// Get wishlist count
const getWishlistCount = async (req, res) => {
  try {
    const userId = req.user.id;

    const result = await executeQuery(`
      SELECT COUNT(*) as count
      FROM wishlists w
      JOIN products p ON w.product_id = p.id
      WHERE w.user_id = ? AND p.deleted_at IS NULL AND p.status = 'active'
    `, [userId]);

    const count = result[0].count || 0;

    res.json({
      count: parseInt(count)
    });

  } catch (error) {
    logger.error('Get wishlist count error:', error);
    res.status(500).json({
      error: 'Failed to get wishlist count',
      code: 'GET_WISHLIST_COUNT_ERROR'
    });
  }
};

// Move items from wishlist to cart
const moveToCart = async (req, res) => {
  try {
    const userId = req.user.id;
    const { wishlistItemIds, quantity = 1 } = req.body;

    if (!Array.isArray(wishlistItemIds) || wishlistItemIds.length === 0) {
      throw new ValidationError('Wishlist item IDs are required');
    }

    const movedItems = [];
    const failedItems = [];

    for (const itemId of wishlistItemIds) {
      try {
        // Get wishlist item
        const wishlistItem = await executeQuery(`
          SELECT w.*, p.status, p.name
          FROM wishlists w
          JOIN products p ON w.product_id = p.id
          WHERE w.id = ? AND w.user_id = ?
        `, [itemId, userId]);

        if (wishlistItem.length === 0) {
          failedItems.push({
            itemId,
            reason: 'Wishlist item not found'
          });
          continue;
        }

        const item = wishlistItem[0];

        // Check product availability
        if (item.status !== 'active') {
          failedItems.push({
            itemId,
            productName: item.name,
            reason: 'Product is no longer available'
          });
          continue;
        }

        // Check stock
        const stockResult = await executeQuery(`
          SELECT quantity, reserved_quantity
          FROM inventory
          WHERE product_id = ? AND variation_id IS NULL
        `, [item.product_id]);

        if (stockResult.length === 0) {
          failedItems.push({
            itemId,
            productName: item.name,
            reason: 'Product is out of stock'
          });
          continue;
        }

        const availableStock = stockResult[0].quantity - stockResult[0].reserved_quantity;
        if (availableStock < quantity) {
          failedItems.push({
            itemId,
            productName: item.name,
            reason: `Insufficient stock. Available: ${availableStock}`
          });
          continue;
        }

        // Check if item already exists in cart
        const existingCartItem = await executeQuery(`
          SELECT id, quantity FROM cart_items 
          WHERE user_id = ? AND product_id = ? AND variation_id IS NULL
        `, [userId, item.product_id]);

        if (existingCartItem.length > 0) {
          // Update existing cart item
          const newQuantity = existingCartItem[0].quantity + quantity;
          
          if (newQuantity > availableStock) {
            failedItems.push({
              itemId,
              productName: item.name,
              reason: `Cannot add ${quantity} items. Maximum available: ${availableStock - existingCartItem[0].quantity}`
            });
            continue;
          }

          await executeQuery(
            'UPDATE cart_items SET quantity = ?, updated_at = NOW() WHERE id = ?',
            [newQuantity, existingCartItem[0].id]
          );
        } else {
          // Add new cart item
          await executeQuery(`
            INSERT INTO cart_items (user_id, product_id, quantity)
            VALUES (?, ?, ?)
          `, [userId, item.product_id, quantity]);
        }

        // Remove from wishlist
        await executeQuery('DELETE FROM wishlists WHERE id = ?', [itemId]);

        movedItems.push({
          itemId,
          productId: item.product_id,
          productName: item.name,
          quantity
        });

      } catch (itemError) {
        logger.error('Error moving wishlist item to cart:', itemError);
        failedItems.push({
          itemId,
          reason: 'Failed to move item to cart'
        });
      }
    }

    logger.info('Wishlist items moved to cart:', {
      userId,
      movedCount: movedItems.length,
      failedCount: failedItems.length
    });

    res.json({
      message: `${movedItems.length} items moved to cart successfully`,
      movedItems,
      failedItems: failedItems.length > 0 ? failedItems : undefined
    });

  } catch (error) {
    logger.error('Move to cart error:', error);
    
    if (error instanceof ValidationError) {
      throw error;
    }
    
    res.status(500).json({
      error: 'Failed to move items to cart',
      code: 'MOVE_TO_CART_ERROR'
    });
  }
};

// Get wishlist recommendations based on user's wishlist
const getWishlistRecommendations = async (req, res) => {
  try {
    const userId = req.user.id;
    const { limit = 8 } = req.query;

    // Get recommended products based on wishlist items
    const recommendations = await executeQuery(`
      SELECT DISTINCT
        p.id,
        p.name,
        p.slug,
        p.price,
        p.compare_price,
        p.average_rating,
        p.review_count,
        pi.image_url,
        i.quantity as stock_quantity
      FROM products p
      JOIN product_categories pc
       ON p.id = pc.product_id
      JOIN product_categories pc2 ON pc.category_id = pc2.category_id
      JOIN wishlists w ON pc2.product_id = w.product_id
      LEFT JOIN inventory i ON p.id = i.product_id AND i.variation_id IS NULL
      LEFT JOIN product_images pi ON p.id = pi.product_id AND pi.is_primary = true
      WHERE w.user_id = ?
      AND p.id NOT IN (SELECT product_id FROM wishlists WHERE user_id = ?)
      AND p.status = 'active'
      AND p.deleted_at IS NULL
      AND (i.quantity - COALESCE(i.reserved_quantity, 0)) > 0
      ORDER BY p.average_rating DESC, p.review_count DESC
      LIMIT ?
    `, [userId, userId, parseInt(limit)]);

    const transformedRecommendations = recommendations.map(product => ({
      id: product.id,
      name: product.name,
      slug: product.slug,
      price: parseFloat(product.price),
      comparePrice: product.compare_price ? parseFloat(product.compare_price) : null,
      averageRating: parseFloat(product.average_rating) || 0,
      reviewCount: product.review_count || 0,
      imageUrl: product.image_url,
      stockQuantity: product.stock_quantity || 0
    }));

    res.json({
      recommendations: transformedRecommendations
    });

  } catch (error) {
    logger.error('Get wishlist recommendations error:', error);
    res.status(500).json({
      error: 'Failed to get recommendations',
      code: 'GET_RECOMMENDATIONS_ERROR'
    });
  }
};

// Share wishlist (generate shareable link)
const shareWishlist = async (req, res) => {
  try {
    const userId = req.user.id;
    const { isPublic = false, expiresIn = 30 } = req.body; // expiresIn days

    // Generate a shareable token
    const crypto = require('crypto');
    const shareToken = crypto.randomBytes(32).toString('hex');
    const expiresAt = new Date();
    expiresAt.setDate(expiresAt.getDate() + expiresIn);

    // Store share configuration in cache
    await cache.set(`wishlist_share:${shareToken}`, {
      userId,
      isPublic,
      createdAt: new Date().toISOString(),
      expiresAt: expiresAt.toISOString()
    }, expiresIn * 24 * 60 * 60); // Convert days to seconds

    const shareUrl = `${process.env.FRONTEND_URL}/wishlist/shared/${shareToken}`;

    logger.info('Wishlist shared:', {
      userId,
      shareToken,
      isPublic,
      expiresAt
    });

    res.json({
      message: 'Wishlist shared successfully',
      shareUrl,
      shareToken,
      expiresAt
    });

  } catch (error) {
    logger.error('Share wishlist error:', error);
    res.status(500).json({
      error: 'Failed to share wishlist',
      code: 'SHARE_WISHLIST_ERROR'
    });
  }
};

// Get shared wishlist
const getSharedWishlist = async (req, res) => {
  try {
    const { shareToken } = req.params;

    // Get share configuration
    const shareConfig = await cache.get(`wishlist_share:${shareToken}`);

    if (!shareConfig) {
      throw new NotFoundError('Shared wishlist not found or expired');
    }

    // Check if it's expired
    if (new Date() > new Date(shareConfig.expiresAt)) {
      await cache.del(`wishlist_share:${shareToken}`);
      throw new NotFoundError('Shared wishlist has expired');
    }

    // Get wishlist items
    const wishlistItems = await executeQuery(`
      SELECT 
        w.id,
        w.product_id,
        w.added_at,
        p.name as product_name,
        p.slug as product_slug,
        p.price,
        p.compare_price,
        p.status,
        p.average_rating,
        p.review_count,
        pi.image_url,
        i.quantity as stock_quantity,
        i.reserved_quantity
      FROM wishlists w
      JOIN products p ON w.product_id = p.id
      LEFT JOIN inventory i ON p.id = i.product_id AND i.variation_id IS NULL
      LEFT JOIN product_images pi ON p.id = pi.product_id AND pi.is_primary = true
      WHERE w.user_id = ? AND p.deleted_at IS NULL
      ORDER BY w.added_at DESC
    `, [shareConfig.userId]);

    // Get user info for display
    const user = await findOne('users', { id: shareConfig.userId }, 'first_name, last_name');

    const items = wishlistItems.map(item => {
      const availableStock = (item.stock_quantity || 0) - (item.reserved_quantity || 0);
      const isAvailable = item.status === 'active' && availableStock > 0;

      return {
        id: item.id,
        productId: item.product_id,
        productName: item.product_name,
        productSlug: item.product_slug,
        price: parseFloat(item.price),
        comparePrice: item.compare_price ? parseFloat(item.compare_price) : null,
        imageUrl: item.image_url,
        isAvailable,
        stockQuantity: availableStock,
        averageRating: parseFloat(item.average_rating) || 0,
        reviewCount: item.review_count || 0,
        addedAt: item.added_at
      };
    });

    res.json({
      wishlist: {
        items,
        owner: {
          name: `${user.first_name} ${user.last_name}`
        },
        isPublic: shareConfig.isPublic,
        createdAt: shareConfig.createdAt,
        expiresAt: shareConfig.expiresAt
      }
    });

  } catch (error) {
    logger.error('Get shared wishlist error:', error);
    
    if (error instanceof NotFoundError) {
      throw error;
    }
    
    res.status(500).json({
      error: 'Failed to get shared wishlist',
      code: 'GET_SHARED_WISHLIST_ERROR'
    });
  }
};

// Export wishlist to various formats
const exportWishlist = async (req, res) => {
  try {
    const userId = req.user.id;
    const { format = 'json' } = req.query;

    // Get wishlist items
    const wishlistItems = await executeQuery(`
      SELECT 
        w.added_at,
        p.name as product_name,
        p.slug as product_slug,
        p.sku,
        p.price,
        p.compare_price,
        p.brand,
        p.description,
        pi.image_url
      FROM wishlists w
      JOIN products p ON w.product_id = p.id
      LEFT JOIN product_images pi ON p.id = pi.product_id AND pi.is_primary = true
      WHERE w.user_id = ? AND p.deleted_at IS NULL
      ORDER BY w.added_at DESC
    `, [userId]);

    const user = await findOne('users', { id: userId }, 'first_name, last_name, email');

    const exportData = {
      user: {
        name: `${user.first_name} ${user.last_name}`,
        email: user.email
      },
      exportedAt: new Date().toISOString(),
      totalItems: wishlistItems.length,
      items: wishlistItems.map(item => ({
        productName: item.product_name,
        productSlug: item.product_slug,
        sku: item.sku,
        price: parseFloat(item.price),
        comparePrice: item.compare_price ? parseFloat(item.compare_price) : null,
        brand: item.brand,
        description: item.description,
        imageUrl: item.image_url,
        addedAt: item.added_at
      }))
    };

    if (format === 'csv') {
      // Generate CSV
      const csv = require('csv-stringify');
      const headers = [
        'Product Name',
        'SKU',
        'Price',
        'Compare Price',
        'Brand',
        'Added Date'
      ];

      const csvData = wishlistItems.map(item => [
        item.product_name,
        item.sku,
        item.price,
        item.compare_price || '',
        item.brand || '',
        item.added_at
      ]);

      csv([headers, ...csvData], (err, output) => {
        if (err) {
          throw err;
        }

        res.setHeader('Content-Type', 'text/csv');
        res.setHeader('Content-Disposition', `attachment; filename="wishlist_${userId}_${Date.now()}.csv"`);
        res.send(output);
      });

    } else if (format === 'pdf') {
      // For PDF generation, you would typically use a library like puppeteer or jsPDF
      // This is a simplified response
      res.json({
        message: 'PDF export is not implemented yet',
        data: exportData
      });

    } else {
      // JSON format (default)
      res.setHeader('Content-Type', 'application/json');
      res.setHeader('Content-Disposition', `attachment; filename="wishlist_${userId}_${Date.now()}.json"`);
      res.json(exportData);
    }

    logger.info('Wishlist exported:', {
      userId,
      format,
      itemCount: wishlistItems.length
    });

  } catch (error) {
    logger.error('Export wishlist error:', error);
    res.status(500).json({
      error: 'Failed to export wishlist',
      code: 'EXPORT_WISHLIST_ERROR'
    });
  }
};

// Get wishlist analytics
const getWishlistAnalytics = async (req, res) => {
  try {
    const userId = req.user.id;

    // Get basic analytics
    const analytics = await executeQuery(`
      SELECT 
        COUNT(*) as total_items,
        AVG(p.price) as average_price,
        SUM(p.price) as total_value,
        MIN(w.added_at) as first_added,
        MAX(w.added_at) as last_added,
        COUNT(CASE WHEN p.status = 'active' THEN 1 END) as available_items,
        COUNT(CASE WHEN p.status != 'active' THEN 1 END) as unavailable_items
      FROM wishlists w
      JOIN products p ON w.product_id = p.id
      WHERE w.user_id = ? AND p.deleted_at IS NULL
    `, [userId]);

    // Get category breakdown
    const categoryBreakdown = await executeQuery(`
      SELECT 
        c.name as category_name,
        COUNT(*) as item_count,
        AVG(p.price) as average_price
      FROM wishlists w
      JOIN products p ON w.product_id = p.id
      JOIN product_categories pc ON p.id = pc.product_id
      JOIN categories c ON pc.category_id = c.id
      WHERE w.user_id = ? AND p.deleted_at IS NULL
      GROUP BY c.id, c.name
      ORDER BY item_count DESC
    `, [userId]);

    // Get price range breakdown
    const priceRanges = await executeQuery(`
      SELECT 
        CASE 
          WHEN p.price < 25 THEN 'Under $25'
          WHEN p.price < 50 THEN '$25 - $50'
          WHEN p.price < 100 THEN '$50 - $100'
          WHEN p.price < 200 THEN '$100 - $200'
          ELSE 'Over $200'
        END as price_range,
        COUNT(*) as item_count
      FROM wishlists w
      JOIN products p ON w.product_id = p.id
      WHERE w.user_id = ? AND p.deleted_at IS NULL
      GROUP BY price_range
      ORDER BY MIN(p.price)
    `, [userId]);

    const stats = analytics[0];

    res.json({
      summary: {
        totalItems: stats.total_items || 0,
        availableItems: stats.available_items || 0,
        unavailableItems: stats.unavailable_items || 0,
        totalValue: parseFloat(stats.total_value) || 0,
        averagePrice: parseFloat(stats.average_price) || 0,
        firstAdded: stats.first_added,
        lastAdded: stats.last_added
      },
      categoryBreakdown: categoryBreakdown.map(cat => ({
        categoryName: cat.category_name,
        itemCount: cat.item_count,
        averagePrice: parseFloat(cat.average_price)
      })),
      priceRanges: priceRanges.map(range => ({
        range: range.price_range,
        itemCount: range.item_count
      }))
    });

  } catch (error) {
    logger.error('Get wishlist analytics error:', error);
    res.status(500).json({
      error: 'Failed to get wishlist analytics',
      code: 'GET_WISHLIST_ANALYTICS_ERROR'
    });
  }
};

module.exports = {
  getWishlist,
  addToWishlist,
  removeFromWishlist,
  removeProductFromWishlist,
  clearWishlist,
  checkWishlistStatus,
  getWishlistCount,
  moveToCart,
  getWishlistRecommendations,
  shareWishlist,
  getSharedWishlist,
  exportWishlist,
  getWishlistAnalytics
};