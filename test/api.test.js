'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { createServer } = require('../server');
const { openDb } = require('../db');

async function start(options = {}) {
  const db = openDb(':memory:');
  const server = createServer({ db, ...options });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const host = `127.0.0.1:${server.address().port}`;
  const close = () => new Promise((r) => { server.closeAllConnections?.(); server.close(() => r()); });
  opened.push(close);
  return { server, db, base, host, close };
}

// Garante que nenhum servidor de teste fique aberto, mesmo se um teste falhar no meio.
const opened = [];
test.after(async () => { for (const close of opened) await close(); });

// Cliente simples com "jar" de cookies.
function client(base) {
  let cookie = '';
  async function call(method, path, body, headers = {}) {
    const res = await fetch(base + path, {
      method,
      redirect: 'manual',
      headers: { ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}), ...(cookie ? { Cookie: cookie } : {}), ...headers },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    const set = res.headers.get('set-cookie');
    if (set) cookie = set.split(';')[0];
    const text = await res.text();
    let json = null;
    try { json = JSON.parse(text); } catch { /* não é JSON */ }
    return { status: res.status, json, text, headers: res.headers };
  }
  return { call, get: (p, h) => call('GET', p, undefined, h), post: (p, b, h) => call('POST', p, b, h), patch: (p, b) => call('PATCH', p, b), del: (p) => call('DELETE', p) };
}

async function signup(app, email = 'ana@exemplo.com') {
  const c = client(app.base);
  const r = await c.post('/api/register', { name: 'Ana', email, password: 'senha-forte-123' });
  assert.equal(r.status, 201);
  return c;
}

const CHROME = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36';
const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1';

/* ---------- Conta e sessão ---------- */

test('cadastro, sessão, logout e login', async () => {
  const app = await start();
  const c = client(app.base);
  assert.equal((await c.get('/api/me')).status, 401);
  assert.equal((await c.post('/api/register', { name: 'Ana', email: 'ana@exemplo.com', password: 'curta' })).status, 400);
  const reg = await c.post('/api/register', { name: 'Ana', email: 'ANA@exemplo.com', password: 'senha-forte-123' });
  assert.equal(reg.status, 201);
  assert.match(reg.headers.get('set-cookie'), /HttpOnly/);
  assert.match(reg.headers.get('set-cookie'), /SameSite=Lax/);
  assert.equal((await c.get('/api/me')).json.user.email, 'ana@exemplo.com');
  assert.equal((await c.post('/api/register', { name: 'Outra', email: 'ana@exemplo.com', password: 'senha-forte-123' })).status, 409);
  assert.equal((await c.post('/api/logout', {})).status, 204);
  assert.equal((await c.get('/api/me')).status, 401);
  assert.equal((await c.post('/api/login', { email: 'ana@exemplo.com', password: 'errada-errada' })).status, 401);
  assert.equal((await c.post('/api/login', { email: 'ana@exemplo.com', password: 'senha-forte-123' })).status, 200);
  assert.equal((await c.get('/api/me')).status, 200);
  await app.close();
});

test('a senha não fica guardada em texto e o token de sessão só como hash', async () => {
  const app = await start();
  await signup(app);
  const user = app.db.prepare('SELECT password_hash FROM users').get();
  assert.ok(!user.password_hash.includes('senha-forte-123'));
  assert.match(user.password_hash, /^[0-9a-f]{32}:[0-9a-f]{128}$/);
  assert.match(app.db.prepare('SELECT token_hash FROM sessions').get().token_hash, /^[0-9a-f]{64}$/);
  await app.close();
});

test('limita tentativas de login (429)', async () => {
  const app = await start();
  const c = client(app.base);
  const codes = [];
  for (let i = 0; i < 12; i++) codes.push((await c.post('/api/login', { email: 'x@exemplo.com', password: 'qualquer-coisa' })).status);
  assert.equal(codes[0], 401);
  assert.equal(codes.at(-1), 429);
  await app.close();
});

test('exige JSON nas requisições com corpo (defesa de CSRF)', async () => {
  const app = await start();
  const r = await fetch(app.base + '/api/login', { method: 'POST', headers: { 'Content-Type': 'text/plain' }, body: '{}' });
  assert.equal(r.status, 415);
  await app.close();
});

/* ---------- Criar links ---------- */

