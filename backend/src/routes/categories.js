const express = require('express');
const router = express.Router();
const categoryController = require('../controllers/categoryController');
const { authenticate, requireManager } = require('../middleware/auth');

router.get('/', categoryController.getCategories);
router.get('/popular', categoryController.getPopularCategories);
router.get('/search', categoryController.searchCategories);
router.get('/:id', categoryController.getCategory);
router.get('/:id/breadcrumbs', categoryController.getCategoryBreadcrumbs);

router.use(authenticate);
router.use(requireManager);

router.post('/create', categoryController.createCategory);
router.put('/:id', categoryController.updateCategory);
router.delete('/:id', categoryController.deleteCategory);
router.post('/reorder', categoryController.reorderCategories);
router.get('/admin/statistics', categoryController.getCategoryStatistics);

module.exports = router;