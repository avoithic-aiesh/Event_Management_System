// Who should hear about what happens on a task.
const User = require("../models/User");
const { ROLES } = require("../config/roles");

// Who reviews a task: the admin who created it, if they can still review;
// otherwise the organization owner.
async function findTaskReviewer(task, organizationId) {
  if (task.createdBy) {
    const creator = await User.findInOrganization(task.createdBy, organizationId);
    if (creator && creator.role === ROLES.ADMIN && creator.status === "ACTIVE") return creator;
  }
  return User.findOwner(organizationId);
}

module.exports = { findTaskReviewer };
