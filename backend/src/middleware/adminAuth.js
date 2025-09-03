const { executeQuery } = require('../config/database');
const { verifyToken } = require('./auth');
const logger = require('../utils/logger');

/**
 * Admin Authentication Middleware
 * Handles secure admin authentication and authorization
 */

// Authenticate admin using session token or JWT
const authenticateAdmin = async (req, res, next) => {
  try {
    let admin = null;
    let adminFound = false;

    // First, try to authenticate using session token from cookie
    const sessionToken = req.cookies.admin_session;
    
    if (sessionToken) {
      try {
        const session = await executeQuery(
          `SELECT s.*, a.id, a.uuid, a.username, a.email, a.first_name, a.last_name, a.role, a.is_active
           FROM admin_sessions s
           JOIN admins a ON s.admin_id = a.id
           WHERE s.session_token = ? AND s.is_active = true AND s.expires_at > NOW()
           AND a.is_active = true AND a.deleted_at IS NULL`,
          [sessionToken]
        );

        if (session.length > 0) {
          admin = session[0];
          adminFound = true;

          // Update session activity
          await executeQuery(
            'UPDATE admin_sessions SET updated_at = NOW() WHERE id = ?',
            [session[0].id]
          );
        }
      } catch (sessionError) {
        logger.error('Session authentication error:', sessionError);
      }
    }

    // If session auth failed, try JWT token
    if (!adminFound) {
      const authHeader = req.headers.authorization;
      
      if (authHeader && authHeader.startsWith('Bearer ')) {
        const token = authHeader.substring(7);
        
        try {
          const decoded = verifyToken(token);
          
          // Verify it's an admin token
          if (decoded.type !== 'admin') {
            throw new Error('Invalid token type');
          }

          // Find admin
          const adminResult = await executeQuery(
            'SELECT * FROM admins WHERE id = ? AND is_active = true AND deleted_at IS NULL',
            [decoded.id]
          );

          if (adminResult.length > 0) {
            admin = adminResult[0];
            adminFound = true;
          }
        } catch (tokenError) {
          logger.debug('JWT admin authentication failed:', tokenError.message);
        }
      }
    }

    if (!adminFound) {
      return res.status(401).json({
        error: 'Admin authentication required',
        code: 'ADMIN_AUTH_REQUIRED'
      });
    }

    // Check if admin is locked
    if (admin.locked_until && new Date(admin.locked_until) > new Date()) {
      return res.status(401).json({
        error: 'Admin account is temporarily locked',
        code: 'ADMIN_ACCOUNT_LOCKED',
        lockedUntil: admin.locked_until
      });
    }

    // Attach admin to request
    req.admin = {
      id: admin.id,
      uuid: admin.uuid,
      username: admin.username,
      email: admin.email,
      firstName: admin.first_name,
      lastName: admin.last_name,
      role: admin.role,
      isActive: admin.is_active
    };

    next();

  } catch (error) {
    logger.error('Admin authentication middleware error:', error);
    return res.status(500).json({
      error: 'Admin authentication service unavailable',
      code: 'ADMIN_AUTH_SERVICE_ERROR'
    });
  }
};

// Admin role-based authorization middleware
const requireAdminRole = (...roles) => {
  return (req, res, next) => {
    if (!req.admin) {
      return res.status(401).json({
        error: 'Admin authentication required',
        code: 'ADMIN_AUTH_REQUIRED'
      });
    }

    if (!roles.includes(req.admin.role)) {
      logger.warn('Admin authorization failed:', {
        adminId: req.admin.id,
        adminRole: req.admin.role,
        requiredRoles: roles,
        endpoint: req.originalUrl,
        ip: req.ip
      });
      
      return res.status(403).json({
        error: 'Insufficient admin permissions',
        code: 'INSUFFICIENT_ADMIN_PERMISSIONS'
      });
    }

    next();
  };
};

// Super admin authorization middleware
const requireSuperAdmin = requireAdminRole('super_admin');

// Admin or Super Admin authorization middleware
const requireAdmin = requireAdminRole('admin', 'super_admin');

// Any admin authorization middleware (including moderators)
const requireAnyAdmin = requireAdminRole('super_admin', 'admin', 'moderator');

