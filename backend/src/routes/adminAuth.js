const express = require('express');
const router = express.Router();
const Joi = require('joi');
const adminAuthController = require('../controllers/adminAuthController');
const { 
  authenticateAdmin, 
  requireSuperAdmin, 
  requireAdmin, 
  validateAdminSession, 
  logAdminActivity, 
  adminRateLimit 
} = require('../middleware/adminAuth');

/**
 * Admin Authentication Routes
 * Handles all admin authentication and authorization endpoints
 */

// Validation schemas
const loginSchema = Joi.object({
  emailOrUsername: Joi.string()
    .min(3)
    .max(255)
    .required()
    .messages({
      'string.empty': 'Email or username is required',
      'string.min': 'Email or username must be at least 3 characters',
      'string.max': 'Email or username must not exceed 255 characters'
    }),
  password: Joi.string()
    .min(8)
    .required()
    .messages({
      'string.empty': 'Password is required',
      'string.min': 'Password must be at least 8 characters'
    })
});

const createAdminSchema = Joi.object({
  username: Joi.string()
    .alphanum()
    .min(3)
    .max(50)
    .required()
    .messages({
      'string.alphanum': 'Username must contain only letters and numbers',
      'string.min': 'Username must be at least 3 characters',
      'string.max': 'Username must not exceed 50 characters'
    }),
  email: Joi.string()
    .email()
    .max(255)
    .required()
    .messages({
      'string.email': 'Please provide a valid email address',
      'string.max': 'Email must not exceed 255 characters'
    }),
  firstName: Joi.string()
    .min(2)
    .max(100)
    .required()
    .messages({
      'string.min': 'First name must be at least 2 characters',
      'string.max': 'First name must not exceed 100 characters'
    }),
  lastName: Joi.string()
    .min(2)
    .max(100)
    .required()
    .messages({
      'string.min': 'Last name must be at least 2 characters',
      'string.max': 'Last name must not exceed 100 characters'
    }),
  role: Joi.string()
    .valid('admin', 'moderator')
    .default('admin')
    .messages({
      'any.only': 'Role must be either admin or moderator'
    })
});

const forgotPasswordSchema = Joi.object({
  emailOrUsername: Joi.string()
    .min(3)
    .max(255)
    .required()
    .messages({
      'string.empty': 'Email or username is required'
    })
});

const resetPasswordSchema = Joi.object({
  emailOrUsername: Joi.string()
    .min(3)
    .max(255)
    .required(),
  resetCode: Joi.string()
    .length(6)
    .pattern(/^[0-9]+$/)
    .required()
    .messages({
      'string.length': 'Reset code must be exactly 6 digits',
      'string.pattern.base': 'Reset code must contain only numbers'
    }),
  newPassword: Joi.string()
    .min(8)
    .max(128)
    .pattern(/^(?=.*[a-z])(?=.*[A-Z])(?=.*\d)(?=.*[@$!%*?&])[A-Za-z\d@$!%*?&]/)
    .required()
    .messages({
      'string.min': 'Password must be at least 8 characters',
      'string.max': 'Password must not exceed 128 characters',
      'string.pattern.base': 'Password must contain at least one uppercase letter, one lowercase letter, one number, and one special character'
    })
});

const updateProfileSchema = Joi.object({
  firstName: Joi.string()
    .min(2)
    .max(100)
    .optional(),
  lastName: Joi.string()
    .min(2)
    .max(100)
    .optional(),
  email: Joi.string()
    .email()
    .max(255)
    .optional()
}).min(1);

const changePasswordSchema = Joi.object({
  currentPassword: Joi.string()
    .required()
    .messages({
      'string.empty': 'Current password is required'
    }),
  newPassword: Joi.string()
    .min(8)
    .max(128)
    .pattern(/^(?=.*[a-z])(?=.*[A-Z])(?=.*\d)(?=.*[@$!%*?&])[A-Za-z\d@$!%*?&]/)
    .required()
    .messages({
      'string.min': 'New password must be at least 8 characters',
      'string.max': 'New password must not exceed 128 characters',
      'string.pattern.base': 'New password must contain at least one uppercase letter, one lowercase letter, one number, and one special character'
    })
});

// Validation middleware
const validate = (schema) => {
  return (req, res, next) => {
    const { error, value } = schema.validate(req.body, {
      abortEarly: false,
      stripUnknown: true,
      convert: true
    });

    if (error) {
      const errors = error.details.map(detail => ({
        field: detail.path.join('.'),
        message: detail.message
      }));

      return res.status(400).json({
        error: 'Validation failed',
        details: errors,
        code: 'VALIDATION_ERROR'
      });
    }

    req.body = value;
    next();
  };
};

// Apply rate limiting to auth routes
router.use(adminRateLimit);

router.post('/login', validate(loginSchema), adminAuthController.adminLogin);

router.post('/logout', authenticateAdmin, logAdminActivity('admin_logout', 'auth'), adminAuthController.adminLogout);

