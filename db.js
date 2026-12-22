'use strict';
const crypto = require('node:crypto');
const { DatabaseSync } = require('node:sqlite');

// Adiciona uma coluna se ela ainda não existir, para bancos de versões antigas continuarem funcionando.
// Os nomes aqui são constantes do código, nunca vêm do usuário.
function ensureColumn(db, table, column, definition) {
  const columns = db.prepare(`PRAGMA table_info(${table})`).all();
  if (!columns.some((c) => c.name === column)) {
    db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
  }
}

function openDb(file = process.env.DB_FILE || 'atalho.db') {
  const db = new DatabaseSync(file);
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA foreign_keys = ON;

    CREATE TABLE IF NOT EXISTS users (
      id            INTEGER PRIMARY KEY AUTOINCREMENT,
      email         TEXT NOT NULL UNIQUE,
      name          TEXT NOT NULL,
      password_hash TEXT NOT NULL,
      created_at    TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS sessions (
      token_hash TEXT PRIMARY KEY,
      user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      expires_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS links (
      id         INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      slug       TEXT NOT NULL UNIQUE,
      url        TEXT NOT NULL,
      title      TEXT NOT NULL DEFAULT '',
      active     INTEGER NOT NULL DEFAULT 1,
      expires_at INTEGER,
      clicks     INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
    CREATE INDEX IF NOT EXISTS idx_links_user ON links(user_id);

    CREATE TABLE IF NOT EXISTS clicks (
      id       INTEGER PRIMARY KEY AUTOINCREMENT,
      link_id  INTEGER NOT NULL REFERENCES links(id) ON DELETE CASCADE,
      at       INTEGER NOT NULL,
      bot      INTEGER NOT NULL DEFAULT 0,
      referrer TEXT,
      device   TEXT NOT NULL,
      browser  TEXT NOT NULL,
      visitor  TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_clicks_link_at ON clicks(link_id, at);

    CREATE TABLE IF NOT EXISTS meta (
      key   TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );
  `);

  // Segredo usado para anonimizar visitantes. Guardado no banco para não mudar a cada reinício.
  if (!db.prepare("SELECT 1 FROM meta WHERE key = 'visitor_salt'").get()) {
    db.prepare("INSERT INTO meta (key, value) VALUES ('visitor_salt', ?)").run(crypto.randomBytes(24).toString('hex'));
  }
  return db;
}

module.exports = { openDb, ensureColumn };
