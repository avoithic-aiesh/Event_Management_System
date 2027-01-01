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
router.use("/tasks", require("./taskThread"));
router.use("/social", require("./social"));
router.use("/content", require("./content"));
router.use("/registrations", require("./registrations"));
router.use("/notifications", require("./notifications"));
router.use("/ai", require("./ai"));
router.use("/platform", require("./platform"));
router.use("/organization", require("./organization"));
router.use("/media", require("./media"));
router.use("/my-tasks", require("./myTasks"));

module.exports = router;
