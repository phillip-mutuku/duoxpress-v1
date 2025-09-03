const { v4: uuidv4 } = require('uuid');
const slug = require('slug');
const { 
  executeQuery, 
  findOne, 
  findMany,
  create, 
  update, 
  remove,
  softDelete
} = require('../config/database');
const { cache } = require('../config/redis');
const { uploadImage, deleteImage } = require('../config/cloudinary');
const logger = require('../utils/logger');
const { validateInput } = require('../utils/validation');
const { NotFoundError, ValidationError, ConflictError } = require('../middleware/errorHandler');


// Get all categories with hierarchy
const getCategories = async (req, res) => {
  try {
    const { 
      flat = false, 
      includeInactive = false, 
      withProductCount = false,
      parentId = null 
    } = req.query;

    // Check cache first - with safe cache check
    const cacheKey = `categories:${flat}:${includeInactive}:${withProductCount}:${parentId}`;
    let cached = null;
    
    if (cache && cache.get) {
      try {
        cached = await cache.get(cacheKey);
      } catch (cacheError) {
        logger.warn('Cache get error:', cacheError);
      }
    }
    
    if (cached) {
      return res.json(cached);
    }

    let whereClause = 'WHERE c.deleted_at IS NULL';
    const params = [];

    if (!includeInactive) {
      whereClause += ' AND c.is_active = true';
    }

    if (parentId !== null) {
      if (parentId === '0' || parentId === 'null') {
        whereClause += ' AND c.parent_id IS NULL';
      } else {
        whereClause += ' AND c.parent_id = ?';
        params.push(parentId);
      }
    }

    const productCountSelect = withProductCount ? `
      , (SELECT COUNT(DISTINCT pc.product_id) 
         FROM product_categories pc 
         JOIN products p ON pc.product_id = p.id 
         WHERE pc.category_id = c.id 
         AND p.status = 'active' 
         AND p.deleted_at IS NULL) as product_count
    ` : ', 0 as product_count';

    const query = `
      SELECT 
        c.id,
        c.uuid,
        c.name,
        c.slug,
        c.description,
        c.parent_id,
        c.level,
        c.path,
        c.image_url,
        c.meta_title,
        c.meta_description,
        c.is_active,
        c.sort_order,
        c.created_at,
        c.updated_at
        ${productCountSelect}
      FROM categories c
      ${whereClause}
      ORDER BY c.level ASC, c.sort_order ASC, c.name ASC
    `;

    const categories = await executeQuery(query, params);

    let result;
    if (flat) {
      result = categories.map(transformCategory);
    } else {
      result = buildCategoryTree(categories);
    }

    // Cache for 1 hour - with safe cache check
    if (cache && cache.set) {
      try {
        await cache.set(cacheKey, result, 3600);
      } catch (cacheError) {
        logger.warn('Cache set error:', cacheError);
      }
    }

    res.json(result);

  } catch (error) {
    logger.error('Get categories error:', error);
    res.status(500).json({
      error: 'Failed to retrieve categories',
      code: 'GET_CATEGORIES_ERROR'
    });
  }
};

