const redis = require('redis');
const logger = require('../utils/logger');

// Redis configuration
const redisConfig = {
  host: process.env.REDIS_HOST || 'localhost',
  port: process.env.REDIS_PORT || 6379,
  password: process.env.REDIS_PASSWORD || undefined,
  db: process.env.REDIS_DB || 0,
  retryDelayOnFailover: 100,
  enableReadyCheck: true,
  maxRetriesPerRequest: 3,
  connectTimeout: 10000,
  commandTimeout: 5000
};

let client;
let isConnected = false;

const connectRedis = async () => {
  try {
    client = redis.createClient({
      socket: {
        host: redisConfig.host,
        port: redisConfig.port,
        connectTimeout: redisConfig.connectTimeout
      },
      password: redisConfig.password,
      database: redisConfig.db
    });

    client.on('error', (err) => {
      logger.error('Redis Client Error:', err);
      isConnected = false;
    });

    client.on('connect', () => {
      logger.info('Redis client connected');
      isConnected = true;
    });

    client.on('ready', () => {
      logger.info('Redis client ready');
      isConnected = true;
    });

    client.on('end', () => {
      logger.info('Redis client disconnected');
      isConnected = false;
    });

    await client.connect();
    return client;
  } catch (error) {
    logger.error('Redis connection failed:', error);
    isConnected = false;
    // Don't throw error, continue without Redis
    return null;
  }
};

const getRedisClient = () => {
  return client;
};

const isRedisConnected = () => {
  return isConnected && client;
};

// Cache utility functions with fallback
const cache = {
  // Get value from cache
  async get(key) {
    try {
      if (!isRedisConnected()) {
        return null;
      }
      const result = await client.get(key);
      return result ? JSON.parse(result) : null;
    } catch (error) {
      logger.error('Cache get error:', error);
      return null;
    }
  },

  // Set value in cache with TTL
  async set(key, value, ttl = 3600) {
    try {
      if (!isRedisConnected()) {
        return false;
      }
      const serializedValue = JSON.stringify(value);
      await client.setEx(key, ttl, serializedValue);
      return true;
    } catch (error) {
      logger.error('Cache set error:', error);
      return false;
    }
  },

  // Delete key from cache
  async del(key) {
    try {
      if (!isRedisConnected()) {
        return false;
      }
      await client.del(key);
      return true;
    } catch (error) {
      logger.error('Cache delete error:', error);
      return false;
    }
  },

  // Check if key exists
  async exists(key) {
    try {
      if (!isRedisConnected()) {
        return false;
      }
      return await client.exists(key);
    } catch (error) {
      logger.error('Cache exists error:', error);
      return false;
    }
  },

  // Set hash field
  async hset(key, field, value) {
    try {
      if (!isRedisConnected()) {
        return false;
      }
      const serializedValue = JSON.stringify(value);
      await client.hSet(key, field, serializedValue);
      return true;
    } catch (error) {
      logger.error('Cache hset error:', error);
      return false;
    }
  },

  // Get hash field
  async hget(key, field) {
    try {
      if (!isRedisConnected()) {
        return null;
      }
      const result = await client.hGet(key, field);
      return result ? JSON.parse(result) : null;
    } catch (error) {
      logger.error('Cache hget error:', error);
      return null;
    }
  },

  // Get all hash fields
  async hgetall(key) {
    try {
      if (!isRedisConnected()) {
        return {};
      }
      const result = await client.hGetAll(key);
      const parsed = {};
      for (const [field, value] of Object.entries(result)) {
        try {
          parsed[field] = JSON.parse(value);
        } catch {
          parsed[field] = value;
        }
      }
      return parsed;
    } catch (error) {
      logger.error('Cache hgetall error:', error);
      return {};
    }
  },

  // Delete hash field
  async hdel(key, field) {
    try {
      if (!isRedisConnected()) {
        return false;
      }
      await client.hDel(key, field);
      return true;
    } catch (error) {
      logger.error('Cache hdel error:', error);
      return false;
    }
  },

  // Add to set
  async sadd(key, value) {
    try {
      if (!isRedisConnected()) {
        return false;
      }
      await client.sAdd(key, value);
      return true;
    } catch (error) {
      logger.error('Cache sadd error:', error);
      return false;
    }
  },

  // Remove from set
  async srem(key, value) {
    try {
      if (!isRedisConnected()) {
        return false;
      }
      await client.sRem(key, value);
      return true;
    } catch (error) {
      logger.error('Cache srem error:', error);
      return false;
    }
  },

  // Get all set members
  async smembers(key) {
    try {
      if (!isRedisConnected()) {
        return [];
      }
      return await client.sMembers(key);
    } catch (error) {
      logger.error('Cache smembers error:', error);
      return [];
    }
  },

  // Check if member exists in set
  async sismember(key, value) {
    try {
      if (!isRedisConnected()) {
        return false;
      }
      return await client.sIsMember(key, value);
    } catch (error) {
      logger.error('Cache sismember error:', error);
      return false;
    }
  },

  // Increment counter
  async incr(key) {
    try {
      if (!isRedisConnected()) {
        return 0;
      }
      return await client.incr(key);
    } catch (error) {
      logger.error('Cache incr error:', error);
      return 0;
    }
  },

  // Decrement counter
  async decr(key) {
    try {
      if (!isRedisConnected()) {
        return 0;
      }
      return await client.decr(key);
    } catch (error) {
      logger.error('Cache decr error:', error);
      return 0;
    }
  },

  // Set expiration
  async expire(key, ttl) {
    try {
      if (!isRedisConnected()) {
        return false;
      }
      await client.expire(key, ttl);
      return true;
    } catch (error) {
      logger.error('Cache expire error:', error);
      return false;
    }
  },

  // Get keys by pattern
  async keys(pattern) {
    try {
      if (!isRedisConnected()) {
        return [];
      }
      return await client.keys(pattern);
    } catch (error) {
      logger.error('Cache keys error:', error);
      return [];
    }
  },

  // Clear cache by pattern
  async clearPattern(pattern) {
    try {
      if (!isRedisConnected()) {
        return false;
      }
      const keys = await client.keys(pattern);
      if (keys.length > 0) {
        await client.del(keys);
      }
      return true;
    } catch (error) {
      logger.error('Cache clear pattern error:', error);
      return false;
    }
  }
};

