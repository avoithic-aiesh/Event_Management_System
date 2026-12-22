const router = require("express").Router();

router.use("/health", require("./health"));
router.use("/auth", require("./auth"));
router.use("/users", require("./users"));
router.use("/events", require("./events"));
router.use("/events", require("./agenda"));
router.use("/events", require("./budget"));
router.use("/events", require("./tasks"));
router.use("/events", require("./planning"));
router.use("/tasks", require("./tasks-cross-event"));
router.use("/registrations", require("./registrations"));
router.use("/notifications", require("./notifications"));
router.use("/ai", require("./ai"));

module.exports = router;