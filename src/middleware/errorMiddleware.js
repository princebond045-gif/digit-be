const ApiError = require('../utils/ApiError');
const config = require('../config/config');

const errorHandler = (err, req, res, next) => {
  let error = err;

  // Handle Mongoose cast error (invalid ObjectId)
  if (err.name === 'CastError') {
    const message = `Resource not found with id: ${err.value}`;
    error = new ApiError(404, message);
  }

  // Handle Mongoose duplicate key error
  if (err.code === 11000) {
    const field = Object.keys(err.keyValue)[0];
    const message = `Duplicate entry for field '${field}'. Already exists.`;
    error = new ApiError(409, message);
  }

  // Handle Mongoose validation error
  if (err.name === 'ValidationError') {
    const message = Object.values(err.errors).map((val) => val.message).join(', ');
    error = new ApiError(400, message);
  }

  // Handle Multer upload errors
  if (err.name === 'MulterError') {
    const message =
      err.code === 'LIMIT_FILE_SIZE'
        ? 'Uploaded file is too large (max 8MB)'
        : err.code === 'LIMIT_FILE_COUNT'
        ? 'Too many files uploaded'
        : `Upload failed: ${err.message}`;
    error = new ApiError(400, message);
  }

  const statusCode = error.statusCode || 500;
  const response = {
    success: false,
    statusCode,
    message: error.message || 'Internal Server Error',
    errors: error.errors || [],
    ...(config.nodeEnv === 'development' && { stack: error.stack })
  };

  res.status(statusCode).json(response);
};

module.exports = { errorHandler };
