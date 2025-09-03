const express = require('express');
const router = express.Router();

// Import controller functions
const {
  contactRateLimit,
  contactValidationRules,
  submitContactForm,
  getContactMessages,
  getContactMessage,
  updateMessageStatus,
  deleteContactMessage,
  getContactStats
} = require('../controllers/contactController');

// Import middleware
const { authenticate, requireAdmin, requireManager, authorize } = require('../middleware/auth');
const { validateApiKey } = require('../middleware/apiKeyValidator');

// Public Routes

// Submit contact form - Rate limited to prevent spam
router.post('/', 
  contactRateLimit,
  contactValidationRules(),
  submitContactForm
);

// Admin Routes - Require authentication and admin/moderator role

// Get all contact messages with filtering, sorting, and pagination
// Query params: page, limit, status, priority, search, sortBy, sortOrder
router.get('/messages', 
  authenticate,
  requireAdmin,
  getContactMessages
);

// Get contact statistics for admin dashboard
router.get('/stats',
  authenticate,
  requireAdmin,
  getContactStats
);

// Get a specific contact message by ID
router.get('/messages/:id',
  authenticate,
  requireAdmin,
  getContactMessage
);

// Update contact message status, priority, or add admin notes
router.patch('/messages/:id',
  authenticate,
  requireAdmin,
  updateMessageStatus
);

// Delete a contact message (admin only)
router.delete('/messages/:id',
  authenticate,
  authorize('admin'),
  deleteContactMessage
);

module.exports = router;