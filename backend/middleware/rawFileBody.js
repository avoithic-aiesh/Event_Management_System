const express = require("express");
const httpError = require("../utils/httpError");

// Reads the request body as raw bytes (the client sends the file itself, no
// multipart). A body over `limitBytes` becomes a clear 413 error.
function rawFileBody(limitBytes) {
  const megabytes = Math.round(limitBytes / (1024 * 1024));
  return [
    express.raw({ type: () => true, limit: limitBytes }),
    (err, _req, _res, next) => {
      if (err && err.type === "entity.too.large") {
        return next(httpError(413, `File must be ${megabytes} MB or smaller`));
      }
      next(err);
    },
  ];
}

module.exports = { rawFileBody };
