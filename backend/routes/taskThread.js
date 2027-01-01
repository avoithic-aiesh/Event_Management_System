// Collaboration on one task: comments, attachments and its activity history.
// Mounted at /api/tasks, next to the admin cross-event task list.
//
// Open to the task's assignee and the admins of its organization.
const router = require("express").Router();
const TaskComment = require("../models/TaskComment");
const TaskAttachment = require("../models/TaskAttachment");
const TaskActivity = require("../models/TaskActivity");
const Notification = require("../models/Notification");
const fileStorage = require("../services/fileStorage");
const { findTaskReviewer } = require("../services/taskPeople");
const { verifyToken, authorizeRoles } = require("../middleware/auth");
const { loadTaskForUser, assertTaskWritable } = require("../middleware/taskAccess");
const { rawFileBody } = require("../middleware/rawFileBody");
const { TASK_ASSIGNEE_ROLES } = require("../config/roles");
const { sendStoredFile } = require("../utils/sendStoredFile");
const httpError = require("../utils/httpError");

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_ATTACHMENT_BYTES = 5 * 1024 * 1024;
const NOTIFICATION_EXCERPT = 120;

// Per route (not router.use) so other /api/tasks routes keep their own rules.
const staffOnly = [verifyToken, authorizeRoles(...TASK_ASSIGNEE_ROLES)];

function checkId(value, label) {
  if (!UUID_RE.test(String(value))) throw httpError(400, `Invalid ${label} id`);
}

function excerpt(text) {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length > NOTIFICATION_EXCERPT ? `${flat.slice(0, NOTIFICATION_EXCERPT - 1)}…` : flat;
}

// The other side of the conversation: the assignee hears from admins, and the
// reviewer hears from the assignee. Never the person who acted.
async function notifyOtherSide({ task, organizationId }, actor, message) {
  try {
    const recipientId =
      actor.id === task.assignedTo
        ? (await findTaskReviewer(task, organizationId))?.id
        : task.assignedTo;
    if (recipientId && recipientId !== actor.id) {
      await Notification.create({ userId: recipientId, eventId: task.eventId, message });
    }
  } catch (err) {
    console.warn("Could not send the task notification:", err.message);
  }
}

// GET /api/tasks/:taskId/thread  ->  { task, comments, attachments, activity }
router.get("/:taskId/thread", ...staffOnly, async (req, res) => {
  const { task } = await loadTaskForUser(req.params.taskId, req.user);
  const [comments, attachments, activity] = await Promise.all([
    TaskComment.listForTask(task.id),
    TaskAttachment.listForTask(task.id),
    TaskActivity.listForTask(task.id),
  ]);
  res.json({ task, comments, attachments, activity });
});

// POST /api/tasks/:taskId/comments  { body }
router.post("/:taskId/comments", ...staffOnly, async (req, res) => {
  const context = await loadTaskForUser(req.params.taskId, req.user);
  assertTaskWritable(context);

  const { body } = req.body || {};
  if (typeof body !== "string" || body.trim().length === 0) {
    throw httpError(400, "Write a comment first");
  }
  const text = body.trim();
  if (text.length > TaskComment.MAX_COMMENT_LENGTH) {
    throw httpError(400, `Comments must be ${TaskComment.MAX_COMMENT_LENGTH} characters or fewer`);
  }

  const comment = await TaskComment.create({ taskId: context.task.id, authorId: req.user.id, body: text });
  await notifyOtherSide(
    context,
    req.user,
    `${req.user.fullName} commented on "${context.task.title}": ${excerpt(text)}`
  );
  res.status(201).json({ comment });
});

// DELETE /api/tasks/:taskId/comments/:commentId   (its author, or an admin)
router.delete("/:taskId/comments/:commentId", ...staffOnly, async (req, res) => {
  checkId(req.params.commentId, "comment");
  const context = await loadTaskForUser(req.params.taskId, req.user);
  const comment = await TaskComment.findById(req.params.commentId, context.task.id);
  if (!comment) throw httpError(404, "Comment not found");
  if (comment.authorId !== req.user.id && !context.isAdmin) {
    throw httpError(403, "You can only delete your own comments");
  }
  await TaskComment.remove(comment.id, context.task.id);
  res.status(204).end();
});