// Get single category
const getCategory = async (req, res) => {
  try {
    const { id } = req.params;
    const { withProducts = false, productLimit = 12 } = req.query;

    // Check if ID is numeric (category ID) or string (slug)
    const isNumeric = /^\d+$/.test(id);
    const whereField = isNumeric ? 'c.id' : 'c.slug';

    const query = `
      SELECT 
        c.*,
        (SELECT COUNT(DISTINCT pc.product_id) 
         FROM product_categories pc 
         JOIN products p ON pc.product_id = p.id 
         WHERE pc.category_id = c.id 
         AND p.status = 'active' 
         AND p.deleted_at IS NULL) as product_count,
        parent.name as parent_name,
        parent.slug as parent_slug
      FROM categories c
      LEFT JOIN categories parent ON c.parent_id = parent.id
      WHERE ${whereField} = ? AND c.deleted_at IS NULL
    `;

    const categories = await executeQuery(query, [id]);
    const category = categories[0];

    if (!category) {
      throw new NotFoundError('Category not found');
    }

    const result = transformCategory(category);
    
    if (category.parent_id) {
      result.parent = {
        id: category.parent_id,
        name: category.parent_name,
        slug: category.parent_slug
      };
    }

    // Get child categories
    const children = await executeQuery(`
      SELECT 
        id, uuid, name, slug, description, image_url, is_active, sort_order,
        (SELECT COUNT(DISTINCT pc.product_id) 
         FROM product_categories pc 
         JOIN products p ON pc.product_id = p.id 
         WHERE pc.category_id = categories.id 
         AND p.status = 'active' 
         AND p.deleted_at IS NULL) as product_count
      FROM categories
      WHERE parent_id = ? AND deleted_at IS NULL AND is_active = true
      ORDER BY sort_order ASC, name ASC
    `, [category.id]);

    result.children = children.map(transformCategory);

    // Get products if requested
    if (withProducts) {
      const products = await executeQuery(`
        SELECT 
          p.id, p.uuid, p.name, p.slug, p.price, p.compare_price,
          p.average_rating, p.review_count, p.featured,
          pi.image_url,
          COALESCE(i.quantity, 0) as stock_quantity
        FROM products p
        JOIN product_categories pc ON p.id = pc.product_id
        LEFT JOIN inventory i ON p.id = i.product_id AND i.variation_id IS NULL
        LEFT JOIN product_images pi ON p.id = pi.product_id AND pi.is_primary = true
        WHERE pc.category_id = ?
        AND p.status = 'active'
        AND p.deleted_at IS NULL
        ORDER BY p.featured DESC, p.created_at DESC
        LIMIT ?
      `, [category.id, parseInt(productLimit)]);

      result.products = products.map(product => ({
        id: product.id,
        uuid: product.uuid,
        name: product.name,
        slug: product.slug,
        price: parseFloat(product.price),
        comparePrice: product.compare_price ? parseFloat(product.compare_price) : null,
        averageRating: parseFloat(product.average_rating) || 0,
        reviewCount: product.review_count || 0,
        featured: product.featured,
        imageUrl: product.image_url,
        stockQuantity: product.stock_quantity || 0
      }));
    }

    res.json(result);

  } catch (error) {
    logger.error('Get category error:', error);
    
    if (error instanceof NotFoundError) {
      throw error;
    }
    
    res.status(500).json({
      error: 'Failed to retrieve category',
      code: 'GET_CATEGORY_ERROR'
    });
  }
};

// Get category breadcrumbs
const getCategoryBreadcrumbs = async (req, res) => {
  try {
    const { id } = req.params;

    const category = await findOne('categories', { id, deleted_at: null });
    if (!category) {
      throw new NotFoundError('Category not found');
    }

    const breadcrumbs = [];
    let currentCategory = category;

    // Build breadcrumbs by traversing up the hierarchy
    while (currentCategory) {
      breadcrumbs.unshift({
        id: currentCategory.id,
        name: currentCategory.name,
        slug: currentCategory.slug,
        level: currentCategory.level
      });

      if (currentCategory.parent_id) {
        currentCategory = await findOne('categories', { 
          id: currentCategory.parent_id, 
          deleted_at: null 
        });
      } else {
        currentCategory = null;
      }
    }

    res.json({ breadcrumbs });

  } catch (error) {
    logger.error('Get category breadcrumbs error:', error);
    
    if (error instanceof NotFoundError) {
      throw error;
    }
    
    res.status(500).json({
      error: 'Failed to get category breadcrumbs',
      code: 'GET_BREADCRUMBS_ERROR'
    });
  }
};

