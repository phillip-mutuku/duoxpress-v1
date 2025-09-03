const express = require('express');
const router = express.Router();
const orderController = require('../controllers/orderController');
const { authenticate, requireManager } = require('../middleware/auth');

router.use(authenticate);

router.post('/', orderController.createOrder);
router.get('/', orderController.getUserOrders);
router.get('/:id', orderController.getOrder);
router.put('/:id/cancel', orderController.cancelOrder);

router.use(requireManager);

router.get('/admin/all', orderController.getAllOrders);
router.put('/admin/:id/status', orderController.updateOrderStatus);
router.get('/admin/analytics', orderController.getOrderAnalytics);

module.exports = router;