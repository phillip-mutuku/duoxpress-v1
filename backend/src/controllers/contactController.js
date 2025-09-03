const { body, validationResult } = require('express-validator');
const logger = require('../utils/logger');
const { executeQuery } = require('../config/database');
const { sendAdminNotification } = require('../services/emailService');
const rateLimit = require('express-rate-limit');

/**
 * Contact Controller
 * Handles contact form submissions and admin notifications
 */

// Rate limiting for contact form (prevent spam)
const contactRateLimit = rateLimit({
  windowMs: 15 * 60 * 1000, // 15 minutes
  max: 3, // Maximum 3 submissions per 15 minutes per IP
  message: {
    error: 'Too many contact form submissions. Please try again later.',
    code: 'RATE_LIMIT_EXCEEDED'
  },
  standardHeaders: true,
  legacyHeaders: false
});

// Validation rules for contact form
const contactValidationRules = () => {
  return [
    body('firstName')
      .trim()
      .isLength({ min: 2, max: 50 })
      .withMessage('First name must be between 2 and 50 characters')
      .matches(/^[a-zA-Z\s]+$/)
      .withMessage('First name can only contain letters and spaces'),
    
    body('lastName')
      .trim()
      .isLength({ min: 2, max: 50 })
      .withMessage('Last name must be between 2 and 50 characters')
      .matches(/^[a-zA-Z\s]+$/)
      .withMessage('Last name can only contain letters and spaces'),
    
    body('email')
      .isEmail()
      .normalizeEmail()
      .withMessage('Please provide a valid email address'),
    
    body('description')
      .trim()
      .isLength({ min: 10, max: 1000 })
      .withMessage('Message must be between 10 and 1000 characters'),
    
    body('phone')
      .optional({ nullable: true, checkFalsy: true })
      .trim()
      .matches(/^[\+]?[\d\s\-\(\)\.]{7,20}$/)
      .withMessage('Please provide a valid phone number'),
    
    body('subject')
      .optional()
      .trim()
      .isLength({ max: 100 })
      .withMessage('Subject must not exceed 100 characters')
  ];
};

// Submit contact form
const submitContactForm = async (req, res) => {
  try {
    // Check for validation errors
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      return res.status(400).json({
        success: false,
        message: 'Validation failed',
        errors: errors.array()
      });
    }

    const { firstName, lastName, email, description, phone, subject } = req.body;
    
    // Get client IP for tracking
    const clientIp = req.ip || req.connection.remoteAddress;
    const userAgent = req.get('User-Agent') || '';

    // Insert message into database
    const insertQuery = `
      INSERT INTO messages (
        first_name, last_name, email, phone, subject, message, 
        ip_address, user_agent, status, priority, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `;

    const insertValues = [
      firstName,
      lastName,
      email,
      phone || null,
      subject || 'General Inquiry',
      description,
      clientIp,
      userAgent,
      'unread',
      'normal',
      new Date()
    ];

    const result = await executeQuery(insertQuery, insertValues);
    const messageId = result.insertId;

    // Log the contact form submission
    logger.info('Contact form submitted:', {
      messageId,
      email,
      firstName,
      lastName,
      ip: clientIp
    });

    // Send notification to admin
    try {
      await sendContactNotificationToAdmin({
        messageId,
        firstName,
        lastName,
        email,
        phone,
        subject: subject || 'General Inquiry',
        message: description,
        submittedAt: new Date().toLocaleString()
      });
    } catch (emailError) {
      logger.error('Failed to send admin notification:', emailError);
      // Don't fail the request if email fails
    }

    // Send success response
    res.status(201).json({
      success: true,
      message: 'Your message has been sent successfully. We will get back to you soon!',
      data: {
        messageId,
        submittedAt: new Date().toISOString()
      }
    });

  } catch (error) {
    logger.error('Contact form submission error:', error);
    res.status(500).json({
      success: false,
      message: 'Failed to send message. Please try again later.',
      error: process.env.NODE_ENV === 'development' ? error.message : undefined
    });
  }
};

