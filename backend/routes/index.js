const router = require("express").Router();

router.use("/health", require("./health"));
router.use("/auth", require("./auth"));
router.use("/users", require("./users"));
router.use("/events", require("./events"));
router.use("/events/:eventId/agenda", require("./agenda"));
router.use("/events/:eventId/budget", require("./budget"));
router.use("/events/:eventId/tasks", require("./tasks"));
router.use("/tasks", require("./tasks-cross-event"));
router.use("/registrations", require("./registrations"));
router.use("/notifications", require("./notifications"));

module.exports = router;