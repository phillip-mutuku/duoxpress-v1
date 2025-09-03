const express = require('express');
const router = express.Router();
const { authenticate, requireOwnership } = require('../middleware/auth');
const { executeQuery, findOne, update } = require('../config/database');
const logger = require('../utils/logger');

router.use(authenticate);

router.get('/profile', async (req, res) => {
  try {
    const user = await findOne('users', { id: req.user.id, deleted_at: null }, 
      'id, uuid, email, first_name, last_name, phone, date_of_birth, gender, role, email_verified, created_at, last_login');

    res.json({
      user: {
        id: user.id,
        uuid: user.uuid,
        email: user.email,
        firstName: user.first_name,
        lastName: user.last_name,
        phone: user.phone,
        dateOfBirth: user.date_of_birth,
        gender: user.gender,
        role: user.role,
        emailVerified: user.email_verified,
        createdAt: user.created_at,
        lastLogin: user.last_login
      }
    });
  } catch (error) {
    logger.error('Get user profile error:', error);
    res.status(500).json({ error: 'Failed to get profile' });
  }
});

router.get('/:id/addresses', requireOwnership(), async (req, res) => {
  try {
    const addresses = await executeQuery(
      'SELECT * FROM shipping_addresses WHERE user_id = ? ORDER BY is_default DESC, created_at DESC',
      [req.user.id]
    );
    res.json({ addresses });
  } catch (error) {
    logger.error('Get addresses error:', error);
    res.status(500).json({ error: 'Failed to get addresses' });
  }
});

router.post('/:id/addresses', requireOwnership(), async (req, res) => {
  try {
    const addressData = {
      user_id: req.user.id,
      type: req.body.type || 'home',
      first_name: req.body.firstName,
      last_name: req.body.lastName,
      company: req.body.company,
      address_line_1: req.body.addressLine1,
      address_line_2: req.body.addressLine2,
      city: req.body.city,
      state: req.body.state,
      postal_code: req.body.postalCode,
      country: req.body.country,
      phone: req.body.phone,
      is_default: req.body.isDefault || false
    };

    if (addressData.is_default) {
      await executeQuery('UPDATE shipping_addresses SET is_default = false WHERE user_id = ?', [req.user.id]);
    }

    const addressId = await create('shipping_addresses', addressData);
    res.status(201).json({ message: 'Address added successfully', addressId });
  } catch (error) {
    logger.error('Add address error:', error);
    res.status(500).json({ error: 'Failed to add address' });
  }
});

router.get('/:id/orders', requireOwnership(), async (req, res) => {
  try {
    const { page = 1, limit = 10 } = req.query;
    const offset = (page - 1) * limit;

    const orders = await executeQuery(`
      SELECT o.*, COUNT(oi.id) as item_count
      FROM orders o
      LEFT JOIN order_items oi ON o.id = oi.order_id
      WHERE o.user_id = ?
      GROUP BY o.id
      ORDER BY o.created_at DESC
      LIMIT ? OFFSET ?
    `, [req.user.id, parseInt(limit), parseInt(offset)]);

    res.json({ orders });
  } catch (error) {
    logger.error('Get user orders error:', error);
    res.status(500).json({ error: 'Failed to get orders' });
  }
});

module.exports = router;