// Send notification to admin about new contact message
const sendContactNotificationToAdmin = async (messageData) => {
  const {
    messageId,
    firstName,
    lastName,
    email,
    phone,
    subject,
    message,
    submittedAt
  } = messageData;

  const subject_line = `New Contact Message from ${firstName} ${lastName} - DUOXPRESS`;
  
  const htmlMessage = `
    <div style="max-width: 600px; margin: 0 auto; font-family: 'Segoe UI', Tahoma, Geneva, Verdana, sans-serif; background-color: #f8fafc;">
      <!-- Header -->
      <div style="background: linear-gradient(135deg, #1e3a8a 0%, #3b82f6 100%); color: white; padding: 30px 20px; text-align: center;">
        <h1 style="margin: 0; font-size: 24px; font-weight: 600;">DUOXPRESS</h1>
        <p style="margin: 10px 0 0 0; opacity: 0.9; font-size: 16px;">New Contact Message Received</p>
      </div>

      <!-- Content -->
      <div style="background-color: white; padding: 30px; border-left: 4px solid #a3e635;">
        <h2 style="color: #1e3a8a; margin: 0 0 20px 0; font-size: 20px;">Message Details</h2>
        
        <!-- Customer Info -->
        <div style="background-color: #f1f5f9; padding: 20px; border-radius: 8px; margin-bottom: 20px;">
          <h3 style="color: #334155; margin: 0 0 15px 0; font-size: 16px; font-weight: 600;">Customer Information</h3>
          <table style="width: 100%; border-spacing: 0;">
            <tr>
              <td style="padding: 8px 0; color: #64748b; font-weight: 500; width: 120px;">Name:</td>
              <td style="padding: 8px 0; color: #1e293b; font-weight: 600;">${firstName} ${lastName}</td>
            </tr>
            <tr>
              <td style="padding: 8px 0; color: #64748b; font-weight: 500;">Email:</td>
              <td style="padding: 8px 0;">
                <a href="mailto:${email}" style="color: #1e3a8a; text-decoration: none; font-weight: 600;">${email}</a>
              </td>
            </tr>
            ${phone ? `
            <tr>
              <td style="padding: 8px 0; color: #64748b; font-weight: 500;">Phone:</td>
              <td style="padding: 8px 0;">
                <a href="tel:${phone}" style="color: #1e3a8a; text-decoration: none; font-weight: 600;">${phone}</a>
              </td>
            </tr>
            ` : ''}
            <tr>
              <td style="padding: 8px 0; color: #64748b; font-weight: 500;">Subject:</td>
              <td style="padding: 8px 0; color: #1e293b; font-weight: 600;">${subject}</td>
            </tr>
            <tr>
              <td style="padding: 8px 0; color: #64748b; font-weight: 500;">Submitted:</td>
              <td style="padding: 8px 0; color: #1e293b; font-weight: 600;">${submittedAt}</td>
            </tr>
          </table>
        </div>

        <!-- Message Content -->
        <div style="background-color: #fefefe; border: 2px solid #e2e8f0; border-radius: 8px; padding: 20px; margin-bottom: 25px;">
          <h3 style="color: #334155; margin: 0 0 15px 0; font-size: 16px; font-weight: 600;">Message</h3>
          <div style="color: #1e293b; line-height: 1.6; font-size: 15px; white-space: pre-wrap;">${message}</div>
        </div>

        <!-- Action Buttons -->
        <div style="text-align: center; margin: 30px 0;">
          <a href="mailto:${email}?subject=Re: ${encodeURIComponent(subject)}" 
             style="background: linear-gradient(135deg, #1e3a8a 0%, #3b82f6 100%); color: white; padding: 12px 25px; text-decoration: none; border-radius: 6px; font-weight: 600; margin: 0 10px; display: inline-block;">
            Reply to Customer
          </a>
          <a href="${process.env.ADMIN_URL || process.env.FRONTEND_URL}/admin/messages/${messageId}" 
             style="background: linear-gradient(135deg, #a3e635 0%, #84cc16 100%); color: #1e293b; padding: 12px 25px; text-decoration: none; border-radius: 6px; font-weight: 600; margin: 0 10px; display: inline-block;">
            View in Admin Panel
          </a>
        </div>
      </div>

      <!-- Footer -->
      <div style="background-color: #f1f5f9; padding: 20px; text-align: center; border-top: 1px solid #e2e8f0;">
        <p style="margin: 0; color: #64748b; font-size: 14px;">
          This notification was sent from DUOXPRESS Contact System<br>
          Message ID: #${messageId}
        </p>
      </div>
    </div>
  `;

  return await sendAdminNotification(subject_line, htmlMessage, 'normal');
};

