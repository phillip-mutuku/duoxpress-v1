const express = require('express');
const router = express.Router();
const { executeQuery, findOne, create, update, remove } = require('../config/database');
const { authenticate, requireManager } = require('../middleware/auth');
const { validateInput } = require('../utils/validation');
const logger = require('../utils/logger');

router.post('/validate', authenticate, async (req, res) => {
  try {
    const { code } = req.body;
    const userId = req.user.id;

    const coupon = await findOne('coupons', {
      code: code.toUpperCase(),
      is_active: true
    });

    if (!coupon) {
      return res.status(404).json({ error: 'Invalid coupon code' });
    }

    const now = new Date();
    if (coupon.starts_at && new Date(coupon.starts_at) > now) {
      return res.status(400).json({ error: 'Coupon is not yet active' });
    }

    if (coupon.expires_at && new Date(coupon.expires_at) < now) {
      return res.status(400).json({ error: 'Coupon has expired' });
    }

    if (coupon.usage_limit && coupon.usage_count >= coupon.usage_limit) {
      return res.status(400).json({ error: 'Coupon usage limit exceeded' });
    }

    const userUsage = await executeQuery(
      'SELECT COUNT(*) as count FROM coupon_usage WHERE coupon_id = ? AND user_id = ?',
      [coupon.id, userId]
    );

    if (userUsage[0].count >= coupon.user_limit) {
      return res.status(400).json({ error: 'You have already used this coupon' });
    }

    res.json({
      valid: true,
      coupon: {
        id: coupon.id,
        code: coupon.code,
        type: coupon.type,
        value: coupon.value,
        minimumAmount: coupon.minimum_amount,
        maximumAmount: coupon.maximum_amount
      }
    });

  } catch (error) {
    logger.error('Validate coupon error:', error);
    res.status(500).json({ error: 'Failed to validate coupon' });
  }
});

router.use(authenticate);
router.use(requireManager);

router.get('/', async (req, res) => {
  try {
    const { page = 1, limit = 20, status, type } = req.query;
    const offset = (page - 1) * limit;

    let whereClause = 'WHERE 1=1';
    const params = [];

    if (status === 'active') {
      whereClause += ' AND is_active = true AND (expires_at IS NULL OR expires_at > NOW())';
    } else if (status === 'expired') {
      whereClause += ' AND expires_at < NOW()';
    } else if (status === 'inactive') {
      whereClause += ' AND is_active = false';
    }

    if (type) {
      whereClause += ' AND type = ?';
      params.push(type);
    }

    const coupons = await executeQuery(`
      SELECT *, 
        (SELECT COUNT(*) FROM coupon_usage WHERE coupon_id = coupons.id) as total_usage
      FROM coupons 
      ${whereClause}
      ORDER BY created_at DESC
      LIMIT ? OFFSET ?
    `, [...params, parseInt(limit), parseInt(offset)]);

    const countResult = await executeQuery(`SELECT COUNT(*) as total FROM coupons ${whereClause}`, params);
    const totalCount = countResult[0].total;

    res.json({
      coupons: coupons.map(coupon => ({
        id: coupon.id,
        code: coupon.code,
        type: coupon.type,
        value: coupon.value,
        minimumAmount: coupon.minimum_amount,
        maximumAmount: coupon.maximum_amount,
        usageLimit: coupon.usage_limit,
        usageCount: coupon.usage_count,
        totalUsage: coupon.total_usage,
        userLimit: coupon.user_limit,
        isActive: coupon.is_active,
        startsAt: coupon.starts_at,
        expiresAt: coupon.expires_at,
        createdAt: coupon.created_at
      })),
      pagination: {
        page: parseInt(page),
        limit: parseInt(limit),
        totalCount,
        totalPages: Math.ceil(totalCount / limit)
      }
    });

  } catch (error) {
    logger.error('Get coupons error:', error);
    res.status(500).json({ error: 'Failed to get coupons' });
  }
});

