const cloudinary = require('cloudinary').v2;
const logger = require('../utils/logger');

// Configure Cloudinary
cloudinary.config({
  cloud_name: process.env.CLOUDINARY_CLOUD_NAME,
  api_key: process.env.CLOUDINARY_API_KEY,
  api_secret: process.env.CLOUDINARY_API_SECRET,
  secure: true
});

// Upload options for different types
const uploadOptions = {
  product: {
    folder: 'products',
    transformation: [
      {
        quality: 'auto',
        fetch_format: 'auto'
      },
      {
        width: 1200,
        height: 1200,
        crop: 'limit'
      }
    ],
    allowed_formats: ['jpg', 'jpeg', 'png', 'webp', 'gif'],
    max_file_size: 5 * 1024 * 1024 // 5MB
  },
  category: {
    folder: 'categories',
    transformation: [
      {
        quality: 'auto',
        fetch_format: 'auto'
      },
      {
        width: 800,
        height: 600,
        crop: 'limit'
      }
    ],
    allowed_formats: ['jpg', 'jpeg', 'png', 'webp'],
    max_file_size: 3 * 1024 * 1024 // 3MB
  },
  avatar: {
    folder: 'avatars',
    transformation: [
      {
        quality: 'auto',
        fetch_format: 'auto'
      },
      {
        width: 400,
        height: 400,
        crop: 'fill',
        gravity: 'face'
      }
    ],
    allowed_formats: ['jpg', 'jpeg', 'png', 'webp'],
    max_file_size: 2 * 1024 * 1024 // 2MB
  },
  banner: {
    folder: 'banners',
    transformation: [
      {
        quality: 'auto',
        fetch_format: 'auto'
      },
      {
        width: 1920,
        height: 600,
        crop: 'limit'
      }
    ],
    allowed_formats: ['jpg', 'jpeg', 'png', 'webp'],
    max_file_size: 10 * 1024 * 1024 // 10MB
  }
};

// Upload image to Cloudinary
const uploadImage = async (file, type = 'product', options = {}) => {
  try {
    const uploadConfig = {
      ...uploadOptions[type],
      ...options,
      resource_type: 'image'
    };

    // Upload to Cloudinary
    const result = await cloudinary.uploader.upload(file.path || file.buffer, uploadConfig);
    
    logger.info(`Image uploaded successfully: ${result.public_id}`);
    
    return {
      public_id: result.public_id,
      url: result.secure_url,
      width: result.width,
      height: result.height,
      format: result.format,
      bytes: result.bytes,
      created_at: result.created_at
    };
  } catch (error) {
    logger.error('Cloudinary upload error:', error);
    throw new Error('Failed to upload image');
  }
};

// Upload multiple images
const uploadMultipleImages = async (files, type = 'product', options = {}) => {
  try {
    const uploadPromises = files.map(file => uploadImage(file, type, options));
    const results = await Promise.all(uploadPromises);
    
    logger.info(`${results.length} images uploaded successfully`);
    return results;
  } catch (error) {
    logger.error('Multiple image upload error:', error);
    throw new Error('Failed to upload multiple images');
  }
};

// Delete image from Cloudinary
const deleteImage = async (publicId) => {
  try {
    const result = await cloudinary.uploader.destroy(publicId);
    
    if (result.result === 'ok') {
      logger.info(`Image deleted successfully: ${publicId}`);
      return true;
    } else {
      logger.warn(`Failed to delete image: ${publicId}`);
      return false;
    }
  } catch (error) {
    logger.error('Cloudinary delete error:', error);
    throw new Error('Failed to delete image');
  }
};

// Delete multiple images
const deleteMultipleImages = async (publicIds) => {
  try {
    const deletePromises = publicIds.map(id => deleteImage(id));
    const results = await Promise.all(deletePromises);
    
    const successCount = results.filter(result => result).length;
    logger.info(`${successCount}/${publicIds.length} images deleted successfully`);
    
    return results;
  } catch (error) {
    logger.error('Multiple image delete error:', error);
    throw new Error('Failed to delete multiple images');
  }
};

// Generate image URL with transformations
const generateImageUrl = (publicId, transformations = {}) => {
  try {
    return cloudinary.url(publicId, {
      secure: true,
      ...transformations
    });
  } catch (error) {
    logger.error('URL generation error:', error);
    return null;
  }
};

// Generate multiple image sizes
const generateImageSizes = (publicId) => {
  const sizes = {
    thumbnail: generateImageUrl(publicId, {
      width: 150,
      height: 150,
      crop: 'fill',
      quality: 'auto'
    }),
    small: generateImageUrl(publicId, {
      width: 300,
      height: 300,
      crop: 'limit',
      quality: 'auto'
    }),
    medium: generateImageUrl(publicId, {
      width: 600,
      height: 600,
      crop: 'limit',
      quality: 'auto'
    }),
    large: generateImageUrl(publicId, {
      width: 1200,
      height: 1200,
      crop: 'limit',
      quality: 'auto'
    }),
    original: generateImageUrl(publicId, {
      quality: 'auto'
    })
  };
  
  return sizes;
};

// Validate image file
const validateImage = (file, type = 'product') => {
  const config = uploadOptions[type];
  
  if (!config) {
    throw new Error('Invalid upload type');
  }
  
  // Check file size
  if (file.size > config.max_file_size) {
    throw new Error(`File size exceeds limit of ${config.max_file_size / (1024 * 1024)}MB`);
  }
  
  // Check file format
  const fileExtension = file.originalname.split('.').pop().toLowerCase();
  if (!config.allowed_formats.includes(fileExtension)) {
    throw new Error(`Invalid file format. Allowed formats: ${config.allowed_formats.join(', ')}`);
  }
  
  return true;
};