// Create new category (Admin only)
const createCategory = async (req, res) => {
  try {
    const {
      name,
      description,
      parentId,
      imageUrl,
      metaTitle,
      metaDescription,
      isActive = true,
      sortOrder = 0
    } = req.body;

    // Validate input
    const validation = validateInput(req.body, {
      name: 'required|string|min:2|max:255',
      description: 'string|max:1000',
      parentId: 'integer',
      imageUrl: 'url',
      metaTitle: 'string|max:255',
      metaDescription: 'string|max:500',
      isActive: 'boolean',
      sortOrder: 'integer|min:0'
    });

    if (!validation.isValid) {
      throw new ValidationError('Validation failed', validation.errors);
    }

    // Generate slug
    const categorySlug = slug(name, { lower: true });
    let finalSlug = categorySlug;
    let counter = 1;
    
    while (await findOne('categories', { slug: finalSlug })) {
      finalSlug = `${categorySlug}-${counter}`;
      counter++;
    }

    // Validate parent category if specified
    let level = 0;
    let path = `/${finalSlug}`;
    
    if (parentId) {
      const parentCategory = await findOne('categories', { 
        id: parentId, 
        deleted_at: null 
      });
      
      if (!parentCategory) {
        throw new ValidationError('Parent category not found');
      }
      
      level = parentCategory.level + 1;
      path = `${parentCategory.path}/${finalSlug}`;
    }

    // Create category
    const categoryData = {
      uuid: uuidv4(),
      name,
      slug: finalSlug,
      description: description || null,
      parent_id: parentId || null,
      level,
      path,
      image_url: imageUrl || null,
      meta_title: metaTitle || null,
      meta_description: metaDescription || null,
      is_active: isActive,
      sort_order: sortOrder
    };

    const categoryId = await create('categories', categoryData);

    // Clear categories cache - with safe cache check
    if (cache && cache.clearPattern) {
      try {
        await cache.clearPattern('categories:*');
      } catch (cacheError) {
        logger.warn('Cache clear error:', cacheError);
      }
    }

    logger.logAdmin && logger.logAdmin(req.user.id, 'create_category', 'category', categoryId, null, categoryData);

    // Get created category with full details
    const createdCategory = await findOne('categories', { id: categoryId });

    res.status(201).json({
      message: 'Category created successfully',
      category: transformCategory(createdCategory)
    });

  } catch (error) {
    logger.error('Create category error:', error);
    
    if (error instanceof ValidationError) {
      throw error;
    }
    
    res.status(500).json({
      error: 'Failed to create category',
      code: 'CREATE_CATEGORY_ERROR'
    });
  }
};

// Update category (Admin only)
const updateCategory = async (req, res) => {
  try {
    const { id } = req.params;
    const updateData = req.body;

    // Check if category exists
    const existingCategory = await findOne('categories', { id, deleted_at: null });
    if (!existingCategory) {
      throw new NotFoundError('Category not found');
    }

    // Validate input
    const validation = validateInput(updateData, {
      name: 'string|min:2|max:255',
      description: 'string|max:1000',
      parentId: 'integer',
      imageUrl: 'url',
      metaTitle: 'string|max:255',
      metaDescription: 'string|max:500',
      isActive: 'boolean',
      sortOrder: 'integer|min:0'
    });

    if (!validation.isValid) {
      throw new ValidationError('Validation failed', validation.errors);
    }

    // Check if trying to set self as parent
    if (updateData.parentId && parseInt(updateData.parentId) === parseInt(id)) {
      throw new ValidationError('Category cannot be its own parent');
    }

    // Check for circular reference
    if (updateData.parentId) {
      const wouldCreateCircle = await checkCircularReference(id, updateData.parentId);
      if (wouldCreateCircle) {
        throw new ValidationError('This would create a circular reference');
      }
    }

    const categoryUpdateData = {};

    // Handle name and slug update
    if (updateData.name && updateData.name !== existingCategory.name) {
      const newSlug = slug(updateData.name, { lower: true });
      let finalSlug = newSlug;
      let counter = 1;
      
      while (await findOne('categories', { slug: finalSlug, id: { operator: '!=', value: id } })) {
        finalSlug = `${newSlug}-${counter}`;
        counter++;
      }
      
      categoryUpdateData.name = updateData.name;
      categoryUpdateData.slug = finalSlug;
    }

    // Handle other fields
    if (updateData.description !== undefined) categoryUpdateData.description = updateData.description;
    if (updateData.imageUrl !== undefined) categoryUpdateData.image_url = updateData.imageUrl;
    if (updateData.metaTitle !== undefined) categoryUpdateData.meta_title = updateData.metaTitle;
    if (updateData.metaDescription !== undefined) categoryUpdateData.meta_description = updateData.metaDescription;
    if (updateData.isActive !== undefined) categoryUpdateData.is_active = updateData.isActive;
    if (updateData.sortOrder !== undefined) categoryUpdateData.sort_order = updateData.sortOrder;

    // Handle parent change
    if (updateData.parentId !== undefined) {
      let newLevel = 0;
      let newPath;

      if (updateData.parentId) {
        const newParent = await findOne('categories', { 
          id: updateData.parentId, 
          deleted_at: null 
        });
        
        if (!newParent) {
          throw new ValidationError('Parent category not found');
        }
        
        newLevel = newParent.level + 1;
        newPath = `${newParent.path}/${categoryUpdateData.slug || existingCategory.slug}`;
      } else {
        newPath = `/${categoryUpdateData.slug || existingCategory.slug}`;
      }

      categoryUpdateData.parent_id = updateData.parentId;
      categoryUpdateData.level = newLevel;
      categoryUpdateData.path = newPath;
    }

    // Update category
    if (Object.keys(categoryUpdateData).length > 0) {
      await update('categories', id, categoryUpdateData);
    }

    // If hierarchy changed, update all descendants
    if (categoryUpdateData.level !== undefined || categoryUpdateData.path !== undefined) {
      await updateDescendants(id);
    }

    // Clear categories cache - with safe cache check
    if (cache && cache.clearPattern) {
      try {
        await cache.clearPattern('categories:*');
      } catch (cacheError) {
        logger.warn('Cache clear error:', cacheError);
      }
    }

    logger.logAdmin && logger.logAdmin(req.user.id, 'update_category', 'category', id, existingCategory, updateData);

    // Get updated category
    const updatedCategory = await findOne('categories', { id });

    res.json({
      message: 'Category updated successfully',
      category: transformCategory(updatedCategory)
    });

  } catch (error) {
    logger.error('Update category error:', error);
    
    if (error instanceof ValidationError || error instanceof NotFoundError) {
      throw error;
    }
    
    res.status(500).json({
      error: 'Failed to update category',
      code: 'UPDATE_CATEGORY_ERROR'
    });
  }
};

