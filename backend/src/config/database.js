const mysql = require('mysql2/promise');
const logger = require('../utils/logger');

// Database configuration - Fixed for mysql2
const dbConfig = {
  host: process.env.DB_HOST || 'localhost',
  port: process.env.DB_PORT || 3306,
  user: process.env.DB_USER || 'root',
  password: process.env.DB_PASSWORD || '',
  database: process.env.DB_NAME || 'ecommerce_db',
  
  // Correct mysql2 connection pool options
  connectionLimit: parseInt(process.env.DB_CONNECTION_LIMIT) || 10,
  queueLimit: 0,
  
  // Connection timeout settings
  acquireTimeout: 60000,
  timeout: 60000,
  
  // Character set and timezone
  charset: 'utf8mb4',
  timezone: '+00:00',
  
  // Additional mysql2 options
  supportBigNumbers: true,
  bigNumberStrings: true,
  dateStrings: false,
  debug: false,
  
  // Remove problematic options that cause warnings
  multipleStatements: false,
  
  // SSL only for production
  ssl: process.env.NODE_ENV === 'production' ? {
    rejectUnauthorized: false
  } : false
};

// Connection pool
let pool;

const connectDatabase = async () => {
  try {
    console.log('Attempting to connect to database...');
    
    // Create the pool with correct configuration
    pool = mysql.createPool(dbConfig);
    
    // Test the connection
    const connection = await pool.getConnection();
    console.log('Database connection acquired, testing...');
    
    // Simple test query
    await connection.query('SELECT 1 as test');
    console.log('Database test query successful');
    
    connection.release();
    logger.info('Database connected successfully');
    
    return pool;
  } catch (error) {
    console.error('Database connection failed:', error.message);
    logger.error('Database connection failed:', error);
    
    // Don't throw error, let app continue without database for now
    console.log('Continuing without database connection...');
    return null;
  }
};

const getPool = () => {
  if (!pool) {
    console.warn('Database not connected. Some features may not work.');
    return null;
  }
  return pool;
};

const executeQuery = async (query, params = []) => {
  if (!pool) {
    throw new Error('Database not connected. Call connectDatabase() first.');
  }
  
  const connection = await pool.getConnection();
  try {
    const [results] = await connection.execute(query, params);
    return results;
  } catch (error) {
    logger.error('Query execution failed:', { query, params, error: error.message });
    throw error;
  } finally {
    connection.release();
  }
};

const executeTransaction = async (queries) => {
  if (!pool) {
    throw new Error('Database not connected.');
  }
  
  const connection = await pool.getConnection();
  try {
    await connection.beginTransaction();
    
    const results = [];
    for (const { query, params } of queries) {
      const [result] = await connection.execute(query, params);
      results.push(result);
    }
    
    await connection.commit();
    return results;
  } catch (error) {
    await connection.rollback();
    logger.error('Transaction failed:', error);
    throw error;
  } finally {
    connection.release();
  }
};

// Database utility functions
const buildWhereClause = (filters = {}) => {
  const conditions = [];
  const params = [];
  
  Object.entries(filters).forEach(([key, value]) => {
    if (value !== undefined && value !== null && value !== '') {
      if (Array.isArray(value)) {
        conditions.push(`${key} IN (${value.map(() => '?').join(', ')})`);
        params.push(...value);
      } else if (typeof value === 'object' && value.operator) {
        conditions.push(`${key} ${value.operator} ?`);
        params.push(value.value);
      } else {
        conditions.push(`${key} = ?`);
        params.push(value);
      }
    }
  });
  
  return {
    whereClause: conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '',
    params
  };
};

const buildOrderClause = (sortBy = 'id', sortOrder = 'DESC') => {
  const allowedSortOrders = ['ASC', 'DESC'];
  const order = allowedSortOrders.includes(sortOrder.toUpperCase()) ? sortOrder.toUpperCase() : 'DESC';
  return `ORDER BY ${sortBy} ${order}`;
};

const buildLimitClause = (limit = 10, offset = 0) => {
  return `LIMIT ${parseInt(limit)} OFFSET ${parseInt(offset)}`;
};

// Generic CRUD operations
const findById = async (table, id, columns = '*') => {
  const query = `SELECT ${columns} FROM ${table} WHERE id = ?`;
  const results = await executeQuery(query, [id]);
  return results[0] || null;
};

const findByUuid = async (table, uuid, columns = '*') => {
  const query = `SELECT ${columns} FROM ${table} WHERE uuid = ?`;
  const results = await executeQuery(query, [uuid]);
  return results[0] || null;
};

