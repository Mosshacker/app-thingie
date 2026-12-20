const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const express = require("express");
const multer = require("multer");
const cookieParser = require("cookie-parser");

const app = express();
const port = Number(process.env.PORT || 3000);
const uploadDir = path.resolve(process.env.UPLOAD_DIR || "/data");
const password = process.env.UPLOAD_PASSWORD || "";
const sessionCookie = "photo_drop_session";
const sessionLifetimeMs = 7 * 24 * 60 * 60 * 1000;
const loginWindowMs = 15 * 60 * 1000;
const maxLoginAttempts = 10;
const sessions = new Map();
const loginAttempts = new Map();
const imageExtensions = new Set([".jpg", ".jpeg", ".png", ".gif", ".webp", ".avif", ".bmp", ".heic", ".heif"]);
const videoExtensions = new Set([".mp4", ".mov", ".m4v", ".webm"]);
const galleryExtensions = new Set([...imageExtensions, ...videoExtensions]);
const galleryPageSize = 48;

app.set("trust proxy", 1);
app.use(express.json({ limit: "10kb" }));
app.use(cookieParser());

function assertStorageReady() {
  const marker = path.join(uploadDir, ".photo-drop-storage");
  if (!fs.statSync(uploadDir).isDirectory()) {
    throw new Error(`UPLOAD_DIR is not a directory: ${uploadDir}`);
  }
  if (!fs.statSync(marker).isFile()) {
    throw new Error(`Storage marker is missing at ${marker}. Refusing to accept uploads.`);
  }
  fs.accessSync(uploadDir, fs.constants.W_OK);
}

function isSameOrigin(req) {
  const origin = req.get("origin");
  if (!origin) return false;
  try {
    return new URL(origin).origin === `${req.protocol}://${req.get("host")}`;
  } catch {
    return false;
  }
}

function requireSameOrigin(req, res, next) {
  if (!isSameOrigin(req)) {
    return res.status(403).json({ error: "Request origin was not accepted." });
  }
  next();
}

function isAuthenticated(req) {
  const token = req.cookies[sessionCookie];
  if (!token) return false;
  const expiresAt = sessions.get(token);
  if (!expiresAt || expiresAt <= Date.now()) {
    sessions.delete(token);
    return false;
  }
  return true;
}

function requireAuthentication(req, res, next) {
  if (!isAuthenticated(req)) {
    return res.status(401).json({ error: "Please sign in again to continue." });
  }
  next();
}

function requireStorage(req, res, next) {
  try {
    assertStorageReady();
  } catch (error) {
    console.error("Upload storage is unavailable:", error);
    return res.status(503).json({ error: "The external drive is unavailable or not writable. No files were uploaded." });
  }
  next();
}

function passwordMatches(candidate) {
  const submittedHash = crypto.createHash("sha256").update(candidate).digest();
  const configuredHash = crypto.createHash("sha256").update(password).digest();
  return crypto.timingSafeEqual(submittedHash, configuredHash);
}

function cleanExpiredSessions() {
  const now = Date.now();
  for (const [token, expiresAt] of sessions) {
    if (expiresAt <= now) sessions.delete(token);
  }
}

app.get("/", (_req, res) => {
  res.sendFile(path.join(__dirname, "main.html"));
});

app.get("/gallery", (_req, res) => {
  res.sendFile(path.join(__dirname, "main.html"));
});

app.get("/api/session", (req, res) => {
  res.json({ authenticated: isAuthenticated(req) });
});

app.get("/api/photos", requireAuthentication, requireStorage, async (_req, res) => {
  try {
    const rawOffset = _req.query.offset === undefined ? "0" : _req.query.offset;
    const offset = Number(rawOffset);
    const type = _req.query.type === undefined ? "all" : _req.query.type;
    if (!Number.isSafeInteger(offset) || offset < 0 || !["all", "photos", "videos"].includes(type)) {
      return res.status(400).json({ error: "Gallery page or media type is invalid." });
    }

    const folders = await fs.promises.readdir(uploadDir, { withFileTypes: true });
    const photoFolders = folders.filter((entry) => entry.isDirectory() && /^\d{4}-\d{2}-\d{2}$/.test(entry.name));
    const photos = [];

    for (const folder of photoFolders) {
      const entries = await fs.promises.readdir(path.join(uploadDir, folder.name), { withFileTypes: true });
      for (const entry of entries) {
        const extension = path.extname(entry.name).toLowerCase();
        if (!entry.isFile() || !galleryExtensions.has(extension)) continue;
        const isVideo = videoExtensions.has(extension);
        if ((type === "photos" && isVideo) || (type === "videos" && !isVideo)) continue;
        const filePath = path.join(uploadDir, folder.name, entry.name);
        const stats = await fs.promises.stat(filePath);
        const url = `/api/photos/${folder.name}/${encodeURIComponent(entry.name)}`;
        photos.push({
          name: displayFilename(entry.name),
          date: folder.name,
          size: stats.size,
          modifiedAt: stats.mtime.toISOString(),
          mediaType: isVideo ? "video" : "image",
          url,
          downloadUrl: `${url}?download=1`
        });
      }
    }

    photos.sort((first, second) => second.modifiedAt.localeCompare(first.modifiedAt) || first.name.localeCompare(second.name));
    const page = photos.slice(offset, offset + galleryPageSize);
    res.set("Cache-Control", "private, no-store");
    res.json({
      photos: page,
      total: photos.length,
      offset,
      nextOffset: offset + page.length,
      hasMore: offset + page.length < photos.length
    });
  } catch (error) {
    console.error("Could not list photos from storage:", error);
    res.status(503).json({ error: "Could not read the photo gallery from the external drive." });
  }
});

