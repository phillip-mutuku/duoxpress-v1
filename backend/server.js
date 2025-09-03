const express = require('express');
const cors = require('cors');
const helmet = require('helmet');
const compression = require('compression');
const morgan = require('morgan');
const rateLimit = require('express-rate-limit');
const path = require('path');

// Add detailed logging for debugging
console.log('Starting server...');

try {
  require('dotenv').config();
  console.log('✓ dotenv loaded');
} catch (error) {
  console.error('✗ Error loading dotenv:', error.message);
}

try {
  require('express-async-errors');
  console.log('✓ express-async-errors loaded');
} catch (error) {
  console.error('✗ Error loading express-async-errors:', error.message);
}

// Test each import individually
let app;
try {
  app = require('./src/app');
  console.log('✓ app.js loaded successfully');
} catch (error) {
  console.error('✗ Error loading app.js:', error.message);
  console.error('Stack trace:', error.stack);
  process.exit(1);
}

let logger;
try {
  logger = require('./src/utils/logger');
  console.log('✓ logger loaded successfully');
} catch (error) {
  console.error('✗ Error loading logger:', error.message);
  // Fallback logger
  logger = {
    info: (msg) => console.log(`[INFO] ${msg}`),
    error: (msg) => console.error(`[ERROR] ${msg}`)
  };
}

// Test database connection import
let connectDatabase;
try {
  const dbConfig = require('./src/config/database');
  connectDatabase = dbConfig.connectDatabase;
  console.log('✓ database config loaded');
} catch (error) {
  console.error('✗ Error loading database config:', error.message);
  // Create a dummy function
  connectDatabase = async () => {
    console.log('Database connection skipped (not configured)');
  };
}

// Test Redis connection import (make it optional)
let connectRedis;
try {
  const redisConfig = require('./src/config/redis');
  connectRedis = redisConfig.connectRedis;
  console.log('✓ redis config loaded');
} catch (error) {
  console.error('✗ Error loading redis config:', error.message);
  // Create a dummy function
  connectRedis = async () => {
    console.log('Redis connection skipped (not configured)');
  };
}

const PORT = process.env.PORT || 5000;
const NODE_ENV = process.env.NODE_ENV || 'development';

console.log(`PORT: ${PORT}, NODE_ENV: ${NODE_ENV}`);

// Graceful shutdown handler
const gracefulShutdown = (signal) => {
  logger.info(`${signal} received. Starting graceful shutdown...`);
  process.exit(0);
};

// Handle shutdown signals
process.on('SIGTERM', () => gracefulShutdown('SIGTERM'));
process.on('SIGINT', () => gracefulShutdown('SIGINT'));

// Handle uncaught exceptions
process.on('uncaughtException', (err) => {
  console.error('Uncaught Exception:', err);
  logger.error('Uncaught Exception: ' + err.message);
  process.exit(1);
});

// Handle unhandled promise rejections
process.on('unhandledRejection', (err) => {
  console.error('Unhandled Rejection:', err);
  logger.error('Unhandled Rejection: ' + err.message);
  process.exit(1);
});

// Start server
const startServer = async () => {
  try {
    console.log('Starting server initialization...');
    
    // Connect to database (don't fail if it doesn't connect)
    try {
      await connectDatabase();
      logger.info('Database connected successfully');
    } catch (error) {
      console.error('Database connection error:', error.message);
      logger.error('Database connection failed: ' + error.message);
      console.log('Continuing without database...');
    }

    // Connect to Redis (optional)
    if (process.env.REDIS_HOST) {
      try {
        await connectRedis();
        logger.info('Redis connected successfully');
      } catch (error) {
        console.error('Redis connection error:', error.message);
        logger.error('Redis connection failed: ' + error.message);
        console.log('Continuing without Redis...');
      }
    } else {
      console.log('Redis not configured, skipping...');
    }

    // Start server
    console.log('Starting Express server...');
    const server = app.listen(PORT, () => {
      logger.info(`Server is running on port ${PORT} in ${NODE_ENV} mode`);
      logger.info(`API Documentation: http://localhost:${PORT}/api-docs`);
      logger.info(`Health check: http://localhost:${PORT}/health`);
      console.log(`✓ Server successfully started on port ${PORT}`);
      console.log(`✓ API available at: http://localhost:${PORT}`);
      console.log(`✓ Health check: http://localhost:${PORT}/health`);
    });

    // Set server timeout
    server.timeout = 30000; // 30 seconds

    // Handle server errors
    server.on('error', (err) => {
      console.error('Server error:', err);
      logger.error('Server error: ' + err.message);
      process.exit(1);
    });

    return server;
  } catch (error) {
    console.error('Failed to start server:', error);
    console.error('Stack trace:', error.stack);
    logger.error('Failed to start server: ' + error.message);
    process.exit(1);
  }
};

// Start the server
console.log('Calling startServer...');
startServer().catch(error => {
  console.error('Startup error:', error);
  process.exit(1);
});