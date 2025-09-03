const { v4: uuidv4 } = require('uuid');
const slug = require('slug');
const { 
  executeQuery, 
  executeTransaction,
  findOne, 
  create, 
  update, 
  remove,
  softDelete
} = require('../config/database');
const { uploadImage, deleteImage } = require('../config/cloudinary');
const { cache } = require('../config/redis');
const logger = require('../utils/logger');
const { validateInput } = require('../utils/validation');

// Create new product
const createProduct = async (req, res) => {
  try {
    const {
      name,
      description,
      shortDescription,
      sku,
      barcode,
      brand,
      type = 'simple',
      price,
      comparePrice,
      costPrice,
      weight,
      dimensions,
      categories = [],
      attributes = {},
      variations = [],
      images = [],
      metaTitle,
      metaDescription,
      searchKeywords,
      tags,
      isDigital = false,
      requiresShipping = true,
      isTaxable = true,
      featured = false,
      status = 'active',
      stockQuantity = 0,
      reorderPoint = 10
    } = req.body;

    // Validate required fields
    const validation = validateInput(req.body, {
      name: 'required|string|min:3|max:255',
      sku: 'required|string|max:100',
      price: 'required|numeric|min:0',
      type: 'in:simple,variable,grouped,digital',
      status: 'in:active,inactive,draft,archived'
    });

    if (!validation.isValid) {
      return res.status(400).json({
        error: 'Validation failed',
        details: validation.errors
      });
    }

    // Check if SKU already exists
    const existingProduct = await findOne('products', { sku });
    if (existingProduct) {
      return res.status(409).json({
        error: 'Product with this SKU already exists',
        code: 'SKU_EXISTS'
      });
    }

    // Generate slug
    const productSlug = slug(name, { lower: true });
    let finalSlug = productSlug;
    let counter = 1;
    
    while (await findOne('products', { slug: finalSlug })) {
      finalSlug = `${productSlug}-${counter}`;
      counter++;
    }

    // Start transaction
    const queries = [];

    // Create product
    const productData = {
      uuid: uuidv4(),
      name,
      slug: finalSlug,
      description,
      short_description: shortDescription,
      sku,
      barcode: barcode || null,
      brand: brand || null,
      type,
      status,
      featured,
      price,
      compare_price: comparePrice || null,
      cost_price: costPrice || null,
      weight: weight || null,
      dimensions_length: dimensions?.length || null,
      dimensions_width: dimensions?.width || null,
      dimensions_height: dimensions?.height || null,
      meta_title: metaTitle || null,
      meta_description: metaDescription || null,
      search_keywords: searchKeywords || null,
      tags: tags || null,
      is_digital: isDigital,
      requires_shipping: requiresShipping,
      is_taxable: isTaxable
    };

    queries.push({
      query: `INSERT INTO products (${Object.keys(productData).join(', ')}) VALUES (${Object.keys(productData).map(() => '?').join(', ')})`,
      params: Object.values(productData)
    });

    const results = await executeTransaction(queries);
    const productId = results[0].insertId;

    // Add product categories
    if (categories.length > 0) {
      const categoryQueries = categories.map((categoryId, index) => ({
        query: 'INSERT INTO product_categories (product_id, category_id, is_primary) VALUES (?, ?, ?)',
        params: [productId, categoryId, index === 0]
      }));
      await executeTransaction(categoryQueries);
    }

    // Add product attributes
    if (Object.keys(attributes).length > 0) {
      const attributeQueries = [];
      for (const [attributeSlug, value] of Object.entries(attributes)) {
        const attribute = await findOne('product_attributes', { slug: attributeSlug });
        if (attribute) {
          attributeQueries.push({
            query: 'INSERT INTO product_attribute_values (product_id, attribute_id, value) VALUES (?, ?, ?)',
            params: [productId, attribute.id, value]
          });
        }
      }
      if (attributeQueries.length > 0) {
        await executeTransaction(attributeQueries);
      }
    }

    // Add product images
    if (images.length > 0) {
      const imageQueries = images.map((imageUrl, index) => ({
        query: 'INSERT INTO product_images (product_id, image_url, is_primary, sort_order) VALUES (?, ?, ?, ?)',
        params: [productId, imageUrl, index === 0, index]
      }));
      await executeTransaction(imageQueries);
    }

    // Add inventory record for simple products
    if (type === 'simple') {
      await executeQuery(
        'INSERT INTO inventory (product_id, quantity, reorder_point) VALUES (?, ?, ?)',
        [productId, stockQuantity, reorderPoint]
      );
    }

    // Add variations for variable products
    if (type === 'variable' && variations.length > 0) {
      const variationQueries = [];
      
      for (const variation of variations) {
        const variationData = {
          product_id: productId,
          sku: variation.sku,
          price: variation.price,
          compare_price: variation.comparePrice || null,
          cost_price: variation.costPrice || null,
          weight: variation.weight || null,
          image_url: variation.imageUrl || null,
          is_active: variation.isActive !== false
        };

        variationQueries.push({
          query: `INSERT INTO product_variations (${Object.keys(variationData).join(', ')}) VALUES (${Object.keys(variationData).map(() => '?').join(', ')})`,
          params: Object.values(variationData)
        });
      }

      const variationResults = await executeTransaction(variationQueries);

      // Add variation attributes and inventory
      for (let i = 0; i < variations.length; i++) {
        const variationId = variationResults[i].insertId;
        const variation = variations[i];

        // Add variation attributes
        if (variation.attributes) {
          const varAttributeQueries = [];
          for (const [attributeSlug, value] of Object.entries(variation.attributes)) {
            const attribute = await findOne('product_attributes', { slug: attributeSlug });
            if (attribute) {
              varAttributeQueries.push({
                query: 'INSERT INTO variation_attributes (variation_id, attribute_id, value) VALUES (?, ?, ?)',
                params: [variationId, attribute.id, value]
              });
            }
          }
          if (varAttributeQueries.length > 0) {
            await executeTransaction(varAttributeQueries);
          }
        }

        // Add inventory for variation
        await executeQuery(
          'INSERT INTO inventory (product_id, variation_id, quantity, reorder_point) VALUES (?, ?, ?, ?)',
          [productId, variationId, variation.stockQuantity || 0, variation.reorderPoint || 10]
        );
      }
    }

    // Clear product-related cache
    await cache.clearPattern('products:*');
    await cache.clearPattern('categories:*');

    logger.logAdmin(req.user.id, 'create_product', 'product', productId, null, productData);

    // Get the created product with all details
    const createdProduct = await getProductWithDetails(productId);

    res.status(201).json({
      message: 'Product created successfully',
      product: createdProduct
    });

  } catch (error) {
    logger.error('Create product error:', error);
    res.status(500).json({
      error: 'Failed to create product',
      code: 'CREATE_PRODUCT_ERROR'
    });
  }
};

