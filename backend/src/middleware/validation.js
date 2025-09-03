const Joi = require('joi');
const logger = require('../utils/logger');

/**
 * Validation Middleware
 * Provides comprehensive input validation using Joi
 */

// Common validation schemas
const commonSchemas = {
  id: Joi.number().integer().positive(),
  uuid: Joi.string().uuid(),
  email: Joi.string().email().max(255),
  password: Joi.string().min(8).max(128),
  name: Joi.string().min(2).max(100).trim(),
  phone: Joi.string().pattern(/^[\+]?[1-9][\d]{0,15}$/).max(20),
  url: Joi.string().uri(),
  slug: Joi.string().pattern(/^[a-z0-9]+(?:-[a-z0-9]+)*$/),
  price: Joi.number().positive().precision(2),
  quantity: Joi.number().integer().min(0),
  rating: Joi.number().min(1).max(5),
  status: Joi.string().valid('active', 'inactive', 'draft', 'archived'),
  sortOrder: Joi.string().valid('ASC', 'DESC').default('DESC'),
  page: Joi.number().integer().min(1).default(1),
  limit: Joi.number().integer().min(1).max(100).default(10)
};

// Authentication validation schemas
const authSchemas = {
  register: Joi.object({
    email: commonSchemas.email.required(),
    password: commonSchemas.password.required(),
    firstName: commonSchemas.name.required(),
    lastName: commonSchemas.name.required(),
    phone: commonSchemas.phone.optional(),
    dateOfBirth: Joi.date().max('now').optional(),
    gender: Joi.string().valid('male', 'female', 'other').optional()
  }),

  login: Joi.object({
    email: commonSchemas.email.required(),
    password: Joi.string().required(),
    rememberMe: Joi.boolean().default(false)
  }),

  refreshToken: Joi.object({
    refreshToken: Joi.string().required()
  }),

  changePassword: Joi.object({
    currentPassword: Joi.string().required(),
    newPassword: commonSchemas.password.required()
  }),

  forgotPassword: Joi.object({
    email: commonSchemas.email.required()
  }),

  resetPassword: Joi.object({
    token: Joi.string().required(),
    newPassword: commonSchemas.password.required()
  }),

  updateProfile: Joi.object({
    firstName: commonSchemas.name.optional(),
    lastName: commonSchemas.name.optional(),
    phone: commonSchemas.phone.optional(),
    dateOfBirth: Joi.date().max('now').optional(),
    gender: Joi.string().valid('male', 'female', 'other').optional()
  })
};

// Create validation middleware
const validate = (schema, property = 'body') => {
  return (req, res, next) => {
    const data = req[property];
    
    const { error, value } = schema.validate(data, {
      abortEarly: false,
      stripUnknown: true,
      convert: true
    });

    if (error) {
      const errors = error.details.map(detail => ({
        field: detail.path.join('.'),
        message: detail.message,
        value: detail.context?.value
      }));

      // Use basic logger if logSecurity method doesn't exist
      if (logger.logSecurity) {
        logger.logSecurity('validation_failed', req.ip, req.get('User-Agent'), {
          endpoint: req.originalUrl,
          method: req.method,
          errors
        });
      } else {
        logger.error('Validation failed', { endpoint: req.originalUrl, errors });
      }

      return res.status(400).json({
        error: 'Validation failed',
        details: errors,
        code: 'VALIDATION_ERROR'
      });
    }

    // Replace request data with validated and transformed data
    req[property] = value;
    next();
  };
};

// Simple validation input function (fallback for direct use)
const validateInput = (data, rules) => {
  // Convert simple rule string to Joi schema if needed
  if (typeof rules === 'string') {
    return validateWithSimpleRules(data, rules);
  }

  // If rules is already a Joi schema, use it directly
  if (rules && typeof rules.validate === 'function') {
    const { error, value } = rules.validate(data, {
      abortEarly: false,
      stripUnknown: true,
      convert: true
    });

    if (error) {
      const errors = {};
      error.details.forEach(detail => {
        const field = detail.path.join('.');
        errors[field] = detail.message;
      });

      return {
        isValid: false,
        errors
      };
    }

    return {
      isValid: true,
      data: value,
      errors: {}
    };
  }

  // Handle object-based rule definitions
  return validateWithObjectRules(data, rules);
};

// Simple rule validation (for backward compatibility)
const validateWithSimpleRules = (data, rules) => {
  const errors = {};
  let isValid = true;

  const ruleArray = rules.split('|');
  
  ruleArray.forEach(rule => {
    const [ruleName, ruleValue] = rule.split(':');
    const value = data;

    switch (ruleName.trim()) {
      case 'required':
        if (!value || (typeof value === 'string' && value.trim() === '')) {
          errors.field = 'This field is required';
          isValid = false;
        }
        break;

      case 'email':
        if (value && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value)) {
          errors.field = 'Must be a valid email address';
          isValid = false;
        }
        break;

      case 'min':
        const minLength = parseInt(ruleValue);
        if (value && value.length < minLength) {
          errors.field = `Must be at least ${minLength} characters`;
          isValid = false;
        }
        break;

      case 'max':
        const maxLength = parseInt(ruleValue);
        if (value && value.length > maxLength) {
          errors.field = `Must not exceed ${maxLength} characters`;
          isValid = false;
        }
        break;
    }
  });

  return { isValid, errors };
};

