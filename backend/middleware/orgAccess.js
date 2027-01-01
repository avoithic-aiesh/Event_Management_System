const httpError = require("../utils/httpError");
const Organization = require("../models/Organization");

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

// Only the organization's owner may do this (e.g. approve content, manage admins).
function requireOwner(user, action = "do this") {
  requireAdminOrg(user);
  if (!user.isOwner) {
    throw httpError(403, `Only the organization owner can ${action}`);
  }
}

const PUBLISH_BLOCKED_MESSAGES = {
  PENDING: "Your organization is awaiting verification. Events can be published once it is verified.",
  REJECTED: "Your organization's verification was not approved, so events cannot be published.",
  SUSPENDED: "Your organization is suspended, so events cannot be published.",
};

// Events become public only for organizations a SUPER_ADMIN has verified.
async function assertOrganizationCanPublish(organizationId) {
  const status = await Organization.getVerificationStatus(organizationId);
  if (status === "VERIFIED") return;
  throw httpError(
    403,
    PUBLISH_BLOCKED_MESSAGES[status] || "Your organization cannot publish events."
  );
}

module.exports = {
  requireAdminOrg,
  assertEventInOrg,
  requireOwner,
  assertOrganizationCanPublish,
};
