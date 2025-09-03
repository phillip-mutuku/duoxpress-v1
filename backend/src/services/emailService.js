const nodemailer = require('nodemailer');
const logger = require('../utils/logger');
const { findOne, executeQuery } = require('../config/database');

/**
 * Email Service
 * Handles all email communications including templates and sending
 */

// Create email transporter
const createTransporter = () => {
  const config = {
    host: process.env.EMAIL_HOST || 'mail.duoxpress.store',
    port: parseInt(process.env.EMAIL_PORT) || 587,
    secure: false,
    auth: {
      user: process.env.EMAIL_USER || 'no-reply@duoxpress.store',
      pass: process.env.EMAIL_PASS || 'DuoXpress@2025'
    },
    tls: {
      rejectUnauthorized: false 
    }
  };

  // For development, you might want to use a test service like Ethereal
  if (process.env.NODE_ENV === 'development' && process.env.EMAIL_TEST_MODE === 'true') {
    config.host = 'smtp.ethereal.email';
    config.port = 587;
    config.secure = false;
    delete config.service;
  }

  return nodemailer.createTransporter(config);
};

// Get email template from database
const getEmailTemplate = async (templateName) => {
  try {
    const template = await findOne('email_templates', { 
      name: templateName, 
      is_active: true 
    });

    if (!template) {
      throw new Error(`Email template '${templateName}' not found`);
    }

    return template;
  } catch (error) {
    logger.error('Get email template error:', error);
    throw error;
  }
};

// Replace template variables
const replaceTemplateVariables = (template, variables) => {
  let subject = template.subject;
  let body = template.body;

  Object.keys(variables).forEach(key => {
    const placeholder = `{{${key}}}`;
    const value = variables[key] || '';
    
    subject = subject.replace(new RegExp(placeholder, 'g'), value);
    body = body.replace(new RegExp(placeholder, 'g'), value);
  });

  return { subject, body };
};

// Send email with template
const sendTemplateEmail = async (templateName, toEmail, variables = {}, attachments = []) => {
  try {
    const template = await getEmailTemplate(templateName);
    const { subject, body } = replaceTemplateVariables(template, variables);

    const transporter = createTransporter();

    const mailOptions = {
      from: process.env.EMAIL_FROM || process.env.EMAIL_USER,
      to: toEmail,
      subject,
      html: body,
      attachments
    };

    const result = await transporter.sendMail(mailOptions);

    logger.logEmail('template_email_sent', toEmail, subject, true, {
      templateName,
      messageId: result.messageId
    });

    return {
      success: true,
      messageId: result.messageId,
      templateName
    };

  } catch (error) {
    logger.logEmail('template_email_failed', toEmail, templateName, false, {
      error: error.message
    });
    throw new Error(`Failed to send ${templateName} email: ${error.message}`);
  }
};

// Send plain email
const sendEmail = async (toEmail, subject, htmlContent, textContent = null, attachments = []) => {
  try {
    const transporter = createTransporter();

    const mailOptions = {
      from: process.env.EMAIL_FROM || process.env.EMAIL_USER,
      to: toEmail,
      subject,
      html: htmlContent,
      text: textContent,
      attachments
    };

    const result = await transporter.sendMail(mailOptions);

    logger.logEmail('email_sent', toEmail, subject, true, {
      messageId: result.messageId
    });

    return {
      success: true,
      messageId: result.messageId
    };

  } catch (error) {
    logger.logEmail('email_failed', toEmail, subject, false, {
      error: error.message
    });
    throw new Error(`Failed to send email: ${error.message}`);
  }
};

// Send welcome email
const sendWelcomeEmail = async (toEmail, firstName) => {
  const variables = {
    firstName,
    loginUrl: `${process.env.FRONTEND_URL}/login`,
    supportEmail: process.env.EMAIL_FROM
  };

  return await sendTemplateEmail('welcome', toEmail, variables);
};

// Send email verification
const sendVerificationEmail = async (toEmail, token, firstName) => {
  const verificationUrl = `${process.env.FRONTEND_URL}/verify-email/${token}`;
  
  const variables = {
    firstName,
    verificationUrl,
    supportEmail: process.env.EMAIL_FROM
  };

  return await sendTemplateEmail('email_verification', toEmail, variables);
};