test('exige login para usar a API de links', async () => {
  const app = await start();
  const c = client(app.base);
  for (const [m, p, b] of [['GET', '/api/links'], ['POST', '/api/links', { url: 'https://a.com' }], ['PATCH', '/api/links/1', { title: 'x' }], ['DELETE', '/api/links/1'], ['GET', '/api/links/1/stats']]) {
    assert.equal((await c.call(m, p, b)).status, 401, `${m} ${p}`);
  }
  await app.close();
});

test('cria link com endereço aleatório e com endereço personalizado', async () => {
  const app = await start();
  const c = await signup(app);
  const a = await c.post('/api/links', { url: 'https://exemplo.com/pagina?x=1' });
  assert.equal(a.status, 201);
  assert.match(a.json.link.slug, /^[a-z2-9]{6}$/);
  assert.equal(a.json.link.shortUrl, `http://${app.host}/${a.json.link.slug}`);
  assert.equal(a.json.link.clicks, 0);
  assert.equal(a.json.link.active, true);

  const b = await c.post('/api/links', { url: 'https://exemplo.com', slug: 'Meu-Link', title: '  Portfólio  ' });
  assert.equal(b.status, 201);
  assert.equal(b.json.link.slug, 'meu-link');
  assert.equal(b.json.link.title, 'Portfólio');

  assert.equal((await c.post('/api/links', { url: 'https://outro.com', slug: 'meu-link' })).status, 409);
  const list = await c.get('/api/links');
  assert.equal(list.json.links.length, 2);
  assert.equal(list.json.links[0].slug, 'meu-link');
  assert.equal(list.json.links[0].spark.length, 7);
  await app.close();
});

test('valida o endereço curto personalizado', async () => {
  const app = await start();
  const c = await signup(app);
  for (const slug of ['ab', 'a'.repeat(33), 'com espaço', 'açaí', '-começa', 'api', 'LOGIN', 'a/b', '../x']) {
    assert.equal((await c.post('/api/links', { url: 'https://exemplo.com', slug })).status, 400, `slug ${slug}`);
  }
  await app.close();
});

test('recusa destinos perigosos ou inválidos', async () => {
  const app = await start();
  const c = await signup(app);
  const bad = [
    'javascript:alert(1)', 'data:text/html,<script>1</script>', 'ftp://exemplo.com/a', 'file:///etc/passwd',
    'http://localhost:3000', 'http://app.localhost', 'http://127.0.0.1/admin', 'http://10.0.0.5', 'http://192.168.0.1/roteador',
    'http://172.16.0.1', 'http://169.254.169.254/latest', 'http://2130706433', 'http://[::1]/', 'http://intranet/x',
    'https://usuario:senha@exemplo.com', '', '   ', 'https://' + 'a'.repeat(2100) + '.com', `http://${app.host}/abc`,
  ];
  for (const url of bad) {
    const r = await c.post('/api/links', { url });
    assert.equal(r.status, 400, `deveria recusar: ${url.slice(0, 60)}`);
  }
  assert.equal((await c.post('/api/links', {})).status, 400);
  assert.equal((await c.post('/api/links', { url: 123 })).status, 400);
  await app.close();
});

test('aceita endereço sem https:// e normaliza', async () => {
  const app = await start();
  const c = await signup(app);
  const r = await c.post('/api/links', { url: 'exemplo.com.br/promo' });
  assert.equal(r.status, 201);
  assert.equal(r.json.link.url, 'https://exemplo.com.br/promo');
  await app.close();
});

test('validade: só no futuro e até 5 anos', async () => {
  const app = await start();
  const c = await signup(app);
  const day = 86400000;
  assert.equal((await c.post('/api/links', { url: 'https://a.com', expiresAt: new Date(Date.now() - day).toISOString() })).status, 400);
  assert.equal((await c.post('/api/links', { url: 'https://a.com', expiresAt: 'ontem' })).status, 400);
  assert.equal((await c.post('/api/links', { url: 'https://a.com', expiresAt: new Date(Date.now() + 6 * 365 * day).toISOString() })).status, 400);
  const ok = await c.post('/api/links', { url: 'https://a.com', expiresAt: new Date(Date.now() + day).toISOString() });
  assert.equal(ok.status, 201);
  assert.equal(ok.json.link.expired, false);
  assert.ok(ok.json.link.expiresAt);
  await app.close();
});