// Update existing product
const updateProduct = async (req, res) => {
  try {
    const { id } = req.params;
    const updateData = req.body;

    // Check if product exists
    const existingProduct = await findOne('products', { id, deleted_at: null });
    if (!existingProduct) {
      return res.status(404).json({
        error: 'Product not found',
        code: 'PRODUCT_NOT_FOUND'
      });
    }

    // Validate input
    const validation = validateInput(updateData, {
      name: 'string|min:3|max:255',
      sku: 'string|max:100',
      price: 'numeric|min:0',
      type: 'in:simple,variable,grouped,digital',
      status: 'in:active,inactive,draft,archived'
    });

    if (!validation.isValid) {
      return res.status(400).json({
        error: 'Validation failed',
        details: validation.errors
      });
    }

    // Check SKU uniqueness if SKU is being updated
    if (updateData.sku && updateData.sku !== existingProduct.sku) {
      const existingSku = await findOne('products', { sku: updateData.sku });
      if (existingSku) {
        return res.status(409).json({
          error: 'Product with this SKU already exists',
          code: 'SKU_EXISTS'
        });
      }
    }

    // Generate new slug if name is updated
    if (updateData.name && updateData.name !== existingProduct.name) {
      const productSlug = slug(updateData.name, { lower: true });
      let finalSlug = productSlug;
      let counter = 1;
      
      while (await findOne('products', { slug: finalSlug, id: { operator: '!=', value: id } })) {
        finalSlug = `${productSlug}-${counter}`;
        counter++;
      }
      updateData.slug = finalSlug;
    }

    // Prepare update data
    const productUpdateData = {};
    const allowedFields = [
      'name', 'slug', 'description', 'short_description', 'sku', 'barcode', 'brand',
      'type', 'status', 'featured', 'price', 'compare_price', 'cost_price', 'weight',
      'dimensions_length', 'dimensions_width', 'dimensions_height', 'meta_title',
      'meta_description', 'search_keywords', 'tags', 'is_digital', 'requires_shipping', 'is_taxable'
    ];

    Object.keys(updateData).forEach(key => {
      const dbKey = key.replace(/([A-Z])/g, '_$1').toLowerCase();
      if (allowedFields.includes(dbKey)) {
        productUpdateData[dbKey] = updateData[key];
      }
    });

    // Update product
    if (Object.keys(productUpdateData).length > 0) {
      await update('products', id, productUpdateData);
    }

    // Update categories if provided
    if (updateData.categories !== undefined) {
      await executeQuery('DELETE FROM product_categories WHERE product_id = ?', [id]);
      
      if (updateData.categories.length > 0) {
        const categoryQueries = updateData.categories.map((categoryId, index) => ({
          query: 'INSERT INTO product_categories (product_id, category_id, is_primary) VALUES (?, ?, ?)',
          params: [id, categoryId, index === 0]
        }));
        await executeTransaction(categoryQueries);
      }
    }

    // Update attributes if provided
    if (updateData.attributes !== undefined) {
      await executeQuery('DELETE FROM product_attribute_values WHERE product_id = ?', [id]);
      
      if (Object.keys(updateData.attributes).length > 0) {
        const attributeQueries = [];
        for (const [attributeSlug, value] of Object.entries(updateData.attributes)) {
          const attribute = await findOne('product_attributes', { slug: attributeSlug });
          if (attribute) {
            attributeQueries.push({
              query: 'INSERT INTO product_attribute_values (product_id, attribute_id, value) VALUES (?, ?, ?)',
              params: [id, attribute.id, value]
            });
          }
        }
        if (attributeQueries.length > 0) {
          await executeTransaction(attributeQueries);
        }
      }
    }

    // Update images if provided
    if (updateData.images !== undefined) {
      await executeQuery('DELETE FROM product_images WHERE product_id = ?', [id]);
      
      if (updateData.images.length > 0) {
        const imageQueries = updateData.images.map((imageUrl, index) => ({
          query: 'INSERT INTO product_images (product_id, image_url, is_primary, sort_order) VALUES (?, ?, ?, ?)',
          params: [id, imageUrl, index === 0, index]
        }));
        await executeTransaction(imageQueries);
      }
    }

    // Update inventory for simple products
    if (updateData.stockQuantity !== undefined || updateData.reorderPoint !== undefined) {
      const inventoryUpdate = {};
      if (updateData.stockQuantity !== undefined) inventoryUpdate.quantity = updateData.stockQuantity;
      if (updateData.reorderPoint !== undefined) inventoryUpdate.reorder_point = updateData.reorderPoint;
      
      await executeQuery(
        `UPDATE inventory SET ${Object.keys(inventoryUpdate).map(k => `${k} = ?`).join(', ')} WHERE product_id = ? AND variation_id IS NULL`,
        [...Object.values(inventoryUpdate), id]
      );
    }

    // Clear cache
    await cache.clearPattern('products:*');
    await cache.clearPattern(`product:${id}:*`);

    logger.logAdmin(req.user.id, 'update_product', 'product', id, existingProduct, updateData);

    // Get updated product
    const updatedProduct = await getProductWithDetails(id);

    res.json({
      message: 'Product updated successfully',
      product: updatedProduct
    });

  } catch (error) {
    logger.error('Update product error:', error);
    res.status(500).json({
      error: 'Failed to update product',
      code: 'UPDATE_PRODUCT_ERROR'
    });
  }
};