// Send password reset email
const sendPasswordResetEmail = async (toEmail, token, firstName) => {
  const resetUrl = `${process.env.FRONTEND_URL}/reset-password?token=${token}`;
  
  const variables = {
    firstName,
    resetUrl,
    supportEmail: process.env.EMAIL_FROM,
    expiryTime: '15 minutes'
  };

  return await sendTemplateEmail('password_reset', toEmail, variables);
};

// Send order confirmation email
const sendOrderConfirmation = async (toEmail, firstName, orderDetails) => {
  const { 
    orderNumber, 
    items, 
    subtotal, 
    taxAmount, 
    shippingAmount, 
    discountAmount, 
    totalAmount,
    billingAddress,
    shippingAddress 
  } = orderDetails;

  // Generate items HTML
  const itemsHtml = items.map(item => `
    <tr>
      <td style="padding: 10px; border-bottom: 1px solid #eee;">
        ${item.product_name}
        ${item.variation_id ? ' (Variation)' : ''}
      </td>
      <td style="padding: 10px; border-bottom: 1px solid #eee; text-align: center;">
        ${item.quantity}
      </td>
      <td style="padding: 10px; border-bottom: 1px solid #eee; text-align: right;">
        $${item.price.toFixed(2)}
      </td>
      <td style="padding: 10px; border-bottom: 1px solid #eee; text-align: right;">
        $${item.total.toFixed(2)}
      </td>
    </tr>
  `).join('');

  const variables = {
    firstName,
    orderNumber,
    orderUrl: `${process.env.FRONTEND_URL}/orders/${orderNumber}`,
    itemsHtml,
    subtotal: subtotal.toFixed(2),
    taxAmount: taxAmount.toFixed(2),
    shippingAmount: shippingAmount.toFixed(2),
    discountAmount: discountAmount.toFixed(2),
    totalAmount: totalAmount.toFixed(2),
    billingAddress: formatAddress(billingAddress),
    shippingAddress: formatAddress(shippingAddress),
    supportEmail: process.env.EMAIL_FROM
  };

  return await sendTemplateEmail('order_confirmation', toEmail, variables);
};

// Send shipping notification
const sendShippingNotification = async (toEmail, firstName, orderDetails) => {
  const { orderNumber, trackingNumber } = orderDetails;

  const variables = {
    firstName,
    orderNumber,
    trackingNumber: trackingNumber || 'Will be provided separately',
    trackingUrl: trackingNumber ? `https://tracking.example.com/${trackingNumber}` : '#',
    orderUrl: `${process.env.FRONTEND_URL}/orders/${orderNumber}`,
    supportEmail: process.env.EMAIL_FROM
  };

  return await sendTemplateEmail('shipping_notification', toEmail, variables);
};

// Send delivery notification
const sendDeliveryNotification = async (toEmail, firstName, orderDetails) => {
  const { orderNumber } = orderDetails;

  const variables = {
    firstName,
    orderNumber,
    orderUrl: `${process.env.FRONTEND_URL}/orders/${orderNumber}`,
    reviewUrl: `${process.env.FRONTEND_URL}/orders/${orderNumber}/review`,
    supportEmail: process.env.EMAIL_FROM
  };

  return await sendTemplateEmail('delivery_notification', toEmail, variables);
};

// Send order cancellation email
const sendOrderCancellation = async (toEmail, firstName, orderDetails) => {
  const { orderNumber, totalAmount } = orderDetails;

  const variables = {
    firstName,
    orderNumber,
    refundAmount: totalAmount.toFixed(2),
    refundTime: '3-5 business days',
    supportEmail: process.env.EMAIL_FROM
  };

  return await sendTemplateEmail('order_cancellation', toEmail, variables);
};

