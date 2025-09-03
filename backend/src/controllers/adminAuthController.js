const { v4: uuidv4 } = require('uuid');
const crypto = require('crypto');
const { executeQuery, findOne, create, update } = require('../config/database');
const { 
  generateTokens, 
  hashPassword, 
  comparePassword,
  verifyToken,
  verifyPasswordResetToken
} = require('../middleware/auth');
const { sendAdminWelcomeEmail, sendAdminPasswordResetEmail } = require('../services/emailService');
const logger = require('../utils/logger');

/**
 * Admin Authentication Controller
 * Handles secure admin authentication, registration, and session management
 */

// Admin login
const adminLogin = async (req, res) => {
  try {
    const { emailOrUsername, password } = req.body;

    // Validation
    if (!emailOrUsername || !password) {
      return res.status(400).json({
        error: 'Email/username and password are required',
        code: 'VALIDATION_ERROR'
      });
    }

    // Find admin by email or username
    const admin = await executeQuery(
      `SELECT * FROM admins 
       WHERE (email = ? OR username = ?) 
       AND deleted_at IS NULL`,
      [emailOrUsername, emailOrUsername]
    );

    if (admin.length === 0) {
      await logAdminAuthAttempt(emailOrUsername, false, req.ip, req.get('User-Agent'));
      return res.status(401).json({
        error: 'Invalid credentials',
        code: 'INVALID_CREDENTIALS'
      });
    }

    const adminUser = admin[0];

    // Check if admin is active
    if (!adminUser.is_active) {
      return res.status(401).json({
        error: 'Admin account is deactivated',
        code: 'ACCOUNT_DEACTIVATED'
      });
    }

    // Check if account is locked
    if (adminUser.locked_until && new Date(adminUser.locked_until) > new Date()) {
      return res.status(401).json({
        error: 'Account is temporarily locked due to multiple failed login attempts',
        code: 'ACCOUNT_LOCKED',
        lockedUntil: adminUser.locked_until
      });
    }

    // Verify password
    const isPasswordValid = await comparePassword(password, adminUser.password_hash);
    
    if (!isPasswordValid) {
      await handleAdminLoginAttempt(adminUser.id, false, req.ip, req.get('User-Agent'));
      return res.status(401).json({
        error: 'Invalid credentials',
        code: 'INVALID_CREDENTIALS'
      });
    }

    // Successful login
    await handleAdminLoginAttempt(adminUser.id, true, req.ip, req.get('User-Agent'));

    // Generate secure session token
    const sessionToken = crypto.randomBytes(32).toString('hex');
    const expiresAt = new Date(Date.now() + 8 * 60 * 60 * 1000); // 8 hours

    // Create admin session
    await executeQuery(
      `INSERT INTO admin_sessions 
       (admin_id, session_token, ip_address, user_agent, device_info, expires_at)
       VALUES (?, ?, ?, ?, ?, ?)`,
      [
        adminUser.id,
        sessionToken,
        req.ip,
        req.get('User-Agent'),
        req.get('User-Agent'),
        expiresAt
      ]
    );

    // Generate JWT tokens for API access
    const { accessToken, refreshToken } = generateTokens({
      id: adminUser.id,
      uuid: adminUser.uuid,
      email: adminUser.email,
      role: adminUser.role,
      type: 'admin'
    });

    // Log admin activity
    await logAdminActivity(adminUser.id, 'admin_login', 'auth', null, null, null, req.ip, req.get('User-Agent'));

    const adminResponse = {
      id: adminUser.id,
      uuid: adminUser.uuid,
      username: adminUser.username,
      email: adminUser.email,
      firstName: adminUser.first_name,
      lastName: adminUser.last_name,
      role: adminUser.role,
      emailVerified: adminUser.email_verified,
      isActive: adminUser.is_active,
      lastLogin: adminUser.last_login,
      twoFactorEnabled: adminUser.two_factor_enabled
    };

    // Set secure session cookie
    res.cookie('admin_session', sessionToken, {
      httpOnly: true,
      secure: process.env.NODE_ENV === 'production',
      sameSite: 'strict',
      maxAge: 8 * 60 * 60 * 1000, // 8 hours
      path: '/api/admin'
    });

    res.json({
      message: 'Admin login successful',
      admin: adminResponse,
      accessToken,
      refreshToken,
      sessionToken
    });

  } catch (error) {
    logger.error('Admin login error:', error);
    res.status(500).json({
      error: 'Admin login failed',
      code: 'ADMIN_LOGIN_ERROR'
    });
  }
};