// Delete product (soft delete)
const deleteProduct = async (req, res) => {
  try {
    const { id } = req.params;

    // Check if product exists
    const product = await findOne('products', { id, deleted_at: null });
    if (!product) {
      return res.status(404).json({
        error: 'Product not found',
        code: 'PRODUCT_NOT_FOUND'
      });
    }

    // Check if product has active orders
    const activeOrders = await executeQuery(
      `SELECT COUNT(*) as count FROM order_items oi 
       JOIN orders o ON oi.order_id = o.id 
       WHERE oi.product_id = ? AND o.status IN ('pending', 'processing', 'shipped')`,
      [id]
    );

    if (activeOrders[0].count > 0) {
      return res.status(400).json({
        error: 'Cannot delete product with active orders',
        code: 'PRODUCT_HAS_ACTIVE_ORDERS'
      });
    }

    // Soft delete product
    await softDelete('products', id);

    // Clear cache
    await cache.clearPattern('products:*');
    await cache.clearPattern(`product:${id}:*`);

    logger.logAdmin(req.user.id, 'delete_product', 'product', id, product, null);

    res.json({
      message: 'Product deleted successfully'
    });

  } catch (error) {
    logger.error('Delete product error:', error);
    res.status(500).json({
      error: 'Failed to delete product',
      code: 'DELETE_PRODUCT_ERROR'
    });
  }
};