const findOne = async (table, filters = {}, columns = '*') => {
  const { whereClause, params } = buildWhereClause(filters);
  const query = `SELECT ${columns} FROM ${table} ${whereClause} LIMIT 1`;
  const results = await executeQuery(query, params);
  return results[0] || null;
};

const findMany = async (table, filters = {}, options = {}) => {
  const { columns = '*', sortBy = 'id', sortOrder = 'DESC', limit = 10, offset = 0 } = options;
  
  const { whereClause, params } = buildWhereClause(filters);
  const orderClause = buildOrderClause(sortBy, sortOrder);
  const limitClause = buildLimitClause(limit, offset);
  
  const query = `SELECT ${columns} FROM ${table} ${whereClause} ${orderClause} ${limitClause}`;
  return await executeQuery(query, params);
};

const count = async (table, filters = {}) => {
  const { whereClause, params } = buildWhereClause(filters);
  const query = `SELECT COUNT(*) as count FROM ${table} ${whereClause}`;
  const results = await executeQuery(query, params);
  return results[0].count;
};

const create = async (table, data) => {
  const columns = Object.keys(data).join(', ');
  const placeholders = Object.keys(data).map(() => '?').join(', ');
  const values = Object.values(data);
  
  const query = `INSERT INTO ${table} (${columns}) VALUES (${placeholders})`;
  const result = await executeQuery(query, values);
  return result.insertId;
};

const update = async (table, id, data) => {
  const columns = Object.keys(data).map(key => `${key} = ?`).join(', ');
  const values = [...Object.values(data), id];
  
  const query = `UPDATE ${table} SET ${columns} WHERE id = ?`;
  const result = await executeQuery(query, values);
  return result.affectedRows > 0;
};

const remove = async (table, id) => {
  const query = `DELETE FROM ${table} WHERE id = ?`;
  const result = await executeQuery(query, [id]);
  return result.affectedRows > 0;
};

const softDelete = async (table, id) => {
  const query = `UPDATE ${table} SET deleted_at = NOW() WHERE id = ?`;
  const result = await executeQuery(query, [id]);
  return result.affectedRows > 0;
};

// Graceful shutdown
const disconnect = async () => {
  try {
    if (pool) {
      await pool.end();
      logger.info('Database disconnected gracefully');
    }
  } catch (error) {
    logger.error('Error disconnecting from database:', error);
  }
};


