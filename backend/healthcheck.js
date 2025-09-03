// Simple validation helper without external dependencies
const validateInput = (data, rules) => {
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

        case 'numeric':
          if (value && isNaN(Number(value))) {
            errors[field] = `${field} must be a number`;
            isValid = false;
          }
          break;

        case 'integer':
          if (value && !Number.isInteger(Number(value))) {
            errors[field] = `${field} must be an integer`;
            isValid = false;
          }
          break;

        case 'url':
          if (value) {
            try {
              new URL(value);
            } catch {
              errors[field] = `${field} must be a valid URL`;
              isValid = false;
            }
          }
          break;

        case 'regex':
          if (value && !new RegExp(ruleValue).test(value)) {
            errors[field] = `${field} format is invalid`;
            isValid = false;
          }
          break;

        default:
          // Skip unknown rules
          break;
      }
    });
  });

  return {
    isValid,
    errors
  };
};

// Helper function for password validation
const validatePassword = (password) => {
  const errors = [];
  
  if (!password) {
    errors.push('Password is required');
    return { isValid: false, errors };
  }

  if (password.length < 8) {
    errors.push('Password must be at least 8 characters long');
  }

  if (!/[A-Z]/.test(password)) {
    errors.push('Password must contain at least one uppercase letter');
  }

  if (!/[a-z]/.test(password)) {
    errors.push('Password must contain at least one lowercase letter');
  }

  if (!/[0-9]/.test(password)) {
    errors.push('Password must contain at least one number');
  }

  if (!/[!@#$%^&*()_+\-=\[\]{};':"\\|,.<>?]/.test(password)) {
    errors.push('Password must contain at least one special character');
  }

  return {
    isValid: errors.length === 0,
    errors
  };
};

// Helper function for email validation
const validateEmail = (email) => {
  const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
  const isValid = emailRegex.test(email);
  
  return {
    isValid,
    errors: isValid ? [] : ['Invalid email format']
  };
};

// Helper function for phone validation
const validatePhone = (phone) => {
  // Basic phone validation (can be enhanced)
  const phoneRegex = /^[\+]?[1-9][\d]{0,15}$/;
  const isValid = phoneRegex.test(phone.replace(/[\s\-\(\)]/g, ''));
  
  return {
    isValid,
    errors: isValid ? [] : ['Invalid phone number format']
  };
};

// Sanitize input to prevent XSS
const sanitizeInput = (input) => {
  if (typeof input !== 'string') return input;
  
  return input
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#x27;')
    .replace(/\//g, '&#x2F;');
};

// Sanitize object recursively
const sanitizeObject = (obj) => {
  if (typeof obj !== 'object' || obj === null) {
    return sanitizeInput(obj);
  }

  const sanitized = {};
  for (const [key, value] of Object.entries(obj)) {
    if (Array.isArray(value)) {
      sanitized[key] = value.map(item => sanitizeObject(item));
    } else if (typeof value === 'object' && value !== null) {
      sanitized[key] = sanitizeObject(value);
    } else {
      sanitized[key] = sanitizeInput(value);
    }
  }
  return sanitized;
};

module.exports = {
  validateInput,
  validatePassword,
  validateEmail,
  validatePhone,
  sanitizeInput,
  sanitizeObject
};