test('limita quantos links se cria por hora e o total por conta', async () => {
  const app = await start({ createLimitPerHour: 3 });
  const c = await signup(app);
  const codes = [];
  for (let i = 0; i < 5; i++) codes.push((await c.post('/api/links', { url: `https://a.com/${i}` })).status);
  assert.deepEqual(codes, [201, 201, 201, 429, 429]);
  await app.close();

  const app2 = await start({ createLimitPerHour: 1000 });
  const c2 = await signup(app2);
  const userId = app2.db.prepare('SELECT id FROM users').get().id;
  const ins = app2.db.prepare('INSERT INTO links (user_id, slug, url) VALUES (?, ?, ?)');
  for (let i = 0; i < 200; i++) ins.run(userId, `lnk-${i}`, 'https://a.com');
  const r = await c2.post('/api/links', { url: 'https://nova.com' });
  assert.equal(r.status, 409);
  assert.match(r.json.error, /limite de 200/);
  await app2.close();
});

/* ---------- Redirecionamento e cliques ---------- */

test('redireciona com 302 e conta o clique', async () => {
  const app = await start();
  const c = await signup(app);
  const { link } = (await c.post('/api/links', { url: 'https://exemplo.com/destino', slug: 'oii' })).json;
  const r = await fetch(`${app.base}/oii`, { redirect: 'manual', headers: { 'User-Agent': CHROME, Referer: 'https://www.instagram.com/p/abc?x=1' } });
  assert.equal(r.status, 302);
  assert.equal(r.headers.get('location'), 'https://exemplo.com/destino');
  assert.equal(r.headers.get('cache-control'), 'no-store');
  // maiúsculas também funcionam
  assert.equal((await fetch(`${app.base}/OII`, { redirect: 'manual', headers: { 'User-Agent': IPHONE } })).status, 302);
  const got = (await c.get(`/api/links/${link.id}`)).json.link;
  assert.equal(got.clicks, 2);
  await app.close();
});

test('bots, HEAD e pré-carregamento não contam como clique', async () => {
  const app = await start();
  const c = await signup(app);
  const { link } = (await c.post('/api/links', { url: 'https://exemplo.com', slug: 'bots' })).json;
  const go = (h, method = 'GET') => fetch(`${app.base}/bots`, { method, redirect: 'manual', headers: h });
  assert.equal((await go({ 'User-Agent': 'Mozilla/5.0 (compatible; Googlebot/2.1)' })).status, 302);
  assert.equal((await go({ 'User-Agent': 'WhatsApp/2.23' })).status, 302);
  assert.equal((await go({})).status, 302); // sem User-Agent
  assert.equal((await go({ 'User-Agent': CHROME }, 'HEAD')).status, 302);
  assert.equal((await go({ 'User-Agent': CHROME, 'Sec-Purpose': 'prefetch' })).status, 302);
  assert.equal((await c.get(`/api/links/${link.id}`)).json.link.clicks, 0);
  assert.equal(app.db.prepare('SELECT COUNT(*) n FROM clicks WHERE bot = 1').get().n, 3);
  assert.equal((await c.get(`/api/links/${link.id}/stats?days=7`)).json.stats.totals.bots, 3);
  await app.close();
});

test('link inexistente, desativado e expirado mostram páginas próprias', async () => {
  const app = await start();
  const c = await signup(app);
  const a = (await c.post('/api/links', { url: 'https://a.com', slug: 'ativo' })).json.link;
  const b = (await c.post('/api/links', { url: 'https://b.com', slug: 'velho' })).json.link;
  const nf = await fetch(`${app.base}/nao-existe`, { redirect: 'manual' });
  assert.equal(nf.status, 404);
  assert.match(await nf.text(), /Link não encontrado/);

  await c.patch(`/api/links/${a.id}`, { active: false });
  const off = await fetch(`${app.base}/ativo`, { redirect: 'manual' });
  assert.equal(off.status, 410);
  assert.match(await off.text(), /desativado/i);
  await c.patch(`/api/links/${a.id}`, { active: true });
  assert.equal((await fetch(`${app.base}/ativo`, { redirect: 'manual' })).status, 302);

  app.db.prepare('UPDATE links SET expires_at = ? WHERE id = ?').run(Date.now() - 1000, b.id);
  const exp = await fetch(`${app.base}/velho`, { redirect: 'manual' });
  assert.equal(exp.status, 410);
  assert.match(await exp.text(), /expirou/);
  assert.equal((await c.get('/api/links')).json.links.find((l) => l.slug === 'velho').expired, true);
  await app.close();
});