// Bulk update products
const bulkUpdateProducts = async (req, res) => {
  try {
    const { productIds, updates } = req.body;

    // Validate input
    if (!Array.isArray(productIds) || productIds.length === 0) {
      return res.status(400).json({
        error: 'Product IDs array is required',
        code: 'INVALID_PRODUCT_IDS'
      });
    }

    if (!updates || Object.keys(updates).length === 0) {
      return res.status(400).json({
        error: 'Updates object is required',
        code: 'INVALID_UPDATES'
      });
    }

    // Prepare update data
    const allowedFields = ['status', 'featured', 'price', 'compare_price', 'brand'];
    const updateData = {};
    
    Object.keys(updates).forEach(key => {
      if (allowedFields.includes(key)) {
        updateData[key] = updates[key];
      }
    });

    if (Object.keys(updateData).length === 0) {
      return res.status(400).json({
        error: 'No valid fields to update',
        code: 'NO_VALID_FIELDS'
      });
    }

    // Build update query
    const setClause = Object.keys(updateData).map(key => `${key} = ?`).join(', ');
    const placeholders = productIds.map(() => '?').join(',');
    
    const query = `UPDATE products SET ${setClause} WHERE id IN (${placeholders}) AND deleted_at IS NULL`;
    const params = [...Object.values(updateData), ...productIds];

    const result = await executeQuery(query, params);

    // Clear cache
    await cache.clearPattern('products:*');

    logger.logAdmin(req.user.id, 'bulk_update_products', 'product', null, null, {
      productIds,
      updates: updateData,
      affectedRows: result.affectedRows
    });

    res.json({
      message: `${result.affectedRows} products updated successfully`,
      affectedCount: result.affectedRows
    });

  } catch (error) {
    logger.error('Bulk update products error:', error);
    res.status(500).json({
      error: 'Failed to update products',
      code: 'BULK_UPDATE_ERROR'
    });
  }
};

