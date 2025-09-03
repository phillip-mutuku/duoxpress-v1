const express = require('express');
const cors = require('cors');
const helmet = require('helmet');
const compression = require('compression');
const morgan = require('morgan');
const rateLimit = require('express-rate-limit');
const path = require('path');
const swaggerUi = require('swagger-ui-express');
const swaggerJsdoc = require('swagger-jsdoc');
const cookieParser = require('cookie-parser');

const logger = require('./utils/logger');
const { errorHandler, notFoundHandler } = require('./middleware/errorHandler');

// Database and Redis initialization
const { connectDatabase } = require('./config/database');
const { connectRedis } = require('./config/redis');

// Helper function to safely import routes
const safeRequire = (modulePath) => {
  try {
    return require(modulePath);
  } catch (error) {
    console.warn(`⚠️  Route file not found: ${modulePath} - Skipping...`);
    const router = express.Router();
    router.get('*', (req, res) => {
      res.status(404).json({
        error: `Route not implemented: ${req.path}`,
        code: 'ROUTE_NOT_IMPLEMENTED'
      });
    });
    return router;
  }
};

// Import routes safely
const authRoutes = safeRequire('./routes/auth');
const userRoutes = safeRequire('./routes/users');
const productRoutes = safeRequire('./routes/products');
const categoryRoutes = safeRequire('./routes/categories');
const cartRoutes = safeRequire('./routes/cart');
const orderRoutes = safeRequire('./routes/orders');
const reviewRoutes = safeRequire('./routes/reviews');
const wishlistRoutes = safeRequire('./routes/wishlist');
const couponRoutes = safeRequire('./routes/coupons');
const adminRoutes = safeRequire('./routes/admin');
const adminAuthRoutes = safeRequire('./routes/adminAuth');
const analyticsRoutes = safeRequire('./routes/analytics');
const searchRoutes = safeRequire('./routes/search');
const uploadRoutes = safeRequire('./routes/upload');
const webhookRoutes = safeRequire('./routes/webhooks');
const contactRoutes = safeRequire('./routes/contact');
const healthRoutes = safeRequire('./routes/health');

const app = express();

// Trust proxy for accurate IP addresses
app.set('trust proxy', 1);

// Add request ID middleware for better error tracking
app.use((req, res, next) => {
  req.id = Date.now().toString(36) + Math.random().toString(36).substr(2);
  res.setHeader('X-Request-ID', req.id);
  next();
});

// Security middleware
app.use(helmet({
  contentSecurityPolicy: {
    directives: {
      defaultSrc: ["'self'"],
      styleSrc: ["'self'", "'unsafe-inline'", "https://fonts.googleapis.com"],
      fontSrc: ["'self'", "https://fonts.gstatic.com"],
      imgSrc: ["'self'", "data:", "https:"],
      scriptSrc: ["'self'"],
      connectSrc: ["'self'"],
      frameSrc: ["'none'"],
      objectSrc: ["'none'"],
      mediaSrc: ["'self'"],
      manifestSrc: ["'self'"]
    }
  },
  crossOriginEmbedderPolicy: false,
  crossOriginResourcePolicy: { policy: "cross-origin" }
}));

// CORS configuration with admin support
const corsOptions = {
  origin: function (origin, callback) {
    // Allow requests with no origin (like mobile apps or curl requests)
    if (!origin) return callback(null, true);
    
    const allowedOrigins = [
      'http://localhost:3000',
      'http://localhost:3001',
      'http://localhost:3002', // Admin frontend
      'http://localhost:8080',
      'https://admin.yourdomain.com', // Admin subdomain
      'https://yourdomain.com',
      'https://www.yourdomain.com',
      ...(process.env.ALLOWED_ORIGINS ? process.env.ALLOWED_ORIGINS.split(',') : [])
    ];

    if (allowedOrigins.includes(origin)) {
      callback(null, true);
    } else {
      callback(new Error('Not allowed by CORS'));
    }
  },
  credentials: true, // Important for admin cookies
  methods: ['GET', 'POST', 'PUT', 'DELETE', 'PATCH', 'OPTIONS'],
  allowedHeaders: [
    'Content-Type', 
    'Authorization', 
    'X-Requested-With', 
    'Accept', 
    'Origin',
    'X-Admin-Session', // Admin-specific header
    'X-CSRF-Token'
  ],
  exposedHeaders: [
    'X-Total-Count', 
    'X-Total-Pages',
    'X-RateLimit-Limit',
    'X-RateLimit-Remaining',
    'X-RateLimit-Reset'
  ]
};