// Delete category (Admin only)
const deleteCategory = async (req, res) => {
  try {
    const { id } = req.params;
    const { moveProductsTo } = req.body;

    // Check if category exists
    const category = await findOne('categories', { id, deleted_at: null });
    if (!category) {
      throw new NotFoundError('Category not found');
    }

    // Check if category has child categories
    const childCategories = await executeQuery(
      'SELECT COUNT(*) as count FROM categories WHERE parent_id = ? AND deleted_at IS NULL',
      [id]
    );

    if (childCategories[0].count > 0) {
      throw new ValidationError('Cannot delete category with child categories. Please delete or move child categories first.');
    }

    // Check if category has products
    const productCount = await executeQuery(
      'SELECT COUNT(*) as count FROM product_categories WHERE category_id = ?',
      [id]
    );

    if (productCount[0].count > 0) {
      if (moveProductsTo) {
        // Validate destination category
        const destinationCategory = await findOne('categories', {
          id: moveProductsTo,
          deleted_at: null
        });

        if (!destinationCategory) {
          throw new ValidationError('Destination category not found');
        }

        // Move products to destination category
        await executeQuery(
          'UPDATE product_categories SET category_id = ? WHERE category_id = ?',
          [moveProductsTo, id]
        );

        logger.info('Products moved to new category:', {
          fromCategoryId: id,
          toCategoryId: moveProductsTo,
          productCount: productCount[0].count
        });
      } else {
        throw new ValidationError('Category has products. Please specify moveProductsTo category ID or remove products first.');
      }
    }

    // Soft delete category
    await softDelete('categories', id);

    // Clear categories cache - with safe cache check
    if (cache && cache.clearPattern) {
      try {
        await cache.clearPattern('categories:*');
      } catch (cacheError) {
        logger.warn('Cache clear error:', cacheError);
      }
    }

    logger.logAdmin && logger.logAdmin(req.user.id, 'delete_category', 'category', id, category, { moveProductsTo });

    res.json({
      message: 'Category deleted successfully',
      movedProducts: productCount[0].count
    });

  } catch (error) {
    logger.error('Delete category error:', error);
    
    if (error instanceof ValidationError || error instanceof NotFoundError) {
      throw error;
    }
    
    res.status(500).json({
      error: 'Failed to delete category',
      code: 'DELETE_CATEGORY_ERROR'
    });
  }
};

// Reorder categories (Admin only)
const reorderCategories = async (req, res) => {
  try {
    const { categoryOrders } = req.body;

    if (!Array.isArray(categoryOrders) || categoryOrders.length === 0) {
      throw new ValidationError('Category orders array is required');
    }

    // Validate category orders format
    for (const item of categoryOrders) {
      if (!item.id || typeof item.sortOrder !== 'number') {
        throw new ValidationError('Each item must have id and sortOrder');
      }
    }

    // Update sort orders
    const updatePromises = categoryOrders.map(item =>
      update('categories', item.id, { sort_order: item.sortOrder })
    );

    await Promise.all(updatePromises);

    // Clear categories cache - with safe cache check
    if (cache && cache.clearPattern) {
      try {
        await cache.clearPattern('categories:*');
      } catch (cacheError) {
        logger.warn('Cache clear error:', cacheError);
      }
    }

    logger.logAdmin && logger.logAdmin(req.user.id, 'reorder_categories', 'category', null, null, { categoryOrders });

    res.json({
      message: 'Categories reordered successfully',
      updatedCount: categoryOrders.length
    });

  } catch (error) {
    logger.error('Reorder categories error:', error);
    
    if (error instanceof ValidationError) {
      throw error;
    }
    
    res.status(500).json({
      error: 'Failed to reorder categories',
      code: 'REORDER_CATEGORIES_ERROR'
    });
  }
};

