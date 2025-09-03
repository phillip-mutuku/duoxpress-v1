const express = require('express');
const router = express.Router();
const wishlistController = require('../controllers/wishlistController');
const { authenticate, optionalAuth } = require('../middleware/auth');

router.use(authenticate);

router.get('/', wishlistController.getWishlist);
router.post('/add', wishlistController.addToWishlist);
router.delete('/items/:id', wishlistController.removeFromWishlist);
router.delete('/products/:productId', wishlistController.removeProductFromWishlist);
router.delete('/clear', wishlistController.clearWishlist);
router.get('/check/:productId', wishlistController.checkWishlistStatus);
router.get('/count', wishlistController.getWishlistCount);
router.post('/move-to-cart', wishlistController.moveToCart);
router.get('/recommendations', wishlistController.getWishlistRecommendations);
router.post('/share', wishlistController.shareWishlist);
router.get('/shared/:shareToken', optionalAuth, wishlistController.getSharedWishlist);
router.get('/export', wishlistController.exportWishlist);
router.get('/analytics', wishlistController.getWishlistAnalytics);

module.exports = router;