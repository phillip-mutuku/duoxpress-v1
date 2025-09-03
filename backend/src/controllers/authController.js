const { v4: uuidv4 } = require('uuid');
const { executeQuery, findOne, create, update } = require('../config/database');
const { 
  generateTokens, 
  hashPassword, 
  comparePassword,
  handleLoginAttempt,
  generatePasswordResetToken,
  generateEmailVerificationToken,
  verifyPasswordResetToken,
  verifyEmailVerificationToken,
  createSession,
  destroySession,
  verifyToken
} = require('../middleware/auth');
const logger = require('../utils/logger');

// Try to import Joi validation, fallback to simple validation if not available
let authSchemas;
try {
  const validation = require('../utils/validation');
  authSchemas = validation.authSchemas;
} catch (error) {
  console.log('Joi validation not available, using fallback validation');
  authSchemas = null;
}

/**
 * @swagger
 * components:
 *   schemas:
 *     User:
 *       type: object
 *       properties:
 *         id:
 *           type: integer
 *         uuid:
 *           type: string
 *         email:
 *           type: string
 *         firstName:
 *           type: string
 *         lastName:
 *           type: string
 *         role:
 *           type: string
 *           enum: [customer, admin, manager]
 *     AuthResponse:
 *       type: object
 *       properties:
 *         user:
 *           $ref: '#/components/schemas/User'
 *         accessToken:
 *           type: string
 *         refreshToken:
 *           type: string
 */

// Simple validation fallback
const validateRegistration = (data) => {
  const errors = {};
  
  if (!data.email || !data.email.trim()) {
    errors.email = 'Email is required';
  } else if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(data.email)) {
    errors.email = 'Please enter a valid email address';
  }
  
  if (!data.password) {
    errors.password = 'Password is required';
  } else if (data.password.length < 8) {
    errors.password = 'Password must be at least 8 characters';
  }
  
  if (!data.firstName || !data.firstName.trim()) {
    errors.firstName = 'First name is required';
  }
  
  if (!data.lastName || !data.lastName.trim()) {
    errors.lastName = 'Last name is required';
  }
  
  return {
    isValid: Object.keys(errors).length === 0,
    errors
  };
};

const validateLogin = (data) => {
  const errors = {};
  
  if (!data.email || !data.email.trim()) {
    errors.email = 'Email is required';
  }
  
  if (!data.password) {
    errors.password = 'Password is required';
  }
  
  return {
    isValid: Object.keys(errors).length === 0,
    errors
  };
};

