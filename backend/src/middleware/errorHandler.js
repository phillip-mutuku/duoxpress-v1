const logger = require('../utils/logger');

/**
 * Error Handling Middleware
 * Centralized error handling for the application
 */

// Custom error classes
class AppError extends Error {
  constructor(message, statusCode, code = null, isOperational = true) {
    super(message);
    
    this.statusCode = statusCode;
    this.code = code;
    this.isOperational = isOperational;
    this.status = `${statusCode}`.startsWith('4') ? 'fail' : 'error';
    
    Error.captureStackTrace(this, this.constructor);
  }
}

class ValidationError extends AppError {
  constructor(message, details = []) {
    super(message, 400, 'VALIDATION_ERROR');
    this.details = details;
  }
}

class NotFoundError extends AppError {
  constructor(resource = 'Resource') {
    super(`${resource} not found`, 404, 'NOT_FOUND');
  }
}

class UnauthorizedError extends AppError {
  constructor(message = 'Authentication required') {
    super(message, 401, 'UNAUTHORIZED');
  }
}

class ForbiddenError extends AppError {
  constructor(message = 'Access denied') {
    super(message, 403, 'FORBIDDEN');
  }
}

class ConflictError extends AppError {
  constructor(message = 'Resource already exists') {
    super(message, 409, 'CONFLICT');
  }
}

class RateLimitError extends AppError {
  constructor(message = 'Too many requests') {
    super(message, 429, 'RATE_LIMIT_EXCEEDED');
  }
}

class DatabaseError extends AppError {
  constructor(message = 'Database operation failed') {
    super(message, 500, 'DATABASE_ERROR', false);
  }
}

class ExternalServiceError extends AppError {
  constructor(service, message = 'External service unavailable') {
    super(`${service}: ${message}`, 503, 'EXTERNAL_SERVICE_ERROR', false);
    // Continuing from: super(`${service}: ${message}`, 503, 'EXTERNAL_SERVICE_ERROR', false);
    this.service = service;
  }
}

// Handle different types of errors
const handleDatabaseError = (err) => {
  let message = 'Database operation failed';
  let code = 'DATABASE_ERROR';

  // MySQL specific errors
  if (err.code === 'ER_DUP_ENTRY') {
    message = 'Duplicate entry. Resource already exists';
    code = 'DUPLICATE_ENTRY';
    return new ConflictError(message);
  }

  if (err.code === 'ER_NO_REFERENCED_ROW_2') {
    message = 'Referenced resource not found';
    code = 'FOREIGN_KEY_ERROR';
    return new ValidationError(message);
  }

  if (err.code === 'ER_ROW_IS_REFERENCED_2') {
    message = 'Cannot delete resource because it is referenced by other records';
    code = 'REFERENCED_ROW_ERROR';
    return new ConflictError(message);
  }

  if (err.code === 'ER_DATA_TOO_LONG') {
    message = 'Data too long for column';
    code = 'DATA_TOO_LONG';
    return new ValidationError(message);
  }

  if (err.code === 'ECONNREFUSED') {
    message = 'Database connection refused';
    code = 'DB_CONNECTION_ERROR';
  }

  return new DatabaseError(message);
};

const handleJWTError = (err) => {
  if (err.name === 'JsonWebTokenError') {
    return new UnauthorizedError('Invalid token');
  }
  
  if (err.name === 'TokenExpiredError') {
    return new UnauthorizedError('Token expired');
  }
  
  if (err.name === 'NotBeforeError') {
    return new UnauthorizedError('Token not active');
  }

  return new UnauthorizedError('Token verification failed');
};

const handleValidationError = (err) => {
  // Joi validation errors
  if (err.isJoi) {
    const details = err.details.map(detail => ({
      field: detail.path.join('.'),
      message: detail.message,
      value: detail.context.value
    }));
    
    return new ValidationError('Validation failed', details);
  }

  // Mongoose validation errors (if using MongoDB)
  if (err.name === 'ValidationError') {
    const details = Object.values(err.errors).map(error => ({
      field: error.path,
      message: error.message,
      value: error.value
    }));
    
    return new ValidationError('Validation failed', details);
  }

  return new ValidationError(err.message);
};

