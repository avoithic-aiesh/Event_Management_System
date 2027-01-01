// Role names used across the API.
//
// SUPER_ADMIN  Platform operators (the Eventra team). Never belong to an
//              organization. Verify organizations and manage admin accounts.
// ADMIN        Organization accounts. One admin per organization is the owner.
// EMPLOYEE     Organization staff who work on tasks assigned by admins.
// MEMBER       Attendees. Never belong to an organization.
const ROLES = Object.freeze({
  SUPER_ADMIN: "SUPER_ADMIN",
  ADMIN: "ADMIN",
  EMPLOYEE: "EMPLOYEE",
  MEMBER: "MEMBER",
});

// Roles that can use an organization's admin dashboard and its API routes.
const ADMIN_ROLES = [ROLES.ADMIN];

// Organization people who can be given tasks.
const TASK_ASSIGNEE_ROLES = [ROLES.ADMIN, ROLES.EMPLOYEE];

module.exports = { ROLES, ADMIN_ROLES, TASK_ASSIGNEE_ROLES };
