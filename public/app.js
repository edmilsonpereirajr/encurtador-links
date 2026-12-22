'use strict';
const $ = (id) => document.getElementById(id);
const SVG_NS = 'http://www.w3.org/2000/svg';

/* ---------- Utilidades ---------- */
function el(tag, props = {}, ...kids) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (k === 'class') node.className = v;
    else if (k === 'text') node.textContent = v;
    else if (k.startsWith('on')) node.addEventListener(k.slice(2), v);
    else if (v === true) node.setAttribute(k, '');
    else if (v !== false && v != null) node.setAttribute(k, v);
  }
  for (const kid of kids) if (kid != null) node.append(kid);
  return node;
}
function svg(tag, attrs = {}, ...kids) {
  const node = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, v);
  for (const kid of kids) if (kid != null) node.append(kid);
  return node;
}
const tzMin = () => -new Date().getTimezoneOffset();
const num = (n) => Number(n).toLocaleString('pt-BR');
const plural = (n, one, many) => `${num(n)} ${n === 1 ? one : many}`;
const hostOf = (url) => { try { return new URL(url).hostname.replace(/^www\./, ''); } catch { return url; } };

function pathOf(url) {
  try {
    const u = new URL(url);
    const rest = (u.pathname === '/' ? '' : u.pathname) + u.search;
    return rest.length > 48 ? `${rest.slice(0, 47)}…` : rest;
  } catch { return ''; }
}

function when(iso) {
  const d = new Date(iso);
  const diff = Date.now() - d.getTime();
  if (diff < 60000) return 'agora há pouco';
  if (diff < 3600000) return `há ${Math.floor(diff / 60000)} min`;
  if (diff < 86400000) return `há ${Math.floor(diff / 3600000)} h`;
  return d.toLocaleString('pt-BR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
}
const shortDay = (day) => { const [, m, d] = day.split('-'); return `${d}/${m}`; };
const longDay = (day) => new Date(`${day}T12:00:00`).toLocaleDateString('pt-BR', { weekday: 'short', day: '2-digit', month: 'long' });

// "2027-03-10" -> fim desse dia no horário do navegador, em formato ISO
function endOfDay(dateStr) {
  const [y, m, d] = dateStr.split('-').map(Number);
  return new Date(y, m - 1, d, 23, 59, 59).toISOString();
}
function dateInput(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}
function tomorrow() {
  const d = new Date(Date.now() + 86400000);
  return dateInput(d.toISOString());
}

let toastTimer;
function toast(text) {
  const t = $('toast');
  t.textContent = text;
  t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { t.hidden = true; }, 2200);
}

async function copy(text) {
  try {
    await navigator.clipboard.writeText(text);
    toast('Link copiado');
    return true;
  } catch {
    const area = el('textarea', { class: 'sr-only', 'aria-hidden': 'true' });
    area.value = text;
    document.body.append(area);
    area.select();
    let ok = false;
    try { ok = document.execCommand('copy'); } catch { /* sem suporte */ }
    area.remove();
    toast(ok ? 'Link copiado' : 'Não consegui copiar. Selecione e copie à mão.');
    return ok;
  }
}

