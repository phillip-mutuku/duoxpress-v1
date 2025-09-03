const express = require('express');
const router = express.Router();
const { searchProducts } = require('../config/database');
const { searchAnalytics } = require('../config/redis');
const { optionalAuth } = require('../middleware/auth');

router.get('/', optionalAuth, async (req, res) => {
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

    Object.keys(req.query).forEach(key => {
      if (key.startsWith('attr_')) {
        const attrName = key.replace('attr_', '');
        searchParams.attributes[attrName] = req.query[key];
      }
    });

    if (searchParams.query) {
      await searchAnalytics.trackSearch(searchParams.query, 0, req.user?.id);
    }

    const result = await searchProducts(searchParams);

    const transformedProducts = result.products.map(product => ({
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
    res.status(500).json({ error: 'Search failed' });
  }
});

router.get('/suggestions', async (req, res) => {
  try {
    const { q } = req.query;
    
    if (!q || q.length < 2) {
      return res.json({ suggestions: [] });
    }

    const suggestions = await executeQuery(`
      SELECT DISTINCT name as suggestion, 'product' as type
      FROM products 
      WHERE name LIKE ? AND status = 'active' AND deleted_at IS NULL
      LIMIT 5
      UNION
      SELECT DISTINCT brand as suggestion, 'brand' as type
      FROM products 
      WHERE brand LIKE ? AND status = 'active' AND deleted_at IS NULL
      LIMIT 3
    `, [`%${q}%`, `%${q}%`]);

    res.json({ suggestions });
  } catch (error) {
    res.status(500).json({ error: 'Failed to get suggestions' });
  }
});

module.exports = router;