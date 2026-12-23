// Everything that touches the disk: the SQLite table and the uploads folder.
import { DatabaseSync } from 'node:sqlite';
import { createHash, randomBytes, randomInt, timingSafeEqual } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

// No 0/O, 1/I/L or U, so a ticket number can be read out loud or copied by hand.
const ALPHABET = '23456789ABCDEFGHJKMNPQRSTVWXYZ';
const TICKET = new RegExp(`^[${ALPHABET}]{12}$`);

function newTicket() {
  return Array.from({ length: 12 }, () => ALPHABET[randomInt(ALPHABET.length)]).join('');
}

/** "k7qp-4m2x-9trd" -> "K7QP4M2X9TRD", or null if it cannot be a ticket. */
export function parseTicket(value) {
  const cleaned = String(value ?? '').toUpperCase().replace(/[\s-]/g, '');
  return TICKET.test(cleaned) ? cleaned : null;
}

const hash = (token) => createHash('sha256').update(token).digest();

export function openStore(dataDir) {
  const uploadsDir = path.join(dataDir, 'uploads');
  fs.mkdirSync(uploadsDir, { recursive: true });

  const db = new DatabaseSync(path.join(dataDir, 'files.db'));
  db.exec(`
    PRAGMA journal_mode = WAL;
    CREATE TABLE IF NOT EXISTS files (
      id            TEXT PRIMARY KEY,
      original_name TEXT NOT NULL,
      stored_name   TEXT NOT NULL,
      size          INTEGER NOT NULL,
      delete_hash   BLOB NOT NULL,
      uploaded_at   INTEGER NOT NULL,
      expires_at    INTEGER NOT NULL,
      downloads     INTEGER NOT NULL DEFAULT 0
    );
    CREATE INDEX IF NOT EXISTS files_expires ON files (expires_at);
  `);

  const sql = {
    insert: db.prepare(`INSERT INTO files
      (id, original_name, stored_name, size, delete_hash, uploaded_at, expires_at)
      VALUES (?, ?, ?, ?, ?, ?, ?)`),
    get: db.prepare('SELECT * FROM files WHERE id = ?'),
    remove: db.prepare('DELETE FROM files WHERE id = ?'),
    expired: db.prepare('SELECT * FROM files WHERE expires_at <= ?'),
    count: db.prepare('UPDATE files SET downloads = downloads + 1 WHERE id = ?'),
    used: db.prepare('SELECT COALESCE(SUM(size), 0) AS bytes FROM files'),
  };

  const filePath = (row) => path.join(uploadsDir, row.stored_name);

  function discard(row) {
    sql.remove.run(row.id);
    fs.rmSync(filePath(row), { force: true });
  }

  return {
    uploadsDir,

    add({ originalName, storedName, size, expiresAt }) {
      const id = newTicket();
      const deleteToken = randomBytes(24).toString('base64url');
      sql.insert.run(id, originalName, storedName, size, hash(deleteToken), Date.now(), expiresAt);
      return { row: sql.get.get(id), deleteToken };
    },

    /** The row for a ticket, or null if it is unknown, expired or missing on disk. */
    find(id) {
      const row = sql.get.get(id);
      if (!row) return null;
      if (row.expires_at <= Date.now() || !fs.existsSync(filePath(row))) {
        discard(row);
        return null;
      }
      return row;
    },

    filePath,
    countDownload: (id) => sql.count.run(id),
    usedBytes: () => sql.used.get().bytes,
    ownsStub: (row, token) => timingSafeEqual(hash(String(token ?? '')), Buffer.from(row.delete_hash)),
    discard,

    sweep() {
      const rows = sql.expired.all(Date.now());
      rows.forEach(discard);
      return rows.length;
    },

    close: () => db.close(),
  };
}
