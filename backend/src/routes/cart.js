const express = require('express');
const router = express.Router();
const cartController = require('../controllers/cartController');
const { authenticate } = require('../middleware/auth');

router.use(authenticate);

router.get('/', cartController.getCart);
router.post('/add', cartController.addToCart);
router.put('/items/:id', cartController.updateCartItem);
router.delete('/items/:id', cartController.removeFromCart);
router.delete('/clear', cartController.clearCart);
router.get('/count', cartController.getCartCount);
router.post('/coupon/apply', cartController.applyCoupon);
router.delete('/coupon', cartController.removeCoupon);
router.post('/validate', cartController.validateCart);
router.post('/save-guest', cartController.saveCartForLater);

module.exports = router;