// Register new user
const register = async (req, res) => {
  try {
    let validationResult;
    
    // Use Joi validation if available, otherwise use simple validation
    if (authSchemas && authSchemas.register) {
      const { error, value } = authSchemas.register.validate(req.body, {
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
      
      validationResult = { isValid: true, data: value };
    } else {
      validationResult = validateRegistration(req.body);
      if (!validationResult.isValid) {
        return res.status(400).json({
          error: 'Validation failed',
          details: Object.entries(validationResult.errors).map(([field, message]) => ({
            field,
            message
          })),
          code: 'VALIDATION_ERROR'
        });
      }
      validationResult.data = req.body;
    }

    const { email, password, firstName, lastName, phone, dateOfBirth, gender } = validationResult.data;

    // Check if user already exists
    const existingUser = await findOne('users', { email });
    if (existingUser) {
      return res.status(409).json({
        error: 'User already exists with this email',
        code: 'USER_EXISTS'
      });
    }

    // Hash password
    const hashedPassword = await hashPassword(password);

    // Generate email verification token
    const emailVerificationToken = generateEmailVerificationToken(email);

    // Create user
    const userData = {
      uuid: uuidv4(),
      email,
      password_hash: hashedPassword,
      first_name: firstName,
      last_name: lastName,
      phone: phone || null,
      date_of_birth: dateOfBirth || null,
      gender: gender || null,
      email_verification_token: emailVerificationToken,
      role: 'customer',
      is_active: true
    };

    const userId = await create('users', userData);

    // Generate tokens
    const user = await findOne('users', { id: userId });
    const { accessToken, refreshToken } = generateTokens(user);

    // Create session
    await createSession(userId, {
      ip: req.ip,
      userAgent: req.get('User-Agent'),
      deviceInfo: req.get('User-Agent')
    });

    // Log success
    if (logger.logAuth) {
      logger.logAuth('register', userId, req.ip, req.get('User-Agent'), true);
    } else {
      logger.info(`User registered: ${userId}`);
    }

    const userResponse = {
      id: user.id,
      uuid: user.uuid,
      email: user.email,
      firstName: user.first_name,
      lastName: user.last_name,
      role: user.role,
      emailVerified: user.email_verified,
      isActive: user.is_active
    };

    res.status(201).json({
      message: 'Registration successful',
      user: userResponse,
      accessToken,
      refreshToken
    });

  } catch (error) {
    logger.error('Registration error:', error);
    res.status(500).json({
      error: 'Registration failed',
      code: 'REGISTRATION_ERROR'
    });
  }
};

// Login user
const login = async (req, res) => {
  try {
    let validationResult;
    
    // Use Joi validation if available, otherwise use simple validation
    if (authSchemas && authSchemas.login) {
      const { error, value } = authSchemas.login.validate(req.body, {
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
      
      validationResult = { isValid: true, data: value };
    } else {
      validationResult = validateLogin(req.body);
      if (!validationResult.isValid) {
        return res.status(400).json({
          error: 'Validation failed',
          details: Object.entries(validationResult.errors).map(([field, message]) => ({
            field,
            message
          })),
          code: 'VALIDATION_ERROR'
        });
      }
      validationResult.data = req.body;
    }

    const { email, password, rememberMe = false } = validationResult.data;

    // Find user
    const user = await findOne('users', { email, deleted_at: null });
    
    if (!user) {
      await handleLoginAttempt(email, false, req.ip, req.get('User-Agent'));
      return res.status(401).json({
        error: 'Invalid credentials',
        code: 'INVALID_CREDENTIALS'
      });
    }

    // Check if account is active
    if (!user.is_active) {
      return res.status(401).json({
        error: 'Account is deactivated',
        code: 'ACCOUNT_DEACTIVATED'
      });
    }

    // Check if account is locked
    if (user.locked_until && new Date(user.locked_until) > new Date()) {
      return res.status(401).json({
        error: 'Account is temporarily locked due to multiple failed login attempts',
        code: 'ACCOUNT_LOCKED',
        lockedUntil: user.locked_until
      });
    }

    // Verify password
    const isPasswordValid = await comparePassword(password, user.password_hash);
    
    if (!isPasswordValid) {
      await handleLoginAttempt(email, false, req.ip, req.get('User-Agent'));
      return res.status(401).json({
        error: 'Invalid credentials',
        code: 'INVALID_CREDENTIALS'
      });
    }

    // Successful login
    await handleLoginAttempt(email, true, req.ip, req.get('User-Agent'));

    // Generate tokens
    const { accessToken, refreshToken } = generateTokens(user);

    // Create session
    const sessionData = {
      ip: req.ip,
      userAgent: req.get('User-Agent'),
      rememberMe,
      deviceInfo: req.get('User-Agent')
    };

    await createSession(user.id, sessionData);

    const userResponse = {
      id: user.id,
      uuid: user.uuid,
      email: user.email,
      firstName: user.first_name,
      lastName: user.last_name,
      role: user.role,
      emailVerified: user.email_verified,
      isActive: user.is_active,
      lastLogin: user.last_login
    };

    res.json({
      message: 'Login successful',
      user: userResponse,
      accessToken,
      refreshToken
    });

  } catch (error) {
    logger.error('Login error:', error);
    res.status(500).json({
      error: 'Login failed',
      code: 'LOGIN_ERROR'
    });
  }
};

// Refresh access token
const refreshToken = async (req, res) => {
  try {
    const { refreshToken: token } = req.body;

    if (!token) {
      return res.status(400).json({
        error: 'Refresh token required',
        code: 'REFRESH_TOKEN_REQUIRED'
      });
    }

    try {
      const decoded = verifyToken(token, process.env.JWT_REFRESH_SECRET);
      
      // Find user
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

      // Generate new tokens
      const tokens = generateTokens(user);

      // Log success
      if (logger.logAuth) {
        logger.logAuth('token_refresh', user.id, req.ip, req.get('User-Agent'), true);
      } else {
        logger.info(`Token refreshed for user: ${user.id}`);
      }

      res.json({
        message: 'Token refreshed successfully',
        accessToken: tokens.accessToken,
        refreshToken: tokens.refreshToken
      });

    } catch (tokenError) {
      if (logger.logAuth) {
        logger.logAuth('token_refresh_failed', null, req.ip, req.get('User-Agent'), false, {
          error: tokenError.message
        });
      } else {
        logger.error('Token refresh failed:', tokenError);
      }
      
      return res.status(401).json({
        error: 'Invalid refresh token',
        code: 'INVALID_REFRESH_TOKEN'
      });
    }

  } catch (error) {
    logger.error('Token refresh error:', error);
    res.status(500).json({
      error: 'Token refresh failed',
      code: 'TOKEN_REFRESH_ERROR'
    });
  }
};

// Logout user
const logout = async (req, res) => {
  try {
    const userId = req.user.id;

    // Destroy session
    await destroySession(userId);

    // Log success
    if (logger.logAuth) {
      logger.logAuth('logout', userId, req.ip, req.get('User-Agent'), true);
    } else {
      logger.info(`User logged out: ${userId}`);
    }

    res.json({
      message: 'Logout successful'
    });

  } catch (error) {
    logger.error('Logout error:', error);
    res.status(500).json({
      error: 'Logout failed',
      code: 'LOGOUT_ERROR'
    });
  }
};

// Get user profile
const getProfile = async (req, res) => {
  try {
    const user = await findOne('users', { 
      id: req.user.id,
      deleted_at: null 
    }, 'id, uuid, email, first_name, last_name, phone, date_of_birth, gender, role, email_verified, is_active, created_at, last_login');

    if (!user) {
      return res.status(404).json({
        error: 'User not found',
        code: 'USER_NOT_FOUND'
      });
    }

    const userResponse = {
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
      isActive: user.is_active,
      createdAt: user.created_at,
      lastLogin: user.last_login
    };

    res.json({
      user: userResponse
    });

  } catch (error) {
    logger.error('Get profile error:', error);
    res.status(500).json({
      error: 'Failed to retrieve profile',
      code: 'PROFILE_ERROR'
    });
  }
};

// Update user profile
const updateProfile = async (req, res) => {
  try {
    const { firstName, lastName, phone, dateOfBirth, gender } = req.body;

    // Simple validation
    const updateData = {};
    if (firstName !== undefined) {
      if (firstName.trim().length < 2) {
        return res.status(400).json({
          error: 'First name must be at least 2 characters',
          code: 'VALIDATION_ERROR'
        });
      }
      updateData.first_name = firstName;
    }
    if (lastName !== undefined) {
      if (lastName.trim().length < 2) {
        return res.status(400).json({
          error: 'Last name must be at least 2 characters',
          code: 'VALIDATION_ERROR'
        });
      }
      updateData.last_name = lastName;
    }
    if (phone !== undefined) updateData.phone = phone;
    if (dateOfBirth !== undefined) updateData.date_of_birth = dateOfBirth;
    if (gender !== undefined) updateData.gender = gender;

    if (Object.keys(updateData).length === 0) {
      return res.status(400).json({
        error: 'No valid fields to update',
        code: 'NO_FIELDS_TO_UPDATE'
      });
    }

    const success = await update('users', req.user.id, updateData);

    if (!success) {
      return res.status(400).json({
        error: 'Failed to update profile',
        code: 'UPDATE_FAILED'
      });
    }

    // Get updated user
    const updatedUser = await findOne('users', { id: req.user.id });

    // Log success
    if (logger.logAuth) {
      logger.logAuth('profile_update', req.user.id, req.ip, req.get('User-Agent'), true);
    } else {
      logger.info(`Profile updated for user: ${req.user.id}`);
    }

    const userResponse = {
      id: updatedUser.id,
      uuid: updatedUser.uuid,
      email: updatedUser.email,
      firstName: updatedUser.first_name,
      lastName: updatedUser.last_name,
      phone: updatedUser.phone,
      dateOfBirth: updatedUser.date_of_birth,
      gender: updatedUser.gender,
      role: updatedUser.role,
      emailVerified: updatedUser.email_verified,
      isActive: updatedUser.is_active
    };

    res.json({
      message: 'Profile updated successfully',
      user: userResponse
    });

  } catch (error) {
    logger.error('Update profile error:', error);
    res.status(500).json({
      error: 'Failed to update profile',
      code: 'PROFILE_UPDATE_ERROR'
    });
  }
};

// Change password
const changePassword = async (req, res) => {
  try {
    const { currentPassword, newPassword } = req.body;

    // Simple validation
    if (!currentPassword) {
      return res.status(400).json({
        error: 'Current password is required',
        code: 'VALIDATION_ERROR'
      });
    }

    if (!newPassword || newPassword.length < 8) {
      return res.status(400).json({
        error: 'New password must be at least 8 characters',
        code: 'VALIDATION_ERROR'
      });
    }

    // Get user with password
    const user = await findOne('users', { id: req.user.id });

    if (!user) {
      return res.status(404).json({
        error: 'User not found',
        code: 'USER_NOT_FOUND'
      });
    }

    // Verify current password
    const isCurrentPasswordValid = await comparePassword(currentPassword, user.password_hash);
    
    if (!isCurrentPasswordValid) {
      return res.status(400).json({
        error: 'Current password is incorrect',
        code: 'INVALID_CURRENT_PASSWORD'
      });
    }

    // Hash new password
    const hashedNewPassword = await hashPassword(newPassword);

    // Update password
    const success = await update('users', req.user.id, {
      password_hash: hashedNewPassword
    });

    if (!success) {
      return res.status(400).json({
        error: 'Failed to change password',
        code: 'PASSWORD_CHANGE_FAILED'
      });
    }

    // Log success
    if (logger.logAuth) {
      logger.logAuth('password_change', req.user.id, req.ip, req.get('User-Agent'), true);
    } else {
      logger.info(`Password changed for user: ${req.user.id}`);
    }

    res.json({
      message: 'Password changed successfully'
    });

  } catch (error) {
    logger.error('Change password error:', error);
    res.status(500).json({
      error: 'Failed to change password',
      code: 'PASSWORD_CHANGE_ERROR'
    });
  }
};

// Forgot password
const forgotPassword = async (req, res) => {
  try {
    const { email } = req.body;

    // Simple validation
    if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      return res.status(400).json({
        error: 'Valid email is required',
        code: 'VALIDATION_ERROR'
      });
    }

    // Find user
    const user = await findOne('users', { email, deleted_at: null });

    // Always return success to prevent email enumeration
    const response = {
      message: 'If an account with this email exists, a password reset link has been sent.'
    };

    if (!user || !user.is_active) {
      return res.json(response);
    }

    // Generate password reset token
    const resetToken = generatePasswordResetToken(user.id);

    // Save reset token to database
    await update('users', user.id, {
      password_reset_token: resetToken,
      password_reset_expires: new Date(Date.now() + 15 * 60 * 1000) // 15 minutes
    });

    // Log the reset token for development (remove in production)
    console.log(`Password reset token for ${email}: ${resetToken}`);
    logger.info(`Password reset requested for user: ${user.id}`);

    res.json(response);

  } catch (error) {
    logger.error('Forgot password error:', error);
    res.status(500).json({
      error: 'Password reset service unavailable',
      code: 'PASSWORD_RESET_ERROR'
    });
  }
};

// Reset password
const resetPassword = async (req, res) => {
  try {
    const { token, newPassword } = req.body;

    // Simple validation
    if (!token) {
      return res.status(400).json({
        error: 'Reset token is required',
        code: 'VALIDATION_ERROR'
      });
    }

    if (!newPassword || newPassword.length < 8) {
      return res.status(400).json({
        error: 'New password must be at least 8 characters',
        code: 'VALIDATION_ERROR'
      });
    }

    try {
      // Verify reset token
      const decoded = verifyPasswordResetToken(token);

      // Find user with valid reset token
      const user = await findOne('users', {
        id: decoded.userId,
        password_reset_token: token,
        is_active: true,
        deleted_at: null
      });

      if (!user) {
        return res.status(400).json({
          error: 'Invalid or expired reset token',
          code: 'INVALID_RESET_TOKEN'
        });
      }

      // Check if token has expired
      if (user.password_reset_expires && new Date(user.password_reset_expires) < new Date()) {
        return res.status(400).json({
          error: 'Reset token has expired',
          code: 'RESET_TOKEN_EXPIRED'
        });
      }

      // Hash new password
      const hashedPassword = await hashPassword(newPassword);

      // Update password and clear reset token
      await update('users', user.id, {
        password_hash: hashedPassword,
        password_reset_token: null,
        password_reset_expires: null,
        login_attempts: 0,
        locked_until: null
      });

      // Log success
      if (logger.logAuth) {
        logger.logAuth('password_reset_completed', user.id, req.ip, req.get('User-Agent'), true);
      } else {
        logger.info(`Password reset completed for user: ${user.id}`);
      }

      res.json({
        message: 'Password has been reset successfully'
      });

    } catch (tokenError) {
      if (logger.logAuth) {
        logger.logAuth('password_reset_failed', null, req.ip, req.get('User-Agent'), false, {
          error: tokenError.message
        });
      } else {
        logger.error('Password reset failed:', tokenError);
      }
      
      return res.status(400).json({
        error: 'Invalid or expired reset token',
        code: 'INVALID_RESET_TOKEN'
      });
    }

  } catch (error) {
    logger.error('Reset password error:', error);
    res.status(500).json({
      error: 'Password reset failed',
      code: 'PASSWORD_RESET_ERROR'
    });
  }
};

// Verify email
const verifyEmail = async (req, res) => {
  try {
    const { token } = req.params;

    if (!token) {
      return res.status(400).json({
        error: 'Verification token required',
        code: 'TOKEN_REQUIRED'
      });
    }

    try {
      // Verify email verification token
      const decoded = verifyEmailVerificationToken(token);

      // Find user with verification token
      const user = await findOne('users', {
        email_verification_token: token,
        is_active: true,
        deleted_at: null
      });

      if (!user) {
        return res.status(400).json({
          error: 'Invalid verification token',
          code: 'INVALID_VERIFICATION_TOKEN'
        });
      }

      // Update user as verified
      await update('users', user.id, {
        email_verified: true,
        email_verification_token: null
      });

      if (logger.logAuth) {
        logger.logAuth('email_verified', user.id, req.ip, req.get('User-Agent'), true);
      } else {
        logger.info(`Email verified for user: ${user.id}`);
      }

      res.json({
        message: 'Email verified successfully'
      });

    } catch (tokenError) {
      if (logger.logAuth) {
        logger.logAuth('email_verification_failed', null, req.ip, req.get('User-Agent'), false, {
          error: tokenError.message
        });
      } else {
        logger.error('Email verification failed:', tokenError);
      }
      
      return res.status(400).json({
        error: 'Invalid or expired verification token',
        code: 'INVALID_VERIFICATION_TOKEN'
      });
    }

  } catch (error) {
    logger.error('Email verification error:', error);
    res.status(500).json({
      error: 'Email verification failed',
      code: 'EMAIL_VERIFICATION_ERROR'
    });
  }
};

// Resend email verification
const resendEmailVerification = async (req, res) => {
  try {
    const userId = req.user.id;

    // Get user
    const user = await findOne('users', { id: userId });

    if (!user) {
      return res.status(404).json({
        error: 'User not found',
        code: 'USER_NOT_FOUND'
      });
    }

    if (user.email_verified) {
      return res.status(400).json({
        error: 'Email is already verified',
        code: 'EMAIL_ALREADY_VERIFIED'
      });
    }

    // Generate new verification token
    const verificationToken = generateEmailVerificationToken(user.id);

    // Update user with new token
    await update('users', user.id, {
      email_verification_token: verificationToken
    });

    // Log the verification token for development
    console.log(`Email verification token for ${user.email}: ${verificationToken}`);
    
    if (logger.logAuth) {
      logger.logAuth('email_verification_resent', user.id, req.ip, req.get('User-Agent'), true);
    } else {
      logger.info(`Email verification resent for user: ${user.id}`);
    }

    res.json({
      message: 'Verification email sent successfully'
    });

  } catch (error) {
    logger.error('Resend email verification error:', error);
    res.status(500).json({
      error: 'Failed to resend verification email',
      code: 'EMAIL_VERIFICATION_RESEND_ERROR'
    });
  }
};

// Check authentication status
const checkAuth = async (req, res) => {
  try {
    const user = req.user;

    if (!user) {
      return res.status(401).json({
        authenticated: false,
        code: 'NOT_AUTHENTICATED'
      });
    }

    // Get fresh user data
    const freshUser = await findOne('users', { 
      id: user.id,
      deleted_at: null 
    }, 'id, uuid, email, first_name, last_name, role, email_verified, is_active, last_login');

    if (!freshUser || !freshUser.is_active) {
      return res.status(401).json({
        authenticated: false,
        code: 'USER_INACTIVE'
      });
    }

    const userResponse = {
      id: freshUser.id,
      uuid: freshUser.uuid,
      email: freshUser.email,
      firstName: freshUser.first_name,
      lastName: freshUser.last_name,
      role: freshUser.role,
      emailVerified: freshUser.email_verified,
      isActive: freshUser.is_active,
      lastLogin: freshUser.last_login
    };

    res.json({
      authenticated: true,
      user: userResponse
    });

  } catch (error) {
    logger.error('Check auth error:', error);
    res.status(500).json({
      error: 'Authentication check failed',
      code: 'AUTH_CHECK_ERROR'
    });
  }
};

// Delete account (soft delete)
const deleteAccount = async (req, res) => {
  try {
    const { password } = req.body;

    // Simple validation
    if (!password) {
      return res.status(400).json({
        error: 'Password is required',
        code: 'VALIDATION_ERROR'
      });
    }

    // Get user with password
    const user = await findOne('users', { id: req.user.id });

    if (!user) {
      return res.status(404).json({
        error: 'User not found',
        code: 'USER_NOT_FOUND'
      });
    }

    // Verify password
    const isPasswordValid = await comparePassword(password, user.password_hash);
    
    if (!isPasswordValid) {
      return res.status(400).json({
        error: 'Password is incorrect',
        code: 'INVALID_PASSWORD'
      });
    }

    // Soft delete user account
    await update('users', req.user.id, {
      deleted_at: new Date(),
      is_active: false
    });

    // Destroy session
    await destroySession(req.user.id);

    if (logger.logAuth) {
      logger.logAuth('account_deleted', req.user.id, req.ip, req.get('User-Agent'), true);
    } else {
      logger.info(`Account deleted for user: ${req.user.id}`);
    }

    res.json({
      message: 'Account deleted successfully'
    });

  } catch (error) {
    logger.error('Delete account error:', error);
    res.status(500).json({
      error: 'Failed to delete account',
      code: 'ACCOUNT_DELETE_ERROR'
    });
  }
};

// Admin: Get all users with pagination
const getAllUsers = async (req, res) => {
  try {
    const { 
      page = 1, 
      limit = 10, 
      sortBy = 'created_at', 
      sortOrder = 'DESC',
      search = '',
      role ='',
      status = ''
    } = req.query;

    let whereClause = 'WHERE u.deleted_at IS NULL';
    const params = [];

    // Search filter
    if (search) {
      whereClause += ` AND (u.first_name LIKE ? OR u.last_name LIKE ? OR u.email LIKE ?)`;
      params.push(`%${search}%`, `%${search}%`, `%${search}%`);
    }

    // Role filter
    if (role) {
      whereClause += ` AND u.role = ?`;
      params.push(role);
    }

    // Status filter
    if (status === 'active') {
      whereClause += ` AND u.is_active = true`;
    } else if (status === 'inactive') {
      whereClause += ` AND u.is_active = false`;
    }

    const offset = (page - 1) * limit;

    // Get users
    const usersQuery = `
      SELECT 
        u.id, u.uuid, u.email, u.first_name, u.last_name, 
        u.role, u.email_verified, u.is_active, u.created_at, u.last_login
      FROM users u
      ${whereClause}
      ORDER BY u.${sortBy} ${sortOrder}
      LIMIT ? OFFSET ?
    `;

    const users = await executeQuery(usersQuery, [...params, parseInt(limit), parseInt(offset)]);

    // Get total count
    const countQuery = `SELECT COUNT(*) as total FROM users u ${whereClause}`;
    const countResult = await executeQuery(countQuery, params);
    const totalCount = countResult[0].total;

    const totalPages = Math.ceil(totalCount / limit);

    res.json({
      users,
      pagination: {
        page: parseInt(page),
        limit: parseInt(limit),
        totalCount,
        totalPages,
        hasNextPage: page < totalPages,
        hasPreviousPage: page > 1
      }
    });

  } catch (error) {
    logger.error('Get all users error:', error);
    res.status(500).json({
      error: 'Failed to retrieve users',
      code: 'GET_USERS_ERROR'
    });
  }
};

// Admin: Update user status
const updateUserStatus = async (req, res) => {
  try {
    const { userId } = req.params;
    const { isActive } = req.body;

    // Simple validation
    if (typeof isActive !== 'boolean') {
      return res.status(400).json({
        error: 'isActive must be a boolean',
        code: 'VALIDATION_ERROR'
      });
    }

    // Check if user exists
    const user = await findOne('users', { id: userId, deleted_at: null });

    if (!user) {
      return res.status(404).json({
        error: 'User not found',
        code: 'USER_NOT_FOUND'
      });
    }

    // Update user status
    const success = await update('users', userId, {
      is_active: isActive
    });

    if (!success) {
      return res.status(400).json({
        error: 'Failed to update user status',
        code: 'UPDATE_FAILED'
      });
    }

    // If deactivating user, destroy their session
    if (!isActive) {
      await destroySession(userId);
    }

    if (logger.logAdmin) {
      logger.logAdmin(req.user.id, 'update_user_status', 'user', userId, 
        { is_active: user.is_active }, 
        { is_active: isActive }
      );
    } else {
      logger.info(`User status updated: ${userId} - active: ${isActive}`);
    }

    res.json({
      message: 'User status updated successfully'
    });

  } catch (error) {
    logger.error('Update user status error:', error);
    res.status(500).json({
      error: 'Failed to update user status',
      code: 'UPDATE_USER_STATUS_ERROR'
    });
  }
};

module.exports = {
  register,
  login,
  refreshToken,
  logout,
  getProfile,
  updateProfile,
  changePassword,
  forgotPassword,
  resetPassword,
  verifyEmail,
  resendEmailVerification,
  checkAuth,
  deleteAccount,
  getAllUsers,
  updateUserStatus
};