// Get all contact messages (admin only)
const getContactMessages = async (req, res) => {
  try {
    const { 
      page = 1, 
      limit = 20, 
      status = 'all', 
      priority = 'all',
      search = '',
      sortBy = 'created_at',
      sortOrder = 'DESC'
    } = req.query;

    const offset = (parseInt(page) - 1) * parseInt(limit);
    
    // Build WHERE clause
    let whereConditions = [];
    let queryParams = [];

    if (status !== 'all') {
      whereConditions.push('status = ?');
      queryParams.push(status);
    }

    if (priority !== 'all') {
      whereConditions.push('priority = ?');
      queryParams.push(priority);
    }

    if (search) {
      whereConditions.push('(first_name LIKE ? OR last_name LIKE ? OR email LIKE ? OR subject LIKE ? OR message LIKE ?)');
      const searchTerm = `%${search}%`;
      queryParams.push(searchTerm, searchTerm, searchTerm, searchTerm, searchTerm);
    }

    const whereClause = whereConditions.length > 0 ? `WHERE ${whereConditions.join(' AND ')}` : '';
    
    // Validate sort parameters
    const validSortColumns = ['created_at', 'first_name', 'last_name', 'email', 'status', 'priority'];
    const validSortOrders = ['ASC', 'DESC'];
    
    const safeSortBy = validSortColumns.includes(sortBy) ? sortBy : 'created_at';
    const safeSortOrder = validSortOrders.includes(sortOrder.toUpperCase()) ? sortOrder.toUpperCase() : 'DESC';

    // Get total count
    const countQuery = `SELECT COUNT(*) as total FROM messages ${whereClause}`;
    const countResult = await executeQuery(countQuery, queryParams);
    const totalMessages = countResult[0].total;

    // Get messages with pagination
    const messagesQuery = `
      SELECT 
        id,
        first_name,
        last_name,
        email,
        phone,
        subject,
        message,
        status,
        priority,
        ip_address,
        created_at,
        updated_at
      FROM messages 
      ${whereClause}
      ORDER BY ${safeSortBy} ${safeSortOrder}
      LIMIT ? OFFSET ?
    `;

    queryParams.push(parseInt(limit), offset);
    const messages = await executeQuery(messagesQuery, queryParams);

    const totalPages = Math.ceil(totalMessages / parseInt(limit));

    res.json({
      success: true,
      data: {
        messages,
        pagination: {
          currentPage: parseInt(page),
          totalPages,
          totalMessages,
          hasNextPage: parseInt(page) < totalPages,
          hasPrevPage: parseInt(page) > 1
        }
      }
    });

  } catch (error) {
    logger.error('Get contact messages error:', error);
    res.status(500).json({
      success: false,
      message: 'Failed to retrieve contact messages'
    });
  }
};

// Get single contact message (admin only)
const getContactMessage = async (req, res) => {
  try {
    const { id } = req.params;

    const message = await executeQuery(
      'SELECT * FROM messages WHERE id = ?',
      [id]
    );

    if (message.length === 0) {
      return res.status(404).json({
        success: false,
        message: 'Contact message not found'
      });
    }

    res.json({
      success: true,
      data: message[0]
    });

  } catch (error) {
    logger.error('Get contact message error:', error);
    res.status(500).json({
      success: false,
      message: 'Failed to retrieve contact message'
    });
  }
};

