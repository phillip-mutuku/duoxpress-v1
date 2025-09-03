const express = require('express');
const router = express.Router();

const productController = require('../controllers/productController');
const adminProductController = require('../controllers/adminProductController');
const { authenticate, requireAdmin, requireManager, optionalAuth } = require('../middleware/auth');

/**
 * @swagger
 * tags:
 *   name: Products
 *   description: Product management and browsing
 */


router.get('/', optionalAuth, productController.getProducts);

router.get('/search', optionalAuth, productController.searchProductsAdvanced);

router.get('/trending', productController.getTrendingProducts);

router.get('/featured', productController.getFeaturedProducts);

router.get('/new-arrivals', productController.getNewArrivals);

router.get('/recommended', optionalAuth, productController.getRecommendedProducts);

router.get('/:id', optionalAuth, productController.getProduct);

// Admin routes - Product Management
router.post('/admin/create', authenticate, requireManager, adminProductController.createProduct);

router.put('/admin/:id', authenticate, requireManager, adminProductController.updateProduct);

router.delete('/admin/:id', authenticate, requireAdmin, adminProductController.deleteProduct);

router.post('/admin/bulk-update', authenticate, requireManager, adminProductController.bulkUpdateProducts);

router.get('/admin/analytics', authenticate, requireAdmin, adminProductController.getProductAnalytics);

module.exports = router;