const httpError = require("../utils/httpError");

function requireAdminOrg(user) {
  if (!user || !user.organizationId) {
    throw httpError(403, "Your account is not associated with an organization");
  }
  return user.organizationId;
}

function assertEventInOrg(event, user) {
  const orgId = requireAdminOrg(user);
  if (!event || event.organizationId !== orgId) {
    throw httpError(403, "You do not have access to this organization's event");
  }
}

module.exports = { requireAdminOrg, assertEventInOrg };