app.use(cors(corsOptions));

// Rate limiting
const limiter = rateLimit({
  windowMs: parseInt(process.env.RATE_LIMIT_WINDOW_MS) || 15 * 60 * 1000, // 15 minutes
  max: parseInt(process.env.RATE_LIMIT_MAX_REQUESTS) || 100,
  message: {
    error: 'Too many requests from this IP, please try again later.'
  },
  standardHeaders: true,
  legacyHeaders: false,
  handler: (req, res) => {
    res.status(429).json({
      error: 'Too many requests from this IP, please try again later.'
    });
  }
});

// Admin-specific rate limiting
const adminRateLimit = rateLimit({
  windowMs: parseInt(process.env.ADMIN_RATE_LIMIT_WINDOW_MS) || 5 * 60 * 1000, // 5 minutes
  max: parseInt(process.env.ADMIN_RATE_LIMIT_MAX_REQUESTS) || 50,
  message: {
    error: 'Too many admin requests from this IP, please try again later.'
  },
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: (req) => {
    // Use admin ID if authenticated, otherwise fall back to IP
    return req.admin?.id ? `admin:${req.admin.id}` : `admin_ip:${req.ip}`;
  },
  handler: (req, res) => {
    logger.warn('Admin rate limit exceeded:', {
      ip: req.ip,
      adminId: req.admin?.id,
      path: req.path
    });
    
    res.status(429).json({
      error: 'Too many admin requests from this IP, please try again later.',
      code: 'ADMIN_RATE_LIMIT_EXCEEDED'
    });
  }
});

app.use('/api/', limiter);
app.use('/api/admin', adminRateLimit);

// Compression middleware
app.use(compression());

// Request logging
app.use(morgan('combined', { stream: { write: message => logger.info(message.trim()) } }));

// Cookie parser middleware
app.use(cookieParser());

// Body parsing middleware
app.use(express.json({ limit: '10mb' }));
app.use(express.urlencoded({ extended: true, limit: '10mb' }));

// Static file serving
app.use('/uploads', express.static(path.join(__dirname, '../uploads')));

// Security headers specifically for admin routes
app.use('/api/admin', (req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('X-XSS-Protection', '1; mode=block');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('Permissions-Policy', 'geolocation=(), microphone=(), camera=()');
  next();
});

// API documentation setup
const swaggerOptions = {
  definition: {
    openapi: '3.0.0',
    info: {
      title: 'DuoXpress E-commerce API',
      version: '1.0.0',
      description: 'A comprehensive e-commerce backend API with product management, user authentication, order processing, admin management, and analytics.',
      contact: {
        name: 'API Support',
        email: 'support@duoxpress.store'
      },
      license: {
        name: 'MIT',
        url: 'https://opensource.org/licenses/MIT'
      }
    },
    servers: [
      {
        url: process.env.API_URL || 'http://localhost:5000',
        description: 'Development server'
      }
    ],
    components: {
      securitySchemes: {
        bearerAuth: {
          type: 'http',
          scheme: 'bearer',
          bearerFormat: 'JWT',
          description: 'JWT token for user authentication'
        },
        adminAuth: {
          type: 'http',
          scheme: 'bearer',
          bearerFormat: 'JWT',
          description: 'JWT token for admin authentication'
        },
        adminSession: {
          type: 'apiKey',
          in: 'cookie',
          name: 'admin_session',
          description: 'Session cookie for admin authentication'
        }
      }
    },
    tags: [
      {
        name: 'Admin Auth',
        description: 'Admin authentication and management endpoints'
      },
      {
        name: 'Admin Users',
        description: 'Admin user management endpoints'
      },
      {
        name: 'Admin Products',
        description: 'Admin product management endpoints'
      }
    ]
  },
  apis: ['./src/routes/*.js', './src/controllers/*.js'],
};

