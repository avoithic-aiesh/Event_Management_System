const router = require("express").Router();

router.use("/health", require("./health"));
router.use("/auth", require("./auth"));
router.use("/users", require("./users"));
router.use("/events", require("./events"));
router.use("/events", require("./participants"));
router.use("/events", require("./agenda"));
router.use("/events", require("./budget"));
router.use("/events", require("./tasks"));
router.use("/events", require("./planning"));
router.use("/tasks", require("./tasks-cross-event"));
router.use("/social", require("./social"));
router.use("/content", require("./content"));
router.use("/registrations", require("./registrations"));
router.use("/notifications", require("./notifications"));

module.exports = router;
