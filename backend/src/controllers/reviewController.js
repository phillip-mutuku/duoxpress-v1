const { 
    executeQuery, 
    executeTransaction,
    findOne, 
    create, 
    update, 
    remove 
  } = require('../config/database');
  const { cache } = require('../config/redis');
  const emailService = require('../services/emailService');
  const logger = require('../utils/logger');
  const { validateInput } = require('../utils/validation');
  const { NotFoundError, ValidationError, ConflictError, ForbiddenError } = require('../middleware/errorHandler');
  
  
  // Get reviews for a product
  const getProductReviews = async (req, res) => {
    try {
      const { productId } = req.params;
      const { 
        page = 1, 
        limit = 10, 
        sortBy = 'newest',
        rating = null,
        verified = null 
      } = req.query;
  
      // Check if product exists
      const product = await findOne('products', { 
        id: productId, 
        deleted_at: null 
      });
  
      if (!product) {
        throw new NotFoundError('Product not found');
      }
  
      let whereClause = 'WHERE r.product_id = ? AND r.is_approved = true';
      const params = [productId];
  
      // Filter by rating
      if (rating) {
        whereClause += ' AND r.rating = ?';
        params.push(rating);
      }
  
      // Filter by verified reviews
      if (verified !== null) {
        whereClause += ' AND r.is_verified = ?';
        params.push(verified === 'true');
      }
  
      // Determine sort order
      let orderClause = 'ORDER BY r.created_at DESC';
      switch (sortBy) {
        case 'oldest':
          orderClause = 'ORDER BY r.created_at ASC';
          break;
        case 'highest_rating':
          orderClause = 'ORDER BY r.rating DESC, r.created_at DESC';
          break;
        case 'lowest_rating':
          orderClause = 'ORDER BY r.rating ASC, r.created_at DESC';
          break;
        case 'most_helpful':
          orderClause = 'ORDER BY r.helpful_count DESC, r.created_at DESC';
          break;
        default:
          orderClause = 'ORDER BY r.created_at DESC';
      }
  
      const offset = (page - 1) * limit;
  
      // Get reviews
      const reviewsQuery = `
        SELECT 
          r.*,
          u.first_name,
          u.last_name,
          u.email,
          o.order_number
        FROM reviews r
        JOIN users u ON r.user_id = u.id
        LEFT JOIN orders o ON r.order_id = o.id
        ${whereClause}
        ${orderClause}
        LIMIT ? OFFSET ?
      `;
  
      const reviews = await executeQuery(reviewsQuery, [...params, parseInt(limit), parseInt(offset)]);
  
      // Get total count
      const countQuery = `
        SELECT COUNT(*) as total
        FROM reviews r
        ${whereClause}
      `;
      const countResult = await executeQuery(countQuery, params);
      const totalCount = countResult[0].total;
  
      // Get rating distribution
      const ratingDistQuery = `
        SELECT 
          rating,
          COUNT(*) as count
        FROM reviews
        WHERE product_id = ? AND is_approved = true
        GROUP BY rating
        ORDER BY rating DESC
      `;
      const ratingDist = await executeQuery(ratingDistQuery, [productId]);
  
      // Get review summary
      const summaryQuery = `
        SELECT 
          COUNT(*) as total_reviews,
          AVG(rating) as average_rating,
          COUNT(CASE WHEN is_verified = true THEN 1 END) as verified_reviews
        FROM reviews
        WHERE product_id = ? AND is_approved = true
      `;
      const summaryResult = await executeQuery(summaryQuery, [productId]);
      const summary = summaryResult[0];
  
      const totalPages = Math.ceil(totalCount / limit);
  
      // Transform reviews
      const transformedReviews = reviews.map(review => ({
        id: review.id,
        productId: review.product_id,
        userId: review.user_id,
        orderId: review.order_id,
        orderNumber: review.order_number,
        rating: review.rating,
        title: review.title,
        comment: review.comment,
        isVerified: review.is_verified,
        isApproved: review.is_approved,
        helpfulCount: review.helpful_count,
        userName: `${review.first_name} ${review.last_name}`,
        userInitials: `${review.first_name[0]}${review.last_name[0]}`,
        createdAt: review.created_at,
        updatedAt: review.updated_at
      }));
  
      // Create rating distribution object
      const ratingDistribution = { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0 };
      ratingDist.forEach(dist => {
        ratingDistribution[dist.rating] = dist.count;
      });
  
      res.json({
        reviews: transformedReviews,
        summary: {
          totalReviews: summary.total_reviews || 0,
          averageRating: parseFloat(summary.average_rating) || 0,
          verifiedReviews: summary.verified_reviews || 0,
          ratingDistribution
        },
        pagination: {
          page: parseInt(page),
          limit: parseInt(limit),
          totalCount,
          totalPages,
          hasNextPage: page < totalPages,
          hasPreviousPage: page > 1
        },
        filters: {
          sortBy,
          rating,
          verified
        }
      });
  
    } catch (error) {
      logger.error('Get product reviews error:', error);
      
      if (error instanceof NotFoundError) {
        throw error;
      }
      
      res.status(500).json({
        error: 'Failed to retrieve reviews',
        code: 'GET_REVIEWS_ERROR'
      });
    }
  };
  
  // Create a new review
  const createReview = async (req, res) => {
    try {
      const userId = req.user.id;
      const { productId, orderId, rating, title, comment } = req.body;
  
      // Validate input
      const validation = validateInput(req.body, {
        productId: 'required|integer',
        orderId: 'integer',
        rating: 'required|integer|min:1|max:5',
        title: 'string|max:255',
        comment: 'required|string|min:10|max:2000'
      });
  
      if (!validation.isValid) {
        throw new ValidationError('Validation failed', validation.errors);
      }
  
      // Check if product exists
      const product = await findOne('products', { 
        id: productId, 
        status: 'active',
        deleted_at: null 
      });
  
      if (!product) {
        throw new NotFoundError('Product not found or unavailable');
      }
  
      // Check if user already reviewed this product
      const existingReview = await findOne('reviews', {
        user_id: userId,
        product_id: productId
      });
  
      if (existingReview) {
        throw new ConflictError('You have already reviewed this product');
      }
  
      // If order ID is provided, verify the order and that user purchased this product
      let isVerified = false;
      if (orderId) {
        const orderItem = await executeQuery(`
          SELECT oi.*, o.user_id, o.status, o.payment_status
          FROM order_items oi
          JOIN orders o ON oi.order_id = o.id
          WHERE oi.order_id = ? AND oi.product_id = ? AND o.user_id = ?
        `, [orderId, productId, userId]);
  
        if (orderItem.length > 0) {
          const order = orderItem[0];
          // Mark as verified if order is delivered and paid
          isVerified = order.status === 'delivered' && order.payment_status === 'paid';
        } else {
          throw new ValidationError('You have not purchased this product in the specified order');
        }
      }
  
      // Create review
      const reviewData = {
        user_id: userId,
        product_id: productId,
        order_id: orderId || null,
        rating,
        title: title || null,
        comment,
        is_verified: isVerified,
        is_approved: false // Reviews need approval by default
      };
  
      const reviewId = await create('reviews', reviewData);
  
      // Clear product cache
      await cache.del(`product:${productId}`);
      await cache.clearPattern(`reviews:product:${productId}:*`);
  
      logger.info('Review created:', {
        reviewId,
        userId,
        productId,
        rating,
        isVerified
      });
  
      // Send notification to admins for approval
      try {
        await emailService.sendAdminNotification(
          'New Product Review Pending Approval',
          `A new review has been submitted for product "${product.name}" and needs approval.`,
          'normal'
        );
      } catch (emailError) {
        logger.error('Failed to send review notification email:', emailError);
      }
  
      res.status(201).json({
        message: 'Review submitted successfully and is pending approval',
        review: {
          id: reviewId,
          productId,
          rating,
          title,
          comment,
          isVerified,
          isApproved: false,
          createdAt: new Date().toISOString()
        }
      });
  
    } catch (error) {
      logger.error('Create review error:', error);
      
      if (error instanceof ValidationError || error instanceof NotFoundError || error instanceof ConflictError) {
        throw error;
      }
      
      res.status(500).json({
        error: 'Failed to create review',
        code: 'CREATE_REVIEW_ERROR'
      });
    }
  };
  
  // Update user's own review
  const updateReview = async (req, res) => {
    try {
      const userId = req.user.id;
      const { id } = req.params;
      const { rating, title, comment } = req.body;
  
      // Validate input
      const validation = validateInput(req.body, {
        rating: 'integer|min:1|max:5',
        title: 'string|max:255',
        comment: 'string|min:10|max:2000'
      });
  
      if (!validation.isValid) {
        throw new ValidationError('Validation failed', validation.errors);
      }
  
      // Check if review exists and belongs to user
      const review = await findOne('reviews', { id, user_id: userId });
  
      if (!review) {
        throw new NotFoundError('Review not found or access denied');
      }
  
      // Prepare update data
      const updateData = {};
      if (rating !== undefined) updateData.rating = rating;
      if (title !== undefined) updateData.title = title;
      if (comment !== undefined) updateData.comment = comment;
  
      // Reset approval if content changed
      if (rating !== undefined || comment !== undefined) {
        updateData.is_approved = false;
      }
  
      if (Object.keys(updateData).length === 0) {
        throw new ValidationError('No valid fields to update');
      }
  
      // Update review
      const success = await update('reviews', id, updateData);
  
      if (!success) {
        throw new Error('Failed to update review');
      }
  
      // Clear cache
      await cache.del(`product:${review.product_id}`);
      await cache.clearPattern(`reviews:product:${review.product_id}:*`);
  
      logger.info('Review updated:', {
        reviewId: id,
        userId,
        changes: updateData
      });
  
      // Get updated review
      const updatedReview = await executeQuery(`
        SELECT 
          r.*,
          u.first_name,
          u.last_name
        FROM reviews r
        JOIN users u ON r.user_id = u.id
        WHERE r.id = ?
      `, [id]);
  
      const transformedReview = {
        id: updatedReview[0].id,
        productId: updatedReview[0].product_id,
        rating: updatedReview[0].rating,
        title: updatedReview[0].title,
        comment: updatedReview[0].comment,
        isVerified: updatedReview[0].is_verified,
        isApproved: updatedReview[0].is_approved,
        helpfulCount: updatedReview[0].helpful_count,
        userName: `${updatedReview[0].first_name} ${updatedReview[0].last_name}`,
        createdAt: updatedReview[0].created_at,
        updatedAt: updatedReview[0].updated_at
      };
  
      res.json({
        message: 'Review updated successfully',
        review: transformedReview
      });
  
    } catch (error) {
      logger.error('Update review error:', error);
      
      if (error instanceof ValidationError || error instanceof NotFoundError) {
        throw error;
      }
      
      res.status(500).json({
        error: 'Failed to update review',
        code: 'UPDATE_REVIEW_ERROR'
      });
    }
  };
  
  // Delete user's own review
  const deleteReview = async (req, res) => {
    try {
      const userId = req.user.id;
      const { id } = req.params;
  
      // Check if review exists and belongs to user
      const review = await findOne('reviews', { id, user_id: userId });
  
      if (!review) {
        throw new NotFoundError('Review not found or access denied');
      }
  
      // Delete review
      await remove('reviews', id);
  
      // Clear cache
      await cache.del(`product:${review.product_id}`);
      await cache.clearPattern(`reviews:product:${review.product_id}:*`);
  
      logger.info('Review deleted:', {
        reviewId: id,
        userId,
        productId: review.product_id
      });
  
      res.json({
        message: 'Review deleted successfully'
      });
  
    } catch (error) {
      logger.error('Delete review error:', error);
      
      if (error instanceof NotFoundError) {
        throw error;
      }
      
      res.status(500).json({
        error: 'Failed to delete review',
        code: 'DELETE_REVIEW_ERROR'
      });
    }
  };
  
  // Mark review as helpful
  const markReviewHelpful = async (req, res) => {
    try {
      const userId = req.user.id;
      const { id } = req.params;
  
      // Check if review exists
      const review = await findOne('reviews', { 
        id, 
        is_approved: true 
      });
  
      if (!review) {
        throw new NotFoundError('Review not found');
      }
  
      // Check if user already marked this review as helpful
      const existingHelpful = await executeQuery(
        'SELECT id FROM review_helpful WHERE review_id = ? AND user_id = ?',
        [id, userId]
      );
  
      if (existingHelpful.length > 0) {
        throw new ConflictError('You have already marked this review as helpful');
      }
  
      // Add helpful mark and increment count
      await executeTransaction([
        {
          query: 'INSERT INTO review_helpful (review_id, user_id) VALUES (?, ?)',
          params: [id, userId]
        },
        {
          query: 'UPDATE reviews SET helpful_count = helpful_count + 1 WHERE id = ?',
          params: [id]
        }
      ]);
  
      // Get updated helpful count
      const updatedReview = await findOne('reviews', { id });
  
      logger.info('Review marked as helpful:', {
        reviewId: id,
        userId,
        newHelpfulCount: updatedReview.helpful_count
      });
  
      res.json({
        message: 'Review marked as helpful',
        helpfulCount: updatedReview.helpful_count
      });
  
    } catch (error) {
      logger.error('Mark review helpful error:', error);
      
      if (error instanceof NotFoundError || error instanceof ConflictError) {
        throw error;
      }
      
      res.status(500).json({
        error: 'Failed to mark review as helpful',
        code: 'MARK_HELPFUL_ERROR'
      });
    }
  };
  
  // Remove helpful mark from review
  const removeReviewHelpful = async (req, res) => {
    try {
      const userId = req.user.id;
      const { id } = req.params;
  
      // Check if user has marked this review as helpful
      const helpfulMark = await executeQuery(
        'SELECT id FROM review_helpful WHERE review_id = ? AND user_id = ?',
        [id, userId]
      );
  
      if (helpfulMark.length === 0) {
        throw new NotFoundError('Helpful mark not found');
      }
  
      // Remove helpful mark and decrement count
      await executeTransaction([
        {
          query: 'DELETE FROM review_helpful WHERE review_id = ? AND user_id = ?',
          params: [id, userId]
        },
        {
          query: 'UPDATE reviews SET helpful_count = GREATEST(helpful_count - 1, 0) WHERE id = ?',
          params: [id]
        }
      ]);
  
      // Get updated helpful count
      const updatedReview = await findOne('reviews', { id });
  
      logger.info('Review helpful mark removed:', {
        reviewId: id,
        userId,
        newHelpfulCount: updatedReview.helpful_count
      });
  
      res.json({
        message: 'Helpful mark removed',
        helpfulCount: updatedReview.helpful_count
      });
  
    } catch (error) {
      logger.error('Remove review helpful error:', error);
      
      if (error instanceof NotFoundError) {
        throw error;
      }
      
      res.status(500).json({
        error: 'Failed to remove helpful mark',
        code: 'REMOVE_HELPFUL_ERROR'
      });
    }
  };
  
  // Get user's reviews
  const getUserReviews = async (req, res) => {
    try {
      const userId = req.user.id;
      const { page = 1, limit = 10, status = 'all' } = req.query;
  
      let whereClause = 'WHERE r.user_id = ?';
      const params = [userId];
  
      if (status === 'approved') {
        whereClause += ' AND r.is_approved = true';
      } else if (status === 'pending') {
        whereClause += ' AND r.is_approved = false';
      }
  
      const offset = (page - 1) * limit;
  
      // Get user's reviews
      const reviewsQuery = `
        SELECT 
          r.*,
          p.name as product_name,
          p.slug as product_slug,
          pi.image_url as product_image
        FROM reviews r
        JOIN products p ON r.product_id = p.id
        LEFT JOIN product_images pi ON p.id = pi.product_id AND pi.is_primary = true
        ${whereClause}
        ORDER BY r.created_at DESC
        LIMIT ? OFFSET ?
      `;
  
      const reviews = await executeQuery(reviewsQuery, [...params, parseInt(limit), parseInt(offset)]);
  
      // Get total count
      const countQuery = `
        SELECT COUNT(*) as total
        FROM reviews r
        ${whereClause}
      `;
      const countResult = await executeQuery(countQuery, params);
      const totalCount = countResult[0].total;
  
      const totalPages = Math.ceil(totalCount / limit);
  
      // Transform reviews
      const transformedReviews = reviews.map(review => ({
        id: review.id,
        productId: review.product_id,
        productName: review.product_name,
        productSlug: review.product_slug,
        productImage: review.product_image,
        rating: review.rating,
        title: review.title,
        comment: review.comment,
        isVerified: review.is_verified,
        isApproved: review.is_approved,
        helpfulCount: review.helpful_count,
        createdAt: review.created_at,
        updatedAt: review.updated_at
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
      logger.error('Get user reviews error:', error);
      res.status(500).json({
        error: 'Failed to retrieve user reviews',
        code: 'GET_USER_REVIEWS_ERROR'
      });
    }
  };
  
  // Check if user can review a product
  const canUserReview = async (req, res) => {
    try {
      const userId = req.user.id;
      const { productId } = req.params;
  
      // Check if user already reviewed this product
      const existingReview = await findOne('reviews', {
        user_id: userId,
        product_id: productId
      });
  
      if (existingReview) {
        return res.json({
          canReview: false,
          reason: 'already_reviewed',
          existingReview: {
            id: existingReview.id,
            rating: existingReview.rating,
            isApproved: existingReview.is_approved
          }
        });
      }
  
      // Check if user has purchased this product
      const purchaseHistory = await executeQuery(`
        SELECT 
          o.id as order_id,
          o.order_number,
          o.status,
          o.payment_status,
          oi.created_at as purchase_date
        FROM order_items oi
        JOIN orders o ON oi.order_id = o.id
        WHERE o.user_id = ? AND oi.product_id = ?
        AND o.payment_status = 'paid'
        ORDER BY oi.created_at DESC
        LIMIT 1
      `, [userId, productId]);
  
      const hasPurchased = purchaseHistory.length > 0;
      const latestOrder = hasPurchased ? purchaseHistory[0] : null;
  
      res.json({
        canReview: true,
        hasPurchased,
        latestOrder: latestOrder ? {
          orderId: latestOrder.order_id,
          orderNumber: latestOrder.order_number,
          status: latestOrder.status,
          purchaseDate: latestOrder.purchase_date
        } : null
      });
  
    } catch (error) {
      logger.error('Check can user review error:', error);
      res.status(500).json({
        error: 'Failed to check review eligibility',
        code: 'CHECK_REVIEW_ELIGIBILITY_ERROR'
      });
    }
  };
  
  module.exports = {
    getProductReviews,
    createReview,
    updateReview,
    deleteReview,
    markReviewHelpful,
    removeReviewHelpful,
    getUserReviews,
    canUserReview
  };