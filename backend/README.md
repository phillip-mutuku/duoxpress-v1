# E-commerce Backend API

Production-ready e-commerce backend built with Node.js, Express.js, MySQL, and Redis.

## Features

- **Authentication & Authorization** - JWT-based auth with role management
- **Product Management** - Complete CRUD with variations, categories, inventory
- **Order Processing** - Full order lifecycle with payment integration
- **Shopping Cart & Wishlist** - Real-time cart management and wishlist features
- **Review System** - Product reviews with moderation and rating analytics
- **Admin Dashboard** - Comprehensive admin panel with analytics
- **Payment Integration** - Stripe integration with webhooks
- **Email Services** - Automated email notifications
- **File Uploads** - Cloudinary integration for image management
- **Caching** - Redis for performance optimization
- **Security** - Rate limiting, input validation, SQL injection prevention

## Quick Start

### Prerequisites

- Node.js 16+
- MySQL 8.0+
- Redis 6.0+

### Installation

1. Clone and install dependencies:
```bash
git clone <your-repo>
cd ecommerce-backend
npm install
```

2. Environment setup:
```bash
cp .env.example .env
# Edit .env with your configuration
```

3. Database setup:
```bash
# Import the database schema
mysql -u root -p < database-schema.sql

# Run migrations
npm run migrate
```

4. Start development server:
```bash
npm run dev
```

### Docker Setup

```bash
# Start all services
docker-compose up -d

# Development with hot reload
docker-compose -f docker-compose.yml -f docker-compose.dev.yml up
```

## API Documentation

- **Swagger UI**: `http://localhost:3000/api-docs`
- **Health Check**: `http://localhost:3000/health`

## Environment Variables

| Variable | Description | Default |
|----------|-------------|---------|
| `NODE_ENV` | Environment | development |
| `PORT` | Server port | 3000 |
| `DB_HOST` | MySQL host | localhost |
| `DB_NAME` | Database name | ecommerce_db |
| `REDIS_HOST` | Redis host | localhost |
| `JWT_SECRET` | JWT secret key | required |
| `STRIPE_SECRET_KEY` | Stripe secret | required |
| `CLOUDINARY_CLOUD_NAME` | Cloudinary name | required |

## API Endpoints

### Authentication
- `POST /api/auth/register` - User registration
- `POST /api/auth/login` - User login
- `GET /api/auth/profile` - Get profile
- `POST /api/auth/logout` - Logout

### Products
- `GET /api/products` - List products
- `GET /api/products/:id` - Get product
- `GET /api/products/search` - Search products
- `GET /api/products/trending` - Trending products

### Orders
- `POST /api/orders` - Create order
- `GET /api/orders` - List user orders
- `PUT /api/orders/:id/cancel` - Cancel order

### Cart & Wishlist
- `GET /api/cart` - Get cart
- `POST /api/cart/add` - Add to cart
- `GET /api/wishlist` - Get wishlist
- `POST /api/wishlist/add` - Add to wishlist

### Admin
- `GET /api/admin/dashboard/overview` - Dashboard stats
- `GET /api/admin/products/analytics` - Product analytics
- `POST /api/admin/products/create` - Create product

## Database Schema

### Core Tables
- `users` - User accounts and authentication
- `products` - Product catalog with variations
- `categories` - Hierarchical product categories
- `orders` - Order processing and tracking
- `cart_items` - Shopping cart management
- `reviews` - Product reviews and ratings
- `inventory` - Stock management

## Testing

```bash
# Run all tests
npm test

# Run with coverage
npm run test:coverage

# Watch mode
npm run test:watch
```

## Deployment

### Production Build
```bash
npm run build
npm start
```

### Docker Production
```bash
docker-compose -f docker-compose.yml -f docker-compose.prod.yml up -d
```

## Performance

- **Redis Caching** - Product data, user sessions, analytics
- **Database Indexing** - Optimized queries and indexes
- **Connection Pooling** - MySQL connection management
- **Rate Limiting** - API endpoint protection
- **Compression** - Response compression

## Security

- **JWT Authentication** - Secure token-based auth
- **Input Validation** - Joi schema validation
- **SQL Injection Prevention** - Parameterized queries
- **XSS Protection** - Input sanitization
- **Rate Limiting** - Request throttling
- **CORS Configuration** - Cross-origin protection

## Monitoring

- **Health Checks** - `/health` endpoint
- **Request Logging** - Winston logger
- **Error Tracking** - Comprehensive error handling
- **Performance Metrics** - Response time tracking

## Contributing

1. Fork the repository
2. Create feature branch
3. Commit changes
4. Push to branch
5. Create Pull Request

## License

MIT License