test('o limite de cliques por IP não impede o redirecionamento', async () => {
  const app = await start({ clickLimitPerMinute: 3 });
  const c = await signup(app);
  const { link } = (await c.post('/api/links', { url: 'https://a.com', slug: 'flood' })).json;
  for (let i = 0; i < 6; i++) {
    assert.equal((await fetch(`${app.base}/flood`, { redirect: 'manual', headers: { 'User-Agent': CHROME } })).status, 302);
  }
  assert.equal((await c.get(`/api/links/${link.id}`)).json.link.clicks, 3);
  await app.close();
});

test('não guarda o IP de quem clica', async () => {
  const app = await start();
  const c = await signup(app);
  await c.post('/api/links', { url: 'https://a.com', slug: 'priv' });
  await fetch(`${app.base}/priv`, { redirect: 'manual', headers: { 'User-Agent': CHROME } });
  const row = app.db.prepare('SELECT * FROM clicks').get();
  assert.ok(!JSON.stringify(row).includes('127.0.0.1'));
  assert.match(row.visitor, /^[0-9a-f]{24}$/);
  await app.close();
});

/* ---------- Estatísticas ---------- */

test('estatísticas: totais, dias, origem, aparelho e navegador', async () => {
  const app = await start();
  const c = await signup(app);
  const { link } = (await c.post('/api/links', { url: 'https://a.com', slug: 'stat' })).json;
  const go = (ua, ref) => fetch(`${app.base}/stat`, { redirect: 'manual', headers: { 'User-Agent': ua, ...(ref ? { Referer: ref } : {}) } });
  await go(CHROME, 'https://www.instagram.com/x');
  await go(CHROME, 'https://instagram.com/y');
  await go(IPHONE);
  await go(CHROME, `http://${app.host}/`); // do próprio site = direto

  const r = await c.get(`/api/links/${link.id}/stats?days=7&tz=-180`);
  assert.equal(r.status, 200);
  const s = r.json.stats;
  assert.equal(s.totals.clicks, 4);
  assert.equal(s.totals.visitors, 2); // mesmo IP: o aparelho (user agent) diferencia
  assert.equal(s.byDay.length, 7);
  assert.equal(s.byDay.reduce((n, d) => n + d.clicks, 0), 4);
  assert.deepEqual(s.referrers[0], { name: 'Direto', count: 2 });
  assert.deepEqual(s.referrers.find((x) => x.name === 'instagram.com'), { name: 'instagram.com', count: 2 });
  assert.deepEqual(s.devices.find((x) => x.name === 'mobile'), { name: 'mobile', count: 1 });
  assert.deepEqual(s.browsers.find((x) => x.name === 'Chrome'), { name: 'Chrome', count: 3 });
  assert.equal(s.recent.length, 4);
  assert.equal(r.json.link.clicks, 4);

  assert.equal((await c.get(`/api/links/${link.id}/stats?days=30`)).json.stats.byDay.length, 30);
  assert.equal((await c.get(`/api/links/${link.id}/stats?days=90`)).json.stats.byDay.length, 90);
  assert.equal((await c.get(`/api/links/${link.id}/stats?days=5`)).status, 400);
  await app.close();
});

test('estatísticas respeitam o fuso horário e o período', async () => {
  const app = await start();
  const c = await signup(app);
  const { link } = (await c.post('/api/links', { url: 'https://a.com', slug: 'fuso' })).json;
  const ins = app.db.prepare("INSERT INTO clicks (link_id, at, bot, referrer, device, browser, visitor) VALUES (?, ?, 0, NULL, 'desktop', 'Chrome', 'v')");
  const now = Date.now();
  ins.run(link.id, now);
  ins.run(link.id, now - 3 * 86400000);
  ins.run(link.id, now - 40 * 86400000); // fora dos 30 dias
  const s7 = (await c.get(`/api/links/${link.id}/stats?days=7`)).json.stats;
  const s30 = (await c.get(`/api/links/${link.id}/stats?days=30`)).json.stats;
  const s90 = (await c.get(`/api/links/${link.id}/stats?days=90`)).json.stats;
  assert.equal(s7.totals.clicks, 2);
  assert.equal(s30.totals.clicks, 2);
  assert.equal(s90.totals.clicks, 3);
  // um clique às 01:00 UTC cai no dia anterior em UTC-3
  const t = Date.UTC(2026, 5, 15, 1, 0, 0);
  const { dayRange } = require('../lib');
  const utc = dayRange(1, 0, t).labels[0];
  const br = dayRange(1, -180, t).labels[0];
  assert.equal(utc, '2026-06-15');
  assert.equal(br, '2026-06-14');
  await app.close();
});