const handleMulterError = (err) => {
  if (err.code === 'LIMIT_FILE_SIZE') {
    return new ValidationError('File too large');
  }
  
  if (err.code === 'LIMIT_FILE_COUNT') {
    return new ValidationError('Too many files');
  }
  
  if (err.code === 'LIMIT_UNEXPECTED_FILE') {
    return new ValidationError('Unexpected file field');
  }

  return new ValidationError('File upload error');
};

const handleCastError = (err) => {
  return new ValidationError(`Invalid ${err.path}: ${err.value}`);
};

// Development error response
const sendErrorDev = (err, req, res) => {
  // Log error details in development
  logger.error('Development Error:', {
    error: err,
    stack: err.stack,
    url: req.originalUrl,
    method: req.method,
    ip: req.ip,
    userAgent: req.get('User-Agent')
  });

  res.status(err.statusCode || 500).json({
    status: err.status || 'error',
    error: err.message,
    code: err.code || 'INTERNAL_ERROR',
    details: err.details || null,
    stack: err.stack,
    timestamp: new Date().toISOString()
  });
};

// Production error response
const sendErrorProd = (err, req, res) => {
  // Operational, trusted error: send message to client
  if (err.isOperational) {
    const response = {
      status: err.status,
      error: err.message,
      code: err.code || 'OPERATION_ERROR',
      timestamp: new Date().toISOString()
    };

    if (err.details) {
      response.details = err.details;
    }

    res.status(err.statusCode).json(response);
  } else {
    // Programming or other unknown error: don't leak error details
    logger.error('Production Error:', {
      error: err,
      stack: err.stack,
      url: req.originalUrl,
      method: req.method,
      ip: req.ip,
      userAgent: req.get('User-Agent')
    });

    res.status(500).json({
      status: 'error',
      error: 'Something went wrong',
      code: 'INTERNAL_ERROR',
      timestamp: new Date().toISOString()
    });
  }
};

// Main error handling middleware
const errorHandler = (err, req, res, next) => {
  let error = { ...err };
  error.message = err.message;
  error.statusCode = err.statusCode || 500;

  // Handle specific error types
  if (err.name === 'CastError') {
    error = handleCastError(error);
  }

  if (err.code && err.code.startsWith('ER_')) {
    error = handleDatabaseError(error);
  }

  if (err.name && err.name.includes('JWT')) {
    error = handleJWTError(error);
  }

  if (err.isJoi || err.name === 'ValidationError') {
    error = handleValidationError(error);
  }

  if (err.name === 'MulterError') {
    error = handleMulterError(error);
  }

  // Handle Stripe errors
  if (err.type && err.type.startsWith('Stripe')) {
    error = new ExternalServiceError('Payment', err.message);
  }

  // Handle Redis errors
  if (err.name === 'ReplyError' || err.name === 'AbortError') {
    error = new ExternalServiceError('Cache', 'Cache service unavailable');
  }

  // Handle Cloudinary errors
  if (err.name === 'CloudinaryError') {
    error = new ExternalServiceError('Image Upload', err.message);
  }

  // Send error response based on environment
  if (process.env.NODE_ENV === 'development') {
    sendErrorDev(error, req, res);
  } else {
    sendErrorProd(error, req, res);
  }
};

// 404 Not Found handler
const notFoundHandler = (req, res, next) => {
  const error = new NotFoundError(`Route ${req.originalUrl} not found`);
  next(error);
};

// Async error wrapper
const asyncHandler = (fn) => {
  return (req, res, next) => {
    Promise.resolve(fn(req, res, next)).catch(next);
  };
};

