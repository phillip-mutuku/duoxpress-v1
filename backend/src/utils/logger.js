const winston = require('winston');
const path = require('path');

// Create logs directory if it doesn't exist
const fs = require('fs');
const logDir = path.join(__dirname, '../../logs');
if (!fs.existsSync(logDir)) {
  fs.mkdirSync(logDir, { recursive: true });
}

// Custom log format
const logFormat = winston.format.combine(
  winston.format.timestamp({
    format: 'YYYY-MM-DD HH:mm:ss'
  }),
  winston.format.errors({ stack: true }),
  winston.format.json(),
  winston.format.prettyPrint()
);

// Console format for development
const consoleFormat = winston.format.combine(
  winston.format.colorize(),
  winston.format.timestamp({
    format: 'YYYY-MM-DD HH:mm:ss'
  }),
  winston.format.printf(({ timestamp, level, message, ...meta }) => {
    let msg = `${timestamp} [${level}]: ${message}`;
    if (Object.keys(meta).length > 0) {
      msg += ` ${JSON.stringify(meta, null, 2)}`;
    }
    return msg;
  })
);

// Create logger
const logger = winston.createLogger({
  level: process.env.LOG_LEVEL || 'info',
  format: logFormat,
  defaultMeta: {
    service: 'ecommerce-api',
    environment: process.env.NODE_ENV || 'development'
  },
  transports: [
    // Write all logs to file
    new winston.transports.File({
      filename: path.join(logDir, 'error.log'),
      level: 'error',
      maxsize: 10485760, // 10MB
      maxFiles: 5,
      tailable: true
    }),
    new winston.transports.File({
      filename: path.join(logDir, 'combined.log'),
      maxsize: 10485760, // 10MB
      maxFiles: 10,
      tailable: true
    })
  ],
  exceptionHandlers: [
    new winston.transports.File({
      filename: path.join(logDir, 'exceptions.log'),
      maxsize: 10485760, // 10MB
      maxFiles: 5
    })
  ],
  rejectionHandlers: [
    new winston.transports.File({
      filename: path.join(logDir, 'rejections.log'),
      maxsize: 10485760, // 10MB
      maxFiles: 5
    })
  ]
});

// Add console transport for development
if (process.env.NODE_ENV !== 'production') {
  logger.add(new winston.transports.Console({
    format: consoleFormat,
    level: 'debug'
  }));
}

// Add daily rotate file transport for production
if (process.env.NODE_ENV === 'production') {
  const DailyRotateFile = require('winston-daily-rotate-file');
  
  logger.add(new DailyRotateFile({
    filename: path.join(logDir, 'application-%DATE%.log'),
    datePattern: 'YYYY-MM-DD',
    zippedArchive: true,
    maxSize: '20m',
    maxFiles: '30d'
  }));
  
  logger.add(new DailyRotateFile({
    filename: path.join(logDir, 'error-%DATE%.log'),
    datePattern: 'YYYY-MM-DD',
    level: 'error',
    zippedArchive: true,
    maxSize: '20m',
    maxFiles: '30d'
  }));
}

// Custom logging methods for different scenarios
logger.logRequest = (req, res, responseTime) => {
  const logData = {
    method: req.method,
    url: req.originalUrl,
    ip: req.ip,
    userAgent: req.get('User-Agent'),
    statusCode: res.statusCode,
    responseTime: `${responseTime}ms`,
    userId: req.user?.id || null,
    sessionId: req.sessionID || null
  };
  
  if (res.statusCode >= 400) {
    logger.warn('HTTP Request', logData);
  } else {
    logger.info('HTTP Request', logData);
  }
};

logger.logAuth = (action, userId, ip, userAgent, success = true, details = {}) => {
  const logData = {
    action,
    userId,
    ip,
    userAgent,
    success,
    timestamp: new Date().toISOString(),
    ...details
  };
  
  if (success) {
    logger.info(`Auth: ${action}`, logData);
  } else {
    logger.warn(`Auth Failed: ${action}`, logData);
  }
};

logger.logDatabase = (query, params, executionTime, error = null) => {
  const logData = {
    query: query.substring(0, 200) + (query.length > 200 ? '...' : ''),
    params,
    executionTime: `${executionTime}ms`
  };
  
  if (error) {
    logger.error('Database Query Failed', { ...logData, error: error.message });
  } else if (executionTime > 1000) {
    logger.warn('Slow Database Query', logData);
  } else {
    logger.debug('Database Query', logData);
  }
};

logger.logPayment = (action, orderId, amount, currency, gateway, success = true, details = {}) => {
  const logData = {
    action,
    orderId,
    amount,
    currency,
    gateway,
    success,
    timestamp: new Date().toISOString(),
    ...details
  };
  
  if (success) {
    logger.info(`Payment: ${action}`, logData);
  } else {
    logger.error(`Payment Failed: ${action}`, logData);
  }
};

logger.logSecurity = (event, ip, userAgent, details = {}) => {
  const logData = {
    event,
    ip,
    userAgent,
    timestamp: new Date().toISOString(),
    ...details
  };
  
  logger.warn('Security Event', logData);
};

logger.logPerformance = (operation, duration, details = {}) => {
  const logData = {
    operation,
    duration: `${duration}ms`,
    timestamp: new Date().toISOString(),
    ...details
  };
  
  if (duration > 5000) {
    logger.warn('Performance Issue', logData);
  } else {
    logger.info('Performance Metric', logData);
  }
};

logger.logEmail = (action, recipient, subject, success = true, details = {}) => {
  const logData = {
    action,
    recipient,
    subject,
    success,
    timestamp: new Date().toISOString(),
    ...details
  };
  
  if (success) {
    logger.info(`Email: ${action}`, logData);
  } else {
    logger.error(`Email Failed: ${action}`, logData);
  }
};

logger.logCache = (action, key, hit = null, ttl = null) => {
  const logData = {
    action,
    key,
    hit,
    ttl,
    timestamp: new Date().toISOString()
  };
  
  logger.debug('Cache Operation', logData);
};

logger.logAdmin = (adminId, action, resourceType, resourceId, oldValues = null, newValues = null) => {
  const logData = {
    adminId,
    action,
    resourceType,
    resourceId,
    oldValues,
    newValues,
    timestamp: new Date().toISOString()
  };
  
  logger.info('Admin Action', logData);
};

logger.logInventory = (action, productId, quantity, location = null, details = {}) => {
  const logData = {
    action,
    productId,
    quantity,
    location,
    timestamp: new Date().toISOString(),
    ...details
  };
  
  logger.info('Inventory Change', logData);
};

logger.logOrder = (action, orderId, userId, amount, status, details = {}) => {
  const logData = {
    action,
    orderId,
    userId,
    amount,
    status,
    timestamp: new Date().toISOString(),
    ...details
  };
  
  logger.info(`Order: ${action}`, logData);
};

logger.logError = (error, context = {}) => {
  const logData = {
    error: {
      name: error.name,
      message: error.message,
      stack: error.stack
    },
    context,
    timestamp: new Date().toISOString()
  };
  
  logger.error('Application Error', logData);
};

// Stream for morgan middleware
logger.stream = {
  write: (message) => {
    logger.info(message.trim());
  }
};

module.exports = logger;