const AdminAuditLog = require('../models/AdminAuditLog');

const getRequestMeta = (req) => ({
  ip: req?.headers?.['x-forwarded-for']?.split(',')[0]?.trim() || req?.ip || '',
  userAgent: req?.headers?.['user-agent'] || '',
  requestId: req?.headers?.['x-request-id'] || ''
});

const logAdminAction = async ({
  admin,
  action,
  entityType,
  entityId = null,
  before = null,
  after = null,
  reason = '',
  req = null
}) => {
  if (!admin) return null;

  const meta = getRequestMeta(req);

  return AdminAuditLog.create({
    adminId: admin._id || admin.id,
    adminName: admin.name || '',
    action,
    entityType,
    entityId,
    before,
    after,
    reason,
    ...meta
  });
};

const listAuditLogs = async ({ page = 1, limit = 50, action = '', adminId = '', entityType = '' } = {}) => {
  const query = {};
  if (action) query.action = action;
  if (adminId) query.adminId = adminId;
  if (entityType) query.entityType = entityType;

  const pageNum = Math.max(1, parseInt(page, 10) || 1);
  const limitNum = Math.max(1, Math.min(200, parseInt(limit, 10) || 50));
  const skip = (pageNum - 1) * limitNum;

  const [total, logs] = await Promise.all([
    AdminAuditLog.countDocuments(query),
    AdminAuditLog.find(query).sort({ createdAt: -1 }).skip(skip).limit(limitNum).lean()
  ]);

  return {
    logs,
    pagination: {
      total,
      page: pageNum,
      pages: Math.ceil(total / limitNum) || 1
    }
  };
};

module.exports = { logAdminAction, listAuditLogs };
