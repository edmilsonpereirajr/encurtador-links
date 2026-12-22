'use strict';
const http = require('node:http');
const fs = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const { promisify } = require('node:util');
const { openDb } = require('./db');
const {
  HttpError, randomSlug, validSlug, validUrl, parseUserAgent, referrerHost, visitorId, parseTz, dayRange,
} = require('./lib');

const scrypt = promisify(crypto.scrypt);

const PUBLIC_DIR = path.join(__dirname, 'public');
const SESSION_MS = 7 * 24 * 60 * 60 * 1000;
const MAX_BODY = 10 * 1024;
const MAX_LINKS_PER_USER = 200;
const MAX_EXPIRY_MS = 5 * 365 * 24 * 60 * 60 * 1000;
const STATS_RANGES = [7, 30, 90];
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
};

/* ---------- Senhas, sessões e limites ---------- */

const sha256 = (value) => crypto.createHash('sha256').update(value).digest('hex');

async function hashPassword(password) {
  const salt = crypto.randomBytes(16);
  const key = await scrypt(password, salt, 64);
  return `${salt.toString('hex')}:${key.toString('hex')}`;
}

async function verifyPassword(password, stored) {
  const [saltHex, keyHex] = stored.split(':');
  const expected = Buffer.from(keyHex, 'hex');
  const key = await scrypt(password, Buffer.from(saltHex, 'hex'), expected.length);
  return crypto.timingSafeEqual(key, expected);
}

function createRateLimiter(limit, windowMs) {
  const hits = new Map();
  return {
    // Retorna false quando a chave passou do limite na janela atual.
    hit(key) {
      const now = Date.now();
      if (hits.size > 10000) {
        for (const [k, v] of hits) if (v.resetAt <= now) hits.delete(k);
      }
      const entry = hits.get(key);
      if (!entry || entry.resetAt <= now) {
        hits.set(key, { count: 1, resetAt: now + windowMs });
        return true;
      }
      entry.count += 1;
      return entry.count <= limit;
    },
    reset(key) {
      hits.delete(key);
    },
  };
}

function getCookie(req, name) {
  const header = req.headers.cookie;
  if (!header) return null;
  for (const part of header.split(';')) {
    const i = part.indexOf('=');
    if (i === -1) continue;
    if (part.slice(0, i).trim() === name) {
      try {
        return decodeURIComponent(part.slice(i + 1).trim());
      } catch {
        return null;
      }
    }
  }
  return null;
}

/* ---------- Validação ---------- */

function validEmail(value) {
  const email = typeof value === 'string' ? value.trim().toLowerCase() : '';
  if (!email || email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    throw new HttpError(400, 'Informe um e-mail válido.');
  }
  return email;
}

function validPassword(value) {
  if (typeof value !== 'string' || value.length < 8 || value.length > 128) {
    throw new HttpError(400, 'A senha deve ter de 8 a 128 caracteres.');
  }
  return value;
}

function validName(value) {
  const name = typeof value === 'string' ? value.trim() : '';
  if (!name || name.length > 60) throw new HttpError(400, 'Informe um nome de até 60 caracteres.');
  return name;
}

function validTitle(value) {
  if (value === undefined || value === null) return '';
  if (typeof value !== 'string' || value.trim().length > 80) {
    throw new HttpError(400, 'O nome do link deve ter até 80 caracteres.');
  }
  return value.trim();
}

// Data de validade em milissegundos (ou null = sem validade). Precisa estar no futuro.
function validExpiry(value) {
  if (value === null || value === undefined || value === '') return null;
  const ms = typeof value === 'number' ? value : typeof value === 'string' ? Date.parse(value) : NaN;
  if (!Number.isFinite(ms)) throw new HttpError(400, 'Data de validade inválida.');
  const now = Date.now();
  if (ms <= now) throw new HttpError(400, 'A validade precisa ser uma data no futuro.');
  if (ms > now + MAX_EXPIRY_MS) throw new HttpError(400, 'A validade pode ser de no máximo 5 anos.');
  return Math.floor(ms);
}