// Check admin session validity
const validateAdminSession = async (req, res, next) => {
  try {
    const sessionToken = req.cookies.admin_session;
    
    if (!sessionToken) {
      return res.status(401).json({
        error: 'Admin session required',
        code: 'ADMIN_SESSION_REQUIRED'
      });
    }

    const session = await executeQuery(
      `SELECT s.*, a.id, a.uuid, a.username, a.email, a.first_name, a.last_name, a.role, a.is_active
       FROM admin_sessions s
       JOIN admins a ON s.admin_id = a.id
       WHERE s.session_token = ? AND s.is_active = true AND s.expires_at > NOW()
       AND a.is_active = true AND a.deleted_at IS NULL`,
      [sessionToken]
    );

    if (session.length === 0) {
      // Clear invalid session cookie
      res.clearCookie('admin_session', { path: '/api/admin' });
      
      return res.status(401).json({
        error: 'Invalid or expired admin session',
        code: 'INVALID_ADMIN_SESSION'
      });
    }

    const admin = session[0];

    // Check if session is about to expire (less than 1 hour remaining)
    const expiresAt = new Date(session[0].expires_at);
    const now = new Date();
    const timeUntilExpiry = expiresAt.getTime() - now.getTime();
    const oneHourInMs = 60 * 60 * 1000;

    if (timeUntilExpiry < oneHourInMs) {
      // Extend session by 8 hours
      const newExpiresAt = new Date(now.getTime() + 8 * 60 * 60 * 1000);
      
      await executeQuery(
        'UPDATE admin_sessions SET expires_at = ?, updated_at = NOW() WHERE id = ?',
        [newExpiresAt, session[0].id]
      );

      // Update cookie
      res.cookie('admin_session', sessionToken, {
        httpOnly: true,
        secure: process.env.NODE_ENV === 'production',
        sameSite: 'strict',
        maxAge: 8 * 60 * 60 * 1000,
        path: '/api/admin'
      });
    }

    // Attach admin to request
    req.admin = {
      id: admin.id,
      uuid: admin.uuid,
      username: admin.username,
      email: admin.email,
      firstName: admin.first_name,
      lastName: admin.last_name,
      role: admin.role,
      isActive: admin.is_active,
      sessionId: session[0].id
    };

    next();

  } catch (error) {
    logger.error('Admin session validation error:', error);
    return res.status(500).json({
      error: 'Admin session validation failed',
      code: 'ADMIN_SESSION_VALIDATION_ERROR'
    });
  }
};

// Admin activity logging middleware
const logAdminActivity = (action, resourceType = null) => {
  return async (req, res, next) => {
    // Store original res.json to capture response data
    const originalJson = res.json;
    let responseData = null;

    res.json = function(data) {
      responseData = data;
      return originalJson.call(this, data);
    };

    // Continue to next middleware
    next();

    // Log after response is sent
    res.on('finish', async () => {
      try {
        if (req.admin && res.statusCode < 400) {
          const resourceId = req.params.id || req.params.userId || req.params.productId || null;
          
          await executeQuery(
            `INSERT INTO admin_activity_logs 
             (admin_id, action, resource_type, resource_id, new_values, ip_address, user_agent)
             VALUES (?, ?, ?, ?, ?, ?, ?)`,
            [
              req.admin.id,
              action,
              resourceType,
              resourceId,
              responseData && typeof responseData === 'object' ? JSON.stringify(responseData) : null,
              req.ip,
              req.get('User-Agent')
            ]
          );
        }
      } catch (error) {
        logger.error('Admin activity logging error:', error);
      }
    });
  };
};

// Clean expired admin sessions
const cleanExpiredSessions = async () => {
  try {
    const result = await executeQuery(
      'DELETE FROM admin_sessions WHERE expires_at < NOW() OR is_active = false'
    );
    
    if (result.affectedRows > 0) {
      logger.info(`Cleaned ${result.affectedRows} expired admin sessions`);
    }
  } catch (error) {
    logger.error('Error cleaning expired admin sessions:', error);
  }
};

// Admin rate limiting middleware
const adminRateLimit = async (req, res, next) => {
  try {
    const adminId = req.admin?.id;
    const key = adminId ? `admin_rate_limit:${adminId}` : `admin_rate_limit_ip:${req.ip}`;
    const windowMs = 5 * 60 * 1000; // 5 minutes
    const maxRequests = 100; // Higher limit for admins

    // Simple in-memory rate limiting (use Redis in production)
    if (!global.adminRateLimitStore) {
      global.adminRateLimitStore = new Map();
    }

    const now = Date.now();
    const resetTime = now + windowMs;

    if (!global.adminRateLimitStore.has(key)) {
      global.adminRateLimitStore.set(key, { count: 0, resetTime });
    }

    const rateData = global.adminRateLimitStore.get(key);

    // Reset if window expired
    if (now > rateData.resetTime) {
      rateData.count = 0;
      rateData.resetTime = resetTime;
    }

    // Check limit
    if (rateData.count >= maxRequests) {
      logger.warn('Admin rate limit exceeded:', {
        adminId,
        ip: req.ip,
        endpoint: req.originalUrl
      });

      return res.status(429).json({
        error: 'Too many admin requests. Please try again later.',
        code: 'ADMIN_RATE_LIMIT_EXCEEDED',
        retryAfter: Math.ceil((rateData.resetTime - now) / 1000)
      });
    }

    // Increment counter
    rateData.count++;
    global.adminRateLimitStore.set(key, rateData);

    // Set rate limit headers
    res.set({
      'X-RateLimit-Limit': maxRequests,
      'X-RateLimit-Remaining': Math.max(0, maxRequests - rateData.count),
      'X-RateLimit-Reset': new Date(rateData.resetTime).toISOString()
    });

    next();

  } catch (error) {
    logger.error('Admin rate limit error:', error);
    next(); // Continue on error to not break admin functionality
  }
};

// Initialize session cleanup interval
if (process.env.NODE_ENV === 'production') {
  setInterval(cleanExpiredSessions, 60 * 60 * 1000); // Clean every hour
}

module.exports = {
  authenticateAdmin,
  requireAdminRole,
  requireSuperAdmin,
  requireAdmin,
  requireAnyAdmin,
  validateAdminSession,
  logAdminActivity,
  adminRateLimit,
  cleanExpiredSessions
};