// Send low stock alert to admin
const sendLowStockAlert = async (products) => {
  const adminEmails = await executeQuery(
    'SELECT email FROM users WHERE role = "admin" AND is_active = true'
  );

  if (adminEmails.length === 0) {
    logger.warn('No admin emails found for low stock alert');
    return;
  }

  const productList = products.map(product => `
    <tr>
      <td style="padding: 8px; border: 1px solid #ddd;">${product.name}</td>
      <td style="padding: 8px; border: 1px solid #ddd;">${product.sku}</td>
      <td style="padding: 8px; border: 1px solid #ddd; text-align: center;">${product.current_stock}</td>
      <td style="padding: 8px; border: 1px solid #ddd; text-align: center;">${product.reorder_point}</td>
    </tr>
  `).join('');

  const htmlContent = `
    <h2>Low Stock Alert</h2>
    <p>The following products are running low on stock:</p>
    <table style="border-collapse: collapse; width: 100%;">
      <thead>
        <tr style="background-color: #f5f5f5;">
          <th style="padding: 10px; border: 1px solid #ddd;">Product Name</th>
          <th style="padding: 10px; border: 1px solid #ddd;">SKU</th>
          <th style="padding: 10px; border: 1px solid #ddd;">Current Stock</th>
          <th style="padding: 10px; border: 1px solid #ddd;">Reorder Point</th>
        </tr>
      </thead>
      <tbody>
        ${productList}
      </tbody>
    </table>
    <p>Please review and restock these items as needed.</p>
  `;

  const promises = adminEmails.map(admin => 
    sendEmail(admin.email, 'Low Stock Alert', htmlContent)
  );

  return await Promise.allSettled(promises);
};

// Send promotional email
const sendPromotionalEmail = async (toEmail, firstName, promotion) => {
  const variables = {
    firstName,
    promotionTitle: promotion.title,
    promotionDescription: promotion.description,
    discountCode: promotion.code,
    discountAmount: promotion.discount,
    expiryDate: promotion.expiryDate,
    shopUrl: `${process.env.FRONTEND_URL}/products`,
    unsubscribeUrl: `${process.env.FRONTEND_URL}/unsubscribe?email=${encodeURIComponent(toEmail)}`,
    supportEmail: process.env.EMAIL_FROM
  };

  return await sendTemplateEmail('promotional', toEmail, variables);
};

// Send bulk emails (with rate limiting)
const sendBulkEmails = async (emails, subject, htmlContent, delay = 1000) => {
  const results = [];
  
  for (let i = 0; i < emails.length; i++) {
    try {
      const result = await sendEmail(emails[i], subject, htmlContent);
      results.push({ email: emails[i], success: true, messageId: result.messageId });
      
      // Add delay to prevent rate limiting
      if (i < emails.length - 1) {
        await new Promise(resolve => setTimeout(resolve, delay));
      }
    } catch (error) {
      results.push({ email: emails[i], success: false, error: error.message });
    }
  }

  logger.info('Bulk email sending completed:', {
    total: emails.length,
    successful: results.filter(r => r.success).length,
    failed: results.filter(r => !r.success).length
  });

  return results;
};

// Send newsletter
const sendNewsletter = async (subscribers, newsletter) => {
  const { subject, content, unsubscribeFooter = true } = newsletter;

  let htmlContent = content;
  
  if (unsubscribeFooter) {
    htmlContent += `
      <hr style="margin: 30px 0; border: none; border-top: 1px solid #eee;">
      <p style="font-size: 12px; color: #666; text-align: center;">
        You received this email because you subscribed to our newsletter.
        <a href="{{unsubscribeUrl}}" style="color: #666;">Unsubscribe</a>
      </p>
    `;
  }

  const emailPromises = subscribers.map(subscriber => {
    const personalizedContent = htmlContent.replace(
      '{{unsubscribeUrl}}',
      `${process.env.FRONTEND_URL}/unsubscribe?email=${encodeURIComponent(subscriber.email)}`
    );
    
    return sendEmail(subscriber.email, subject, personalizedContent);
  });

  return await Promise.allSettled(emailPromises);
};

// Test email configuration
const testEmailConfiguration = async () => {
  try {
    const transporter = createTransporter();
    await transporter.verify();
    
    logger.info('Email configuration test successful');
    return { success: true, message: 'Email configuration is valid' };
  } catch (error) {
    logger.error('Email configuration test failed:', error);
    return { success: false, error: error.message };
  }
};

// Format address for email display
const formatAddress = (address) => {
  const lines = [
    `${address.firstName} ${address.lastName}`,
    address.company,
    address.addressLine1,
    address.addressLine2,
    `${address.city}, ${address.state} ${address.postalCode}`,
    address.country
  ].filter(Boolean);

  return lines.join('<br>');
};

