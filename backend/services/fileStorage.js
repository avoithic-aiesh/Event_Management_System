// Private file storage on the server's disk (env.STORAGE_DIR).
//
// Files are stored under random names; callers keep the returned storage key in
// the database and stream the file back only after their own access checks.
// The file type is decided from the file's bytes, never from its name or the
// Content-Type the client claimed.
const crypto = require("crypto");
const fs = require("fs");
const fsp = require("fs/promises");
const path = require("path");
const env = require("../config/env");

const FILE_TYPES = [
  { mimeType: "application/pdf", extension: "pdf", matches: (b) => startsWith(b, [0x25, 0x50, 0x44, 0x46, 0x2d]) },
  { mimeType: "image/png", extension: "png", matches: (b) => startsWith(b, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]) },
  { mimeType: "image/jpeg", extension: "jpg", matches: (b) => startsWith(b, [0xff, 0xd8, 0xff]) },
  {
    mimeType: "image/webp",
    extension: "webp",
    matches: (b) => b.length >= 12 && b.toString("ascii", 0, 4) === "RIFF" && b.toString("ascii", 8, 12) === "WEBP",
  },
];

const FOLDER_RE = /^[a-z0-9-]+(\/[a-z0-9-]+)*$/;

function startsWith(buffer, bytes) {
  return buffer.length >= bytes.length && bytes.every((byte, i) => buffer[i] === byte);
}

// { mimeType, extension } for PDF, PNG, JPEG and WebP files; null otherwise.
function detectFileType(buffer) {
  const type = FILE_TYPES.find((candidate) => candidate.matches(buffer));
  return type ? { mimeType: type.mimeType, extension: type.extension } : null;
}

// Absolute path for a storage key, refusing anything outside the storage root.
function resolveKey(storageKey) {
  const fullPath = path.resolve(env.STORAGE_DIR, storageKey);
  if (!fullPath.startsWith(env.STORAGE_DIR + path.sep)) {
    throw new Error("Invalid storage key");
  }
  return fullPath;
}

// Saves the bytes under `folder` (e.g. "organization-documents/<uuid>") and
// returns the storage key.
async function save(buffer, { folder, extension }) {
  if (!FOLDER_RE.test(folder)) throw new Error("Invalid storage folder");
  const storageKey = `${folder}/${crypto.randomUUID()}.${extension}`;
  const fullPath = resolveKey(storageKey);
  await fsp.mkdir(path.dirname(fullPath), { recursive: true });
  await fsp.writeFile(fullPath, buffer, { flag: "wx" });
  return storageKey;
}

function openReadStream(storageKey) {
  return fs.createReadStream(resolveKey(storageKey));
}

// Deletes the file; a file that is already gone is not an error.
async function remove(storageKey) {
  try {
    await fsp.unlink(resolveKey(storageKey));
  } catch (err) {
    if (err.code !== "ENOENT") throw err;
  }
}

module.exports = { detectFileType, save, openReadStream, remove };