const swaggerSpec = swaggerJsdoc(swaggerOptions);
app.use('/api-docs', swaggerUi.serve, swaggerUi.setup(swaggerSpec));

// Health check endpoints
app.use('/health', healthRoutes);

// Admin health check endpoint
app.get('/admin/health', async (req, res) => {
  try {
    const { executeQuery } = require('./config/database');
    
    // Check admin system health
    const adminCount = await executeQuery('SELECT COUNT(*) as count FROM admins WHERE is_active = true');
    const activeSessionsCount = await executeQuery('SELECT COUNT(*) as count FROM admin_sessions WHERE is_active = true AND expires_at > NOW()');
    
    const health = {
      status: 'healthy',
      timestamp: new Date().toISOString(),
      admin_system: {
        active_admins: adminCount[0]?.count || 0,
        active_sessions: activeSessionsCount[0]?.count || 0,
        database_connection: 'healthy'
      }
    };

    res.json(health);
  } catch (error) {
    logger.error('Admin health check error:', error);
    res.status(500).json({
      status: 'unhealthy',
      timestamp: new Date().toISOString(),
      error: 'Admin system health check failed'
    });
  }
});

// Webhook endpoints
app.use('/webhooks', webhookRoutes);

// API routes
app.use('/api/auth', authRoutes);
app.use('/api/users', userRoutes);
app.use('/api/products', productRoutes);
app.use('/api/categories', categoryRoutes);
app.use('/api/cart', cartRoutes);
app.use('/api/orders', orderRoutes);
app.use('/api/reviews', reviewRoutes);
app.use('/api/wishlist', wishlistRoutes);
app.use('/api/coupons', couponRoutes);
app.use('/api/admin/auth', adminAuthRoutes);
app.use('/api/admin', adminRoutes);
app.use('/api/analytics', analyticsRoutes);
app.use('/api/search', searchRoutes);
app.use('/api/upload', uploadRoutes);
app.use('/api/contact', contactRoutes);

// Root endpoint
app.get('/', (req, res) => {
  res.json({
    message: 'DuoXpress E-commerce API is running',
    version: '1.0.0',
    documentation: '/api-docs',
    health: '/health',
    admin_health: '/admin/health',
    admin_auth: '/api/admin/auth',
    features: [
      'User Authentication',
      'Admin Authentication', 
      'Product Management',
      'Order Processing',
      'Analytics Dashboard',
      'Secure Payment Processing'
    ]
  });
});

// Admin-specific error handling middleware
app.use('/api/admin', (error, req, res, next) => {
  logger.error('Admin route error:', {
    error: error.message,
    stack: error.stack,
    path: req.path,
    method: req.method,
    adminId: req.admin?.id,
    ip: req.ip,
    userAgent: req.get('User-Agent')
  });

  // Log to admin activity if admin is authenticated
  if (req.admin?.id) {
    const { executeQuery } = require('./config/database');
    executeQuery(
      `INSERT INTO admin_activity_logs 
       (admin_id, action, resource_type, ip_address, user_agent, new_values)
       VALUES (?, ?, ?, ?, ?, ?)`,
      [
        req.admin.id,
        'error_encountered',
        'system',
        req.ip,
        req.get('User-Agent'),
        JSON.stringify({ error: error.message, path: req.path })
      ]
    ).catch(logError => {
      logger.error('Failed to log admin error activity:', logError);
    });
  }

  // Don't expose internal errors in production
  if (process.env.NODE_ENV === 'production') {
    return res.status(500).json({
      error: 'Internal server error',
      code: 'INTERNAL_ADMIN_ERROR',
      requestId: req.id || Date.now()
    });
  }

  res.status(500).json({
    error: error.message,
    code: 'ADMIN_ERROR',
    stack: error.stack,
    path: req.path
  });
});