// Get category statistics (Admin only)
const getCategoryStatistics = async (req, res) => {
  try {
    const { startDate, endDate } = req.query;

    let dateFilter = '';
    const params = [];

    if (startDate && endDate) {
      dateFilter = 'AND p.created_at BETWEEN ? AND ?';
      params.push(startDate, endDate);
    }

    const statistics = await executeQuery(`
      SELECT 
        c.id,
        c.name,
        c.level,
        COUNT(DISTINCT pc.product_id) as total_products,
        COUNT(DISTINCT CASE WHEN p.status = 'active' THEN pc.product_id END) as active_products,
        COUNT(DISTINCT CASE WHEN p.featured = true THEN pc.product_id END) as featured_products,
        AVG(p.price) as average_price,
        SUM(CASE WHEN oi.id IS NOT NULL THEN oi.quantity ELSE 0 END) as total_sales,
        SUM(CASE WHEN oi.id IS NOT NULL THEN oi.total ELSE 0 END) as total_revenue
      FROM categories c
      LEFT JOIN product_categories pc ON c.id = pc.category_id
      LEFT JOIN products p ON pc.product_id = p.id AND p.deleted_at IS NULL ${dateFilter}
      LEFT JOIN order_items oi ON p.id = oi.product_id
      LEFT JOIN orders o ON oi.order_id = o.id AND o.status = 'delivered' AND o.payment_status = 'paid'
      WHERE c.deleted_at IS NULL
      GROUP BY c.id, c.name, c.level
      ORDER BY c.level ASC, total_revenue DESC
    `, params);

    const transformedStats = statistics.map(stat => ({
      id: stat.id,
      name: stat.name,
      level: stat.level,
      totalProducts: stat.total_products || 0,
      activeProducts: stat.active_products || 0,
      featuredProducts: stat.featured_products || 0,
      averagePrice: parseFloat(stat.average_price) || 0,
      totalSales: stat.total_sales || 0,
      totalRevenue: parseFloat(stat.total_revenue) || 0
    }));

    res.json({
      statistics: transformedStats,
      period: startDate && endDate ? { startDate, endDate } : null
    });

  } catch (error) {
    logger.error('Get category statistics error:', error);
    res.status(500).json({
      error: 'Failed to get category statistics',
      code: 'GET_CATEGORY_STATS_ERROR'
    });
  }
};

// Get popular categories based on product views
const getPopularCategories = async (req, res) => {
  try {
    const { limit = 10, days = 30 } = req.query;

    const popularCategories = await executeQuery(`
      SELECT 
        c.id,
        c.name,
        c.slug,
        c.image_url,
        COUNT(p.id) as product_count,
        AVG(p.view_count) as avg_views
      FROM categories c
      JOIN product_categories pc ON c.id = pc.category_id
      JOIN products p ON pc.product_id = p.id
      WHERE c.deleted_at IS NULL 
      AND c.is_active = true
      AND p.status = 'active'
      AND p.deleted_at IS NULL
      AND p.created_at >= DATE_SUB(NOW(), INTERVAL ? DAY)
      GROUP BY c.id, c.name, c.slug, c.image_url
      ORDER BY avg_views DESC, product_count DESC
      LIMIT ?
    `, [parseInt(days), parseInt(limit)]);

    const transformedCategories = popularCategories.map(category => ({
      id: category.id,
      name: category.name,
      slug: category.slug,
      imageUrl: category.image_url,
      productCount: category.product_count,
      averageViews: parseFloat(category.avg_views) || 0
    }));

    res.json({
      categories: transformedCategories,
      period: `${days} days`
    });

  } catch (error) {
    logger.error('Get popular categories error:', error);
    res.status(500).json({
      error: 'Failed to get popular categories',
      code: 'GET_POPULAR_CATEGORIES_ERROR'
    });
  }
};

