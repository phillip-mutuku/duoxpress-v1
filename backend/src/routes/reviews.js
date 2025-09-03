const express = require('express');
const router = express.Router();
const reviewController = require('../controllers/reviewController');
const { authenticate, optionalAuth } = require('../middleware/auth');

router.get('/products/:productId', reviewController.getProductReviews);

router.use(authenticate);

router.post('/', reviewController.createReview);
router.put('/:id', reviewController.updateReview);
router.delete('/:id', reviewController.deleteReview);
router.post('/:id/helpful', reviewController.markReviewHelpful);
router.delete('/:id/helpful', reviewController.removeReviewHelpful);
router.get('/my-reviews', reviewController.getUserReviews);
router.get('/can-review/:productId', reviewController.canUserReview);

module.exports = router;