// Admin logout
const adminLogout = async (req, res) => {
  try {
    const adminId = req.admin.id;
    const sessionToken = req.cookies.admin_session;

    // Deactivate current session
    if (sessionToken) {
      await executeQuery(
        'UPDATE admin_sessions SET is_active = false WHERE session_token = ? AND admin_id = ?',
        [sessionToken, adminId]
      );
    }

    // Clear session cookie
    res.clearCookie('admin_session', {
      path: '/api/admin'
    });

    // Log admin activity
    await logAdminActivity(adminId, 'admin_logout', 'auth', null, null, null, req.ip, req.get('User-Agent'));

    logger.info(`Admin logged out: ${adminId}`);

    res.json({
      message: 'Admin logout successful'
    });

  } catch (error) {
    logger.error('Admin logout error:', error);
    res.status(500).json({
      error: 'Admin logout failed',
      code: 'ADMIN_LOGOUT_ERROR'
    });
  }
};

// Create new admin (Super Admin only)
const createAdmin = async (req, res) => {
  try {
    const { 
      username, 
      email, 
      firstName, 
      lastName, 
      role = 'admin'
    } = req.body;

    // Validation
    if (!username || !email || !firstName || !lastName) {
      return res.status(400).json({
        error: 'Username, email, first name, and last name are required',
        code: 'VALIDATION_ERROR'
      });
    }

    // Validate role
    const validRoles = ['admin', 'moderator'];
    if (!validRoles.includes(role)) {
      return res.status(400).json({
        error: 'Invalid role. Must be admin or moderator',
        code: 'INVALID_ROLE'
      });
    }

    // Check if admin already exists
    const existingAdmin = await executeQuery(
      'SELECT id FROM admins WHERE (email = ? OR username = ?) AND deleted_at IS NULL',
      [email, username]
    );

    if (existingAdmin.length > 0) {
      return res.status(409).json({
        error: 'Admin with this email or username already exists',
        code: 'ADMIN_EXISTS'
      });
    }

    // Generate secure random password
    const temporaryPassword = generateSecurePassword();
    const hashedPassword = await hashPassword(temporaryPassword);

    // Create admin
    const adminData = {
      uuid: uuidv4(),
      username,
      email,
      password_hash: hashedPassword,
      first_name: firstName,
      last_name: lastName,
      role,
      is_active: true,
      email_verified: true,
      created_by: req.admin.id
    };

    const result = await executeQuery(
      `INSERT INTO admins 
       (uuid, username, email, password_hash, first_name, last_name, role, is_active, email_verified, created_by)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        adminData.uuid,
        adminData.username,
        adminData.email,
        adminData.password_hash,
        adminData.first_name,
        adminData.last_name,
        adminData.role,
        adminData.is_active,
        adminData.email_verified,
        adminData.created_by
      ]
    );

    const newAdminId = result.insertId;

    // Send welcome email with temporary password
    try {
      await sendAdminWelcomeEmail(email, firstName, {
        username,
        temporaryPassword,
        loginUrl: `${process.env.ADMIN_FRONTEND_URL || process.env.FRONTEND_URL}/admin/login`,
        createdBy: `${req.admin.firstName} ${req.admin.lastName}`
      });
    } catch (emailError) {
      logger.error('Failed to send admin welcome email:', emailError);
      // Don't fail the admin creation if email fails
    }

    // Log admin activity
    await logAdminActivity(
      req.admin.id, 
      'create_admin', 
      'admin', 
      newAdminId, 
      null, 
      { username, email, role }, 
      req.ip, 
      req.get('User-Agent')
    );

    logger.info(`New admin created: ${newAdminId} by ${req.admin.id}`);

    res.status(201).json({
      message: 'Admin created successfully',
      admin: {
        id: newAdminId,
        uuid: adminData.uuid,
        username: adminData.username,
        email: adminData.email,
        firstName: adminData.first_name,
        lastName: adminData.last_name,
        role: adminData.role
      },
      temporaryPassword: temporaryPassword // Include in response for testing
    });

  } catch (error) {
    logger.error('Create admin error:', error);
    res.status(500).json({
      error: 'Failed to create admin',
      code: 'CREATE_ADMIN_ERROR'
    });
  }
};

// Admin password reset request
const forgotPassword = async (req, res) => {
  try {
    const { emailOrUsername } = req.body;

    if (!emailOrUsername) {
      return res.status(400).json({
        error: 'Email or username is required',
        code: 'VALIDATION_ERROR'
      });
    }

    // Find admin
    const admin = await executeQuery(
      `SELECT * FROM admins 
       WHERE (email = ? OR username = ?) 
       AND deleted_at IS NULL`,
      [emailOrUsername, emailOrUsername]
    );

    // Always return success to prevent enumeration attacks
    const response = {
      message: 'If an admin account with this email/username exists, a password reset code has been sent.'
    };

    if (admin.length === 0 || !admin[0].is_active) {
      return res.json(response);
    }

    const adminUser = admin[0];

    // Generate 6-digit OTP
    const resetCode = Math.floor(100000 + Math.random() * 900000).toString();
    const resetExpires = new Date(Date.now() + 15 * 60 * 1000); // 15 minutes

    // Save reset code
    await executeQuery(
      'UPDATE admins SET password_reset_token = ?, password_reset_expires = ? WHERE id = ?',
      [resetCode, resetExpires, adminUser.id]
    );

    // Send password reset email
    try {
      await sendAdminPasswordResetEmail(adminUser.email, adminUser.first_name, {
        resetCode,
        expiryMinutes: 15,
        username: adminUser.username
      });
    } catch (emailError) {
      logger.error('Failed to send password reset email:', emailError);
    }

    // Log for development (remove in production)
    console.log(`Password reset code for ${adminUser.email}: ${resetCode}`);

    logger.info(`Password reset requested for admin: ${adminUser.id}`);

    res.json(response);

  } catch (error) {
    logger.error('Admin forgot password error:', error);
    res.status(500).json({
      error: 'Password reset service unavailable',
      code: 'PASSWORD_RESET_ERROR'
    });
  }
};

// Admin password reset with OTP
const resetPassword = async (req, res) => {
  try {
    const { emailOrUsername, resetCode, newPassword } = req.body;

    // Validation
    if (!emailOrUsername || !resetCode || !newPassword) {
      return res.status(400).json({
        error: 'Email/username, reset code, and new password are required',
        code: 'VALIDATION_ERROR'
      });
    }

    if (newPassword.length < 8) {
      return res.status(400).json({
        error: 'New password must be at least 8 characters',
        code: 'PASSWORD_TOO_SHORT'
      });
    }

    // Find admin with reset code
    const admin = await executeQuery(
      `SELECT * FROM admins 
       WHERE (email = ? OR username = ?) 
       AND password_reset_token = ?
       AND is_active = true 
       AND deleted_at IS NULL`,
      [emailOrUsername, emailOrUsername, resetCode]
    );

    if (admin.length === 0) {
      return res.status(400).json({
        error: 'Invalid reset code or email/username',
        code: 'INVALID_RESET_CODE'
      });
    }

    const adminUser = admin[0];

    // Check if code has expired
    if (adminUser.password_reset_expires && new Date(adminUser.password_reset_expires) < new Date()) {
      return res.status(400).json({
        error: 'Reset code has expired',
        code: 'RESET_CODE_EXPIRED'
      });
    }

    // Hash new password
    const hashedPassword = await hashPassword(newPassword);

    // Update password and clear reset code
    await executeQuery(
      `UPDATE admins 
       SET password_hash = ?, password_reset_token = NULL, password_reset_expires = NULL, 
           login_attempts = 0, locked_until = NULL 
       WHERE id = ?`,
      [hashedPassword, adminUser.id]
    );

    // Invalidate all existing sessions for security
    await executeQuery(
      'UPDATE admin_sessions SET is_active = false WHERE admin_id = ?',
      [adminUser.id]
    );

    // Log admin activity
    await logAdminActivity(adminUser.id, 'password_reset', 'auth', null, null, null, req.ip, req.get('User-Agent'));

    logger.info(`Password reset completed for admin: ${adminUser.id}`);

    res.json({
      message: 'Password has been reset successfully. Please login with your new password.'
    });

  } catch (error) {
    logger.error('Admin reset password error:', error);
    res.status(500).json({
      error: 'Password reset failed',
      code: 'PASSWORD_RESET_ERROR'
    });
  }
};

// Get current admin profile
const getProfile = async (req, res) => {
  try {
    const admin = await executeQuery(
      `SELECT id, uuid, username, email, first_name, last_name, role, 
              email_verified, is_active, created_at, last_login, two_factor_enabled
       FROM admins 
       WHERE id = ? AND deleted_at IS NULL`,
      [req.admin.id]
    );

    if (admin.length === 0) {
      return res.status(404).json({
        error: 'Admin not found',
        code: 'ADMIN_NOT_FOUND'
      });
    }

    const adminUser = admin[0];

    res.json({
      admin: {
        id: adminUser.id,
        uuid: adminUser.uuid,
        username: adminUser.username,
        email: adminUser.email,
        firstName: adminUser.first_name,
        lastName: adminUser.last_name,
        role: adminUser.role,
        emailVerified: adminUser.email_verified,
        isActive: adminUser.is_active,
        createdAt: adminUser.created_at,
        lastLogin: adminUser.last_login,
        twoFactorEnabled: adminUser.two_factor_enabled
      }
    });

  } catch (error) {
    logger.error('Get admin profile error:', error);
    res.status(500).json({
      error: 'Failed to retrieve admin profile',
      code: 'GET_ADMIN_PROFILE_ERROR'
    });
  }
};

// Update admin profile
const updateProfile = async (req, res) => {
  try {
    const { firstName, lastName, email } = req.body;
    const adminId = req.admin.id;

    const updateData = {};
    if (firstName) updateData.first_name = firstName;
    if (lastName) updateData.last_name = lastName;
    if (email) updateData.email = email;

    if (Object.keys(updateData).length === 0) {
      return res.status(400).json({
        error: 'No valid fields to update',
        code: 'NO_FIELDS_TO_UPDATE'
      });
    }

    // Check if email already exists (if updating email)
    if (email) {
      const existingAdmin = await executeQuery(
        'SELECT id FROM admins WHERE email = ? AND id != ? AND deleted_at IS NULL',
        [email, adminId]
      );

      if (existingAdmin.length > 0) {
        return res.status(409).json({
          error: 'Email already exists',
          code: 'EMAIL_EXISTS'
        });
      }
    }

    // Build update query
    const fields = Object.keys(updateData).join(' = ?, ') + ' = ?';
    const values = [...Object.values(updateData), adminId];

    await executeQuery(
      `UPDATE admins SET ${fields} WHERE id = ?`,
      values
    );

    // Log admin activity
    await logAdminActivity(adminId, 'update_profile', 'admin', adminId, null, updateData, req.ip, req.get('User-Agent'));

    logger.info(`Admin profile updated: ${adminId}`);

    res.json({
      message: 'Profile updated successfully'
    });

  } catch (error) {
    logger.error('Update admin profile error:', error);
    res.status(500).json({
      error: 'Failed to update profile',
      code: 'UPDATE_ADMIN_PROFILE_ERROR'
    });
  }
};

// Change admin password
const changePassword = async (req, res) => {
  try {
    const { currentPassword, newPassword } = req.body;
    const adminId = req.admin.id;

    if (!currentPassword || !newPassword) {
      return res.status(400).json({
        error: 'Current password and new password are required',
        code: 'VALIDATION_ERROR'
      });
    }

    if (newPassword.length < 8) {
      return res.status(400).json({
        error: 'New password must be at least 8 characters',
        code: 'PASSWORD_TOO_SHORT'
      });
    }

    // Get admin with password
    const admin = await executeQuery(
      'SELECT password_hash FROM admins WHERE id = ?',
      [adminId]
    );

    if (admin.length === 0) {
      return res.status(404).json({
        error: 'Admin not found',
        code: 'ADMIN_NOT_FOUND'
      });
    }

    // Verify current password
    const isCurrentPasswordValid = await comparePassword(currentPassword, admin[0].password_hash);
    
    if (!isCurrentPasswordValid) {
      return res.status(400).json({
        error: 'Current password is incorrect',
        code: 'INVALID_CURRENT_PASSWORD'
      });
    }

    // Hash new password
    const hashedNewPassword = await hashPassword(newPassword);

    // Update password
    await executeQuery(
      'UPDATE admins SET password_hash = ? WHERE id = ?',
      [hashedNewPassword, adminId]
    );

    // Log admin activity
    await logAdminActivity(adminId, 'change_password', 'admin', adminId, null, null, req.ip, req.get('User-Agent'));

    logger.info(`Admin password changed: ${adminId}`);

    res.json({
      message: 'Password changed successfully'
    });

  } catch (error) {
    logger.error('Change admin password error:', error);
    res.status(500).json({
      error: 'Failed to change password',
      code: 'CHANGE_ADMIN_PASSWORD_ERROR'
    });
  }
};

// Helper functions

// Generate secure password
const generateSecurePassword = () => {
  const length = 12;
  const charset = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789!@#$%^&*';
  let password = '';
  
  // Ensure password has at least one of each required character type
  password += 'ABCDEFGHIJKLMNOPQRSTUVWXYZ'[Math.floor(Math.random() * 26)]; // uppercase
  password += 'abcdefghijklmnopqrstuvwxyz'[Math.floor(Math.random() * 26)]; // lowercase  
  password += '0123456789'[Math.floor(Math.random() * 10)]; // number
  password += '!@#$%^&*'[Math.floor(Math.random() * 8)]; // special char
  
  // Fill the rest randomly
  for (let i = 4; i < length; i++) {
    password += charset[Math.floor(Math.random() * charset.length)];
  }
  
  // Shuffle the password
  return password.split('').sort(() => 0.5 - Math.random()).join('');
};

// Handle admin login attempts and account locking
const handleAdminLoginAttempt = async (adminId, success, ip, userAgent) => {
  try {
    if (success) {
      // Reset login attempts on successful login
      await executeQuery(
        'UPDATE admins SET login_attempts = 0, locked_until = NULL, last_login = NOW() WHERE id = ?',
        [adminId]
      );
      
      await logAdminAuthAttempt(adminId, true, ip, userAgent);
    } else {
      // Increment failed attempts
      const admin = await executeQuery('SELECT login_attempts FROM admins WHERE id = ?', [adminId]);
      const attempts = (admin[0]?.login_attempts || 0) + 1;
      const maxAttempts = 5;
      const lockDuration = 30 * 60 * 1000; // 30 minutes
      
      let updateQuery = 'UPDATE admins SET login_attempts = ?';
      let params = [attempts];
      
      if (attempts >= maxAttempts) {
        updateQuery += ', locked_until = ?';
        params.push(new Date(Date.now() + lockDuration));
        
        logger.warn(`Admin account locked: ${adminId} after ${attempts} failed attempts`);
      }
      
      updateQuery += ' WHERE id = ?';
      params.push(adminId);
      
      await executeQuery(updateQuery, params);
      
      await logAdminAuthAttempt(adminId, false, ip, userAgent, { attempts });
    }
  } catch (error) {
    logger.error('Admin login attempt handling error:', error);
  }
};

// Log admin authentication attempts
const logAdminAuthAttempt = async (identifier, success, ip, userAgent, extra = {}) => {
  try {
    logger.info(`Admin auth attempt: ${identifier} - ${success ? 'SUCCESS' : 'FAILED'}`, {
      ip,
      userAgent,
      ...extra
    });
  } catch (error) {
    logger.error('Admin auth logging error:', error);
  }
};

// Log admin activities
const logAdminActivity = async (adminId, action, resourceType, resourceId, oldValues, newValues, ip, userAgent) => {
  try {
    await executeQuery(
      `INSERT INTO admin_activity_logs 
       (admin_id, action, resource_type, resource_id, old_values, new_values, ip_address, user_agent)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        adminId,
        action,
        resourceType,
        resourceId,
        oldValues ? JSON.stringify(oldValues) : null,
        newValues ? JSON.stringify(newValues) : null,
        ip,
        userAgent
      ]
    );
  } catch (error) {
    logger.error('Admin activity logging error:', error);
  }
};


module.exports = {
  adminLogin,
  adminLogout,
  createAdmin,
  forgotPassword,
  resetPassword,
  getProfile,
  updateProfile,
  changePassword
};