/* ---------- Editar e apagar ---------- */

test('edita destino, nome, estado e validade; apagar leva os cliques junto', async () => {
  const app = await start();
  const c = await signup(app);
  const { link } = (await c.post('/api/links', { url: 'https://a.com', slug: 'edit' })).json;
  await fetch(`${app.base}/edit`, { redirect: 'manual', headers: { 'User-Agent': CHROME } });

  const p = await c.patch(`/api/links/${link.id}`, { url: 'https://novo.com/destino', title: 'Novo nome', active: false });
  assert.equal(p.status, 200);
  assert.equal(p.json.link.url, 'https://novo.com/destino');
  assert.equal(p.json.link.title, 'Novo nome');
  assert.equal(p.json.link.active, false);
  assert.equal(p.json.link.slug, 'edit'); // o endereço curto não muda
  assert.equal((await c.patch(`/api/links/${link.id}`, { url: 'http://localhost' })).status, 400);
  assert.equal((await c.patch(`/api/links/${link.id}`, { active: 'sim' })).status, 400);
  assert.equal((await c.patch(`/api/links/${link.id}`, {})).status, 400);
  const exp = (await c.patch(`/api/links/${link.id}`, { expiresAt: new Date(Date.now() + 86400000).toISOString() })).json.link;
  assert.ok(exp.expiresAt);
  assert.equal((await c.patch(`/api/links/${link.id}`, { expiresAt: null })).json.link.expiresAt, null);

  assert.equal((await c.del(`/api/links/${link.id}`)).status, 204);
  assert.equal((await c.get(`/api/links/${link.id}`)).status, 404);
  assert.equal(app.db.prepare('SELECT COUNT(*) n FROM clicks').get().n, 0);
  assert.equal((await fetch(`${app.base}/edit`, { redirect: 'manual' })).status, 404);
  await app.close();
});

test('cada pessoa só enxerga e mexe nos próprios links', async () => {
  const app = await start();
  const ana = await signup(app, 'ana@exemplo.com');
  const beto = await signup(app, 'beto@exemplo.com');
  const { link } = (await ana.post('/api/links', { url: 'https://a.com', slug: 'da-ana' })).json;
  assert.equal((await beto.get('/api/links')).json.links.length, 0);
  assert.equal((await beto.get(`/api/links/${link.id}`)).status, 404);
  assert.equal((await beto.get(`/api/links/${link.id}/stats`)).status, 404);
  assert.equal((await beto.patch(`/api/links/${link.id}`, { title: 'invadido' })).status, 404);
  assert.equal((await beto.del(`/api/links/${link.id}`)).status, 404);
  assert.equal((await ana.get(`/api/links/${link.id}`)).json.link.title, '');
  // o endereço curto é único no sistema inteiro
  assert.equal((await beto.post('/api/links', { url: 'https://b.com', slug: 'da-ana' })).status, 409);
  await app.close();
});

/* ---------- Servidor ---------- */

test('serve a página, tem cabeçalhos de segurança e barra path traversal', async () => {
  const app = await start();
  const home = await fetch(app.base + '/');
  assert.equal(home.status, 200);
  assert.match(home.headers.get('content-security-policy'), /default-src 'self'/);
  assert.equal(home.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(home.headers.get('x-frame-options'), 'DENY');
  for (const p of ['/..%2fserver.js', '/%2e%2e/package.json', '/..%2f..%2fetc/passwd', '/public/../server.js']) {
    const r = await fetch(app.base + p, { redirect: 'manual' });
    assert.ok([400, 403, 404].includes(r.status), `${p} -> ${r.status}`);
    assert.doesNotMatch(await r.text(), /createServer|"name"|root:/);
  }
  assert.equal((await fetch(app.base + '/health')).status, 200);
  assert.equal((await fetch(app.base + '/', { method: 'POST' })).status, 405);
  await app.close();
});

test('usa BASE_URL nos links curtos quando configurado', async () => {
  const app = await start({ baseUrl: 'https://atalho.exemplo.com/' });
  const c = await signup(app);
  const r = await c.post('/api/links', { url: 'https://a.com', slug: 'base' });
  assert.equal(r.json.link.shortUrl, 'https://atalho.exemplo.com/base');
  assert.equal((await c.post('/api/links', { url: 'https://atalho.exemplo.com/xyz' })).status, 400);
  await app.close();
});
