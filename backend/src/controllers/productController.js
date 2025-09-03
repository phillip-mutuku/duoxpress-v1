const { v4: uuidv4 } = require('uuid');
const { 
  executeQuery, 
  findOne, 
  findMany, 
  create, 
  update, 
  remove, 
  paginate,
  searchProducts 
} = require('../config/database');
const { analytics } = require('../config/redis');
const { uploadImage, deleteImage } = require('../config/cloudinary');
const logger = require('../utils/logger');
const { validateInput } = require('../utils/validation');

// Get all products with filtering, sorting, and pagination
const getProducts = async (req, res) => {
  try {
    const {
      page = 1,
      limit = 12,
      sortBy = 'created_at',
      sortOrder = 'DESC',
      category,
      brand,
      minPrice,
      maxPrice,
      status = 'active',
      featured,
      search,
      attributes = {}
    } = req.query;

    let whereClause = 'WHERE p.deleted_at IS NULL';
    const params = [];

    // Status filter
    if (status) {
      whereClause += ' AND p.status = ?';
      params.push(status);
    }

    // Category filter
    if (category) {
      whereClause += ' AND p.id IN (SELECT product_id FROM product_categories WHERE category_id = ?)';
      params.push(category);
    }

    // Brand filter
    if (brand) {
      whereClause += ' AND p.brand = ?';
      params.push(brand);
    }

    // Price filters
    if (minPrice) {
      whereClause += ' AND p.price >= ?';
      params.push(minPrice);
    }

    if (maxPrice) {
      whereClause += ' AND p.price <= ?';
      params.push(maxPrice);
    }

    // Featured filter
    if (featured !== undefined) {
      whereClause += ' AND p.featured = ?';
      params.push(featured === 'true');
    }

    // Search filter
    if (search) {
      whereClause += ` AND (
        MATCH(p.name, p.description, p.short_description, p.search_keywords, p.tags) 
        AGAINST (? IN NATURAL LANGUAGE MODE)
        OR p.name LIKE ? 
        OR p.sku LIKE ?
        OR p.brand LIKE ?
      )`;
      params.push(search, `%${search}%`, `%${search}%`, `%${search}%`);
    }

    const offset = (page - 1) * limit;

    // Fixed query with proper GROUP BY clause
    const query = `
      SELECT 
        p.id,
        p.uuid,
        p.name,
        p.slug,
        p.description,
        p.short_description,
        p.sku,
        p.price,
        p.compare_price,
        p.brand,
        p.type,
        p.status,
        p.featured,
        p.average_rating,
        p.review_count,
        p.created_at,
        p.updated_at,
        COALESCE(i.quantity, 0) as stock_quantity,
        COALESCE(i.reserved_quantity, 0) as reserved_quantity,
        GROUP_CONCAT(DISTINCT c.name ORDER BY c.name SEPARATOR ',') as categories,
        GROUP_CONCAT(DISTINCT pi.image_url ORDER BY pi.sort_order SEPARATOR ',') as images
      FROM products p
      LEFT JOIN inventory i ON p.id = i.product_id AND i.variation_id IS NULL
      LEFT JOIN product_categories pc ON p.id = pc.product_id
      LEFT JOIN categories c ON pc.category_id = c.id
      LEFT JOIN product_images pi ON p.id = pi.product_id
      ${whereClause}
      GROUP BY p.id, p.uuid, p.name, p.slug, p.description, p.short_description, p.sku, 
               p.price, p.compare_price, p.brand, p.type, p.status, p.featured, 
               p.average_rating, p.review_count, p.created_at, p.updated_at, 
               i.quantity, i.reserved_quantity
      ORDER BY p.${sortBy} ${sortOrder}
      LIMIT ? OFFSET ?
    `;

    const products = await executeQuery(query, [...params, parseInt(limit), parseInt(offset)]);

    // Get total count
    const countQuery = `
      SELECT COUNT(DISTINCT p.id) as total
      FROM products p
      LEFT JOIN product_categories pc ON p.id = pc.product_id
      ${whereClause}
    `;
    const countResult = await executeQuery(countQuery, params);
    const totalCount = countResult[0].total;

    const totalPages = Math.ceil(totalCount / limit);

    // Transform products for response
    const transformedProducts = products.map(product => ({
      id: product.id,
      uuid: product.uuid,
      name: product.name,
      slug: product.slug,
      description: product.description,
      shortDescription: product.short_description,
      sku: product.sku,
      price: parseFloat(product.price),
      comparePrice: product.compare_price ? parseFloat(product.compare_price) : null,
      brand: product.brand,
      type: product.type,
      status: product.status,
      featured: product.featured,
      stockQuantity: product.stock_quantity || 0,
      averageRating: parseFloat(product.average_rating) || 0,
      reviewCount: product.review_count || 0,
      images: product.images ? product.images.split(',') : [],
      categories: product.categories ? product.categories.split(',') : [],
      createdAt: product.created_at,
      updatedAt: product.updated_at
    }));

    res.json({
      products: transformedProducts,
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
    logger.error('Get products error:', error);
    res.status(500).json({
      error: 'Failed to retrieve products',
      code: 'GET_PRODUCTS_ERROR'
    });
  }
};

// Get single product by ID or slug
const getProduct = async (req, res) => {
  try {
    const { id } = req.params;
    const { userId } = req.user || {};

    // Check if ID is numeric (product ID) or string (slug)
    const isNumeric = /^\d+$/.test(id);
    const whereField = isNumeric ? 'p.id' : 'p.slug';

    const query = `
      SELECT 
        p.*,
        COALESCE(i.quantity, 0) as stock_quantity,
        COALESCE(i.reserved_quantity, 0) as reserved_quantity,
        GROUP_CONCAT(DISTINCT c.name ORDER BY c.name SEPARATOR ',') as categories,
        GROUP_CONCAT(DISTINCT CONCAT(c.id, ':', c.name) ORDER BY c.name SEPARATOR ',') as category_details,
        GROUP_CONCAT(DISTINCT pi.image_url ORDER BY pi.sort_order SEPARATOR ',') as images,
        GROUP_CONCAT(DISTINCT CONCAT(pa.name, ':', pav.value) ORDER BY pa.name SEPARATOR ',') as attributes
      FROM products p
      LEFT JOIN inventory i ON p.id = i.product_id AND i.variation_id IS NULL
      LEFT JOIN product_categories pc ON p.id = pc.product_id
      LEFT JOIN categories c ON pc.category_id = c.id
      LEFT JOIN product_images pi ON p.id = pi.product_id
      LEFT JOIN product_attribute_values pav ON p.id = pav.product_id
      LEFT JOIN product_attributes pa ON pav.attribute_id = pa.id
      WHERE ${whereField} = ? AND p.deleted_at IS NULL
      GROUP BY p.id
    `;

    const products = await executeQuery(query, [id]);
    const product = products[0];

    if (!product) {
      return res.status(404).json({
        error: 'Product not found',
        code: 'PRODUCT_NOT_FOUND'
      });
    }

    // Check if product is active (unless user is admin)
    if (product.status !== 'active' && (!req.user || req.user.role !== 'admin')) {
      return res.status(404).json({
        error: 'Product not found',
        code: 'PRODUCT_NOT_FOUND'
      });
    }

    // Track product view - with safe analytics check
    if (analytics && analytics.trackView) {
      try {
        await analytics.trackView(product.id, userId);
      } catch (analyticsError) {
        logger.warn('Analytics tracking failed:', analyticsError);
      }
    }

    // Get product variations if it's a variable product
    let variations = [];
    if (product.type === 'variable') {
      const variationQuery = `
        SELECT 
          pv.*,
          COALESCE(i.quantity, 0) as stock_quantity,
          GROUP_CONCAT(CONCAT(pa.name, ':', va.value) ORDER BY pa.name SEPARATOR ',') as attributes
        FROM product_variations pv
        LEFT JOIN inventory i ON pv.id = i.variation_id
        LEFT JOIN variation_attributes va ON pv.id = va.variation_id
        LEFT JOIN product_attributes pa ON va.attribute_id = pa.id
        WHERE pv.product_id = ? AND pv.is_active = true
        GROUP BY pv.id
        ORDER BY pv.price ASC
      `;
      
      variations = await executeQuery(variationQuery, [product.id]);
      variations = variations.map(variation => ({
        id: variation.id,
        sku: variation.sku,
        price: parseFloat(variation.price),
        comparePrice: variation.compare_price ? parseFloat(variation.compare_price) : null,
        stockQuantity: variation.stock_quantity || 0,
        imageUrl: variation.image_url,
        attributes: variation.attributes ? variation.attributes.split(',').reduce((acc, attr) => {
          const [key, value] = attr.split(':');
          acc[key] = value;
          return acc;
        }, {}) : {}
      }));
    }

    // Get recent reviews
    const reviewsQuery = `
      SELECT 
        r.*,
        u.first_name,
        u.last_name
      FROM reviews r
      JOIN users u ON r.user_id = u.id
      WHERE r.product_id = ? AND r.is_approved = true
      ORDER BY r.created_at DESC
      LIMIT 5
    `;
    
    const reviews = await executeQuery(reviewsQuery, [product.id]);
    const transformedReviews = reviews.map(review => ({
      id: review.id,
      rating: review.rating,
      title: review.title,
      comment: review.comment,
      isVerified: review.is_verified,
      helpfulCount: review.helpful_count,
      userName: `${review.first_name} ${review.last_name}`,
      createdAt: review.created_at
    }));

    // Get related products
    const relatedQuery = `
      SELECT DISTINCT
        p.id, p.uuid, p.name, p.slug, p.price, p.compare_price,
        p.average_rating, p.review_count,
        pi.image_url
      FROM products p
      JOIN product_categories pc1 ON p.id = pc1.product_id
      JOIN product_categories pc2 ON pc1.category_id = pc2.category_id
      LEFT JOIN product_images pi ON p.id = pi.product_id AND pi.is_primary = true
      WHERE pc2.product_id = ? 
      AND p.id != ? 
      AND p.status = 'active' 
      AND p.deleted_at IS NULL
      LIMIT 8
    `;
    
    const relatedProducts = await executeQuery(relatedQuery, [product.id, product.id]);

    const transformedProduct = {
      id: product.id,
      uuid: product.uuid,
      name: product.name,
      slug: product.slug,
      description: product.description,
      shortDescription: product.short_description,
      sku: product.sku,
      price: parseFloat(product.price),
      comparePrice: product.compare_price ? parseFloat(product.compare_price) : null,
      brand: product.brand,
      type: product.type,
      status: product.status,
      featured: product.featured,
      stockQuantity: product.stock_quantity || 0,
      weight: product.weight,
      dimensions: {
        length: product.dimensions_length,
        width: product.dimensions_width,
        height: product.dimensions_height
      },
      averageRating: parseFloat(product.average_rating) || 0,
      reviewCount: product.review_count || 0,
      images: product.images ? product.images.split(',') : [],
      categories: product.categories ? product.categories.split(',') : [],
      attributes: product.attributes ? product.attributes.split(',').reduce((acc, attr) => {
        const [key, value] = attr.split(':');
        if (key && value) acc[key] = value;
        return acc;
      }, {}) : {},
      variations,
      reviews: transformedReviews,
      relatedProducts,
      metaTitle: product.meta_title,
      metaDescription: product.meta_description,
      isDigital: product.is_digital,
      requiresShipping: product.requires_shipping,
      isTaxable: product.is_taxable,
      createdAt: product.created_at,
      updatedAt: product.updated_at
    };

    res.json({
      product: transformedProduct
    });

  } catch (error) {
    logger.error('Get product error:', error);
    res.status(500).json({
      error: 'Failed to retrieve product',
      code: 'GET_PRODUCT_ERROR'
    });
  }
};

// Search products with advanced filters
const searchProductsAdvanced = async (req, res) => {
  try {
    const searchParams = {
      query: req.query.q || '',
      category: req.query.category,
      minPrice: req.query.minPrice,
      maxPrice: req.query.maxPrice,
      brand: req.query.brand,
      attributes: {},
      sortBy: req.query.sortBy || 'relevance',
      sortOrder: req.query.sortOrder || 'DESC',
      page: parseInt(req.query.page) || 1,
      limit: parseInt(req.query.limit) || 12
    };

    // Parse attributes from query params
    Object.keys(req.query).forEach(key => {
      if (key.startsWith('attr_')) {
        const attrName = key.replace('attr_', '');
        searchParams.attributes[attrName] = req.query[key];
      }
    });

    // Track search analytics - with safe analytics check
    if (searchParams.query && analytics && analytics.trackSearch) {
      try {
        await analytics.trackSearch(
          searchParams.query, 
          0, // Will update with actual results count
          req.user?.id
        );
      } catch (analyticsError) {
        logger.warn('Search analytics tracking failed:', analyticsError);
      }
    }

    const result = await searchProducts(searchParams);

    // Transform products for response
    const transformedProducts = result.products.map(product => ({
      id: product.id,
      uuid: product.uuid,
      name: product.name,
      slug: product.slug,
      description: product.description,
      shortDescription: product.short_description,
      sku: product.sku,
      price: parseFloat(product.price),
      comparePrice: product.compare_price ? parseFloat(product.compare_price) : null,
      brand: product.brand,
      status: product.status,
      featured: product.featured,
      stockQuantity: product.stock_quantity || 0,
      averageRating: parseFloat(product.average_rating) || 0,
      reviewCount: product.review_count || 0,
      images: product.images ? product.images.split(',') : [],
      categories: product.categories ? product.categories.split(',') : []
    }));

    res.json({
      products: transformedProducts,
      pagination: result.pagination,
      searchQuery: searchParams.query,
      filters: {
        category: searchParams.category,
        minPrice: searchParams.minPrice,
        maxPrice: searchParams.maxPrice,
        brand: searchParams.brand,
        attributes: searchParams.attributes
      }
    });

  } catch (error) {
    logger.error('Search products error:', error);
    res.status(500).json({
      error: 'Failed to search products',
      code: 'SEARCH_PRODUCTS_ERROR'
    });
  }
};

// Get trending products
const getTrendingProducts = async (req, res) => {
  try {
    const { limit = 10 } = req.query;

    // Get trending product IDs from Redis analytics - with safe analytics check
    let trendingIds = [];
    if (analytics && analytics.getTrendingProducts) {
      try {
        trendingIds = await analytics.getTrendingProducts(parseInt(limit));
      } catch (analyticsError) {
        logger.warn('Analytics trending products failed:', analyticsError);
      }
    }

    if (trendingIds.length === 0) {
      // Fallback to most purchased products
      const query = `
        SELECT DISTINCT
          p.*,
          COALESCE(i.quantity, 0) as stock_quantity,
          GROUP_CONCAT(DISTINCT pi.image_url ORDER BY pi.sort_order SEPARATOR ',') as images
        FROM products p
        LEFT JOIN inventory i ON p.id = i.product_id AND i.variation_id IS NULL
        LEFT JOIN product_images pi ON p.id = pi.product_id
        WHERE p.status = 'active' AND p.deleted_at IS NULL
        GROUP BY p.id, i.quantity
        ORDER BY p.purchase_count DESC, p.view_count DESC
        LIMIT ?
      `;
      
      const products = await executeQuery(query, [parseInt(limit)]);
      
      return res.json({
        products: products.map(product => ({
          id: product.id,
          uuid: product.uuid,
          name: product.name,
          slug: product.slug,
          price: parseFloat(product.price),
          comparePrice: product.compare_price ? parseFloat(product.compare_price) : null,
          brand: product.brand,
          averageRating: parseFloat(product.average_rating) || 0,
          reviewCount: product.review_count || 0,
          stockQuantity: product.stock_quantity || 0,
          images: product.images ? product.images.split(',') : []
        }))
      });
    }

    // Get products by trending IDs
    const productIds = trendingIds.map(item => item.productId);
    const placeholders = productIds.map(() => '?').join(',');
    
    const query = `
      SELECT DISTINCT
        p.*,
        COALESCE(i.quantity, 0) as stock_quantity,
        GROUP_CONCAT(DISTINCT pi.image_url ORDER BY pi.sort_order SEPARATOR ',') as images
      FROM products p
      LEFT JOIN inventory i ON p.id = i.product_id AND i.variation_id IS NULL
      LEFT JOIN product_images pi ON p.id = pi.product_id
      WHERE p.id IN (${placeholders}) 
      AND p.status = 'active' 
      AND p.deleted_at IS NULL
      GROUP BY p.id, i.quantity
    `;
    
    const products = await executeQuery(query, productIds);

    // Sort products according to trending scores
    const sortedProducts = productIds.map(id => 
      products.find(product => product.id === id)
    ).filter(Boolean);

    const transformedProducts = sortedProducts.map(product => ({
      id: product.id,
      uuid: product.uuid,
      name: product.name,
      slug: product.slug,
      price: parseFloat(product.price),
      comparePrice: product.compare_price ? parseFloat(product.compare_price) : null,
      brand: product.brand,
      averageRating: parseFloat(product.average_rating) || 0,
      reviewCount: product.review_count || 0,
      stockQuantity: product.stock_quantity || 0,
      images: product.images ? product.images.split(',') : []
    }));

    res.json({
      products: transformedProducts
    });

  } catch (error) {
    logger.error('Get trending products error:', error);
    res.status(500).json({
      error: 'Failed to retrieve trending products',
      code: 'GET_TRENDING_PRODUCTS_ERROR'
    });
  }
};

// Get featured products
const getFeaturedProducts = async (req, res) => {
  try {
    const { limit = 10 } = req.query;

    const query = `
      SELECT DISTINCT
        p.*,
        COALESCE(i.quantity, 0) as stock_quantity,
        GROUP_CONCAT(DISTINCT pi.image_url ORDER BY pi.sort_order SEPARATOR ',') as images
      FROM products p
      LEFT JOIN inventory i ON p.id = i.product_id AND i.variation_id IS NULL
      LEFT JOIN product_images pi ON p.id = pi.product_id
      WHERE p.featured = true 
      AND p.status = 'active' 
      AND p.deleted_at IS NULL
      GROUP BY p.id, i.quantity
      ORDER BY p.created_at DESC
      LIMIT ?
    `;
    
    const products = await executeQuery(query, [parseInt(limit)]);

    const transformedProducts = products.map(product => ({
      id: product.id,
      uuid: product.uuid,
      name: product.name,
      slug: product.slug,
      description: product.description,
      price: parseFloat(product.price),
      comparePrice: product.compare_price ? parseFloat(product.compare_price) : null,
      brand: product.brand,
      averageRating: parseFloat(product.average_rating) || 0,
      reviewCount: product.review_count || 0,
      stockQuantity: product.stock_quantity || 0,
      images: product.images ? product.images.split(',') : []
    }));

    res.json({
      products: transformedProducts
    });

  } catch (error) {
    logger.error('Get featured products error:', error);
    res.status(500).json({
      error: 'Failed to retrieve featured products',
      code: 'GET_FEATURED_PRODUCTS_ERROR'
    });
  }
};

// Get new arrivals
const getNewArrivals = async (req, res) => {
  try {
    const { limit = 10, days = 30 } = req.query;

    const query = `
      SELECT DISTINCT
        p.*,
        COALESCE(i.quantity, 0) as stock_quantity,
        GROUP_CONCAT(DISTINCT pi.image_url ORDER BY pi.sort_order SEPARATOR ',') as images
      FROM products p
      LEFT JOIN inventory i ON p.id = i.product_id AND i.variation_id IS NULL
      LEFT JOIN product_images pi ON p.id = pi.product_id
      WHERE p.status = 'active' 
      AND p.deleted_at IS NULL
      AND p.created_at >= DATE_SUB(NOW(), INTERVAL ? DAY)
      GROUP BY p.id, i.quantity
      ORDER BY p.created_at DESC
      LIMIT ?
    `;
    
    const products = await executeQuery(query, [parseInt(days), parseInt(limit)]);

    const transformedProducts = products.map(product => ({
      id: product.id,
      uuid: product.uuid,
      name: product.name,
      slug: product.slug,
      price: parseFloat(product.price),
      comparePrice: product.compare_price ? parseFloat(product.compare_price) : null,
      brand: product.brand,
      averageRating: parseFloat(product.average_rating) || 0,
      reviewCount: product.review_count || 0,
      stockQuantity: product.stock_quantity || 0,
      images: product.images ? product.images.split(',') : [],
      createdAt: product.created_at
    }));

    res.json({
      products: transformedProducts
    });

  } catch (error) {
    logger.error('Get new arrivals error:', error);
    res.status(500).json({
      error: 'Failed to retrieve new arrivals',
      code: 'GET_NEW_ARRIVALS_ERROR'
    });
  }
};

// Get recommended products for user
const getRecommendedProducts = async (req, res) => {
  try {
    const userId = req.user?.id;
    const { limit = 10 } = req.query;

    if (!userId) {
      // Return popular products for non-authenticated users
      return getFeaturedProducts(req, res);
    }

    const query = `CALL GetRecommendedProducts(?, ?)`;
    const products = await executeQuery(query, [userId, parseInt(limit)]);

    // Transform the results
    const transformedProducts = products[0].map(product => ({
      id: product.id,
      uuid: product.uuid,
      name: product.name,
      slug: product.slug,
      price: parseFloat(product.price),
      comparePrice: product.compare_price ? parseFloat(product.compare_price) : null,
      brand: product.brand,
      averageRating: parseFloat(product.average_rating) || 0,
      reviewCount: product.review_count || 0,
      stockQuantity: product.stock_quantity || 0,
      recommendationScore: product.recommendation_score
    }));

    res.json({
      products: transformedProducts
    });

  } catch (error) {
    logger.error('Get recommended products error:', error);
    // Fallback to featured products
    return getFeaturedProducts(req, res);
  }
};

module.exports = {
  getProducts,
  getProduct,
  searchProductsAdvanced,
  getTrendingProducts,
  getFeaturedProducts,
  getNewArrivals,
  getRecommendedProducts
};