// Get image info
const getImageInfo = async (publicId) => {
  try {
    const result = await cloudinary.api.resource(publicId);
    return {
      public_id: result.public_id,
      url: result.secure_url,
      width: result.width,
      height: result.height,
      format: result.format,
      bytes: result.bytes,
      created_at: result.created_at,
      tags: result.tags || []
    };
  } catch (error) {
    logger.error('Get image info error:', error);
    return null;
  }
};

// Search images
const searchImages = async (query, options = {}) => {
  try {
    const searchOptions = {
      expression: query,
      max_results: options.limit || 20,
      next_cursor: options.cursor,
      sort_by: options.sort || 'created_at',
      ...options
    };
    
    const result = await cloudinary.search.expression(searchOptions.expression)
      .max_results(searchOptions.max_results)
      .next_cursor(searchOptions.next_cursor)
      .sort_by(searchOptions.sort_by)
      .execute();
    
    return {
      resources: result.resources,
      total_count: result.total_count,
      next_cursor: result.next_cursor
    };
  } catch (error) {
    logger.error('Search images error:', error);
    throw new Error('Failed to search images');
  }
};

// Add tags to image
const addTags = async (publicId, tags) => {
  try {
    const result = await cloudinary.uploader.add_tag(tags, [publicId]);
    logger.info(`Tags added to image: ${publicId}`);
    return result;
  } catch (error) {
    logger.error('Add tags error:', error);
    throw new Error('Failed to add tags');
  }
};

// Remove tags from image
const removeTags = async (publicId, tags) => {
  try {
    const result = await cloudinary.uploader.remove_tag(tags, [publicId]);
    logger.info(`Tags removed from image: ${publicId}`);
    return result;
  } catch (error) {
    logger.error('Remove tags error:', error);
    throw new Error('Failed to remove tags');
  }
};

// Create image archive
const createArchive = async (publicIds, options = {}) => {
  try {
    const archiveOptions = {
      resource_type: 'image',
      type: 'upload',
      target_format: 'zip',
      ...options
    };
    
    const result = await cloudinary.utils.archive_params({
      public_ids: publicIds,
      ...archiveOptions
    });
    
    return result;
  } catch (error) {
    logger.error('Create archive error:', error);
    throw new Error('Failed to create archive');
  }
};

// Optimize image for web
const optimizeForWeb = (publicId, options = {}) => {
  const optimizations = {
    quality: 'auto',
    fetch_format: 'auto',
    dpr: 'auto',
    responsive: true,
    ...options
  };
  
  return generateImageUrl(publicId, optimizations);
};

// Generate responsive image srcset
const generateResponsiveSrcset = (publicId, breakpoints = [320, 640, 768, 1024, 1280, 1920]) => {
  const srcset = breakpoints.map(width => {
    const url = generateImageUrl(publicId, {
      width,
      crop: 'scale',
      quality: 'auto',
      fetch_format: 'auto'
    });
    return `${url} ${width}w`;
  }).join(', ');
  
  return srcset;
};

// Backup images to another folder
const backupImages = async (publicIds, backupFolder = 'backups') => {
  try {
    const backupPromises = publicIds.map(async (publicId) => {
      const imageInfo = await getImageInfo(publicId);
      if (imageInfo) {
        const backupPublicId = `${backupFolder}/${publicId}`;
        return await cloudinary.uploader.upload(imageInfo.url, {
          public_id: backupPublicId,
          overwrite: true
        });
      }
    });
    
    const results = await Promise.all(backupPromises);
    logger.info(`${results.length} images backed up successfully`);
    return results;
  } catch (error) {
    logger.error('Backup images error:', error);
    throw new Error('Failed to backup images');
  }
};

// Clean up unused images
const cleanupUnusedImages = async (usedPublicIds, folder = 'products') => {
  try {
    const searchResult = await searchImages(`folder:${folder}`);
    const allImages = searchResult.resources;
    
    const unusedImages = allImages.filter(image => 
      !usedPublicIds.includes(image.public_id)
    );
    
    if (unusedImages.length > 0) {
      const deletePromises = unusedImages.map(image => deleteImage(image.public_id));
      await Promise.all(deletePromises);
      
      logger.info(`${unusedImages.length} unused images cleaned up`);
    }
    
    return unusedImages.length;
  } catch (error) {
    logger.error('Cleanup unused images error:', error);
    throw new Error('Failed to cleanup unused images');
  }
};

// Get storage usage stats
const getStorageStats = async () => {
  try {
    const result = await cloudinary.api.usage();
    return {
      plan: result.plan,
      used_percent: result.used_percent,
      credits_used: result.credits_used,
      credits_limit: result.credits_limit,
      bandwidth_used: result.bandwidth_used,
      bandwidth_limit: result.bandwidth_limit,
      storage_used: result.storage_used,
      storage_limit: result.storage_limit,
      requests_used: result.requests_used,
      requests_limit: result.requests_limit
    };
  } catch (error) {
    logger.error('Get storage stats error:', error);
    throw new Error('Failed to get storage stats');
  }
};

module.exports = {
  uploadImage,
  uploadMultipleImages,
  deleteImage,
  deleteMultipleImages,
  generateImageUrl,
  generateImageSizes,
  validateImage,
  getImageInfo,
  searchImages,
  addTags,
  removeTags,
  createArchive,
  optimizeForWeb,
  generateResponsiveSrcset,
  backupImages,
  cleanupUnusedImages,
  getStorageStats,
  uploadOptions
};