// POST /api/tasks/:taskId/attachments   Body: the file's raw bytes.
// Header X-File-Name: the original file name (URI-encoded). PDF, PNG, JPEG or WebP up to 5 MB.
router.post("/:taskId/attachments", ...staffOnly, ...rawFileBody(MAX_ATTACHMENT_BYTES), async (req, res) => {
  const context = await loadTaskForUser(req.params.taskId, req.user);
  assertTaskWritable(context);
  const { task } = context;

  if (!Buffer.isBuffer(req.body) || req.body.length === 0) {
    throw httpError(400, "Choose a file to upload");
  }
  const fileType = fileStorage.detectFileType(req.body);
  if (!fileType) throw httpError(400, "Only PDF, PNG, JPEG or WebP files are accepted");
  if ((await TaskAttachment.countForTask(task.id)) >= TaskAttachment.MAX_ATTACHMENTS_PER_TASK) {
    throw httpError(409, `A task can have at most ${TaskAttachment.MAX_ATTACHMENTS_PER_TASK} attachments`);
  }

  let originalName = `attachment.${fileType.extension}`;
  try {
    const header = decodeURIComponent(String(req.get("X-File-Name") || "")).trim();
    if (header) originalName = header.replace(/[\\/\r\n"]/g, "_").slice(0, 200);
  } catch {
    // Malformed header: keep the generated name.
  }

  const storageKey = await fileStorage.save(req.body, {
    folder: `task-attachments/${context.organizationId}`,
    extension: fileType.extension,
  });
  let attachment;
  try {
    attachment = await TaskAttachment.create({
      taskId: task.id,
      originalName,
      mimeType: fileType.mimeType,
      sizeBytes: req.body.length,
      storageKey,
      uploadedBy: req.user.id,
    });
  } catch (err) {
    await fileStorage.remove(storageKey).catch(() => {});
    throw err;
  }

  await TaskActivity.recordSafely({
    taskId: task.id,
    actorId: req.user.id,
    action: TaskActivity.ACTIONS.ATTACHMENT_ADDED,
    details: { name: originalName },
  });
  await notifyOtherSide(context, req.user, `${req.user.fullName} attached "${originalName}" to "${task.title}".`);
  res.status(201).json({ attachment: { ...attachment, uploadedByName: req.user.fullName } });
});

// GET /api/tasks/:taskId/attachments/:attachmentId/file
router.get("/:taskId/attachments/:attachmentId/file", ...staffOnly, async (req, res) => {
  checkId(req.params.attachmentId, "attachment");
  const { task } = await loadTaskForUser(req.params.taskId, req.user);
  const found = await TaskAttachment.findWithStorageKey(req.params.attachmentId, task.id);
  if (!found) throw httpError(404, "Attachment not found");
  sendStoredFile(res, found.attachment, found.storageKey);
});

// DELETE /api/tasks/:taskId/attachments/:attachmentId   (its uploader, or an admin)
router.delete("/:taskId/attachments/:attachmentId", ...staffOnly, async (req, res) => {
  checkId(req.params.attachmentId, "attachment");
  const context = await loadTaskForUser(req.params.taskId, req.user);
  assertTaskWritable(context);
  const found = await TaskAttachment.findWithStorageKey(req.params.attachmentId, context.task.id);
  if (!found) throw httpError(404, "Attachment not found");
  if (found.attachment.uploadedBy !== req.user.id && !context.isAdmin) {
    throw httpError(403, "You can only remove files you uploaded");
  }

  const storageKey = await TaskAttachment.remove(found.attachment.id, context.task.id);
  if (storageKey) await fileStorage.remove(storageKey);
  await TaskActivity.recordSafely({
    taskId: context.task.id,
    actorId: req.user.id,
    action: TaskActivity.ACTIONS.ATTACHMENT_REMOVED,
    details: { name: found.attachment.originalName },
  });
  res.status(204).end();
});

module.exports = router;