/* ---------- HTTP ---------- */

function send(res, status, body, headers = {}) {
  if (body === null) {
    res.writeHead(status, headers);
    res.end();
    return;
  }
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    ...headers,
  });
  res.end(JSON.stringify(body));
}

function readJson(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    let tooBig = false;
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > MAX_BODY) {
        tooBig = true;
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (tooBig) return reject(new HttpError(413, 'Corpo da requisição muito grande.'));
      if (!chunks.length) return resolve({});
      try {
        const value = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        if (value === null || typeof value !== 'object' || Array.isArray(value)) throw new Error();
        resolve(value);
      } catch {
        reject(new HttpError(400, 'JSON inválido.'));
      }
    });
    req.on('error', reject);
  });
}

function setSecurityHeaders(res) {
  res.setHeader(
    'Content-Security-Policy',
    "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; frame-ancestors 'none'; base-uri 'none'; form-action 'self'"
  );
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'no-referrer');
}

async function readPublic(name) {
  return fs.readFile(path.join(PUBLIC_DIR, name));
}

async function serveStatic(req, res, pathname) {
  let decoded;
  try {
    decoded = decodeURIComponent(pathname === '/' ? '/index.html' : pathname);
  } catch {
    throw new HttpError(400, 'URL inválida.');
  }
  const file = path.normalize(path.join(PUBLIC_DIR, decoded));
  if (!file.startsWith(PUBLIC_DIR + path.sep)) throw new HttpError(403, 'Acesso negado.');
  let data;
  try {
    data = await fs.readFile(file);
  } catch {
    throw new HttpError(404, 'Página não encontrada.');
  }
  res.writeHead(200, {
    'Content-Type': MIME[path.extname(file)] || 'application/octet-stream',
    'Cache-Control': 'no-cache',
  });
  res.end(req.method === 'HEAD' ? undefined : data);
}