// 404 handler
app.use(notFoundHandler);

// Global error handler
app.use(errorHandler);

// Function to find available port
const findAvailablePort = (startPort = 5000) => {
  return new Promise((resolve, reject) => {
    const net = require('net');
    const server = net.createServer();
    
    server.listen(startPort, () => {
      const port = server.address().port;
      server.close(() => {
        resolve(port);
      });
    });
    
    server.on('error', (err) => {
      if (err.code === 'EADDRINUSE') {
        resolve(findAvailablePort(startPort + 1));
      } else {
        reject(err);
      }
    });
  });
};

// Environment validation for admin system
const validateAdminEnvironment = () => {
  const requiredEnvVars = [
    'JWT_SECRET',
    'JWT_REFRESH_SECRET',
    'PASSWORD_RESET_SECRET',
    'BCRYPT_ROUNDS'
  ];
  
  const missing = requiredEnvVars.filter(varName => !process.env[varName]);
  
  if (missing.length > 0) {
    console.error('❌ Missing required environment variables for admin system:');
    missing.forEach(varName => console.error(`   - ${varName}`));
    console.error('Please check your .env file');
    process.exit(1);
  }
  
  // Validate JWT secrets are different
  if (process.env.JWT_SECRET === process.env.JWT_REFRESH_SECRET) {
    console.warn('⚠️  JWT_SECRET and JWT_REFRESH_SECRET should be different for security');
  }
  
  if (process.env.JWT_SECRET === process.env.PASSWORD_RESET_SECRET) {
    console.warn('⚠️  JWT_SECRET and PASSWORD_RESET_SECRET should be different for security');
  }
  
  console.log('✓ Admin environment variables validated');
};

// Initialize admin system
const initializeAdminSystem = async () => {
  try {
    const { executeQuery } = require('./config/database');
    
    // Clean expired admin sessions on startup
    const result = await executeQuery(
      'UPDATE admin_sessions SET is_active = false WHERE expires_at < NOW()'
    );
    
    if (result.affectedRows > 0) {
      console.log(`Cleaned ${result.affectedRows} expired admin sessions on startup`);
    }
    
    // Verify super admin exists
    const superAdmin = await executeQuery(
      "SELECT id FROM admins WHERE role = 'super_admin' AND is_active = true AND deleted_at IS NULL LIMIT 1"
    );
    
    if (superAdmin.length === 0) {
      console.warn('⚠️  No active super admin found! Please ensure at least one super admin exists.');
    } else {
      console.log('✓ Super admin verified');
    }
    
    console.log('✓ Admin system initialized');
  } catch (error) {
    console.error('Admin system initialization error:', error);
  }
};