// Search categories
const searchCategories = async (req, res) => {
  try {
    const { q, limit = 10 } = req.query;

    if (!q || q.trim().length < 2) {
      throw new ValidationError('Search query must be at least 2 characters long');
    }

    const searchQuery = `%${q.trim()}%`;

    const categories = await executeQuery(`
      SELECT 
        c.id,
        c.uuid,
        c.name,
        c.slug,
        c.description,
        c.level,
        c.path,
        c.image_url,
        (SELECT COUNT(DISTINCT pc.product_id) 
         FROM product_categories pc 
         JOIN products p ON pc.product_id = p.id 
         WHERE pc.category_id = c.id 
         AND p.status = 'active' 
         AND p.deleted_at IS NULL) as product_count
      FROM categories c
      WHERE c.deleted_at IS NULL 
      AND c.is_active = true
      AND (c.name LIKE ? OR c.description LIKE ?)
      ORDER BY 
        CASE WHEN c.name LIKE ? THEN 1 ELSE 2 END,
        c.level ASC,
        c.name ASC
      LIMIT ?
    `, [searchQuery, searchQuery, `${q.trim()}%`, parseInt(limit)]);

    const transformedCategories = categories.map(transformCategory);

    res.json({
      categories: transformedCategories,
      query: q.trim()
    });

  } catch (error) {
    logger.error('Search categories error:', error);
    
    if (error instanceof ValidationError) {
      throw error;
    }
    
    res.status(500).json({
      error: 'Failed to search categories',
      code: 'SEARCH_CATEGORIES_ERROR'
    });
  }
};

// Helper function to transform category data
const transformCategory = (category) => {
  return {
    id: category.id,
    uuid: category.uuid,
    name: category.name,
    slug: category.slug,
    description: category.description,
    parentId: category.parent_id,
    level: category.level,
    path: category.path,
    imageUrl: category.image_url,
    metaTitle: category.meta_title,
    metaDescription: category.meta_description,
    isActive: category.is_active,
    sortOrder: category.sort_order,
    productCount: category.product_count || 0,
    createdAt: category.created_at,
    updatedAt: category.updated_at
  };
};

// Helper function to build category tree
const buildCategoryTree = (categories) => {
  const categoryMap = new Map();
  const rootCategories = [];

  // Create a map of all categories
  categories.forEach(category => {
    const transformed = transformCategory(category);
    transformed.children = [];
    categoryMap.set(category.id, transformed);
  });

  // Build the tree structure
  categories.forEach(category => {
    const transformedCategory = categoryMap.get(category.id);
    
    if (category.parent_id) {
      const parent = categoryMap.get(category.parent_id);
      if (parent) {
        parent.children.push(transformedCategory);
      }
    } else {
      rootCategories.push(transformedCategory);
    }
  });

  return rootCategories;
};

// Helper function to check circular reference
const checkCircularReference = async (categoryId, newParentId) => {
  let currentParentId = newParentId;

  while (currentParentId) {
    if (parseInt(currentParentId) === parseInt(categoryId)) {
      return true; // Circular reference found
    }
    
    const parent = await findOne('categories', { id: currentParentId });
    currentParentId = parent ? parent.parent_id : null;
  }

  return false;
};

// Helper function to update all descendants when hierarchy changes
const updateDescendants = async (categoryId) => {
  try {
    // Get the updated category
    const category = await findOne('categories', { id: categoryId });
    if (!category) return;

    // Get all descendants
    const descendants = await executeQuery(`
      SELECT id, name, slug, level, path
      FROM categories
      WHERE path LIKE ? AND id != ? AND deleted_at IS NULL
      ORDER BY level ASC
    `, [`${category.path}/%`, categoryId]);

    // Update each descendant
    for (const descendant of descendants) {
     // Calculate new level and path
     const pathParts = descendant.path.split('/');
     const categoryPathParts = category.path.split('/');
     
     // Find where the paths diverge and rebuild
     const newLevel = category.level + (descendant.level - pathParts.length + categoryPathParts.length);
     const newPath = category.path + '/' + pathParts.slice(categoryPathParts.length).join('/');

     await update('categories', descendant.id, {
       level: newLevel,
       path: newPath
     });
   }
 } catch (error) {
   logger.error('Update descendants error:', error);
 }
};