app.get("/api/photos/:date/:filename", requireAuthentication, requireStorage, async (req, res) => {
  const { date, filename } = req.params;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)
    || path.basename(filename) !== filename
    || !galleryExtensions.has(path.extname(filename).toLowerCase())) {
    return res.status(404).end();
  }

  const filePath = path.join(uploadDir, date, filename);
  try {
    const stats = await fs.promises.lstat(filePath);
    if (!stats.isFile()) return res.status(404).end();
    res.set("Cache-Control", "private, no-store");
    res.set("X-Content-Type-Options", "nosniff");
    if (req.query.download === "1") {
      return res.download(filePath, displayFilename(filename), (error) => {
        if (error && !res.headersSent) {
          console.error("Could not download photo from storage:", error);
          res.status(500).json({ error: "Could not download this file from the external drive." });
        }
      });
    }
    res.sendFile(filePath);
  } catch (error) {
    if (error.code === "ENOENT") return res.status(404).end();
    console.error("Could not read photo from storage:", error);
    res.status(500).json({ error: "Could not open this photo from the external drive." });
  }
});

function displayFilename(filename) {
  const extension = path.extname(filename);
  const name = path.basename(filename, extension);
  const uploadId = /-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  return `${name.replace(uploadId, "")}${extension}`;
}

app.post("/api/login", requireSameOrigin, (req, res) => {
  const now = Date.now();
  const attempts = loginAttempts.get(req.ip);
  for (const [ip, record] of loginAttempts) {
    if (now - record.startedAt >= loginWindowMs) loginAttempts.delete(ip);
  }
  if (attempts && now - attempts.startedAt < loginWindowMs && attempts.count >= maxLoginAttempts) {
    return res.status(429).json({ error: "Too many sign-in attempts. Please wait 15 minutes and try again." });
  }

  const candidate = req.body && typeof req.body.password === "string" ? req.body.password : "";
  if (!passwordMatches(candidate)) {
    if (!attempts || now - attempts.startedAt >= loginWindowMs) {
      loginAttempts.set(req.ip, { startedAt: now, count: 1 });
    } else {
      attempts.count += 1;
    }
    return res.status(401).json({ error: "That password wasn’t recognized." });
  }

  loginAttempts.delete(req.ip);
  cleanExpiredSessions();
  const token = crypto.randomBytes(32).toString("hex");
  const expiresAt = Date.now() + sessionLifetimeMs;
  sessions.set(token, expiresAt);
  res.cookie(sessionCookie, token, {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "strict",
    path: "/",
    maxAge: sessionLifetimeMs
  });
  res.json({ authenticated: true });
});

app.post("/api/logout", requireSameOrigin, (req, res) => {
  const token = req.cookies[sessionCookie];
  if (token) sessions.delete(token);
  res.clearCookie(sessionCookie, {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "strict",
    path: "/"
  });
  res.status(204).end();
});

const storage = multer.diskStorage({
  destination: (req, file, callback) => {
    const dateFolder = new Date().toISOString().slice(0, 10);
    const destination = path.join(uploadDir, dateFolder);
    fs.mkdir(destination, { recursive: true }, (error) => callback(error, destination));
  },
  filename: (_req, file, callback) => {
    const originalName = path.basename(file.originalname.replace(/\\/g, "/"));
    const originalExtension = path.extname(originalName);
    const extension = originalExtension.toLowerCase().replace(/[^a-z0-9.]/g, "").slice(0, 12);
    const baseName = path.basename(originalName, originalExtension)
      .replace(/[<>:"/\\|?*\x00-\x1f]/g, "_")
      .replace(/^\.+/, "")
      .trim()
      .slice(0, 100) || "upload";
    callback(null, `${baseName}-${crypto.randomUUID()}${extension}`);
  }
});

const receiveUploads = multer({
  storage,
  limits: {
    fileSize: 20 * 1024 * 1024 * 1024,
    files: 100
  }
}).array("files", 100);

app.post("/api/upload", requireSameOrigin, requireAuthentication, requireStorage, (req, res) => {
  receiveUploads(req, res, (error) => {
    if (error) {
      if (error instanceof multer.MulterError && error.code === "LIMIT_FILE_SIZE") {
        return res.status(413).json({ error: "A file is larger than the 20 GB per-file limit." });
      }
      if (error instanceof multer.MulterError) {
        return res.status(400).json({ error: `Upload could not be completed: ${error.message}` });
      }
      console.error("Upload storage error:", error);
      return res.status(500).json({ error: "The server could not save these files. Check the drive connection and available space." });
    }

    const savedFiles = (req.files || []).map((file) => ({
      originalName: file.originalname,
      savedAs: path.relative(uploadDir, file.path),
      size: file.size
    }));
    res.status(201).json({ files: savedFiles });
  });
});

app.use((error, _req, res, _next) => {
  console.error("Request error:", error);
  res.status(500).json({ error: "The server could not process this request." });
});

if (password.length < 16) {
  throw new Error("Set UPLOAD_PASSWORD to a unique password with at least 16 characters.");
}

assertStorageReady();

app.listen(port, "0.0.0.0", () => {
  console.log(`Photo Drop listening on port ${port}; uploads go to ${uploadDir}`);
});