// Send admin notification
const sendAdminNotification = async (subject, message, priority = 'normal') => {
  try {
    const adminEmails = await executeQuery(
      'SELECT email FROM users WHERE role = "admin" AND is_active = true'
    );

    if (adminEmails.length === 0) {
      logger.warn('No admin emails found for notification');
      return;
    }

    const htmlContent = `
      <div style="max-width: 600px; margin: 0 auto; font-family: Arial, sans-serif;">
        <div style="background-color: ${priority === 'high' ? '#ff4444' : '#007cba'}; color: white; padding: 20px;">
          <h2 style="margin: 0;">${subject}</h2>
          ${priority === 'high' ? '<p style="margin: 5px 0 0 0; font-weight: bold;">HIGH PRIORITY</p>' : ''}
        </div>
        <div style="padding: 20px; background-color: #f9f9f9;">
          ${message}
        </div>
        <div style="padding: 10px 20px; font-size: 12px; color: #666;">
          Sent at: ${new Date().toLocaleString()}
        </div>
      </div>
    `;

    const promises = adminEmails.map(admin => 
      sendEmail(admin.email, `[Admin] ${subject}`, htmlContent)
    );

    return await Promise.allSettled(promises);
  } catch (error) {
    logger.error('Send admin notification failed:', error);
    throw error;
  }
};

// Send admin welcome email with temporary password
const sendAdminWelcomeEmail = async (toEmail, firstName, adminDetails) => {
  const { username, temporaryPassword, loginUrl, createdBy } = adminDetails;

  const htmlContent = `
    <div style="max-width: 600px; margin: 0 auto; font-family: Arial, sans-serif; line-height: 1.6;">
      <div style="background: linear-gradient(135deg, #667eea 0%, #764ba2 100%); color: white; padding: 30px; text-align: center;">
        <h1 style="margin: 0; font-size: 28px;">Welcome to DuoXpress Admin</h1>
        <p style="margin: 10px 0 0 0; font-size: 16px; opacity: 0.9;">You've been granted admin access</p>
      </div>
      
      <div style="padding: 40px 30px; background-color: #f8f9fa;">
        <h2 style="color: #333; margin-bottom: 20px;">Hello ${firstName},</h2>
        
        <p style="color: #555; margin-bottom: 25px;">
          You have been granted admin access to the DuoXpress e-commerce platform by <strong>${createdBy}</strong>. 
          Below are your login credentials:
        </p>
        
        <div style="background: white; border-radius: 8px; padding: 25px; margin: 25px 0; border-left: 4px solid #667eea;">
          <table style="width: 100%; border-collapse: collapse;">
            <tr>
              <td style="padding: 8px 0; font-weight: bold; color: #333; width: 120px;">Username:</td>
              <td style="padding: 8px 0; color: #555; font-family: monospace; background: #f1f3f4; padding: 8px; border-radius: 4px;">${username}</td>
            </tr>
            <tr>
              <td style="padding: 8px 0; font-weight: bold; color: #333;">Email:</td>
              <td style="padding: 8px 0; color: #555; font-family: monospace; background: #f1f3f4; padding: 8px; border-radius: 4px;">${toEmail}</td>
            </tr>
            <tr>
              <td style="padding: 8px 0; font-weight: bold; color: #333;">Temporary Password:</td>
              <td style="padding: 8px 0; color: #d63384; font-family: monospace; background: #fff3cd; padding: 8px; border-radius: 4px; font-weight: bold;">${temporaryPassword}</td>
            </tr>
          </table>
        </div>
        
        <div style="background: #fff3cd; border: 1px solid #ffeaa7; border-radius: 8px; padding: 20px; margin: 25px 0;">
          <h3 style="color: #856404; margin: 0 0 10px 0; font-size: 16px;">⚠️ Important Security Notice</h3>
          <p style="color: #856404; margin: 0; font-size: 14px;">
            This is a temporary password. <strong>Please change it immediately</strong> after your first login for security reasons.
            You can change your password in your admin profile settings.
          </p>
        </div>
        
        <div style="text-align: center; margin: 35px 0;">
          <a href="${loginUrl}" style="display: inline-block; background: linear-gradient(135deg, #667eea 0%, #764ba2 100%); color: white; text-decoration: none; padding: 15px 30px; border-radius: 6px; font-weight: bold; font-size: 16px;">
            Login to Admin Panel
          </a>
        </div>
        
        <div style="background: #e3f2fd; border-radius: 8px; padding: 20px; margin: 25px 0;">
          <h3 style="color: #1565c0; margin: 0 0 15px 0; font-size: 16px;">📋 Next Steps:</h3>
          <ol style="color: #1565c0; margin: 0; padding-left: 20px;">
            <li style="margin-bottom: 8px;">Click the login button above to access the admin panel</li>
            <li style="margin-bottom: 8px;">Use your username and temporary password to log in</li>
            <li style="margin-bottom: 8px;">Change your password immediately in Profile Settings</li>
            <li style="margin-bottom: 8px;">Familiarize yourself with the admin dashboard and available features</li>
            <li>Contact the super admin if you have any questions or need additional permissions</li>
          </ol>
        </div>
        
        <p style="color: #666; font-size: 14px; margin-top: 30px;">
          If you have any questions or need assistance, please contact our support team or reach out to the admin who created your account.
        </p>
      </div>
      
      <div style="background: #333; color: white; padding: 25px 30px; text-align: center;">
        <p style="margin: 0; font-size: 14px; opacity: 0.8;">
          This email was sent from DuoXpress Admin System<br>
          If you didn't expect this email, please contact support immediately.
        </p>
      </div>
    </div>
  `;

  const textContent = `
Welcome to DuoXpress Admin!

Hello ${firstName},

You have been granted admin access to the DuoXpress e-commerce platform by ${createdBy}.

Your login credentials:
Username: ${username}
Email: ${toEmail}
Temporary Password: ${temporaryPassword}

IMPORTANT: This is a temporary password. Please change it immediately after your first login.

Login URL: ${loginUrl}

Next Steps:
1. Click the login link above to access the admin panel
2. Use your username and temporary password to log in
3. Change your password immediately in Profile Settings
4. Familiarize yourself with the admin dashboard
5. Contact the super admin if you need help

If you have any questions, please contact support.

Best regards,
DuoXpress Team
  `;

  try {
    const result = await sendEmail(toEmail, 'Welcome to DuoXpress Admin - Account Created', htmlContent, textContent);
    
    logger.info('Admin welcome email sent:', {
      toEmail,
      username,
      createdBy
    });

    return result;
  } catch (error) {
    logger.error('Failed to send admin welcome email:', error);
    throw new Error(`Failed to send admin welcome email: ${error.message}`);
  }
};