// Update message status (admin only)
const updateMessageStatus = async (req, res) => {
  try {
    const { id } = req.params;
    const { status, priority, notes } = req.body;

    // Validate status and priority
    const validStatuses = ['unread', 'read', 'replied', 'resolved', 'archived'];
    const validPriorities = ['low', 'normal', 'high', 'urgent'];

    if (status && !validStatuses.includes(status)) {
      return res.status(400).json({
        success: false,
        message: 'Invalid status value'
      });
    }

    if (priority && !validPriorities.includes(priority)) {
      return res.status(400).json({
        success: false,
        message: 'Invalid priority value'
      });
    }

    // Build update query
    let updateFields = [];
    let updateValues = [];

    if (status) {
      updateFields.push('status = ?');
      updateValues.push(status);
    }

    if (priority) {
      updateFields.push('priority = ?');
      updateValues.push(priority);
    }

    if (notes !== undefined) {
      updateFields.push('admin_notes = ?');
      updateValues.push(notes);
    }

    updateFields.push('updated_at = ?');
    updateValues.push(new Date());

    updateValues.push(id);

    const updateQuery = `
      UPDATE messages 
      SET ${updateFields.join(', ')}
      WHERE id = ?
    `;

    const result = await executeQuery(updateQuery, updateValues);

    if (result.affectedRows === 0) {
      return res.status(404).json({
        success: false,
        message: 'Contact message not found'
      });
    }

    logger.info('Contact message updated:', {
      messageId: id,
      status,
      priority,
      updatedBy: req.user?.id
    });

    res.json({
      success: true,
      message: 'Message updated successfully'
    });

  } catch (error) {
    logger.error('Update message status error:', error);
    res.status(500).json({
      success: false,
      message: 'Failed to update message status'
    });
  }
};

// Delete contact message (admin only)
const deleteContactMessage = async (req, res) => {
  try {
    const { id } = req.params;

    const result = await executeQuery(
      'DELETE FROM messages WHERE id = ?',
      [id]
    );

    if (result.affectedRows === 0) {
      return res.status(404).json({
        success: false,
        message: 'Contact message not found'
      });
    }

    logger.info('Contact message deleted:', {
      messageId: id,
      deletedBy: req.user?.id
    });

    res.json({
      success: true,
      message: 'Message deleted successfully'
    });

  } catch (error) {
    logger.error('Delete contact message error:', error);
    res.status(500).json({
      success: false,
      message: 'Failed to delete message'
    });
  }
};

// Get contact statistics (admin only)
const getContactStats = async (req, res) => {
  try {
    const stats = await executeQuery(`
      SELECT 
        COUNT(*) as total_messages,
        SUM(CASE WHEN status = 'unread' THEN 1 ELSE 0 END) as unread_count,
        SUM(CASE WHEN status = 'read' THEN 1 ELSE 0 END) as read_count,
        SUM(CASE WHEN status = 'replied' THEN 1 ELSE 0 END) as replied_count,
        SUM(CASE WHEN status = 'resolved' THEN 1 ELSE 0 END) as resolved_count,
        SUM(CASE WHEN priority = 'high' OR priority = 'urgent' THEN 1 ELSE 0 END) as high_priority_count,
        SUM(CASE WHEN created_at >= DATE_SUB(NOW(), INTERVAL 7 DAY) THEN 1 ELSE 0 END) as messages_this_week,
        SUM(CASE WHEN created_at >= DATE_SUB(NOW(), INTERVAL 30 DAY) THEN 1 ELSE 0 END) as messages_this_month
      FROM messages
    `);

    res.json({
      success: true,
      data: stats[0]
    });

  } catch (error) {
    logger.error('Get contact stats error:', error);
    res.status(500).json({
      success: false,
      message: 'Failed to retrieve contact statistics'
    });
  }
};

module.exports = {
  contactRateLimit,
  contactValidationRules,
  submitContactForm,
  getContactMessages,
  getContactMessage,
  updateMessageStatus,
  deleteContactMessage,
  getContactStats
};