router.post('/create', 
  authenticateAdmin, 
  requireSuperAdmin, 
  validate(createAdminSchema), 
  logAdminActivity('create_admin', 'admin'),
  adminAuthController.createAdmin
);

router.post('/forgot-password', validate(forgotPasswordSchema), adminAuthController.forgotPassword);

router.post('/reset-password', validate(resetPasswordSchema), adminAuthController.resetPassword);

router.get('/profile', authenticateAdmin, adminAuthController.getProfile);

router.put('/profile', 
  authenticateAdmin, 
  validate(updateProfileSchema), 
  logAdminActivity('update_admin_profile', 'admin'),
  adminAuthController.updateProfile
);

router.post('/change-password', 
  authenticateAdmin, 
  validate(changePasswordSchema), 
  logAdminActivity('change_admin_password', 'auth'),
  adminAuthController.changePassword
);

router.get('/check', authenticateAdmin, async (req, res) => {
  try {
    res.json({
      authenticated: true,
      admin: {
        id: req.admin.id,
        uuid: req.admin.uuid,
        username: req.admin.username,
        email: req.admin.email,
        firstName: req.admin.firstName,
        lastName: req.admin.lastName,
        role: req.admin.role,
        isActive: req.admin.isActive
      }
    });
  } catch (error) {
    res.status(500).json({
      error: 'Authentication check failed',
      code: 'ADMIN_AUTH_CHECK_ERROR'
    });
  }
});


router.get('/sessions', authenticateAdmin, async (req, res) => {
  try {
    const { executeQuery } = require('../config/database');
    
    const sessions = await executeQuery(
      `SELECT id, ip_address, user_agent, device_info, created_at, updated_at, expires_at
       FROM admin_sessions 
       WHERE admin_id = ? AND is_active = true AND expires_at > NOW()
       ORDER BY updated_at DESC`,
      [req.admin.id]
    );

    res.json({
      sessions: sessions.map(session => ({
        id: session.id,
        ipAddress: session.ip_address,
        userAgent: session.user_agent,
        deviceInfo: session.device_info,
        createdAt: session.created_at,
        lastActivity: session.updated_at,
        expiresAt: session.expires_at,
        isCurrent: session.id === req.admin.sessionId
      }))
    });

  } catch (error) {
    const logger = require('../utils/logger');
    logger.error('Get admin sessions error:', error);
    res.status(500).json({
      error: 'Failed to retrieve sessions',
      code: 'GET_ADMIN_SESSIONS_ERROR'
    });
  }
});

router.delete('/sessions/:sessionId', authenticateAdmin, async (req, res) => {
  try {
    const { executeQuery } = require('../config/database');
    const { sessionId } = req.params;

    // Ensure admin can only revoke their own sessions
    const result = await executeQuery(
      'UPDATE admin_sessions SET is_active = false WHERE id = ? AND admin_id = ?',
      [sessionId, req.admin.id]
    );

    if (result.affectedRows === 0) {
      return res.status(404).json({
        error: 'Session not found',
        code: 'SESSION_NOT_FOUND'
      });
    }

    res.json({
      message: 'Session revoked successfully'
    });

  } catch (error) {
    const logger = require('../utils/logger');
    logger.error('Revoke admin session error:', error);
    res.status(500).json({
      error: 'Failed to revoke session',
      code: 'REVOKE_ADMIN_SESSION_ERROR'
    });
  }
});


router.post('/sessions/revoke-all', authenticateAdmin, async (req, res) => {
  try {
    const { executeQuery } = require('../config/database');
    
    // Revoke all sessions except current
    const currentSessionClause = req.admin.sessionId ? 'AND id != ?' : '';
    const params = [req.admin.id];
    
    if (req.admin.sessionId) {
      params.push(req.admin.sessionId);
    }
    
    const result = await executeQuery(
      `UPDATE admin_sessions SET is_active = false 
       WHERE admin_id = ? ${currentSessionClause}`,
      params
    );

    res.json({
      message: `Revoked ${result.affectedRows} other sessions successfully`
    });

  } catch (error) {
    const logger = require('../utils/logger');
    logger.error('Revoke all admin sessions error:', error);
    res.status(500).json({
      error: 'Failed to revoke sessions',
      code: 'REVOKE_ALL_ADMIN_SESSIONS_ERROR'
    });
  }
});

// Error handling middleware for admin routes
router.use((error, req, res, next) => {
  const logger = require('../utils/logger');
  
  logger.error('Admin auth route error:', {
    error: error.message,
    stack: error.stack,
    path: req.path,
    method: req.method,
    adminId: req.admin?.id,
    ip: req.ip
  });

  // Don't expose internal errors in production
  if (process.env.NODE_ENV === 'production') {
    return res.status(500).json({
      error: 'Internal server error',
      code: 'INTERNAL_SERVER_ERROR'
    });
  }

  res.status(500).json({
    error: error.message,
    code: 'ADMIN_AUTH_ERROR',
    stack: error.stack
  });
});

module.exports = router;