// Get category tree for navigation
const getCategoryTree = async (req, res) => {
 try {
   const { maxDepth = 3 } = req.query;

   const categories = await executeQuery(`
     SELECT 
       c.id,
       c.uuid,
       c.name,
       c.slug,
       c.parent_id,
       c.level,
       c.image_url,
       c.sort_order,
       (SELECT COUNT(DISTINCT pc.product_id) 
        FROM product_categories pc 
        JOIN products p ON pc.product_id = p.id 
        WHERE pc.category_id = c.id 
        AND p.status = 'active' 
        AND p.deleted_at IS NULL) as product_count
     FROM categories c
     WHERE c.deleted_at IS NULL 
     AND c.is_active = true
     AND c.level <= ?
     ORDER BY c.level ASC, c.sort_order ASC, c.name ASC
   `, [parseInt(maxDepth)]);

   const tree = buildCategoryTree(categories);

   res.json({
     tree,
     maxDepth: parseInt(maxDepth),
     totalCategories: categories.length
   });

 } catch (error) {
   logger.error('Get category tree error:', error);
   res.status(500).json({
     error: 'Failed to get category tree',
     code: 'GET_CATEGORY_TREE_ERROR'
   });
 }
};

// Get categories with product counts for admin dashboard
const getCategoriesWithStats = async (req, res) => {
 try {
   const { includeEmpty = false } = req.query;

   let whereClause = 'WHERE c.deleted_at IS NULL';
   if (!includeEmpty) {
     whereClause += ` AND (SELECT COUNT(pc.product_id) 
                          FROM product_categories pc 
                          JOIN products p ON pc.product_id = p.id 
                          WHERE pc.category_id = c.id 
                          AND p.status = 'active' 
                          AND p.deleted_at IS NULL) > 0`;
   }

   const categories = await executeQuery(`
     SELECT 
       c.id,
       c.uuid,
       c.name,
       c.slug,
       c.description,
       c.parent_id,
       c.level,
       c.is_active,
       c.sort_order,
       c.created_at,
       c.updated_at,
       (SELECT COUNT(DISTINCT pc.product_id) 
        FROM product_categories pc 
        JOIN products p ON pc.product_id = p.id 
        WHERE pc.category_id = c.id 
        AND p.status = 'active' 
        AND p.deleted_at IS NULL) as active_products,
       (SELECT COUNT(DISTINCT pc.product_id) 
        FROM product_categories pc 
        JOIN products p ON pc.product_id = p.id 
        WHERE pc.category_id = c.id 
        AND p.deleted_at IS NULL) as total_products,
       (SELECT AVG(p.price) 
        FROM product_categories pc 
        JOIN products p ON pc.product_id = p.id 
        WHERE pc.category_id = c.id 
        AND p.status = 'active' 
        AND p.deleted_at IS NULL) as average_price,
       (SELECT COUNT(DISTINCT sc.id) 
        FROM categories sc 
        WHERE sc.parent_id = c.id 
        AND sc.deleted_at IS NULL) as subcategory_count
     FROM categories c
     ${whereClause}
     ORDER BY c.level ASC, c.sort_order ASC, c.name ASC
   `);

   const transformedCategories = categories.map(category => ({
     ...transformCategory(category),
     activeProducts: category.active_products || 0,
     totalProducts: category.total_products || 0,
     averagePrice: parseFloat(category.average_price) || 0,
     subcategoryCount: category.subcategory_count || 0
   }));

   res.json({
     categories: transformedCategories,
     summary: {
       totalCategories: categories.length,
       totalProducts: categories.reduce((sum, cat) => sum + (cat.total_products || 0), 0),
       averageProductsPerCategory: categories.length > 0 
         ? Math.round(categories.reduce((sum, cat) => sum + (cat.total_products || 0), 0) / categories.length)
         : 0
     }
   });

 } catch (error) {
   logger.error('Get categories with stats error:', error);
   res.status(500).json({
     error: 'Failed to get categories with statistics',
     code: 'GET_CATEGORIES_STATS_ERROR'
   });
 }
};