router.post('/', async (req, res) => {
  try {
    const validation = validateInput(req.body, {
      code: 'required|string|min:3|max:50',
      type: 'required|in:percentage,fixed_amount,free_shipping',
      value: 'required|numeric|min:0',
      minimumAmount: 'numeric|min:0',
      maximumAmount: 'numeric|min:0',
      usageLimit: 'integer|min:1',
      userLimit: 'integer|min:1',
      startsAt: 'date',
      expiresAt: 'date'
    });

    if (!validation.isValid) {
      return res.status(400).json({ error: 'Validation failed', details: validation.errors });
    }

    const existingCoupon = await findOne('coupons', { code: req.body.code.toUpperCase() });
    if (existingCoupon) {
      return res.status(409).json({ error: 'Coupon code already exists' });
    }

    const couponData = {
      code: req.body.code.toUpperCase(),
      type: req.body.type,
      value: req.body.value,
      minimum_amount: req.body.minimumAmount || null,
      maximum_amount: req.body.maximumAmount || null,
      usage_limit: req.body.usageLimit || null,
      user_limit: req.body.userLimit || 1,
      is_active: req.body.isActive !== false,
      starts_at: req.body.startsAt || null,
      expires_at: req.body.expiresAt || null
    };

    const couponId = await create('coupons', couponData);
    
    logger.logAdmin(req.user.id, 'create_coupon', 'coupon', couponId, null, couponData);

    res.status(201).json({
      message: 'Coupon created successfully',
      couponId
    });

  } catch (error) {
    logger.error('Create coupon error:', error);
    res.status(500).json({ error: 'Failed to create coupon' });
  }
});

router.put('/:id', async (req, res) => {
  try {
    const { id } = req.params;
    const coupon = await findOne('coupons', { id });

    if (!coupon) {
      return res.status(404).json({ error: 'Coupon not found' });
    }

    const updateData = {};
    if (req.body.value !== undefined) updateData.value = req.body.value;
    if (req.body.minimumAmount !== undefined) updateData.minimum_amount = req.body.minimumAmount;
    if (req.body.maximumAmount !== undefined) updateData.maximum_amount = req.body.maximumAmount;
    if (req.body.usageLimit !== undefined) updateData.usage_limit = req.body.usageLimit;
    if (req.body.userLimit !== undefined) updateData.user_limit = req.body.userLimit;
    if (req.body.isActive !== undefined) updateData.is_active = req.body.isActive;
    if (req.body.expiresAt !== undefined) updateData.expires_at = req.body.expiresAt;

    await update('coupons', id, updateData);

    logger.logAdmin(req.user.id, 'update_coupon', 'coupon', id, coupon, updateData);

    res.json({ message: 'Coupon updated successfully' });

  } catch (error) {
    logger.error('Update coupon error:', error);
    res.status(500).json({ error: 'Failed to update coupon' });
  }
});

router.delete('/:id', async (req, res) => {
  try {
    const { id } = req.params;
    const coupon = await findOne('coupons', { id });

    if (!coupon) {
      return res.status(404).json({ error: 'Coupon not found' });
    }

    const usageCount = await executeQuery(
      'SELECT COUNT(*) as count FROM coupon_usage WHERE coupon_id = ?',
      [id]
    );

    if (usageCount[0].count > 0) {
      await update('coupons', id, { is_active: false });
      logger.logAdmin(req.user.id, 'deactivate_coupon', 'coupon', id, coupon, { is_active: false });
      res.json({ message: 'Coupon deactivated (has usage history)' });
    } else {
      await remove('coupons', id);
      logger.logAdmin(req.user.id, 'delete_coupon', 'coupon', id, coupon, null);
      res.json({ message: 'Coupon deleted successfully' });
    }

  } catch (error) {
    logger.error('Delete coupon error:', error);
    res.status(500).json({ error: 'Failed to delete coupon' });
  }
});

module.exports = router;