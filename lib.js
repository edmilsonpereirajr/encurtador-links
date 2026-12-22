'use strict';
const crypto = require('node:crypto');

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

/* ---------- Slugs ---------- */

// Sem letras parecidas (0/o, 1/l/i) para o código ser fácil de ler e ditar.
const SLUG_ALPHABET = 'abcdefghjkmnpqrstuvwxyz23456789';
const SLUG_RE = /^[a-z0-9][a-z0-9_-]{2,31}$/;
const RESERVED = new Set([
  'api', 'app', 'login', 'logout', 'register', 'admin', 'static', 'assets', 'index', 'health',
  'favicon', 'robots', 'sitemap', 'stats', 'about', 'help', 'terms', 'privacy',
]);

function randomSlug(length = 6) {
  let out = '';
  for (let i = 0; i < length; i++) out += SLUG_ALPHABET[crypto.randomInt(SLUG_ALPHABET.length)];
  return out;
}

function validSlug(value) {
  const slug = typeof value === 'string' ? value.trim().toLowerCase() : '';
  if (!SLUG_RE.test(slug)) {
    throw new HttpError(400, 'O endereço curto deve ter de 3 a 32 caracteres: letras, números, hífen ou sublinhado.');
  }
  if (RESERVED.has(slug)) throw new HttpError(400, 'Esse endereço é reservado. Escolha outro.');
  return slug;
}

/* ---------- URLs ---------- */

function isPrivateIPv4(host) {
  const m = host.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (!m) return false;
  const [a, b] = [Number(m[1]), Number(m[2])];
  return (
    a === 0 || a === 10 || a === 127 || a >= 224 ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    (a === 100 && b >= 64 && b <= 127)
  );
}

// Valida o destino de um link. Devolve o endereço normalizado.
// ownHost: o endereço do próprio encurtador (evita link que aponta para si mesmo).
function validUrl(value, ownHost) {
  if (typeof value !== 'string' || !value.trim()) throw new HttpError(400, 'Informe o endereço que você quer encurtar.');
  let raw = value.trim();
  if (raw.length > 2048) throw new HttpError(400, 'O endereço é longo demais (máximo de 2048 caracteres).');
  // "exemplo.com/pagina" vira "https://exemplo.com/pagina"
  if (!raw.includes('://')) raw = `https://${raw}`;

  let u;
  try {
    u = new URL(raw);
  } catch {
    throw new HttpError(400, 'Esse endereço não parece válido. Exemplo: https://exemplo.com/pagina');
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') {
    throw new HttpError(400, 'Só é possível encurtar endereços http e https.');
  }
  if (u.username || u.password) throw new HttpError(400, 'Endereços com usuário e senha não são aceitos.');

  const host = u.hostname.toLowerCase();
  const isIPv6 = host.startsWith('[');
  const blockedName = host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local') || host.endsWith('.internal');
  if (blockedName || isPrivateIPv4(host) || (isIPv6 && /^\[(::1?|f[cd][0-9a-f]{2}:|fe[89ab][0-9a-f]:)/.test(host))) {
    throw new HttpError(400, 'Endereços da rede interna (como localhost) não podem ser encurtados.');
  }
  if (!isIPv6 && !host.includes('.')) throw new HttpError(400, 'Esse endereço não parece válido. Exemplo: https://exemplo.com/pagina');
  if (ownHost && u.host.toLowerCase() === ownHost.toLowerCase()) {
    throw new HttpError(400, 'Esse endereço já é do próprio Atalho.');
  }
  return u.href;
}

/* ---------- Cliques ---------- */

const BOT_RE = /bot|crawl|spider|slurp|facebookexternalhit|embedly|preview|whatsapp|telegram|discord|slack|curl|wget|python-requests|httpclient|headless|monitor|lighthouse|node|undici|axios|go-http-client|java\/|okhttp|libwww|scrapy|postman|insomnia/i;

function parseUserAgent(ua) {
  const text = typeof ua === 'string' ? ua.slice(0, 400) : '';
  if (!text || BOT_RE.test(text)) return { bot: true, device: 'bot', browser: 'Outros' };
  const device = /ipad|tablet/i.test(text) ? 'tablet' : /mobi|android|iphone|ipod/i.test(text) ? 'mobile' : 'desktop';
  let browser = 'Outros';
  if (/edg\//i.test(text)) browser = 'Edge';
  else if (/opr\/|opera/i.test(text)) browser = 'Opera';
  else if (/firefox|fxios/i.test(text)) browser = 'Firefox';
  else if (/chrome|crios/i.test(text)) browser = 'Chrome';
  else if (/safari/i.test(text)) browser = 'Safari';
  return { bot: false, device, browser };
}

// De onde veio o clique: só o domínio, sem "www." e sem caminho. Vazio ou do próprio site = null (direto).
function referrerHost(value, ownHost) {
  if (typeof value !== 'string' || !value) return null;
  try {
    const host = new URL(value).hostname.toLowerCase().replace(/^www\./, '');
    if (!host || (ownHost && host === ownHost.toLowerCase().replace(/:\d+$/, '').replace(/^www\./, ''))) return null;
    return host.slice(0, 100);
  } catch {
    return null;
  }
}

// Anonimiza o visitante: nada de IP guardado, só um código que muda todo dia.
function visitorId(salt, day, ip, ua) {
  return crypto.createHash('sha256').update(`${salt}|${day}|${ip}|${ua || ''}`).digest('hex').slice(0, 24);
}

/* ---------- Datas ---------- */

// tz = minutos a somar ao UTC para chegar na hora local (Brasil: -180).
function parseTz(value) {
  const n = Number(value);
  return Number.isInteger(n) && n >= -840 && n <= 840 ? n : -180;
}

// Os últimos `days` dias no fuso do usuário: início em UTC e a lista de datas (AAAA-MM-DD).
function dayRange(days, tzMin, now = Date.now()) {
  const DAY = 86400000;
  const localNow = now + tzMin * 60000;
  const todayStart = Math.floor(localNow / DAY) * DAY;
  const startLocal = todayStart - (days - 1) * DAY;
  const labels = [];
  for (let i = 0; i < days; i++) labels.push(new Date(startLocal + i * DAY).toISOString().slice(0, 10));
  return { sinceUtc: startLocal - tzMin * 60000, labels };
}

module.exports = {
  HttpError, randomSlug, validSlug, validUrl, isPrivateIPv4, parseUserAgent, referrerHost, visitorId, parseTz, dayRange, RESERVED,
};