// Send admin password reset email with OTP
const sendAdminPasswordResetEmail = async (toEmail, firstName, resetDetails) => {
  const { resetCode, expiryMinutes, username } = resetDetails;

  const htmlContent = `
    <div style="max-width: 600px; margin: 0 auto; font-family: Arial, sans-serif; line-height: 1.6;">
      <div style="background: linear-gradient(135deg, #ff6b6b 0%, #ee5a24 100%); color: white; padding: 30px; text-align: center;">
        <h1 style="margin: 0; font-size: 28px;">🔐 Admin Password Reset</h1>
        <p style="margin: 10px 0 0 0; font-size: 16px; opacity: 0.9;">Secure access to your admin account</p>
      </div>
      
      <div style="padding: 40px 30px; background-color: #f8f9fa;">
        <h2 style="color: #333; margin-bottom: 20px;">Hello ${firstName},</h2>
        
        <p style="color: #555; margin-bottom: 25px;">
          We received a request to reset the password for your admin account (<strong>${username}</strong>). 
          If you made this request, use the verification code below to reset your password.
        </p>
        
        <div style="text-align: center; margin: 35px 0;">
          <div style="background: white; border: 3px dashed #ff6b6b; border-radius: 12px; padding: 30px; display: inline-block;">
            <p style="margin: 0 0 10px 0; color: #666; font-size: 14px; font-weight: bold;">YOUR RESET CODE</p>
            <div style="font-size: 36px; font-weight: bold; color: #ff6b6b; font-family: monospace; letter-spacing: 8px; margin: 10px 0;">
              ${resetCode}
            </div>
            <p style="margin: 10px 0 0 0; color: #666; font-size: 12px;">
              Expires in ${expiryMinutes} minutes
            </p>
          </div>
        </div>
        
        <div style="background: #fff3cd; border: 1px solid #ffeaa7; border-radius: 8px; padding: 20px; margin: 25px 0;">
          <h3 style="color: #856404; margin: 0 0 10px 0; font-size: 16px;">⏰ Time Sensitive</h3>
          <p style="color: #856404; margin: 0; font-size: 14px;">
            This code will expire in <strong>${expiryMinutes} minutes</strong> for security reasons. 
            If the code expires, you'll need to request a new password reset.
          </p>
        </div>
        
        <div style="background: #f8d7da; border: 1px solid #f1aeb5; border-radius: 8px; padding: 20px; margin: 25px 0;">
          <h3 style="color: #721c24; margin: 0 0 10px 0; font-size: 16px;">🛡️ Security Notice</h3>
          <p style="color: #721c24; margin: 0 0 10px 0; font-size: 14px;">
            <strong>If you didn't request this password reset:</strong>
          </p>
          <ul style="color: #721c24; margin: 0; padding-left: 20px; font-size: 14px;">
            <li>Your account may be at risk - change your password immediately</li>
            <li>Contact the super admin or support team right away</li>
            <li>Review recent login activity in your admin panel</li>
            <li>Do not share this reset code with anyone</li>
          </ul>
        </div>
        
        <div style="background: #e3f2fd; border-radius: 8px; padding: 20px; margin: 25px 0;">
          <h3 style="color: #1565c0; margin: 0 0 15px 0; font-size: 16px;">📋 How to Reset Your Password:</h3>
          <ol style="color: #1565c0; margin: 0; padding-left: 20px;">
            <li style="margin-bottom: 8px;">Go to the admin login page</li>
            <li style="margin-bottom: 8px;">Click "Forgot Password?"</li>
            <li style="margin-bottom: 8px;">Enter your username or email</li>
            <li style="margin-bottom: 8px;">Enter the 6-digit code: <strong style="font-family: monospace; background: #fff; padding: 2px 6px; border-radius: 3px;">${resetCode}</strong></li>
            <li>Create a strong new password</li>
          </ol>
        </div>
        
        <p style="color: #666; font-size: 14px; margin-top: 30px;">
          This reset code was requested from IP address and will expire automatically for security.
          If you need help, contact support immediately.
        </p>
      </div>
      
      <div style="background: #333; color: white; padding: 25px 30px; text-align: center;">
        <p style="margin: 0; font-size: 14px; opacity: 0.8;">
          DuoXpress Admin Security System<br>
          This is an automated security email. Do not reply to this email.
        </p>
      </div>
    </div>
  `;

  const textContent = `
DUOXPRESS ADMIN - Password Reset Code

Hello ${firstName},

We received a request to reset the password for your admin account (${username}).

Your password reset code is: ${resetCode}

This code will expire in ${expiryMinutes} minutes.

To reset your password:
1. Go to the admin login page
2. Click "Forgot Password?"
3. Enter your username or email
4. Enter the code: ${resetCode}
5. Create a strong new password

SECURITY WARNING:
If you didn't request this password reset, your account may be at risk. 
Contact support immediately and change your password.

Do not share this code with anyone.

DuoXpress Security Team
  `;

  try {
    const result = await sendEmail(toEmail, 'DuoXpress Admin - Password Reset Code', htmlContent, textContent);
    
    logger.info('Admin password reset email sent:', {
      toEmail,
      username,
      codeLength: resetCode.length
    });

    return result;
  } catch (error) {
    logger.error('Failed to send admin password reset email:', error);
    throw new Error(`Failed to send admin password reset email: ${error.message}`);
  }
};

