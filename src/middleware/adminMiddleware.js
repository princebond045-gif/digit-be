const { ROLES } = require('../constants');
const ApiError = require('../utils/ApiError');

const requireAdmin = (req, res, next) => {
  if (req.user && req.user.role === ROLES.ADMIN) {
    next();
  } else {
    next(new ApiError(403, 'Access denied: Admin privileges required'));
  }
};

module.exports = { requireAdmin };