// Session management
const session = {
  async create(userId, sessionData, ttl = 86400) {
    const sessionKey = `session:${userId}`;
    return await cache.set(sessionKey, sessionData, ttl);
  },

  async get(userId) {
    const sessionKey = `session:${userId}`;
    return await cache.get(sessionKey);
  },

  async update(userId, sessionData) {
    const sessionKey = `session:${userId}`;
    try {
      if (!isRedisConnected()) {
        return false;
      }
      const existingTTL = await client.ttl(sessionKey);
      return await cache.set(sessionKey, sessionData, existingTTL > 0 ? existingTTL : 86400);
    } catch (error) {
      return await cache.set(sessionKey, sessionData, 86400);
    }
  },

  async destroy(userId) {
    const sessionKey = `session:${userId}`;
    return await cache.del(sessionKey);
  },

  async extend(userId, ttl = 86400) {
    const sessionKey = `session:${userId}`;
    return await cache.expire(sessionKey, ttl);
  }
};

// Cart management
const cart = {
  async get(userId) {
    const cartKey = `cart:${userId}`;
    return await cache.hgetall(cartKey);
  },

  async addItem(userId, productId, quantity = 1) {
    const cartKey = `cart:${userId}`;
    const existingQuantity = await cache.hget(cartKey, productId) || 0;
    const newQuantity = existingQuantity + quantity;
    
    await cache.hset(cartKey, productId, newQuantity);
    await cache.expire(cartKey, 86400 * 7); // 7 days
    
    return newQuantity;
  },

  async updateItem(userId, productId, quantity) {
    const cartKey = `cart:${userId}`;
    if (quantity <= 0) {
      await cache.hdel(cartKey, productId);
    } else {
      await cache.hset(cartKey, productId, quantity);
    }
    return quantity;
  },

  async removeItem(userId, productId) {
    const cartKey = `cart:${userId}`;
    return await cache.hdel(cartKey, productId);
  },

  async clear(userId) {
    const cartKey = `cart:${userId}`;
    return await cache.del(cartKey);
  },

  async getCount(userId) {
    const cartKey = `cart:${userId}`;
    const items = await cache.hgetall(cartKey);
    return Object.values(items).reduce((total, quantity) => total + quantity, 0);
  }
};

