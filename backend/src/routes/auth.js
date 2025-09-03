const express = require('express');
const router = express.Router();

const authController = require('../controllers/authController');
const { authenticate, requireAdmin, authRateLimit } = require('../middleware/auth');


//users routes

router.post('/register', authRateLimit, authController.register);

router.post('/login', authRateLimit, authController.login);

router.post('/refresh', authController.refreshToken);

router.post('/logout', authenticate, authController.logout);

router.get('/profile', authenticate, authController.getProfile);

router.put('/profile', authenticate, authController.updateProfile);

router.post('/change-password', authenticate, authController.changePassword);

router.post('/forgot-password', authRateLimit, authController.forgotPassword);

router.post('/reset-password', authController.resetPassword);

router.get('/verify-email/:token', authController.verifyEmail);

router.post('/resend-verification', authenticate, authController.resendEmailVerification);

router.get('/check', authenticate, authController.checkAuth);

router.delete('/delete-account', authenticate, authController.deleteAccount);

// Admin routes
router.get('/admin/users', authenticate, requireAdmin, authController.getAllUsers);

router.put('/admin/users/:userId/status', authenticate, requireAdmin, authController.updateUserStatus);

module.exports = router;