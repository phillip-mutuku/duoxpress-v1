const express = require('express');
const router = express.Router();
const { executeQuery } = require('../config/database');
const { cache } = require('../config/redis');
const paymentService = require('../services/paymentService');
const emailService = require('../services/emailService');

router.get('/', async (req, res) => {
  const health = {
    status: 'healthy',
    timestamp: new Date().toISOString(),
    uptime: process.uptime(),
    memory: process.memoryUsage(),
    services: {}
  };

  try {
    await executeQuery('SELECT 1 as test');
    health.services.database = { status: 'healthy' };
  } catch (error) {
    health.services.database = { status: 'unhealthy', error: error.message };
    health.status = 'degraded';
  }

  try {
    await cache.set('health_check', 'ok', 10);
    health.services.redis = { status: 'healthy' };
  } catch (error) {
    health.services.redis = { status: 'unhealthy', error: error.message };
    health.status = 'degraded';
  }

  try {
    const paymentHealth = await paymentService.healthCheck();
    health.services.payment = paymentHealth;
    if (paymentHealth.status !== 'healthy') health.status = 'degraded';
  } catch (error) {
    health.services.payment = { status: 'unhealthy', error: error.message };
    health.status = 'degraded';
  }

  try {
    const emailHealth = await emailService.healthCheck();
    health.services.email = emailHealth;
    if (emailHealth.status !== 'healthy') health.status = 'degraded';
  } catch (error) {
    health.services.email = { status: 'unhealthy', error: error.message };
    health.status = 'degraded';
  }

  const statusCode = health.status === 'healthy' ? 200 : 503;
  res.status(statusCode).json(health);
});

router.get('/ready', async (req, res) => {
  try {
    await executeQuery('SELECT 1 as test');
    res.json({ status: 'ready' });
  } catch (error) {
    res.status(503).json({ status: 'not ready', error: error.message });
  }
});

router.get('/live', (req, res) => {
  res.json({ status: 'alive' });
});

module.exports = router;