const jwt = require('jsonwebtoken');
const bcrypt = require('bcryptjs');
const { findOne } = require('../config/database');
const logger = require('../utils/logger');

// Generate JWT tokens
const generateTokens = (user) => {
  const payload = {
    id: user.id,
    uuid: user.uuid,
    email: user.email,
    role: user.role
  };

  const accessToken = jwt.sign(payload, process.env.JWT_SECRET, {
    expiresIn: process.env.JWT_EXPIRES_IN || '15m'
  });

  const refreshToken = jwt.sign(
    { id: user.id, uuid: user.uuid }, 
    process.env.JWT_REFRESH_SECRET, 
    {
      expiresIn: process.env.JWT_REFRESH_EXPIRES_IN || '7d'
    }
  );

  return { accessToken, refreshToken };
};

// Verify JWT token
const verifyToken = (token, secret = process.env.JWT_SECRET) => {
  try {
    return jwt.verify(token, secret);
  } catch (error) {
    if (error.name === 'TokenExpiredError') {
      throw new Error('Token expired');
    } else if (error.name === 'JsonWebTokenError') {
      throw new Error('Invalid token');
    } else {
      throw new Error('Token verification failed');
    }
  }
};

// Hash password
const hashPassword = async (password) => {
  const saltRounds = parseInt(process.env.BCRYPT_ROUNDS) || 12;
  return await bcrypt.hash(password, saltRounds);
};

// Compare password
const comparePassword = async (password, hashedPassword) => {
  return await bcrypt.compare(password, hashedPassword);
};

// Authentication middleware
const authenticate = async (req, res, next) => {
  try {
    const authHeader = req.headers.authorization;
    
    if (!authHeader || !authHeader.startsWith('Bearer ')) {
      return res.status(401).json({
        error: 'Access token required',
        code: 'TOKEN_REQUIRED'
      });
    }

    const token = authHeader.substring(7);
    
    try {
      const decoded = verifyToken(token);
      
      // Check if user still exists and is active
      const user = await findOne('users', { 
        id: decoded.id, 
        is_active: true,
        deleted_at: null 
      });
      
      if (!user) {
        return res.status(401).json({
          error: 'User not found or inactive',
          code: 'USER_NOT_FOUND'
        });
      }

      // Check if user is locked
      if (user.locked_until && new Date(user.locked_until) > new Date()) {
        return res.status(401).json({
          error: 'Account is temporarily locked',
          code: 'ACCOUNT_LOCKED'
        });
      }

      // Attach user to request
      req.user = {
        id: user.id,
        uuid: user.uuid,
        email: user.email,
        role: user.role,
        firstName: user.first_name,
        lastName: user.last_name
      };

      // Log successful authentication
      logger.logAuth('token_verified', user.id, req.ip, req.get('User-Agent'), true);
      
      next();
    } catch (tokenError) {
      logger.logAuth('token_verification_failed', null, req.ip, req.get('User-Agent'), false, {
        error: tokenError.message
      });
      
      return res.status(401).json({
        error: tokenError.message,
        code: 'TOKEN_INVALID'
      });
    }
  } catch (error) {
    logger.error('Authentication middleware error:', error);
    return res.status(500).json({
      error: 'Authentication service unavailable',
      code: 'AUTH_SERVICE_ERROR'
    });
  }
};

// Optional authentication middleware (for endpoints that work with or without auth)
const optionalAuth = async (req, res, next) => {
  try {
    const authHeader = req.headers.authorization;
    
    if (!authHeader || !authHeader.startsWith('Bearer ')) {
      return next();
    }

    const token = authHeader.substring(7);
    
    try {
      const decoded = verifyToken(token);
      const user = await findOne('users', { 
        id: decoded.id, 
        is_active: true,
        deleted_at: null 
      });
      
      if (user && (!user.locked_until || new Date(user.locked_until) <= new Date())) {
        req.user = {
          id: user.id,
          uuid: user.uuid,
          email: user.email,
          role: user.role,
          firstName: user.first_name,
          lastName: user.last_name
        };
      }
    } catch (tokenError) {
      // Silently fail for optional auth
      logger.debug('Optional auth token invalid:', tokenError.message);
    }
    
    next();
  } catch (error) {
    logger.error('Optional auth middleware error:', error);
    next();
  }
};