// Advanced search function for products
const searchProducts = async (searchParams) => {
  const {
    query = '',
    category,
    minPrice,
    maxPrice,
    brand,
    attributes = {},
    sortBy = 'relevance',
    sortOrder = 'DESC',
    page = 1,
    limit = 12
  } = searchParams;

  let whereClause = 'WHERE p.deleted_at IS NULL AND p.status = ?';
  const params = ['active'];

  // Search query
  if (query && query.trim()) {
    whereClause += ` AND (
      MATCH(p.name, p.description, p.short_description, p.search_keywords, p.tags) 
      AGAINST (? IN NATURAL LANGUAGE MODE)
      OR p.name LIKE ? 
      OR p.sku LIKE ?
      OR p.brand LIKE ?
    )`;
    const searchTerm = query.trim();
    params.push(searchTerm, `%${searchTerm}%`, `%${searchTerm}%`, `%${searchTerm}%`);
  }

  // Category filter
  if (category) {
    whereClause += ' AND p.id IN (SELECT product_id FROM product_categories WHERE category_id = ?)';
    params.push(category);
  }

  // Brand filter
  if (brand) {
    whereClause += ' AND p.brand = ?';
    params.push(brand);
  }

  // Price filters
  if (minPrice) {
    whereClause += ' AND p.price >= ?';
    params.push(minPrice);
  }

  if (maxPrice) {
    whereClause += ' AND p.price <= ?';
    params.push(maxPrice);
  }

  // Attributes filter
  if (attributes && Object.keys(attributes).length > 0) {
    for (const [attrName, attrValue] of Object.entries(attributes)) {
      whereClause += ` AND p.id IN (
        SELECT pav.product_id 
        FROM product_attribute_values pav 
        JOIN product_attributes pa ON pav.attribute_id = pa.id 
        WHERE pa.name = ? AND pav.value = ?
      )`;
      params.push(attrName, attrValue);
    }
  }

  // Determine sort order
  let orderClause;
  switch (sortBy) {
    case 'price_low':
      orderClause = 'ORDER BY p.price ASC';
      break;
      case 'price_high':
        orderClause = 'ORDER BY p.price DESC';
        break;
      case 'newest':
        orderClause = 'ORDER BY p.created_at DESC';
        break;
      case 'rating':
        orderClause = 'ORDER BY p.average_rating DESC, p.review_count DESC';
        break;
      case 'popular':
        orderClause = 'ORDER BY p.view_count DESC, p.purchase_count DESC';
        break;
      case 'name':
        orderClause = 'ORDER BY p.name ASC';
        break;
      case 'relevance':
      default:
        if (query && query.trim()) {
          orderClause = `ORDER BY 
            MATCH(p.name, p.description, p.short_description, p.search_keywords, p.tags) 
            AGAINST (?) DESC, 
            p.featured DESC, 
            p.average_rating DESC`;
          params.push(query.trim());
        } else {
          orderClause = 'ORDER BY p.featured DESC, p.average_rating DESC, p.created_at DESC';
        }
        break;
    }
  
    const offset = (page - 1) * limit;
  
    // Main search query
    const searchQuery = `
      SELECT 
        p.id,
        p.uuid,
        p.name,
        p.slug,
        p.description,
        p.short_description,
        p.sku,
        p.price,
        p.compare_price,
        p.brand,
        p.type,
        p.status,
        p.featured,
        p.average_rating,
        p.review_count,
        p.created_at,
        p.updated_at,
        COALESCE(i.quantity, 0) as stock_quantity,
        COALESCE(i.reserved_quantity, 0) as reserved_quantity,
        GROUP_CONCAT(DISTINCT c.name ORDER BY c.name SEPARATOR ',') as categories,
        GROUP_CONCAT(DISTINCT pi.image_url ORDER BY pi.sort_order SEPARATOR ',') as images
      FROM products p
      LEFT JOIN inventory i ON p.id = i.product_id AND i.variation_id IS NULL
      LEFT JOIN product_categories pc ON p.id = pc.product_id
      LEFT JOIN categories c ON pc.category_id = c.id
      LEFT JOIN product_images pi ON p.id = pi.product_id
      ${whereClause}
      GROUP BY p.id, p.uuid, p.name, p.slug, p.description, p.short_description, p.sku, 
               p.price, p.compare_price, p.brand, p.type, p.status, p.featured, 
               p.average_rating, p.review_count, p.created_at, p.updated_at, 
               i.quantity, i.reserved_quantity
      ${orderClause}
      LIMIT ? OFFSET ?
    `;
  
    const products = await executeQuery(searchQuery, [...params, parseInt(limit), parseInt(offset)]);
  
    // Get total count for pagination
    const countQuery = `
      SELECT COUNT(DISTINCT p.id) as total
      FROM products p
      LEFT JOIN product_categories pc ON p.id = pc.product_id
      ${whereClause}
    `;
    
    // Remove the relevance ordering parameters for count query
    let countParams = params;
    if (sortBy === 'relevance' && query && query.trim()) {
      countParams = params.slice(0, -1); // Remove the last query parameter used for ordering
    }
    
    const countResult = await executeQuery(countQuery, countParams);
    const totalCount = countResult[0].total;
    const totalPages = Math.ceil(totalCount / limit);
  
    return {
      products,
      pagination: {
        page: parseInt(page),
        limit: parseInt(limit),
        totalCount,
        totalPages,
        hasNextPage: page < totalPages,
        hasPreviousPage: page > 1
      }
    };
  };
  
  // Pagination utility function
  const paginate = async (table, filters = {}, options = {}) => {
    const { 
      columns = '*', 
      sortBy = 'id', 
      sortOrder = 'DESC', 
      page = 1, 
      limit = 10,
      joins = ''
    } = options;
    
    const offset = (page - 1) * limit;
    
    const { whereClause, params } = buildWhereClause(filters);
    const orderClause = buildOrderClause(sortBy, sortOrder);
    const limitClause = buildLimitClause(limit, offset);
    
    // Get data
    const dataQuery = `SELECT ${columns} FROM ${table} ${joins} ${whereClause} ${orderClause} ${limitClause}`;
    const data = await executeQuery(dataQuery, params);
    
    // Get total count
    const countQuery = `SELECT COUNT(*) as count FROM ${table} ${joins} ${whereClause}`;
    const countResult = await executeQuery(countQuery, params);
    const totalCount = countResult[0].count;
    const totalPages = Math.ceil(totalCount / limit);
    
    return {
      data,
      pagination: {
        page: parseInt(page),
        limit: parseInt(limit),
        totalCount,
        totalPages,
        hasNextPage: page < totalPages,
        hasPreviousPage: page > 1
      }
    };
  };

module.exports = {
  connectDatabase,
  getPool,
  executeQuery,
  executeTransaction,
  findById,
  findByUuid,
  findOne,
  findMany,
  count,
  create,
  update,
  remove,
  softDelete,
  buildWhereClause,
  buildOrderClause,
  buildLimitClause,
  disconnect,
  searchProducts,
  paginate
};