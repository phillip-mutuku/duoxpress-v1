const express = require('express');
const router = express.Router();
const { executeQuery } = require('../config/database');
const { analytics } = require('../config/redis');
const { authenticate, requireAdmin } = require('../middleware/auth');

router.use(authenticate);
router.use(requireAdmin);

router.post('/track', async (req, res) => {
  try {
    const { productId, eventType, userId } = req.body;
    
    await executeQuery(
      'INSERT INTO product_analytics (product_id, event_type, user_id, session_id, ip_address, user_agent) VALUES (?, ?, ?, ?, ?, ?)',
      [productId, eventType, userId, req.sessionID, req.ip, req.get('User-Agent')]
    );

    if (eventType === 'view') {
      await analytics.trackView(productId, userId);
    } else if (eventType === 'purchase') {
      await analytics.trackPurchase(productId, 1);
    }

    res.json({ success: true });
  } catch (error) {
    res.status(500).json({ error: 'Failed to track event' });
  }
});

router.get('/products/top', async (req, res) => {
  try {
    const { limit = 10, period = 30} = req.query;

    const topProducts = await executeQuery(`
      SELECT 
        p.id, p.name, p.sku,
        COUNT(pa.id) as event_count,
        COUNT(CASE WHEN pa.event_type = 'view' THEN 1 END) as views,
        COUNT(CASE WHEN pa.event_type = 'purchase' THEN 1 END) as purchases
      FROM products p
      JOIN product_analytics pa ON p.id = pa.product_id
      WHERE pa.created_at >= DATE_SUB(NOW(), INTERVAL ? DAY)
      GROUP BY p.id, p.name, p.sku
      ORDER BY event_count DESC
      LIMIT ?
    `, [period, parseInt(limit)]);

    res.json({ topProducts });
  } catch (error) {
    res.status(500).json({ error: 'Failed to get top products' });
  }
});

router.get('/search/popular', async (req, res) => {
  try {
    const { limit = 10 } = req.query;
    const { searchAnalytics } = require('../config/redis');
    
    const popularSearches = await searchAnalytics.getPopularSearches(parseInt(limit));
    res.json({ popularSearches });
  } catch (error) {
    res.status(500).json({ error: 'Failed to get popular searches' });
  }
});

router.get('/revenue', async (req, res) => {
  try {
    const { startDate, endDate, groupBy = 'day' } = req.query;

    let dateFormat, groupClause;
    switch (groupBy) {
      case 'week':
        dateFormat = '%Y-%u';
        groupClause = 'YEARWEEK(created_at)';
        break;
      case 'month':
        dateFormat = '%Y-%m';
        groupClause = 'DATE_FORMAT(created_at, "%Y-%m")';
        break;
      default:
        dateFormat = '%Y-%m-%d';
        groupClause = 'DATE(created_at)';
    }

    const revenue = await executeQuery(`
      SELECT 
        ${groupClause} as period,
        SUM(total_amount) as revenue,
        COUNT(*) as order_count,
        AVG(total_amount) as avg_order_value
      FROM orders
      WHERE created_at BETWEEN ? AND ?
      AND payment_status = 'paid'
      GROUP BY ${groupClause}
      ORDER BY period ASC
    `, [startDate, endDate]);

    res.json({ revenue });
  } catch (error) {
    res.status(500).json({ error: 'Failed to get revenue data' });
  }
});

module.exports = router;