// Get product analytics
const getProductAnalytics = async (req, res) => {
  try {
    const { 
      startDate, 
      endDate, 
      productId,
      limit = 10 
    } = req.query;

    let whereClause = '';
    const params = [];

    if (startDate && endDate) {
      whereClause += ' AND pa.created_at BETWEEN ? AND ?';
      params.push(startDate, endDate);
    }

    if (productId) {
      whereClause += ' AND pa.product_id = ?';
      params.push(productId);
    }

    // Get analytics data
    const analyticsQuery = `
      SELECT 
        p.id,
        p.name,
        p.sku,
        COUNT(CASE WHEN pa.event_type = 'view' THEN 1 END) as views,
        COUNT(CASE WHEN pa.event_type = 'add_to_cart' THEN 1 END) as cart_adds,
        COUNT(CASE WHEN pa.event_type = 'purchase' THEN 1 END) as purchases,
        COUNT(CASE WHEN pa.event_type = 'wishlist' THEN 1 END) as wishlist_adds,
        AVG(p.average_rating) as avg_rating,
        SUM(oi.quantity) as total_sold,
        SUM(oi.total) as total_revenue
      FROM products p
      LEFT JOIN product_analytics pa ON p.id = pa.product_id ${whereClause}
      LEFT JOIN order_items oi ON p.id = oi.product_id
      LEFT JOIN orders o ON oi.order_id = o.id AND o.status = 'delivered'
      WHERE p.deleted_at IS NULL
      GROUP BY p.id
      ORDER BY views DESC
      LIMIT ?
    `;

    const analytics = await executeQuery(analyticsQuery, [...params, parseInt(limit)]);

    // Get conversion rates
    const analyticsWithConversion = analytics.map(item => ({
      ...item,
      cartConversionRate: item.views > 0 ? ((item.cart_adds / item.views) * 100).toFixed(2) : 0,
      purchaseConversionRate: item.cart_adds > 0 ? ((item.purchases / item.cart_adds) * 100).toFixed(2) : 0,
      totalRevenue: parseFloat(item.total_revenue) || 0,
      avgRating: parseFloat(item.avg_rating) || 0
    }));

    res.json({
      analytics: analyticsWithConversion
    });

  } catch (error) {
    logger.error('Get product analytics error:', error);
    res.status(500).json({
      error: 'Failed to retrieve analytics',
      code: 'GET_ANALYTICS_ERROR'
    });
  }
};

// Helper function to get product with all details
const getProductWithDetails = async (productId) => {
  const query = `
    SELECT 
      p.*,
      i.quantity as stock_quantity,
      i.reserved_quantity,
      GROUP_CONCAT(DISTINCT c.name) as categories,
      GROUP_CONCAT(DISTINCT pi.image_url ORDER BY pi.sort_order) as images,
      GROUP_CONCAT(DISTINCT CONCAT(pa.name, ':', pav.value)) as attributes
    FROM products p
    LEFT JOIN inventory i ON p.id = i.product_id AND i.variation_id IS NULL
    LEFT JOIN product_categories pc ON p.id = pc.product_id
    LEFT JOIN categories c ON pc.category_id = c.id
    LEFT JOIN product_images pi ON p.id = pi.product_id
    LEFT JOIN product_attribute_values pav ON p.id = pav.product_id
    LEFT JOIN product_attributes pa ON pav.attribute_id = pa.id
    WHERE p.id = ?
    GROUP BY p.id
  `;

  const products = await executeQuery(query, [productId]);
  const product = products[0];

  if (!product) return null;

  return {
    id: product.id,
    uuid: product.uuid,
    name: product.name,
    slug: product.slug,
    description: product.description,
    shortDescription: product.short_description,
    sku: product.sku,
    barcode: product.barcode,
    brand: product.brand,
    type: product.type,
    status: product.status,
    featured: product.featured,
    price: parseFloat(product.price),
    comparePrice: product.compare_price ? parseFloat(product.compare_price) : null,
    costPrice: product.cost_price ? parseFloat(product.cost_price) : null,
    weight: product.weight,
    dimensions: {
      length: product.dimensions_length,
      width: product.dimensions_width,
      height: product.dimensions_height
    },
    stockQuantity: product.stock_quantity || 0,
    reservedQuantity: product.reserved_quantity || 0,
    averageRating: parseFloat(product.average_rating) || 0,
    reviewCount: product.review_count || 0,
    images: product.images ? product.images.split(',') : [],
    categories: product.categories ? product.categories.split(',') : [],
    attributes: product.attributes ? product.attributes.split(',').reduce((acc, attr) => {
      const [key, value] = attr.split(':');
      if (key && value) acc[key] = value;
      return acc;
    }, {}) : {},
    metaTitle: product.meta_title,
    metaDescription: product.meta_description,
    searchKeywords: product.search_keywords,
    tags: product.tags,
    isDigital: product.is_digital,
    requiresShipping: product.requires_shipping,
    isTaxable: product.is_taxable,
    createdAt: product.created_at,
    updatedAt: product.updated_at
  };
};

module.exports = {
  createProduct,
  updateProduct,
  deleteProduct,
  bulkUpdateProducts,
  getProductAnalytics
};