// Send admin security alert email
const sendAdminSecurityAlert = async (toEmail, firstName, alertDetails) => {
  const { alertType, ipAddress, userAgent, timestamp, location = 'Unknown' } = alertDetails;

  let alertTitle, alertMessage, alertColor, alertIcon;

  switch (alertType) {
    case 'suspicious_login':
      alertTitle = 'Suspicious Login Attempt';
      alertMessage = 'Someone attempted to log into your admin account from an unrecognized location or device.';
      alertColor = '#ff6b6b';
      alertIcon = '🚨';
      break;
    case 'password_changed':
      alertTitle = 'Password Changed';
      alertMessage = 'Your admin account password was successfully changed.';
      alertColor = '#51cf66';
      alertIcon = '✅';
      break;
    case 'account_locked':
      alertTitle = 'Account Temporarily Locked';
      alertMessage = 'Your admin account has been temporarily locked due to multiple failed login attempts.';
      alertColor = '#ffd43b';
      alertIcon = '🔒';
      break;
    default:
      alertTitle = 'Security Alert';
      alertMessage = 'There was security-related activity on your admin account.';
      alertColor = '#339af0';
      alertIcon = '🔔';
  }

  const htmlContent = `
    <div style="max-width: 600px; margin: 0 auto; font-family: Arial, sans-serif; line-height: 1.6;">
      <div style="background: ${alertColor}; color: white; padding: 30px; text-align: center;">
        <h1 style="margin: 0; font-size: 28px;">${alertIcon} ${alertTitle}</h1>
        <p style="margin: 10px 0 0 0; font-size: 16px; opacity: 0.9;">DuoXpress Admin Security Alert</p>
      </div>
      
      <div style="padding: 40px 30px; background-color: #f8f9fa;">
        <h2 style="color: #333; margin-bottom: 20px;">Hello ${firstName},</h2>
        
        <p style="color: #555; margin-bottom: 25px;">
          ${alertMessage}
        </p>
        
        <div style="background: white; border-radius: 8px; padding: 25px; margin: 25px 0; border-left: 4px solid ${alertColor};">
          <h3 style="color: #333; margin: 0 0 15px 0; font-size: 16px;">Activity Details:</h3>
          <table style="width: 100%; border-collapse: collapse;">
            <tr>
              <td style="padding: 8px 0; font-weight: bold; color: #333; width: 120px;">Time:</td>
              <td style="padding: 8px 0; color: #555;">${timestamp}</td>
            </tr>
            <tr>
              <td style="padding: 8px 0; font-weight: bold; color: #333;">IP Address:</td>
              <td style="padding: 8px 0; color: #555; font-family: monospace;">${ipAddress}</td>
            </tr>
            <tr>
              <td style="padding: 8px 0; font-weight: bold; color: #333;">Location:</td>
              <td style="padding: 8px 0; color: #555;">${location}</td>
            </tr>
            <tr>
              <td style="padding: 8px 0; font-weight: bold; color: #333;">Device:</td>
              <td style="padding: 8px 0; color: #555; font-size: 12px;">${userAgent}</td>
            </tr>
          </table>
        </div>
        
        <div style="background: #f8d7da; border: 1px solid #f1aeb5; border-radius: 8px; padding: 20px; margin: 25px 0;">
          <h3 style="color: #721c24; margin: 0 0 10px 0; font-size: 16px;">🛡️ If This Wasn't You:</h3>
          <ul style="color: #721c24; margin: 0; padding-left: 20px; font-size: 14px;">
            <li style="margin-bottom: 8px;">Change your password immediately</li>
            <li style="margin-bottom: 8px;">Check your active sessions and revoke suspicious ones</li>
            <li style="margin-bottom: 8px;">Contact the super admin or security team</li>
            <li>Review recent admin activity logs</li>
          </ul>
        </div>
        
        <p style="color: #666; font-size: 14px; margin-top: 30px;">
          This security alert was automatically generated to help protect your admin account. 
          If you have concerns, please contact our security team immediately.
        </p>
      </div>
      
      <div style="background: #333; color: white; padding: 25px 30px; text-align: center;">
        <p style="margin: 0; font-size: 14px; opacity: 0.8;">
          DuoXpress Security Monitoring System<br>
          This is an automated security alert. Do not reply to this email.
        </p>
      </div>
    </div>
  `;

  try {
    const result = await sendEmail(toEmail, `DuoXpress Admin Security Alert - ${alertTitle}`, htmlContent);
    
    logger.info('Admin security alert email sent:', {
      toEmail,
      alertType,
      ipAddress
    });

    return result;
  } catch (error) {
    logger.error('Failed to send admin security alert email:', error);
    throw new Error(`Failed to send admin security alert email: ${error.message}`);
  }
};

// Email service health check
const healthCheck = async () => {
  try {
    const transporter = createTransporter();
    await transporter.verify();
    
    return {
      status: 'healthy',
      service: process.env.EMAIL_SERVICE,
      timestamp: new Date().toISOString()
    };
  } catch (error) {
    logger.error('Email service health check failed:', error);
    return {
      status: 'unhealthy',
      error: error.message,
      timestamp: new Date().toISOString()
    };
  }
};

module.exports = {
  sendEmail,
  sendTemplateEmail,
  sendWelcomeEmail,
  sendVerificationEmail,
  sendPasswordResetEmail,
  sendOrderConfirmation,
  sendShippingNotification,
  sendDeliveryNotification,
  sendOrderCancellation,
  sendLowStockAlert,
  sendPromotionalEmail,
  sendBulkEmails,
  sendNewsletter,
  sendAdminNotification,
  testEmailConfiguration,
  healthCheck,
  sendAdminWelcomeEmail,
  sendAdminPasswordResetEmail,
  sendAdminSecurityAlert
};