// Role-based authorization middleware
const authorize = (...roles) => {
  return (req, res, next) => {
    if (!req.user) {
      return res.status(401).json({
        error: 'Authentication required',
        code: 'AUTH_REQUIRED'
      });
    }

    if (!roles.includes(req.user.role)) {
      logger.logSecurity('unauthorized_access_attempt', req.ip, req.get('User-Agent'), {
        userId: req.user.id,
        userRole: req.user.role,
        requiredRoles: roles,
        endpoint: req.originalUrl
      });
      
      return res.status(403).json({
        error: 'Insufficient permissions',
        code: 'INSUFFICIENT_PERMISSIONS'
      });
    }

    next();
  };
};

// Admin authorization middleware
const requireAdmin = authorize('admin');

// Manager or Admin authorization middleware
const requireManager = authorize('admin', 'manager');

// Resource ownership middleware
const requireOwnership = (resourceIdParam = 'id', resourceTable = null) => {
  return async (req, res, next) => {
    try {
      if (!req.user) {
        return res.status(401).json({
          error: 'Authentication required',
          code: 'AUTH_REQUIRED'
        });
      }

      // Admin can access any resource
      if (req.user.role === 'admin') {
        return next();
      }

      const resourceId = req.params[resourceIdParam];
      
      if (!resourceId) {
        return res.status(400).json({
          error: 'Resource ID required',
          code: 'RESOURCE_ID_REQUIRED'
        });
      }

      // If resourceTable is provided, check ownership in that table
      if (resourceTable) {
        const resource = await findOne(resourceTable, { id: resourceId });
        
        if (!resource) {
          return res.status(404).json({
            error: 'Resource not found',
            code: 'RESOURCE_NOT_FOUND'
          });
        }

        if (resource.user_id !== req.user.id) {
          return res.status(403).json({
            error: 'Access denied',
            code: 'ACCESS_DENIED'
          });
        }
      } else {
        // For user resources, check if the ID matches the authenticated user
        if (parseInt(resourceId) !== req.user.id) {
          return res.status(403).json({
            error: 'Access denied',
            code: 'ACCESS_DENIED'
          });
        }
      }

      next();
    } catch (error) {
      logger.error('Ownership middleware error:', error);
      return res.status(500).json({
        error: 'Authorization service unavailable',
        code: 'AUTH_SERVICE_ERROR'
      });
    }
  };
};

// Simple in-memory rate limiting (fallback when Redis is not available)
const rateLimitStore = new Map();

// Account lock middleware (for failed login attempts)
const handleLoginAttempt = async (email, success, ip, userAgent) => {
  try {
    const user = await findOne('users', { email });
    
    if (!user) return;

    if (success) {
      // Reset login attempts on successful login
      if (user.login_attempts > 0 || user.locked_until) {
        const { executeQuery } = require('../config/database');
        await executeQuery(
          'UPDATE users SET login_attempts = 0, locked_until = NULL, last_login = NOW() WHERE id = ?',
          [user.id]
        );
      }
      
      logger.logAuth('login_success', user.id, ip, userAgent, true);
    } else {
      // Increment failed attempts
      const attempts = user.login_attempts + 1;
      const maxAttempts = 5;
      const lockDuration = 30 * 60 * 1000; // 30 minutes
      
      let updateQuery = 'UPDATE users SET login_attempts = ?';
      let params = [attempts];
      
      if (attempts >= maxAttempts) {
        updateQuery += ', locked_until = ?';
        params.push(new Date(Date.now() + lockDuration));
        
        logger.logSecurity('account_locked', ip, userAgent, {
          userId: user.id,
          email: user.email,
          attempts
        });
      }
      
      updateQuery += ' WHERE id = ?';
      params.push(user.id);
      
      const { executeQuery } = require('../config/database');
      await executeQuery(updateQuery, params);
      
      logger.logAuth('login_failure', user.id, ip, userAgent, false, { attempts });
    }
  } catch (error) {
    logger.error('Login attempt handling error:', error);
  }
};