// Bulk update categories (Admin only)
const bulkUpdateCategories = async (req, res) => {
 try {
   const { categoryIds, updates } = req.body;

   if (!Array.isArray(categoryIds) || categoryIds.length === 0) {
     throw new ValidationError('Category IDs array is required');
   }

   if (!updates || typeof updates !== 'object') {
     throw new ValidationError('Updates object is required');
   }

   // Validate updates
   const allowedUpdates = ['is_active', 'sort_order', 'parent_id'];
   const updateData = {};

   Object.keys(updates).forEach(key => {
     const dbKey = key === 'isActive' ? 'is_active' : 
                  key === 'sortOrder' ? 'sort_order' : 
                  key === 'parentId' ? 'parent_id' : key;
     
     if (allowedUpdates.includes(dbKey)) {
       updateData[dbKey] = updates[key];
     }
   });

   if (Object.keys(updateData).length === 0) {
     throw new ValidationError('No valid updates provided');
   }

   // Update categories
   const updatePromises = categoryIds.map(id => 
     update('categories', id, updateData)
   );

   await Promise.all(updatePromises);

   // Clear categories cache
   if (cache && cache.clearPattern) {
     try {
       await cache.clearPattern('categories:*');
     } catch (cacheError) {
       logger.warn('Cache clear error:', cacheError);
     }
   }

   logger.logAdmin && logger.logAdmin(req.user.id, 'bulk_update_categories', 'category', null, null, {
     categoryIds,
     updates: updateData
   });

   res.json({
     message: 'Categories updated successfully',
     updatedCount: categoryIds.length,
     updates: updateData
   });

 } catch (error) {
   logger.error('Bulk update categories error:', error);
   
   if (error instanceof ValidationError) {
     throw error;
   }
   
   res.status(500).json({
     error: 'Failed to bulk update categories',
     code: 'BULK_UPDATE_CATEGORIES_ERROR'
   });
 }
};

// Get category analytics for admin dashboard
const getCategoryAnalytics = async (req, res) => {
 try {
   const { period = '30', categoryId } = req.query;
   const days = parseInt(period);

   let categoryFilter = '';
   const params = [days];

   if (categoryId) {
     categoryFilter = 'AND c.id = ?';
     params.push(categoryId);
   }

   const analytics = await executeQuery(`
     SELECT 
       c.id,
       c.name,
       c.slug,
       COUNT(DISTINCT p.id) as total_products,
       COUNT(DISTINCT CASE WHEN p.created_at >= DATE_SUB(NOW(), INTERVAL ? DAY) THEN p.id END) as new_products,
       AVG(p.view_count) as avg_views,
       SUM(p.view_count) as total_views,
       COUNT(DISTINCT oi.order_id) as orders_count,
       SUM(oi.quantity) as items_sold,
       SUM(oi.total) as revenue,
       AVG(p.average_rating) as avg_rating
     FROM categories c
     LEFT JOIN product_categories pc ON c.id = pc.category_id
     LEFT JOIN products p ON pc.product_id = p.id AND p.deleted_at IS NULL
     LEFT JOIN order_items oi ON p.id = oi.product_id
     LEFT JOIN orders o ON oi.order_id = o.id 
       AND o.status = 'delivered' 
       AND o.payment_status = 'paid'
       AND o.created_at >= DATE_SUB(NOW(), INTERVAL ? DAY)
     WHERE c.deleted_at IS NULL 
     AND c.is_active = true
     ${categoryFilter}
     GROUP BY c.id, c.name, c.slug
     ORDER BY revenue DESC, total_views DESC
   `, [days, days, ...(categoryId ? [categoryId] : [])]);

   const transformedAnalytics = analytics.map(stat => ({
     id: stat.id,
     name: stat.name,
     slug: stat.slug,
     totalProducts: stat.total_products || 0,
     newProducts: stat.new_products || 0,
     averageViews: parseFloat(stat.avg_views) || 0,
     totalViews: stat.total_views || 0,
     ordersCount: stat.orders_count || 0,
     itemsSold: stat.items_sold || 0,
     revenue: parseFloat(stat.revenue) || 0,
     averageRating: parseFloat(stat.avg_rating) || 0,
     conversionRate: stat.total_views > 0 
       ? ((stat.orders_count || 0) / stat.total_views * 100).toFixed(2)
       : '0.00'
   }));

   res.json({
     analytics: transformedAnalytics,
     period: `${days} days`,
     summary: {
       totalCategories: analytics.length,
       totalRevenue: transformedAnalytics.reduce((sum, cat) => sum + cat.revenue, 0),
       totalViews: transformedAnalytics.reduce((sum, cat) => sum + cat.totalViews, 0),
       totalOrders: transformedAnalytics.reduce((sum, cat) => sum + cat.ordersCount, 0)
     }
   });

 } catch (error) {
   logger.error('Get category analytics error:', error);
   res.status(500).json({
     error: 'Failed to get category analytics',
     code: 'GET_CATEGORY_ANALYTICS_ERROR'
   });
 }
};

// Export all functions
module.exports = {
 getCategories,
 getCategory,
 getCategoryBreadcrumbs,
 createCategory,
 updateCategory,
 deleteCategory,
 reorderCategories,
 getCategoryStatistics,
 getPopularCategories,
 searchCategories,
 getCategoryTree,
 getCategoriesWithStats,
 bulkUpdateCategories,
 getCategoryAnalytics
};