// Object-based rule validation
const validateWithObjectRules = (data, rules) => {
  const errors = {};
  let isValid = true;

  Object.entries(rules).forEach(([field, ruleString]) => {
    const value = data[field];
    const fieldRules = ruleString.split('|');

    fieldRules.forEach(rule => {
      const [ruleName, ruleValue] = rule.split(':');

      switch (ruleName.trim()) {
        case 'required':
          if (!value || (typeof value === 'string' && value.trim() === '')) {
            errors[field] = `${field} is required`;
            isValid = false;
          }
          break;

        case 'email':
          if (value && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value)) {
            errors[field] = `${field} must be a valid email address`;
            isValid = false;
          }
          break;

        case 'min':
          const minLength = parseInt(ruleValue);
          if (value && value.length < minLength) {
            errors[field] = `${field} must be at least ${minLength} characters`;
            isValid = false;
          }
          break;

        case 'max':
          const maxLength = parseInt(ruleValue);
          if (value && value.length > maxLength) {
            errors[field] = `${field} must not exceed ${maxLength} characters`;
            isValid = false;
          }
          break;

        case 'string':
          if (value && typeof value !== 'string') {
            errors[field] = `${field} must be a string`;
            isValid = false;
          }
          break;

        case 'boolean':
          if (value !== undefined && typeof value !== 'boolean') {
            errors[field] = `${field} must be a boolean`;
            isValid = false;
          }
          break;

        case 'date':
          if (value && isNaN(Date.parse(value))) {
            errors[field] = `${field} must be a valid date`;
            isValid = false;
          }
          break;

        case 'in':
          const allowedValues = ruleValue.split(',');
          if (value && !allowedValues.includes(value)) {
            errors[field] = `${field} must be one of: ${allowedValues.join(', ')}`;
            isValid = false;
          }
          break;
      }
    });
  });

  return { isValid, errors };
};

// File upload validation
const validateFileUpload = (options = {}) => {
  const {
    maxSize = 5 * 1024 * 1024, // 5MB default
    allowedTypes = ['image/jpeg', 'image/png', 'image/gif', 'image/webp'],
    required = false
  } = options;

  return (req, res, next) => {
    const files = req.files || [];
    const file = req.file;

    if (required && (!file && files.length === 0)) {
      return res.status(400).json({
        error: 'File upload is required',
        code: 'FILE_REQUIRED'
      });
    }

    const filesToValidate = file ? [file] : files;

    for (const uploadedFile of filesToValidate) {
      // Check file size
      if (uploadedFile.size > maxSize) {
        return res.status(400).json({
          error: `File size exceeds limit of ${maxSize / (1024 * 1024)}MB`,
          code: 'FILE_TOO_LARGE'
        });
      }

      // Check file type
      if (!allowedTypes.includes(uploadedFile.mimetype)) {
        return res.status(400).json({
          error: `Invalid file type. Allowed types: ${allowedTypes.join(', ')}`,
          code: 'INVALID_FILE_TYPE'
        });
      }
    }

    next();
  };
};

// Query parameter validation
const validateQuery = (schema) => {
  return validate(schema, 'query');
};

// URL parameter validation
const validateParams = (schema) => {
  return validate(schema, 'params');
};

// Sanitize input to prevent XSS
const sanitizeInput = (req, res, next) => {
  const sanitizeString = (str) => {
    if (typeof str !== 'string') return str;
    
    return str
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#x27;')
      .replace(/\//g, '&#x2F;');
  };

  const sanitizeObject = (obj) => {
    if (typeof obj !== 'object' || obj === null) {
      return sanitizeString(obj);
    }

    const sanitized = {};
    for (const [key, value] of Object.entries(obj)) {
      if (Array.isArray(value)) {
        sanitized[key] = value.map(item => sanitizeObject(item));
      } else if (typeof value === 'object' && value !== null) {
        sanitized[key] = sanitizeObject(value);
      } else {
        sanitized[key] = sanitizeString(value);
      }
    }
    return sanitized;
  };

  if (req.body && typeof req.body === 'object') {
    req.body = sanitizeObject(req.body);
  }

  if (req.query && typeof req.query === 'object') {
    req.query = sanitizeObject(req.query);
  }

  next();
};

// Custom validation functions
const customValidations = {
  // Validate that end date is after start date
  dateRange: (startDate, endDate) => {
    return new Date(endDate) > new Date(startDate);
  },

  // Validate password strength
  passwordStrength: (password) => {
    const minLength = 8;
    const hasUpperCase = /[A-Z]/.test(password);
    const hasLowerCase = /[a-z]/.test(password);
    const hasNumbers = /\d/.test(password);
    const hasSpecialChar = /[!@#$%^&*]/.test(password);

    return {
      isValid: password.length >= minLength && hasUpperCase && hasLowerCase && hasNumbers,
      requirements: {
        minLength: password.length >= minLength,
        hasUpperCase,
        hasLowerCase,
        hasNumbers,
        hasSpecialChar
      }
    };
  },

  // Validate SKU uniqueness (used in product validation)
  validateSKU: async (sku, excludeId = null) => {
    try {
      const { findOne } = require('../config/database');
      const filters = { sku };
      
      if (excludeId) {
        filters.id = { operator: '!=', value: excludeId };
      }

      const existing = await findOne('products', filters);
      return !existing;
    } catch (error) {
      console.error('SKU validation error:', error);
      return true; // Allow on error to not block operations
    }
  },

  // Validate email uniqueness
  validateEmailUnique: async (email, excludeId = null) => {
    try {
      const { findOne } = require('../config/database');
      const filters = { email };
      
      if (excludeId) {
        filters.id = { operator: '!=', value: excludeId };
      }

      const existing = await findOne('users', filters);
      return !existing;
    } catch (error) {
      console.error('Email validation error:', error);
      return true; // Allow on error to not block operations
    }
  }
};

// Export validation schemas and middleware
module.exports = {
  // Schemas
  authSchemas,
  commonSchemas,

  // Middleware
  validate,
  validateQuery,
  validateParams,
  validateFileUpload,
  sanitizeInput,

  // Functions
  validateInput,
  customValidations
};