// Password reset token generation
const generatePasswordResetToken = (userId) => {
  return jwt.sign(
    { userId, type: 'password_reset' },
    process.env.PASSWORD_RESET_SECRET,
    { expiresIn: process.env.PASSWORD_RESET_EXPIRES_IN || '15m' }
  );
};

// Email verification token generation
const generateEmailVerificationToken = (userId) => {
  return jwt.sign(
    { userId, type: 'email_verification' },
    process.env.JWT_SECRET,
    { expiresIn: '24h' }
  );
};

// Verify password reset token
const verifyPasswordResetToken = (token) => {
  try {
    const decoded = jwt.verify(token, process.env.PASSWORD_RESET_SECRET);
    
    if (decoded.type !== 'password_reset') {
      throw new Error('Invalid token type');
    }
    
    return decoded;
  } catch (error) {
    throw new Error('Invalid or expired reset token');
  }
};

// Verify email verification token
const verifyEmailVerificationToken = (token) => {
  try {
    const decoded = jwt.verify(token, process.env.JWT_SECRET);
    
    if (decoded.type !== 'email_verification') {
      throw new Error('Invalid token type');
    }
    
    return decoded;
  } catch (error) {
    throw new Error('Invalid or expired verification token');
  }
};

// Session management (simplified without Redis)
const createSession = async (userId, sessionData = {}) => {
  try {
    // For now, just log the session creation
    logger.info(`Session created for user ${userId}`);
    return { userId, ...sessionData, createdAt: new Date() };
  } catch (error) {
    logger.error('Session creation error:', error);
    return null;
  }
};

const updateSession = async (userId, sessionData) => {
  try {
    logger.info(`Session updated for user ${userId}`);
    return { userId, ...sessionData, updatedAt: new Date() };
  } catch (error) {
    logger.error('Session update error:', error);
    return null;
  }
};

const destroySession = async (userId) => {
  try {
    logger.info(`Session destroyed for user ${userId}`);
  } catch (error) {
    logger.error('Session destruction error:', error);
  }
};

// Simple rate limiting without Redis
const authRateLimit = async (req, res, next) => {
  try {
    const key = `auth_limit:${req.ip}`;
    const now = Date.now();
    const windowMs = 15 * 60 * 1000; // 15 minutes
    const maxAttempts = 10;
    
    // Clean old entries
    if (!rateLimitStore.has(key)) {
      rateLimitStore.set(key, { count: 0, resetTime: now + windowMs });
    }
    
    const rateData = rateLimitStore.get(key);
    
    // Reset if window expired
    if (now > rateData.resetTime) {
      rateData.count = 0;
      rateData.resetTime = now + windowMs;
    }
    
    // Check limit
    if (rateData.count >= maxAttempts) {
      logger.logSecurity('auth_rate_limit_exceeded', req.ip, req.get('User-Agent'));
      
      return res.status(429).json({
        error: 'Too many authentication attempts. Please try again later.',
        code: 'RATE_LIMIT_EXCEEDED',
        retryAfter: Math.ceil((rateData.resetTime - now) / 1000)
      });
    }
    
    // Increment counter
    rateData.count++;
    rateLimitStore.set(key, rateData);
    
    res.set({
      'X-RateLimit-Limit': maxAttempts,
      'X-RateLimit-Remaining': Math.max(0, maxAttempts - rateData.count),
      'X-RateLimit-Reset': new Date(rateData.resetTime).toISOString()
    });
    
    next();
  } catch (error) {
    logger.error('Auth rate limit error:', error);
    next(); // Continue on error to not break auth flow
  }
};

module.exports = {
  generateTokens,
  verifyToken,
  hashPassword,
  comparePassword,
  authenticate,
  optionalAuth,
  authorize,
  requireAdmin,
  requireManager,
  requireOwnership,
  handleLoginAttempt,
  generatePasswordResetToken,
  generateEmailVerificationToken,
  verifyPasswordResetToken,
  verifyEmailVerificationToken,
  createSession,
  updateSession,
  destroySession,
  authRateLimit
};