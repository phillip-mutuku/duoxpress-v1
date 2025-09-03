const logger = require('../utils/logger');

const validateApiKey = (req, res, next) => {
  const apiKey = req.headers['x-api-key'];
  const validApiKeys = process.env.VALID_API_KEYS?.split(',') || [];

  if (validApiKeys.length === 0) {
    return next();
  }

  if (!apiKey) {
    logger.logSecurity('missing_api_key', req.ip, req.get('User-Agent'));
    return res.status(401).json({
      error: 'API key required',
      code: 'API_KEY_REQUIRED'
    });
  }

  if (!validApiKeys.includes(apiKey)) {
    logger.logSecurity('invalid_api_key', req.ip, req.get('User-Agent'), { apiKey });
    return res.status(401).json({
      error: 'Invalid API key',
      code: 'INVALID_API_KEY'
    });
  }

  next();
};

module.exports = {
  validateApiKey
};