// Request timeout middleware
const timeoutHandler = (timeout = 30000) => {
  return (req, res, next) => {
    res.setTimeout(timeout, () => {
      const error = new AppError('Request timeout', 408, 'REQUEST_TIMEOUT');
      next(error);
    });
    next();
  };
};

// Graceful shutdown handler
const gracefulShutdown = (server) => {
  return (signal) => {
    logger.info(`${signal} received. Starting graceful shutdown...`);
    
    server.close((err) => {
      if (err) {
        logger.error('Error during server shutdown:', err);
        process.exit(1);
      }
      
      logger.info('Server closed successfully');
      process.exit(0);
    });

    // Force shutdown after 10 seconds
    setTimeout(() => {
      logger.error('Forced shutdown after timeout');
      process.exit(1);
    }, 10000);
  };
};

// Health check error handler
const healthCheckError = (service, error) => {
  logger.error(`Health check failed for ${service}:`, error);
  
  return {
    service,
    status: 'unhealthy',
    error: error.message,
    timestamp: new Date().toISOString()
  };
};

// Error reporting to external services (e.g., Sentry)
const reportError = (error, context = {}) => {
  if (process.env.NODE_ENV === 'production' && !error.isOperational) {
    // Here you would integrate with error reporting services like Sentry
    // Example:
    // Sentry.captureException(error, {
    //   tags: context.tags,
    //   user: context.user,
    //   extra: context.extra
    // });
    
    logger.error('Error reported to external service:', {
      error: error.message,
      stack: error.stack,
      context
    });
  }
};

// API response helpers
const successResponse = (res, data, message = 'Success', statusCode = 200) => {
  res.status(statusCode).json({
    status: 'success',
    message,
    data,
    timestamp: new Date().toISOString()
  });
};

const errorResponse = (res, message, statusCode = 500, code = null, details = null) => {
  const response = {
    status: 'error',
    error: message,
    timestamp: new Date().toISOString()
  };

  if (code) response.code = code;
  if (details) response.details = details;

  res.status(statusCode).json(response);
};

const paginatedResponse = (res, data, pagination, message = 'Success') => {
  res.status(200).json({
    status: 'success',
    message,
    data,
    pagination,
    timestamp: new Date().toISOString()
  });
};

// Error logging middleware
const errorLogger = (err, req, res, next) => {
  const errorInfo = {
    error: err.message,
    stack: err.stack,
    url: req.originalUrl,
    method: req.method,
    ip: req.ip,
    userAgent: req.get('User-Agent'),
    userId: req.user?.id || null,
    timestamp: new Date().toISOString()
  };

  if (err.statusCode >= 500) {
    logger.error('Server Error:', errorInfo);
  } else if (err.statusCode >= 400) {
    logger.warn('Client Error:', errorInfo);
  }

  next(err);
};

// Security error handler
const securityErrorHandler = (err, req, res, next) => {
  // Log security-related errors
  if (err.code === 'EBADCSRFTOKEN') {
    logger.logSecurity('csrf_token_invalid', req.ip, req.get('User-Agent'), {
      url: req.originalUrl,
      method: req.method
    });
    return next(new ForbiddenError('Invalid CSRF token'));
  }

  if (err.message && err.message.includes('SQL injection')) {
    logger.logSecurity('sql_injection_attempt', req.ip, req.get('User-Agent'), {
      url: req.originalUrl,
      method: req.method,
      body: req.body,
      query: req.query
    });
    return next(new ForbiddenError('Malicious request detected'));
  }

  next(err);
};

module.exports = {
  // Error classes
  AppError,
  ValidationError,
  NotFoundError,
  UnauthorizedError,
  ForbiddenError,
  ConflictError,
  RateLimitError,
  DatabaseError,
  ExternalServiceError,

  // Middleware
  errorHandler,
  notFoundHandler,
  asyncHandler,
  timeoutHandler,
  errorLogger,
  securityErrorHandler,

  // Utilities
  gracefulShutdown,
  healthCheckError,
  reportError,

  // Response helpers
  successResponse,
  errorResponse,
  paginatedResponse
};