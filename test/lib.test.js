'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { parseUserAgent, referrerHost, isPrivateIPv4, dayRange, parseTz, randomSlug } = require('../lib');

test('reconhece aparelho, navegador e bots', () => {
  assert.deepEqual(parseUserAgent('Mozilla/5.0 (Windows NT 10.0) Chrome/120 Safari/537.36'), { bot: false, device: 'desktop', browser: 'Chrome' });
  assert.deepEqual(parseUserAgent('Mozilla/5.0 (Windows NT 10.0) Chrome/120 Safari/537.36 Edg/120'), { bot: false, device: 'desktop', browser: 'Edge' });
  assert.equal(parseUserAgent('Mozilla/5.0 (iPhone; CPU iPhone OS 17_0) Mobile/15E148 Safari/604.1').device, 'mobile');
  assert.equal(parseUserAgent('Mozilla/5.0 (iPad; CPU OS 17_0) Safari/604.1').device, 'tablet');
  assert.equal(parseUserAgent('Mozilla/5.0 (X11; Linux) Gecko/20100101 Firefox/121.0').browser, 'Firefox');
  for (const ua of ['', undefined, 'curl/8.0', 'Googlebot/2.1', 'facebookexternalhit/1.1', 'Slackbot-LinkExpanding', 'python-requests/2.31']) {
    assert.equal(parseUserAgent(ua).bot, true, String(ua));
  }
});

test('referrer vira só o domínio', () => {
  assert.equal(referrerHost('https://www.instagram.com/p/abc?x=1', 'atalho.com'), 'instagram.com');
  assert.equal(referrerHost('https://atalho.com/painel', 'atalho.com'), null);
  assert.equal(referrerHost('', 'atalho.com'), null);
  assert.equal(referrerHost('lixo', 'atalho.com'), null);
  assert.equal(referrerHost(undefined, 'atalho.com'), null);
});

test('reconhece endereços IP de rede interna', () => {
  for (const ip of ['10.1.2.3', '127.0.0.1', '192.168.1.1', '172.16.0.1', '172.31.255.255', '169.254.1.1', '0.0.0.0', '100.64.0.1', '224.0.0.1']) assert.equal(isPrivateIPv4(ip), true, ip);
  for (const ip of ['8.8.8.8', '172.32.0.1', '172.15.0.1', '191.0.0.1', '100.63.0.1']) assert.equal(isPrivateIPv4(ip), false, ip);
});

test('intervalo de dias e fuso', () => {
  const now = Date.UTC(2026, 11, 20, 12);
  assert.deepEqual(dayRange(3, -180, now).labels, ['2026-12-18', '2026-12-19', '2026-12-20']);
  assert.equal(dayRange(7, -180, now).labels.length, 7);
  assert.equal(parseTz('-180'), -180);
  assert.equal(parseTz('abc'), -180);
  assert.equal(parseTz('99999'), -180);
  assert.equal(parseTz(undefined), -180);
});

test('endereço aleatório usa só letras legíveis', () => {
  for (let i = 0; i < 200; i++) assert.match(randomSlug(), /^[a-hj-km-np-z2-9]{6}$/);
});
