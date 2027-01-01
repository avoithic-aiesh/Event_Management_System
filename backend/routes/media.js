// Public images: event photos and media-library pictures. Mounted at /api/media.
//
// Organization admins upload; anyone can view (these images appear on public
// event pages). Files are kept in server storage and served by id.
const router = require("express").Router();
const UploadedImage = require("../models/UploadedImage");
const fileStorage = require("../services/fileStorage");
const { verifyToken, authorizeRoles } = require("../middleware/auth");
const { requireAdminOrg } = require("../middleware/orgAccess");
const { rawFileBody } = require("../middleware/rawFileBody");
const { ADMIN_ROLES } = require("../config/roles");
const { sendStoredFile } = require("../utils/sendStoredFile");
const httpError = require("../utils/httpError");

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
const IMAGE_MIME_TYPES = ["image/png", "image/jpeg", "image/webp"];
// Generous for real use; stops a compromised account from filling the disk.
const MAX_IMAGES_PER_DAY = 200;

// POST /api/media/images   Body: the image's raw bytes (JPEG, PNG or WebP, up to 5 MB).
// -> 201 { image: { id, mimeType, sizeBytes, createdAt, path } }
router.post(
  "/images",
  verifyToken,
  authorizeRoles(...ADMIN_ROLES),
  ...rawFileBody(MAX_IMAGE_BYTES),
  async (req, res) => {
    const organizationId = requireAdminOrg(req.user);
    if (!Buffer.isBuffer(req.body) || req.body.length === 0) {
      throw httpError(400, "Choose an image to upload");
    }
    const fileType = fileStorage.detectFileType(req.body);
    if (!fileType || !IMAGE_MIME_TYPES.includes(fileType.mimeType)) {
      throw httpError(400, "Only JPEG, PNG or WebP images are accepted");
    }

    const since = new Date(Date.now() - 24 * 60 * 60 * 1000);
    if ((await UploadedImage.countSince(organizationId, since)) >= MAX_IMAGES_PER_DAY) {
      throw httpError(429, "Your organization has reached today's image upload limit. Try again tomorrow");
    }

    const storageKey = await fileStorage.save(req.body, {
      folder: `images/${organizationId}`,
      extension: fileType.extension,
    });
    try {
      const image = await UploadedImage.create({
        organizationId,
        mimeType: fileType.mimeType,
        sizeBytes: req.body.length,
        storageKey,
        uploadedBy: req.user.id,
      });
      res.status(201).json({ image: { ...image, path: `/api/media/images/${image.id}` } });
    } catch (err) {
      await fileStorage.remove(storageKey).catch(() => {});
      throw err;
    }
  }
);

// GET /api/media/images/:id   (public) The image itself.
router.get("/images/:id", async (req, res) => {
  if (!UUID_RE.test(req.params.id)) throw httpError(404, "Image not found");
  const found = await UploadedImage.findWithStorageKey(req.params.id);
  if (!found) throw httpError(404, "Image not found");
  sendStoredFile(res, found.image, found.storageKey, { inline: true, publicCache: true });
});

module.exports = router;