// Product analytics with fallback
const analytics = {
  async trackView(productId, userId = null) {
    try {
      if (!isRedisConnected()) {
        logger.info('Analytics tracking (fallback):', { productId, userId, type: 'view' });
        return;
      }

      const viewKey = `views:${productId}`;
      const dailyKey = `views:daily:${new Date().toISOString().split('T')[0]}`;
      
      await cache.incr(viewKey);
      await cache.hset(dailyKey, productId, (await cache.hget(dailyKey, productId) || 0) + 1);
      
      if (userId) {
        const userViewKey = `user:${userId}:views`;
        await cache.sadd(userViewKey, productId);
      }
    } catch (error) {
      logger.error('Analytics tracking error:', error);
    }
  },

  async trackPurchase(productId, quantity = 1) {
    try {
      if (!isRedisConnected()) {
        logger.info('Analytics tracking (fallback):', { productId, quantity, type: 'purchase' });
        return;
      }

      const purchaseKey = `purchases:${productId}`;
      const dailyKey = `purchases:daily:${new Date().toISOString().split('T')[0]}`;
      
      await cache.incr(purchaseKey);
      await cache.hset(dailyKey, productId, (await cache.hget(dailyKey, productId) || 0) + quantity);
    } catch (error) {
      logger.error('Analytics tracking error:', error);
    }
  },

  async getProductViews(productId) {
    try {
      if (!isRedisConnected()) {
        return 0;
      }
      const viewKey = `views:${productId}`;
      return await cache.get(viewKey) || 0;
    } catch (error) {
      logger.error('Analytics get views error:', error);
      return 0;
    }
  },

  async getProductPurchases(productId) {
    try {
      if (!isRedisConnected()) {
        return 0;
      }
      const purchaseKey = `purchases:${productId}`;
      return await cache.get(purchaseKey) || 0;
    } catch (error) {
      logger.error('Analytics get purchases error:', error);
      return 0;
    }
  },

  async getTrendingProducts(limit = 10) {
    try {
      if (!isRedisConnected()) {
        return [];
      }

      const today = new Date().toISOString().split('T')[0];
      const viewsKey = `views:daily:${today}`;
      const purchasesKey = `purchases:daily:${today}`;
      
      const views = await cache.hgetall(viewsKey);
      const purchases = await cache.hgetall(purchasesKey);
      
      const trending = {};
      
      // Calculate trend score (views + purchases * 10)
      Object.entries(views).forEach(([productId, viewCount]) => {
        trending[productId] = (trending[productId] || 0) + parseInt(viewCount);
      });
      
      Object.entries(purchases).forEach(([productId, purchaseCount]) => {
        trending[productId] = (trending[productId] || 0) + parseInt(purchaseCount) * 10;
      });
      
      return Object.entries(trending)
        .sort(([, a], [, b]) => b - a)
        .slice(0, limit)
        .map(([productId, score]) => ({ productId: parseInt(productId), score }));
    } catch (error) {
      logger.error('Get trending products error:', error);
      return [];
    }
  }
};

// Rate limiting
const rateLimit = {
  async checkLimit(key, limit = 100, window = 3600) {
    try {
      if (!isRedisConnected()) {
        return {
          current: 1,
          limit,
          remaining: limit - 1,
          resetTime: window
        };
      }

      const current = await cache.incr(key);
      
      if (current === 1) {
        await cache.expire(key, window);
      }
      
      return {
        current,
        limit,
        remaining: Math.max(0, limit - current),
        resetTime: await client.ttl(key)
      };
    } catch (error) {
      logger.error('Rate limit error:', error);
      return {
        current: 1,
        limit,
        remaining: limit - 1,
        resetTime: window
      };
    }
  },

  async resetLimit(key) {
    return await cache.del(key);
  }
};

// Search analytics with fallback
const searchAnalytics = {
  async trackSearch(query, resultsCount, userId = null) {
    try {
      if (!isRedisConnected()) {
        logger.info('Search analytics (fallback):', { query, resultsCount, userId });
        return;
      }

      const searchKey = `search:${query}`;
      const dailyKey = `search:daily:${new Date().toISOString().split('T')[0]}`;
      
      await cache.incr(searchKey);
      await cache.hset(dailyKey, query, (await cache.hget(dailyKey, query) || 0) + 1);
      
      if (userId) {
        const userSearchKey = `user:${userId}:searches`;
        await cache.sadd(userSearchKey, query);
      }
    } catch (error) {
      logger.error('Search analytics error:', error);
    }
  },

  async getPopularSearches(limit = 10) {
    try {
      if (!isRedisConnected()) {
        return [];
      }

      const today = new Date().toISOString().split('T')[0];
      const dailyKey = `search:daily:${today}`;
      
      const searches = await cache.hgetall(dailyKey);
      
      return Object.entries(searches)
        .sort(([, a], [, b]) => b - a)
        .slice(0, limit)
        .map(([query, count]) => ({ query, count: parseInt(count) }));
    } catch (error) {
      logger.error('Get popular searches error:', error);
      return [];
    }
  }
};

module.exports = {
  connectRedis,
  getRedisClient,
  isRedisConnected,
  cache,
  session,
  cart,
  analytics,
  rateLimit,
  searchAnalytics
};