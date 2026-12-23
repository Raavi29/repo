import express from 'express';
import helmet from 'helmet';
import multer from 'multer';
import { rateLimit } from 'express-rate-limit';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseTicket } from './store.js';

const publicDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'public');
const HOUR = 60 * 60 * 1000;
export const KEEP_HOURS = [1, 24, 72, 168];

function describe(row) {
  return {
    id: row.id,
    name: row.original_name,
    size: row.size,
    uploadedAt: new Date(row.uploaded_at).toISOString(),
    expiresAt: new Date(row.expires_at).toISOString(),
    downloads: row.downloads,
  };
}

// Keep the name readable but drop path parts and control characters.
function cleanName(name) {
  const base = String(name).split(/[\\/]/).pop().replace(/[\u0000-\u001f\u007f]/g, '').trim();
  return base.slice(-200) || 'file';
}

export function createApp({ store, maxFileBytes, maxTotalBytes, rateLimits = true }) {
  const app = express();
  app.disable('x-powered-by');

  app.use(helmet({
    contentSecurityPolicy: {
      directives: {
        defaultSrc: ["'self'"],
        styleSrc: ["'self'"],
        imgSrc: ["'self'", 'data:'],
        upgradeInsecureRequests: null, // the app is normally run on http://localhost
      },
    },
    strictTransportSecurity: false,
    referrerPolicy: { policy: 'no-referrer' }, // ticket numbers are in the URL
  }));

  const limit = (max) => rateLimit({
    windowMs: 60 * 1000,
    limit: max,
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    skip: () => !rateLimits,
    message: { error: 'Too many requests. Wait a minute and try again.' },
  });

  const upload = multer({
    storage: multer.diskStorage({
      destination: store.uploadsDir,
      filename: (req, file, done) => done(null, randomUUID()), // never the user's file name
    }),
    limits: { fileSize: maxFileBytes, files: 1, fields: 5 },
    defParamCharset: 'utf8', // so Hindi and accented file names survive
  }).single('file');

  function lookUp(req, res, next) {
    const id = parseTicket(req.params.id);
    const row = id && store.find(id);
    if (!row) {
      return res.status(404).json({ error: 'No file has this ticket number. It may have expired or been deleted.' });
    }
    req.row = row;
    next();
  }

  app.get('/config', (req, res) => res.json({ maxFileBytes, keepHours: KEEP_HOURS }));

  app.post('/upload', limit(20), (req, res, next) => {
    const incoming = Number(req.headers['content-length'] ?? 0);
    if (store.usedBytes() + incoming > maxTotalBytes) {
      return res.status(507).json({ error: 'The server is full. Try again after some files have expired.' });
    }
    next();
  }, upload, (req, res) => {
    if (!req.file) return res.status(400).json({ error: 'Choose a file first.' });

    const hours = Number(req.body.keepHours ?? 24);
    if (!KEEP_HOURS.includes(hours)) {
      fs.rmSync(req.file.path, { force: true });
      return res.status(400).json({ error: `keepHours must be one of ${KEEP_HOURS.join(', ')}.` });
    }

    try {
      const { row, deleteToken } = store.add({
        originalName: cleanName(req.file.originalname),
        storedName: req.file.filename,
        size: req.file.size,
        expiresAt: Date.now() + hours * HOUR,
      });
      res.status(201).json({ ...describe(row), deleteToken });
    } catch (err) {
      fs.rmSync(req.file.path, { force: true });
      throw err;
    }
  });

  app.get('/file/:id', limit(60), lookUp, (req, res) => res.json(describe(req.row)));

  app.get('/download/:id', limit(60), lookUp, (req, res, next) => {
    // Always sent as an attachment and as plain bytes, so an uploaded HTML page
    // can never run as part of this site.
    res.type('application/octet-stream');
    res.download(path.basename(store.filePath(req.row)), req.row.original_name, { root: store.uploadsDir }, (err) => {
      if (!err) store.countDownload(req.row.id);
      else if (!res.headersSent) next(err);
    });
  });

  app.delete('/file/:id', limit(30), lookUp, (req, res) => {
    if (!store.ownsStub(req.row, req.get('x-delete-token'))) {
      return res.status(403).json({ error: 'Only the browser that uploaded this file can delete it.' });
    }
    store.discard(req.row);
    res.status(204).end();
  });

  app.use(express.static(publicDir));
  app.get('/t/:id', (req, res) => res.sendFile('index.html', { root: publicDir }));

  app.use((req, res) => res.status(404).json({ error: 'Not found' }));

  app.use((err, req, res, next) => {
    if (res.headersSent) return next(err);
    if (err.code === 'LIMIT_FILE_SIZE') {
      const mb = Math.floor(maxFileBytes / 1024 / 1024);
      return res.status(413).json({ error: `This file is too big. The limit is ${mb} MB.` });
    }
    if (err instanceof multer.MulterError) {
      return res.status(400).json({ error: 'Send exactly one file, in a field called "file".' });
    }
    if (err.status >= 400 && err.status < 500) return res.status(err.status).json({ error: err.message });
    console.error(err);
    res.status(500).json({ error: 'Something broke on the server. The file was not saved.' });
  });

  return app;
}
