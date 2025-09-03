const express = require('express');
const multer = require('multer');
const router = express.Router();
const { uploadImage, deleteImage } = require('../config/cloudinary');
const { authenticate, requireManager } = require('../middleware/auth');
const logger = require('../utils/logger');

const storage = multer.memoryStorage();
const upload = multer({
  storage,
  limits: {
    fileSize: 5 * 1024 * 1024,
    files: 10
  },
  fileFilter: (req, file, cb) => {
    const allowedTypes = ['image/jpeg', 'image/png', 'image/gif', 'image/webp'];
    if (allowedTypes.includes(file.mimetype)) {
      cb(null, true);
    } else {
      cb(new Error('Invalid file type'));
    }
  }
});

router.use(authenticate);
router.use(requireManager);

router.post('/image', upload.single('image'), async (req, res) => {
  try {
    if (!req.file) {
      return res.status(400).json({ error: 'No image file provided' });
    }

    const { type = 'product' } = req.body;
    
    const result = await uploadImage({
      buffer: req.file.buffer,
      originalname: req.file.originalname,
      mimetype: req.file.mimetype
    }, type);

    logger.info('Image uploaded', {
      publicId: result.public_id,
      url: result.url,
      userId: req.user.id
    });

    res.json({
      message: 'Image uploaded successfully',
      image: result
    });

  } catch (error) {
    logger.error('Image upload error:', error);
    res.status(500).json({ error: 'Failed to upload image' });
  }
});

router.post('/images', upload.array('images', 10), async (req, res) => {
  try {
    if (!req.files || req.files.length === 0) {
      return res.status(400).json({ error: 'No image files provided' });
    }

    const { type = 'product' } = req.body;
    const uploadPromises = req.files.map(file => 
      uploadImage({
        buffer: file.buffer,
        originalname: file.originalname,
        mimetype: file.mimetype
      }, type)
    );

    const results = await Promise.all(uploadPromises);

    logger.info('Multiple images uploaded', {
      count: results.length,
      userId: req.user.id
    });

    res.json({
      message: 'Images uploaded successfully',
      images: results
    });

  } catch (error) {
    logger.error('Multiple image upload error:', error);
    res.status(500).json({ error: 'Failed to upload images' });
  }
});

router.delete('/image/:publicId', async (req, res) => {
  try {
    const { publicId } = req.params;
    const success = await deleteImage(publicId);

    if (success) {
      logger.info('Image deleted', { publicId, userId: req.user.id });
      res.json({ message: 'Image deleted successfully' });
    } else {
      res.status(404).json({ error: 'Image not found' });
    }

  } catch (error) {
    logger.error('Image delete error:', error);
    res.status(500).json({ error: 'Failed to delete image' });
  }
});

module.exports = router;