async function sendPage(req, res, status, name) {
  const data = await readPublic(name);
  res.writeHead(status, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(req.method === 'HEAD' ? undefined : data);
}

/* ---------- Aplicação ---------- */

function createApp({
  db,
  secureCookies = process.env.NODE_ENV === 'production',
  trustProxy = process.env.TRUST_PROXY === '1',
  baseUrl = process.env.BASE_URL || '',
  createLimitPerHour = 30,
  clickLimitPerMinute = 120,
}) {
  const loginLimiter = createRateLimiter(10, 15 * 60 * 1000);
  const registerLimiter = createRateLimiter(20, 60 * 60 * 1000);
  const createLimiter = createRateLimiter(createLimitPerHour, 60 * 60 * 1000);
  const clickLimiter = createRateLimiter(clickLimitPerMinute, 60 * 1000);
  // Hash falso: login de e-mail inexistente gasta o mesmo tempo que um real.
  const dummyHash = hashPassword('senha-falsa-para-igualar-o-tempo');
  const salt = db.prepare("SELECT value FROM meta WHERE key = 'visitor_salt'").get().value;
  const LINK_COLS = 'id, slug, url, title, active, expires_at, clicks, created_at';

  const q = {
    userByEmail: db.prepare('SELECT id, email, name, password_hash FROM users WHERE email = ?'),
    insertUser: db.prepare('INSERT INTO users (email, name, password_hash) VALUES (?, ?, ?)'),
    insertSession: db.prepare('INSERT INTO sessions (token_hash, user_id, expires_at) VALUES (?, ?, ?)'),
    sessionUser: db.prepare(
      'SELECT u.id, u.email, u.name FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token_hash = ? AND s.expires_at > ?'
    ),
    deleteSession: db.prepare('DELETE FROM sessions WHERE token_hash = ?'),
    purgeSessions: db.prepare('DELETE FROM sessions WHERE expires_at <= ?'),

    listLinks: db.prepare(`SELECT ${LINK_COLS} FROM links WHERE user_id = ? ORDER BY id DESC`),
    getLink: db.prepare(`SELECT ${LINK_COLS} FROM links WHERE id = ? AND user_id = ?`),
    countLinks: db.prepare('SELECT COUNT(*) AS n FROM links WHERE user_id = ?'),
    insertLink: db.prepare('INSERT INTO links (user_id, slug, url, title, expires_at) VALUES (?, ?, ?, ?, ?)'),
    deleteLink: db.prepare('DELETE FROM links WHERE id = ? AND user_id = ?'),
    bySlug: db.prepare('SELECT id, url, active, expires_at FROM links WHERE slug = ?'),

    insertClick: db.prepare(
      'INSERT INTO clicks (link_id, at, bot, referrer, device, browser, visitor) VALUES (?, ?, ?, ?, ?, ?, ?)'
    ),
    bumpClicks: db.prepare('UPDATE links SET clicks = clicks + 1 WHERE id = ?'),
  };

  function clientIp(req) {
    if (trustProxy) {
      const forwarded = req.headers['x-forwarded-for'];
      if (forwarded) return String(forwarded).split(',')[0].trim();
    }
    return req.socket.remoteAddress || 'desconhecido';
  }

  // Endereço do próprio encurtador, para montar o link curto que a pessoa copia.
  function origin(req) {
    if (baseUrl) return baseUrl.replace(/\/+$/, '');
    const host = /^[a-z0-9.-]+(:\d{1,5})?$/i.test(req.headers.host || '') ? req.headers.host : 'localhost';
    const forwardedProto = trustProxy ? String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim() : '';
    return `${forwardedProto === 'https' ? 'https' : 'http'}://${host}`;
  }

  function ownHost(req) {
    try {
      return new URL(origin(req)).host;
    } catch {
      return '';
    }
  }

  function sessionCookie(token, maxAgeSeconds) {
    return `sid=${token}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${maxAgeSeconds}${secureCookies ? '; Secure' : ''}`;
  }

  function createSession(userId) {
    const token = crypto.randomBytes(32).toString('base64url');
    q.insertSession.run(sha256(token), userId, Date.now() + SESSION_MS);
    return token;
  }

  function currentUser(req) {
    const token = getCookie(req, 'sid');
    return token ? q.sessionUser.get(sha256(token), Date.now()) : undefined;
  }

  function requireUser(req) {
    const user = currentUser(req);
    if (!user) throw new HttpError(401, 'Você precisa entrar para continuar.');
    return user;
  }

  const linkJson = (row, base, spark) => ({
    id: Number(row.id),
    slug: row.slug,
    shortUrl: `${base}/${row.slug}`,
    url: row.url,
    title: row.title,
    active: row.active === 1,
    expiresAt: row.expires_at === null ? null : new Date(Number(row.expires_at)).toISOString(),
    expired: row.expires_at !== null && Number(row.expires_at) <= Date.now(),
    clicks: Number(row.clicks),
    createdAt: row.created_at,
    ...(spark ? { spark } : {}),
  });

  // Cliques por dia dos últimos 7 dias para cada link do usuário (mini gráfico da lista).
  function sparklines(userId, tzMin) {
    const { sinceUtc, labels } = dayRange(7, tzMin);
    const rows = db
      .prepare(
        `SELECT c.link_id AS link_id, strftime('%Y-%m-%d', (c.at + ?) / 1000, 'unixepoch') AS day, COUNT(*) AS n
         FROM clicks c JOIN links l ON l.id = c.link_id
         WHERE l.user_id = ? AND c.bot = 0 AND c.at >= ?
         GROUP BY c.link_id, day`
      )
      .all(tzMin * 60000, userId, sinceUtc);
    const map = new Map();
    for (const r of rows) {
      if (!map.has(r.link_id)) map.set(r.link_id, new Map());
      map.get(r.link_id).set(r.day, Number(r.n));
    }
    return (linkId) => labels.map((d) => (map.get(linkId) && map.get(linkId).get(d)) || 0);
  }

  function linkStats(link, days, tzMin) {
    const { sinceUtc, labels } = dayRange(days, tzMin);
    const id = link.id;
    const perDay = new Map(
      db
        .prepare(
          `SELECT strftime('%Y-%m-%d', (at + ?) / 1000, 'unixepoch') AS day, COUNT(*) AS n
           FROM clicks WHERE link_id = ? AND bot = 0 AND at >= ? GROUP BY day`
        )
        .all(tzMin * 60000, id, sinceUtc)
        .map((r) => [r.day, Number(r.n)])
    );
    const totals = db
      .prepare(
        `SELECT SUM(bot = 0) AS clicks, COUNT(DISTINCT CASE WHEN bot = 0 THEN visitor END) AS visitors, SUM(bot = 1) AS bots
         FROM clicks WHERE link_id = ? AND at >= ?`
      )
      .get(id, sinceUtc);
    const top = (column, limit) =>
      db
        .prepare(
          `SELECT COALESCE(${column}, 'Direto') AS name, COUNT(*) AS n FROM clicks
           WHERE link_id = ? AND bot = 0 AND at >= ? GROUP BY name ORDER BY n DESC, name ASC LIMIT ${limit}`
        )
        .all(id, sinceUtc)
        .map((r) => ({ name: r.name, count: Number(r.n) }));
    const recent = db
      .prepare('SELECT at, referrer, device, browser FROM clicks WHERE link_id = ? AND bot = 0 ORDER BY id DESC LIMIT 10')
      .all(id)
      .map((r) => ({ at: new Date(Number(r.at)).toISOString(), referrer: r.referrer || 'Direto', device: r.device, browser: r.browser }));
    return {
      days,
      totals: { clicks: Number(totals.clicks || 0), visitors: Number(totals.visitors || 0), bots: Number(totals.bots || 0) },
      byDay: labels.map((day) => ({ day, clicks: perDay.get(day) || 0 })),
      referrers: top('referrer', 6),
      devices: top('device', 3),
      browsers: top('browser', 6),
      recent,
    };
  }

  function insertLinkWithSlug(userId, url, title, expiresAt, customSlug) {
    if (customSlug) {
      try {
        return Number(q.insertLink.run(userId, customSlug, url, title, expiresAt).lastInsertRowid);
      } catch (err) {
        if (/UNIQUE/i.test(err.message)) throw new HttpError(409, 'Esse endereço curto já está em uso. Escolha outro.');
        throw err;
      }
    }
    for (let i = 0; i < 8; i++) {
      try {
        return Number(q.insertLink.run(userId, randomSlug(i < 5 ? 6 : 7), url, title, expiresAt).lastInsertRowid);
      } catch (err) {
        if (!/UNIQUE/i.test(err.message)) throw err;
      }
    }
    throw new HttpError(503, 'Não foi possível gerar um endereço agora. Tente de novo.');
  }

  async function api(req, res, url) {
    const { pathname, searchParams } = url;
    const method = req.method;

    // Defesa extra contra CSRF: só aceitamos JSON em requisições com corpo.
    if ((method === 'POST' || method === 'PATCH') && !/^application\/json/i.test(req.headers['content-type'] || '')) {
      throw new HttpError(415, 'Use Content-Type: application/json.');
    }

    if (pathname === '/api/register' && method === 'POST') {
      if (!registerLimiter.hit(clientIp(req))) throw new HttpError(429, 'Muitas tentativas. Tente novamente mais tarde.');
      const body = await readJson(req);
      const name = validName(body.name);
      const email = validEmail(body.email);
      const password = validPassword(body.password);
      if (q.userByEmail.get(email)) throw new HttpError(409, 'Este e-mail já está cadastrado.');
      const hash = await hashPassword(password);
      let id;
      try {
        id = Number(q.insertUser.run(email, name, hash).lastInsertRowid);
      } catch (err) {
        if (/UNIQUE/i.test(err.message)) throw new HttpError(409, 'Este e-mail já está cadastrado.');
        throw err;
      }
      const token = createSession(id);
      return send(res, 201, { user: { id, name, email } }, { 'Set-Cookie': sessionCookie(token, SESSION_MS / 1000) });
    }

    if (pathname === '/api/login' && method === 'POST') {
      const body = await readJson(req);
      if (typeof body.email !== 'string' || typeof body.password !== 'string' || body.email.length > 254 || body.password.length > 128) {
        throw new HttpError(400, 'Informe e-mail e senha.');
      }
      const email = body.email.trim().toLowerCase();
      const key = `${clientIp(req)}|${email}`;
      if (!loginLimiter.hit(key)) throw new HttpError(429, 'Muitas tentativas de login. Aguarde alguns minutos.');
      const user = q.userByEmail.get(email);
      const ok = await verifyPassword(body.password, user ? user.password_hash : await dummyHash);
      if (!user || !ok) throw new HttpError(401, 'E-mail ou senha incorretos.');
      loginLimiter.reset(key);
      q.purgeSessions.run(Date.now());
      const token = createSession(user.id);
      return send(
        res, 200,
        { user: { id: Number(user.id), name: user.name, email: user.email } },
        { 'Set-Cookie': sessionCookie(token, SESSION_MS / 1000) }
      );
    }

    if (pathname === '/api/logout' && method === 'POST') {
      const token = getCookie(req, 'sid');
      if (token) q.deleteSession.run(sha256(token));
      return send(res, 204, null, { 'Set-Cookie': sessionCookie('', 0) });
    }

    if (pathname === '/api/me' && method === 'GET') {
      const user = requireUser(req);
      return send(res, 200, { user: { id: Number(user.id), name: user.name, email: user.email } });
    }

    if (pathname === '/api/links' && method === 'GET') {
      const user = requireUser(req);
      const base = origin(req);
      const spark = sparklines(user.id, parseTz(searchParams.get('tz')));
      return send(res, 200, { links: q.listLinks.all(user.id).map((r) => linkJson(r, base, spark(r.id))) });
    }

    if (pathname === '/api/links' && method === 'POST') {
      const user = requireUser(req);
      if (!createLimiter.hit(String(user.id))) throw new HttpError(429, 'Você criou muitos links em pouco tempo. Tente de novo mais tarde.');
      const body = await readJson(req);
      const target = validUrl(body.url, ownHost(req));
      const slug = body.slug === undefined || body.slug === null || body.slug === '' ? null : validSlug(body.slug);
      const title = validTitle(body.title);
      const expiresAt = validExpiry(body.expiresAt);
      if (Number(q.countLinks.get(user.id).n) >= MAX_LINKS_PER_USER) {
        throw new HttpError(409, `Você chegou ao limite de ${MAX_LINKS_PER_USER} links. Apague algum para criar outro.`);
      }
      const id = insertLinkWithSlug(user.id, target, title, expiresAt, slug);
      return send(res, 201, { link: linkJson(q.getLink.get(id, user.id), origin(req), new Array(7).fill(0)) });
    }

    const match = pathname.match(/^\/api\/links\/(\d{1,15})(\/stats)?$/);
    if (match) {
      const user = requireUser(req);
      const id = Number(match[1]);
      const link = q.getLink.get(id, user.id);
      if (!link) throw new HttpError(404, 'Link não encontrado.');

      if (match[2]) {
        if (method !== 'GET') throw new HttpError(405, 'Método não permitido.');
        const days = Number(searchParams.get('days') || 7);
        if (!STATS_RANGES.includes(days)) throw new HttpError(400, 'Período inválido. Use 7, 30 ou 90 dias.');
        return send(res, 200, { link: linkJson(link, origin(req)), stats: linkStats(link, days, parseTz(searchParams.get('tz'))) });
      }

      if (method === 'GET') return send(res, 200, { link: linkJson(link, origin(req)) });

      if (method === 'DELETE') {
        q.deleteLink.run(id, user.id);
        return send(res, 204, null);
      }

      if (method === 'PATCH') {
        const body = await readJson(req);
        const fields = [];
        const values = [];
        if ('url' in body) {
          fields.push('url = ?');
          values.push(validUrl(body.url, ownHost(req)));
        }
        if ('title' in body) {
          fields.push('title = ?');
          values.push(validTitle(body.title));
        }
        if ('active' in body) {
          if (typeof body.active !== 'boolean') throw new HttpError(400, 'O campo "active" deve ser verdadeiro ou falso.');
          fields.push('active = ?');
          values.push(body.active ? 1 : 0);
        }
        if ('expiresAt' in body) {
          fields.push('expires_at = ?');
          values.push(validExpiry(body.expiresAt));
        }
        if (!fields.length) throw new HttpError(400, 'Nada para atualizar.');
        db.prepare(`UPDATE links SET ${fields.join(', ')} WHERE id = ? AND user_id = ?`).run(...values, id, user.id);
        return send(res, 200, { link: linkJson(q.getLink.get(id, user.id), origin(req)) });
      }
    }

    throw new HttpError(404, 'Rota não encontrada.');
  }

  // Redireciona e registra o clique. Se algo falhar ao registrar, a pessoa ainda chega ao destino.
  async function redirect(req, res, slug) {
    const link = q.bySlug.get(slug);
    if (!link) return sendPage(req, res, 404, 'nao-encontrado.html');
    if (link.active !== 1) return sendPage(req, res, 410, 'desativado.html');
    if (link.expires_at !== null && Number(link.expires_at) <= Date.now()) return sendPage(req, res, 410, 'expirado.html');

    const prefetch = /prefetch|prerender/i.test(`${req.headers['purpose'] || ''} ${req.headers['sec-purpose'] || ''}`);
    if (req.method === 'GET' && !prefetch) {
      const ip = clientIp(req);
      if (clickLimiter.hit(ip)) {
        try {
          const ua = String(req.headers['user-agent'] || '');
          const info = parseUserAgent(ua);
          const now = Date.now();
          const day = new Date(now).toISOString().slice(0, 10);
          q.insertClick.run(
            link.id, now, info.bot ? 1 : 0, referrerHost(req.headers.referer, ownHost(req)), info.device, info.browser,
            visitorId(salt, day, ip, ua)
          );
          if (!info.bot) q.bumpClicks.run(link.id);
        } catch (err) {
          console.error('Falha ao registrar clique:', err);
        }
      }
    }
    res.writeHead(302, { Location: link.url, 'Cache-Control': 'no-store' });
    res.end();
  }

  return async function handler(req, res) {
    setSecurityHeaders(res);
    try {
      let url;
      try {
        url = new URL(req.url, 'http://localhost');
      } catch {
        throw new HttpError(400, 'URL inválida.');
      }
      const { pathname } = url;
      if (pathname === '/health') return send(res, 200, { status: 'ok' });
      if (pathname.startsWith('/api/')) return await api(req, res, url);
      if (req.method !== 'GET' && req.method !== 'HEAD') throw new HttpError(405, 'Método não permitido.');

      const slugMatch = pathname.match(/^\/([A-Za-z0-9_-]{3,32})$/);
      if (slugMatch) return await redirect(req, res, slugMatch[1].toLowerCase());
      if (pathname === '/' || /\.[a-z0-9]+$/i.test(pathname)) return await serveStatic(req, res, pathname);
      return await sendPage(req, res, 404, 'nao-encontrado.html');
    } catch (err) {
      if (res.headersSent) {
        res.end();
        return;
      }
      if (err instanceof HttpError) {
        send(res, err.status, { error: err.message }, err.status === 413 ? { Connection: 'close' } : {});
      } else {
        console.error(err);
        send(res, 500, { error: 'Erro interno do servidor.' });
      }
    }
  };
}

function createServer(options = {}) {
  const db = options.db || openDb();
  const server = http.createServer(createApp({ ...options, db }));
  server.on('close', () => {
    try {
      db.close();
    } catch {
      /* já fechado */
    }
  });
  return server;
}

if (require.main === module) {
  const port = Number(process.env.PORT) || 3000;
  const server = createServer();
  server.listen(port, () => console.log(`Atalho rodando em http://localhost:${port}`));
  process.on('SIGTERM', () => server.close(() => process.exit(0)));
  process.on('SIGINT', () => server.close(() => process.exit(0)));
}

module.exports = { createServer, createApp };