/* ---------- API ---------- */
class ApiError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}
async function api(method, path, body) {
  let res;
  try {
    res = await fetch(path, {
      method,
      headers: body !== undefined ? { 'Content-Type': 'application/json' } : {},
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
  } catch {
    throw new ApiError(0, 'Sem conexão com o servidor. Verifique sua internet.');
  }
  if (res.status === 204) return null;
  let data = null;
  try { data = await res.json(); } catch { /* sem corpo */ }
  if (!res.ok) {
    if (res.status === 401 && !['/api/login', '/api/register', '/api/me'].includes(path)) {
      state.user = null;
      showAuth('Sua sessão expirou. Entre de novo.');
    }
    throw new ApiError(res.status, (data && data.error) || `Erro ${res.status}`);
  }
  return data;
}

/* ---------- Tema ---------- */
try { const t = localStorage.getItem('theme'); if (t) document.documentElement.dataset.theme = t; } catch { /* sem storage */ }
$('themeBtn').addEventListener('click', () => {
  const set = document.documentElement.dataset.theme;
  const dark = set ? set === 'dark' : matchMedia('(prefers-color-scheme: dark)').matches;
  const next = dark ? 'light' : 'dark';
  document.documentElement.dataset.theme = next;
  try { localStorage.setItem('theme', next); } catch { /* sem storage */ }
});

/* ---------- Estado e telas ---------- */
const state = { user: null, links: [], filter: '', days: 7, current: null };

function showAuth(message) {
  state.user = null;
  $('authView').hidden = false;
  $('appView').hidden = true;
  $('userName').hidden = true;
  $('logoutBtn').hidden = true;
  const err = $('authError');
  err.hidden = !message;
  err.textContent = message || '';
}

function showApp() {
  $('authView').hidden = true;
  $('appView').hidden = false;
  $('userName').textContent = state.user.name;
  $('userName').hidden = false;
  $('logoutBtn').hidden = false;
  $('hostPrefix').textContent = `${location.host}/`;
  $('expiryInput').min = tomorrow();
}

/* ---------- Entrar / criar conta ---------- */
let authMode = 'login';
function setAuthMode(mode) {
  authMode = mode;
  const reg = mode === 'register';
  $('tabLogin').setAttribute('aria-selected', String(!reg));
  $('tabRegister').setAttribute('aria-selected', String(reg));
  $('nameField').hidden = !reg;
  $('passHint').hidden = !reg;
  $('authPass').autocomplete = reg ? 'new-password' : 'current-password';
  $('authSubmit').textContent = reg ? 'Criar conta' : 'Entrar';
  $('authError').hidden = true;
}
$('tabLogin').addEventListener('click', () => setAuthMode('login'));
$('tabRegister').addEventListener('click', () => setAuthMode('register'));

$('authForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const btn = $('authSubmit');
  const err = $('authError');
  err.hidden = true;
  const body = { email: $('authEmail').value, password: $('authPass').value };
  if (authMode === 'register') body.name = $('authName').value;
  btn.disabled = true;
  try {
    const data = await api('POST', authMode === 'register' ? '/api/register' : '/api/login', body);
    state.user = data.user;
    $('authPass').value = '';
    await enterApp();
  } catch (ex) {
    err.textContent = ex.message;
    err.hidden = false;
  } finally {
    btn.disabled = false;
  }
});

$('logoutBtn').addEventListener('click', async () => {
  try { await api('POST', '/api/logout', {}); } catch { /* sai mesmo assim */ }
  state.links = [];
  location.hash = '#/';
  showAuth();
});

/* ---------- Criar link ---------- */
$('createForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const err = $('createError');
  err.hidden = true;
  const url = $('urlInput').value.trim();
  if (!url) {
    err.textContent = 'Cole o endereço que você quer encurtar.';
    err.hidden = false;
    $('urlInput').focus();
    return;
  }
  const body = { url };
  if ($('slugInput').value.trim()) body.slug = $('slugInput').value.trim();
  if ($('titleInput').value.trim()) body.title = $('titleInput').value.trim();
  if ($('expiryInput').value) body.expiresAt = endOfDay($('expiryInput').value);
  const btn = $('createBtn');
  btn.disabled = true;
  try {
    const { link } = await api('POST', '/api/links', body);
    $('urlInput').value = '';
    $('slugInput').value = '';
    $('titleInput').value = '';
    $('expiryInput').value = '';
    $('moreOpts').open = false;
    $('resultUrl').textContent = link.shortUrl.replace(/^https?:\/\//, '');
    $('resultUrl').href = link.shortUrl;
    $('result').dataset.url = link.shortUrl;
    $('result').hidden = false;
    copy(link.shortUrl);
    await loadLinks();
  } catch (ex) {
    err.textContent = ex.message;
    err.hidden = false;
  } finally {
    btn.disabled = false;
  }
});
$('resultCopy').addEventListener('click', () => copy($('result').dataset.url));

/* ---------- Lista ---------- */
async function loadLinks() {
  const data = await api('GET', `/api/links?tz=${tzMin()}`);
  state.links = data.links;
  renderList();
}

function sparkline(values) {
  const max = Math.max(1, ...values);
  const w = 7, gap = 3, h = 24;
  const node = svg('svg', { class: 'spark', viewBox: `0 0 ${values.length * (w + gap) - gap} ${h}`, width: values.length * (w + gap) - gap, height: h, role: 'img', 'aria-label': `Cliques nos últimos 7 dias: ${values.join(', ')}` });
  values.forEach((v, i) => {
    const bh = v === 0 ? 2 : Math.max(3, Math.round((v / max) * h));
    node.append(svg('rect', { x: i * (w + gap), y: h - bh, width: w, height: bh, rx: 2, class: v === 0 ? 'spark-zero' : 'spark-bar' }));
  });
  return node;
}

function renderSummary() {
  const box = $('summary');
  if (!state.links.length) { box.hidden = true; return; }
  const total = state.links.reduce((n, l) => n + l.clicks, 0);
  const week = state.links.reduce((n, l) => n + (l.spark || []).reduce((a, b) => a + b, 0), 0);
  box.replaceChildren(
    ...[[state.links.length, state.links.length === 1 ? 'link' : 'links'], [total, total === 1 ? 'clique no total' : 'cliques no total'], [week, week === 1 ? 'clique nos últimos 7 dias' : 'cliques nos últimos 7 dias']]
      .map(([n, label]) => el('div', { class: 'sum' }, el('strong', { text: num(n) }), el('span', { text: label })))
  );
  box.hidden = false;
}

function badge(link) {
  if (!link.active) return el('span', { class: 'badge off', text: 'Desativado' });
  if (link.expired) return el('span', { class: 'badge off', text: 'Expirou' });
  if (link.expiresAt) return el('span', { class: 'badge', text: `Vale até ${new Date(link.expiresAt).toLocaleDateString('pt-BR')}` });
  return null;
}

function renderList() {
  renderSummary();
  const list = $('links');
  const f = state.filter.trim().toLowerCase();
  const shown = state.links.filter((l) => !f || [l.title, l.slug, l.url].some((s) => s.toLowerCase().includes(f)));
  $('empty').hidden = state.links.length > 0;
  $('listHead').hidden = state.links.length === 0;
  $('filterInput').hidden = state.links.length < 6;
  list.replaceChildren(
    ...shown.map((l) => {
      const shortText = l.shortUrl.replace(/^https?:\/\//, '');
      const row = el('li', { class: `link-row${l.active && !l.expired ? '' : ' is-off'}` },
        el('div', { class: 'link-main' },
          el('a', { class: 'link-title', href: `#/link/${l.id}`, text: l.title || hostOf(l.url) }),
          el('div', { class: 'link-short' },
            el('span', { class: 'mono', text: shortText }),
            el('button', { type: 'button', class: 'copy-btn', 'aria-label': `Copiar ${shortText}`, text: 'Copiar', onclick: () => copy(l.shortUrl) }),
            badge(l)),
          el('div', { class: 'link-dest', title: l.url, text: `${hostOf(l.url)}${pathOf(l.url)}` })),
        el('div', { class: 'link-stats' },
          el('div', { class: 'link-count' }, el('strong', { text: num(l.clicks) }), el('span', { text: l.clicks === 1 ? 'clique' : 'cliques' })),
          sparkline(l.spark || new Array(7).fill(0))));
      return row;
    })
  );
  if (state.links.length && !shown.length) list.append(el('li', { class: 'empty', text: 'Nenhum link encontrado para essa busca.' }));
}
$('filterInput').addEventListener('input', (e) => { state.filter = e.target.value; renderList(); });

/* ---------- Gráfico ---------- */
function niceMax(max) {
  if (max <= 4) return 4;
  const raw = max / 4;
  const pow = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * pow).find((s) => s >= raw);
  return step * 4;
}

function barChart(byDay) {
  const W = 640, H = 230, L = 38, R = 8, T = 10, B = 28;
  const iw = W - L - R, ih = H - T - B;
  const total = byDay.reduce((n, d) => n + d.clicks, 0);
  const top = niceMax(Math.max(...byDay.map((d) => d.clicks)));
  const slot = iw / byDay.length;
  const bw = Math.max(2, Math.min(34, slot * 0.68));
  const chart = svg('svg', { class: 'chart', viewBox: `0 0 ${W} ${H}`, role: 'img', 'aria-label': `Cliques por dia nos últimos ${byDay.length} dias: ${total} no total` });
  for (let i = 0; i <= 4; i++) {
    const y = T + ih - (ih * i) / 4;
    chart.append(svg('line', { x1: L, x2: W - R, y1: y, y2: y, class: i === 0 ? 'axis' : 'grid' }));
    const label = svg('text', { x: L - 6, y: y + 4, class: 'tick', 'text-anchor': 'end' });
    label.textContent = num((top * i) / 4);
    chart.append(label);
  }
  const every = byDay.length <= 7 ? 1 : Math.ceil(byDay.length / 6);
  byDay.forEach((d, i) => {
    const x = L + slot * i + (slot - bw) / 2;
    const h = (d.clicks / top) * ih;
    const tip = svg('title');
    tip.textContent = `${longDay(d.day)}: ${plural(d.clicks, 'clique', 'cliques')}`;
    const g = svg('g', { class: 'bar-group' }, tip, svg('rect', { x: L + slot * i, y: T, width: slot, height: ih, class: 'hit' }));
    if (d.clicks > 0) g.append(svg('rect', { x, y: T + ih - h, width: bw, height: h, rx: Math.min(3, bw / 2), class: 'bar' }));
    chart.append(g);
    if (i % every === 0) {
      const t = svg('text', { x: x + bw / 2, y: H - 8, class: 'tick', 'text-anchor': 'middle' });
      t.textContent = shortDay(d.day);
      chart.append(t);
    }
  });
  return chart;
}

/* ---------- Estatísticas ---------- */
const DEVICE = { mobile: 'Celular', tablet: 'Tablet', desktop: 'Computador' };

function breakdown(title, items, total, mapName = (n) => n) {
  const max = Math.max(1, ...items.map((i) => i.count));
  const box = el('section', { class: 'break' }, el('h3', { text: title }));
  if (!items.length) { box.append(el('p', { class: 'muted', text: 'Sem dados ainda.' })); return box; }
  const ul = el('ul');
  for (const it of items) {
    const bar = el('span', { class: 'meter-fill' });
    bar.style.width = `${Math.max(3, (it.count / max) * 100)}%`;
    ul.append(el('li', {},
      el('div', { class: 'break-line' }, el('span', { class: 'break-name', text: mapName(it.name) }), el('span', { class: 'break-num', text: `${num(it.count)} · ${Math.round((it.count / total) * 100)}%` })),
      el('div', { class: 'meter' }, bar)));
  }
  box.append(ul);
  return box;
}

async function showStats(id) {
  $('listView').hidden = true;
  const view = $('statsView');
  view.hidden = false;
  view.replaceChildren(el('p', { class: 'muted', text: 'Carregando…' }));
  let data;
  try {
    data = await api('GET', `/api/links/${id}/stats?days=${state.days}&tz=${tzMin()}`);
  } catch (ex) {
    if (ex.status === 404) { location.hash = '#/'; return; }
    view.replaceChildren(el('p', { class: 'form-error', text: ex.message }));
    return;
  }
  const { link, stats } = data;
  state.current = link;
  const shortText = link.shortUrl.replace(/^https?:\/\//, '');
  const range = el('div', { class: 'seg small', role: 'group', 'aria-label': 'Período' },
    ...[7, 30, 90].map((d) => el('button', { type: 'button', 'aria-pressed': String(d === state.days), text: `${d} dias`, onclick: () => { state.days = d; showStats(id); } })));

  const dayWord = state.days;
  view.replaceChildren(...[
    el('a', { class: 'back', href: '#/', text: '← Todos os links' }),
    el('header', { class: 'stats-head' },
      el('div', {},
        el('h2', { text: link.title || hostOf(link.url) }),
        el('div', { class: 'link-short' },
          el('a', { class: 'mono', href: link.shortUrl, target: '_blank', rel: 'noopener', text: shortText }),
          el('button', { type: 'button', class: 'copy-btn', text: 'Copiar', onclick: () => copy(link.shortUrl) }),
          badge(link)),
        el('a', { class: 'link-dest', href: link.url, target: '_blank', rel: 'noopener noreferrer', title: link.url, text: `${hostOf(link.url)}${pathOf(link.url)}` })),
      el('div', { class: 'actions' },
        el('button', { type: 'button', class: 'ghost', text: 'Editar', onclick: () => openEdit(link) }),
        el('button', { type: 'button', class: 'ghost', text: link.active ? 'Desativar' : 'Ativar', onclick: () => toggleActive(link) }),
        el('button', { type: 'button', class: 'ghost danger-text', text: 'Apagar', onclick: () => removeLink(link) }))),
    el('div', { class: 'stats-bar' },
      el('div', { class: 'totals' },
        el('div', { class: 'tot' }, el('strong', { text: num(stats.totals.clicks) }), el('span', { text: `cliques em ${dayWord} dias` })),
        el('div', { class: 'tot' }, el('strong', { text: num(stats.totals.visitors) }), el('span', { text: 'visitantes únicos' })),
        el('div', { class: 'tot' }, el('strong', { text: num(link.clicks) }), el('span', { text: 'cliques desde o início' }))),
      range),
    stats.totals.clicks === 0 ? el('p', { class: 'muted note', text: 'Ainda não há cliques neste período. Compartilhe o link e volte aqui.' }) : null,
    el('div', { class: 'chart-wrap' }, barChart(stats.byDay)),
    el('p', { class: 'muted note', text: `Visitantes únicos contam cada pessoa uma vez por dia, sem guardar o IP.${stats.totals.bots ? ` ${plural(stats.totals.bots, 'acesso de robô foi ignorado', 'acessos de robôs foram ignorados')} (prévias de links, buscadores).` : ''}` }),
    el('div', { class: 'breaks' },
      breakdown('De onde vieram', stats.referrers, stats.totals.clicks),
      breakdown('Aparelhos', stats.devices, stats.totals.clicks, (n) => DEVICE[n] || n),
      breakdown('Navegadores', stats.browsers, stats.totals.clicks)),
    stats.recent.length
      ? el('section', { class: 'recent' }, el('h3', { text: 'Últimos cliques' }),
          el('div', { class: 'table-wrap' }, el('table', {},
            el('thead', {}, el('tr', {}, ...['Quando', 'Origem', 'Aparelho', 'Navegador'].map((h) => el('th', { text: h })))),
            el('tbody', {}, ...stats.recent.map((r) => el('tr', {}, el('td', { text: when(r.at) }), el('td', { text: r.referrer }), el('td', { text: DEVICE[r.device] || r.device }), el('td', { text: r.browser })))))))
      : null
  ].filter(Boolean));
  view.querySelector('.back').focus({ preventScroll: true });
}

async function toggleActive(link) {
  try {
    await api('PATCH', `/api/links/${link.id}`, { active: !link.active });
    toast(link.active ? 'Link desativado' : 'Link ativado');
    await route();
  } catch (ex) { toast(ex.message); }
}

/* ---------- Editar e apagar ---------- */
const editDialog = $('editDialog');
let editing = null;
function openEdit(link) {
  editing = link;
  $('editSlug').textContent = link.shortUrl.replace(/^https?:\/\//, '');
  $('editUrl').value = link.url;
  $('editTitle').value = link.title;
  $('editExpiry').value = dateInput(link.expiresAt);
  $('editExpiry').min = tomorrow();
  $('editError').hidden = true;
  editDialog.showModal();
}
$('editCancel').addEventListener('click', () => editDialog.close());
$('editForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const err = $('editError');
  err.hidden = true;
  const body = { url: $('editUrl').value, title: $('editTitle').value };
  const expiry = $('editExpiry').value;
  // só mexe na validade se ela mudou, para não recusar uma data que acabou de passar
  if (expiry !== dateInput(editing.expiresAt)) body.expiresAt = expiry ? endOfDay(expiry) : null;
  try {
    await api('PATCH', `/api/links/${editing.id}`, body);
    editDialog.close();
    toast('Alterações salvas');
    await route();
  } catch (ex) {
    err.textContent = ex.message;
    err.hidden = false;
  }
});

const confirmDialog = $('confirmDialog');
function confirmBox(title, text, okLabel) {
  $('confirmTitle').textContent = title;
  $('confirmText').textContent = text;
  $('confirmOk').textContent = okLabel;
  confirmDialog.showModal();
  return new Promise((resolve) => {
    const done = (v) => { confirmDialog.close(); $('confirmOk').onclick = null; $('confirmCancel').onclick = null; resolve(v); };
    $('confirmOk').onclick = () => done(true);
    $('confirmCancel').onclick = () => done(false);
    confirmDialog.addEventListener('cancel', () => done(false), { once: true });
  });
}
async function removeLink(link) {
  const ok = await confirmBox('Apagar este link?', `O endereço ${link.shortUrl.replace(/^https?:\/\//, '')} vai parar de funcionar e as estatísticas dele serão apagadas. Isso não dá para desfazer.`, 'Apagar');
  if (!ok) return;
  try {
    await api('DELETE', `/api/links/${link.id}`);
    toast('Link apagado');
    location.hash = '#/';
  } catch (ex) { toast(ex.message); }
}

/* ---------- Rotas e início ---------- */
async function route() {
  if (!state.user) return;
  const m = location.hash.match(/^#\/link\/(\d+)$/);
  if (m) { await showStats(Number(m[1])); window.scrollTo(0, 0); return; }
  $('statsView').hidden = true;
  $('listView').hidden = false;
  try { await loadLinks(); } catch (ex) { if (ex.status !== 401) toast(ex.message); }
}
window.addEventListener('hashchange', route);

async function enterApp() {
  showApp();
  await route();
}

(async function init() {
  try {
    const data = await api('GET', '/api/me');
    state.user = data.user;
    await enterApp();
  } catch {
    showAuth();
  }
})();
