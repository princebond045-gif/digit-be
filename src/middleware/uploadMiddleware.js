const fs = require('fs');
const path = require('path');
const multer = require('multer');
const ApiError = require('../utils/ApiError');

const uploadDir = path.join(__dirname, '..', '..', 'uploads');

const ensureUploadDir = () => {
  try {
    if (!fs.existsSync(uploadDir)) {
      fs.mkdirSync(uploadDir, { recursive: true });
    }
    return uploadDir;
  } catch (error) {
    return null;
  }
};

const storage = multer.memoryStorage();

const imageFileFilter = (req, file, cb) => {
  if (file.mimetype && file.mimetype.startsWith('image/')) {
    return cb(null, true);
  }
  return cb(new ApiError(400, 'Only image files are allowed'));
};

const upload = multer({
  storage,
  fileFilter: imageFileFilter,
  limits: {
    fileSize: 8 * 1024 * 1024,
    files: 5
  }
});

const base64ImagePattern = /^data:image\/(png|jpe?g|webp|gif);base64,([A-Za-z0-9+/=\s]+)$/i;

const normalizeBase64Image = (dataUrl) => {
  if (typeof dataUrl !== 'string') return null;

  const trimmed = dataUrl.trim();
  const match = base64ImagePattern.exec(trimmed);
  if (!match) return null;

  const rawType = match[1].toLowerCase();
  const mimeSubtype = rawType === 'jpg' ? 'jpeg' : rawType;
  const cleanBase64 = match[2].replace(/\s+/g, '');
  const buffer = Buffer.from(cleanBase64, 'base64');
  if (!buffer.length) return null;

  return `data:image/${mimeSubtype};base64,${cleanBase64}`;
};

const fileToBase64DataUrl = (file) => {
  if (!file || !Buffer.isBuffer(file.buffer) || !file.buffer.length) {
    return null;
  }

  let mimeType = typeof file.mimetype === 'string' ? file.mimetype.toLowerCase().trim() : '';
  if (!mimeType.startsWith('image/')) {
    return null;
  }
  if (mimeType === 'image/jpg') {
    mimeType = 'image/jpeg';
  }

  return `data:${mimeType};base64,${file.buffer.toString('base64')}`;
};

module.exports = {
  upload,
  uploadDir,
  ensureUploadDir,
  normalizeBase64Image,
  fileToBase64DataUrl
};
