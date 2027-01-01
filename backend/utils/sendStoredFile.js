const fileStorage = require("../services/fileStorage");

// Streams a stored file to the client after the caller's access checks.
// `file` is { mimeType, sizeBytes, originalName? }; `storageKey` comes from the model.
//
// Private files (the default) are sent as downloads and never cached.
// Public images pass { inline: true, publicCache: true }: they render in the page,
// may be cached for a long time (a stored file never changes), and may be shown
// by the frontend, which runs on another origin.
function sendStoredFile(res, file, storageKey, { inline = false, publicCache = false } = {}) {
  const headers = {
    "Content-Type": file.mimeType,
    "Content-Length": String(file.sizeBytes),
    "Cache-Control": publicCache ? "public, max-age=31536000, immutable" : "private, no-store",
    "X-Content-Type-Options": "nosniff",
  };
  if (inline) {
    headers["Content-Disposition"] = "inline";
    // helmet defaults to same-origin, which would stop the frontend showing the image.
    headers["Cross-Origin-Resource-Policy"] = "cross-origin";
  } else {
    const name = file.originalName || "download";
    const safeName = name.replace(/[^\w.\- ]/g, "_");
    headers["Content-Disposition"] =
      `attachment; filename="${safeName}"; filename*=UTF-8''${encodeURIComponent(name)}`;
  }
  res.set(headers);

  const stream = fileStorage.openReadStream(storageKey);
  stream.on("error", (err) => {
    if (err.code === "ENOENT" && !res.headersSent) {
      // Replace the file headers with a plain JSON error.
      res.removeHeader("Content-Disposition");
      res.set({ "Content-Type": "application/json", "Cache-Control": "no-store" });
      res.status(404).json({ message: "The stored file is missing" });
      return;
    }
    res.destroy(err);
  });
  stream.pipe(res);
}

module.exports = { sendStoredFile };