// Initialize database and Redis, then start server
const startServer = async () => {
  try {
    console.log('Starting server initialization...');
    
    // Validate admin environment
    console.log('Validating admin environment...');
    validateAdminEnvironment();
    
    // Initialize Database
    console.log('Connecting to database...');
    await connectDatabase();
    console.log('✓ Database connection established');
    
    // Initialize Redis (with fallback)
    console.log('Connecting to Redis...');
    await connectRedis();
    console.log('✓ Redis connection attempted (will fallback if unavailable)');
    
    // Initialize admin system
    console.log('Initializing admin system...');
    await initializeAdminSystem();
    
    // Find available port
    const desiredPort = process.env.PORT || 5000;
    let port;
    
    try {
      // Try to use the desired port first
      port = await findAvailablePort(parseInt(desiredPort));
      
      if (port !== parseInt(desiredPort)) {
        console.log(`⚠️  Port ${desiredPort} is busy, using port ${port} instead`);
      }
    } catch (error) {
      console.error('Error finding available port:', error);
      port = 5001; // Fallback port
    }
    
    // Start HTTP Server
    const server = app.listen(port, () => {
      console.log(`✓ Server successfully started on port ${port}`);
      console.log(`✓ API available at: http://localhost:${port}`);
      console.log(`✓ Health check: http://localhost:${port}/health`);
      console.log(`✓ Admin health check: http://localhost:${port}/admin/health`);
      console.log(`✓ API Documentation: http://localhost:${port}/api-docs`);
      console.log(`✓ Admin Authentication: http://localhost:${port}/api/admin/auth`);
      
      if (port !== parseInt(desiredPort)) {
        console.log(`⚠️  Update your frontend NEXT_PUBLIC_API_URL to: http://localhost:${port}`);
        console.log(`⚠️  Update your admin frontend NEXT_PUBLIC_ADMIN_API_URL to: http://localhost:${port}/api/admin`);
      }
      
      // Log admin credentials for development
      if (process.env.NODE_ENV === 'development') {
        console.log('\n' + '='.repeat(60));
        console.log('🔐 ADMIN LOGIN CREDENTIALS (Development Only)');
        console.log('='.repeat(60));
        console.log('Email: admin@duoxpress.store');
        console.log('Username: DuoXpressAdmin');
        console.log('Password: DuoXpress@2025');
        console.log('Login URL: http://localhost:' + port + '/api/admin/auth/login');
        console.log('='.repeat(60) + '\n');
      }
    });

    // Handle server errors
    server.on('error', (error) => {
      if (error.code === 'EADDRINUSE') {
        console.error(`Port ${port} is already in use. Please:`);
        console.error('1. Stop other processes using this port, or');
        console.error('2. Set a different PORT in your environment variables');
        process.exit(1);
      } else {
        console.error('Server error:', error);
        process.exit(1);
      }
    });
    
    // Setup session cleanup interval for production
    if (process.env.NODE_ENV === 'production') {
      setInterval(async () => {
        try {
          const { executeQuery } = require('./config/database');
          const result = await executeQuery(
            'DELETE FROM admin_sessions WHERE expires_at < NOW() OR is_active = false'
          );
          
          if (result.affectedRows > 0) {
            logger.info(`Cleaned ${result.affectedRows} expired admin sessions`);
          }
        } catch (error) {
          logger.error('Admin session cleanup error:', error);
        }
      }, 60 * 60 * 1000); // Every hour
    }
    
  } catch (error) {
    console.error('Failed to start server:', error);
    logger.error('Server startup failed:', error);
    process.exit(1);
  }
};

// Graceful shutdown
const gracefulShutdown = async () => {
  console.log('Shutting down gracefully...');
  
  try {
    // Cleanup admin sessions
    const { executeQuery } = require('./config/database');
    await executeQuery('UPDATE admin_sessions SET is_active = false WHERE is_active = true');
    console.log('✓ Admin sessions cleaned up');
    
    const { disconnect } = require('./config/database');
    await disconnect();
    
    const { getRedisClient } = require('./config/redis');
    const redisClient = getRedisClient();
    if (redisClient) {
      await redisClient.quit();
    }
    
    console.log('✓ Graceful shutdown completed');
    process.exit(0);
  } catch (error) {
    console.error('Error during graceful shutdown:', error);
    process.exit(1);
  }
};

process.on('SIGTERM', gracefulShutdown);
process.on('SIGINT', gracefulShutdown);

// Handle uncaught exceptions
process.on('uncaughtException', (error) => {
  console.error('Uncaught Exception:', error);
  logger.error('Uncaught Exception:', error);
  process.exit(1);
});

process.on('unhandledRejection', (reason, promise) => {
  console.error('Unhandled Rejection at:', promise, 'reason:', reason);
  logger.error('Unhandled Rejection:', { reason, promise });
  process.exit(1);
});

// Export app for testing
module.exports = app;

// Start the server only if this file is run directly
if (require.main === module) {
  startServer();
}