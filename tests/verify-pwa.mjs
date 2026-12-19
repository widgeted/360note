#!/usr/bin/env node
/**
 * Offline/PWA build contract. The service worker must precache the app shell
 * chunks and the offline fallback page, must not precache index.html (which
 * would freeze server-rendered head code), and must keep API calls network-only.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const dist = path.resolve('apps/web/dist');
const read = (file) => fs.readFileSync(path.join(dist, file), 'utf8');

for (const required of ['index.html', 'offline.html', 'sw.js', 'version.json', 'manifest.webmanifest', 'manifest-en.webmanifest', 'manifest-zh.webmanifest']) {
  assert.ok(fs.existsSync(path.join(dist, required)), `Missing build artifact: ${required}`);
}
const sw = read('sw.js');
const urls = [...sw.matchAll(/url:"([^"]+)"/g)].map((match) => match[1]);
assert.ok(urls.length > 5, 'Service worker precache looks empty');
assert.ok(urls.includes('offline.html'), 'offline.html must be precached for the navigation fallback');
assert.ok(!urls.some((url) => url === 'index.html' || url.endsWith('/index.html')), 'index.html must not be precached');
assert.ok(urls.some((url) => /^assets\/.*\.js$/.test(url)), 'Built JS chunks must be precached for offline boot');
assert.ok(urls.some((url) => /^assets\/.*\.css$/.test(url)), 'Built CSS must be precached for offline styling');
assert.ok(urls.includes('registerSW.js'), 'registerSW.js must be precached with the shell');
assert.ok(sw.includes('offline.html'), 'Navigation route must reference offline.html fallback');
assert.ok(sw.includes('NetworkOnly'), 'API calls must stay network-only in the service worker');

for (const url of urls) {
  if (/^(https?:)?\/\//.test(url)) continue;
  const target = path.join(dist, url.replace(/^\//, ''));
  assert.ok(fs.existsSync(target), `Precached file does not exist: ${url}`);
}

const index = read('index.html');
const offline = read('offline.html');
for (const html of [index, offline]) {
  const assets = [...html.matchAll(/(?:src|href)="(\/assets\/[^"]+)"/g)].map((match) => match[1].slice(1));
  assert.ok(assets.length > 0, 'Built HTML must reference hashed assets');
  for (const asset of assets) {
    assert.ok(fs.existsSync(path.join(dist, asset)), `HTML references missing asset: ${asset}`);
    assert.ok(urls.includes(asset), `HTML asset is not precached: ${asset}`);
  }
  assert.ok(html.includes('name="app-build"'), 'HTML must include the build identity for PWA update prompts');
}
const version = JSON.parse(read('version.json'));
const build = /<meta name="app-build" content="([^"]+)"/.exec(index)?.[1];
assert.equal(build, version.build, 'app-build meta and version.json must match');
const enManifest = JSON.parse(read('manifest-en.webmanifest'));
const zhManifest = JSON.parse(read('manifest-zh.webmanifest'));
assert.equal(enManifest.lang, 'en');
assert.equal(zhManifest.lang, 'zh-CN');
assert.equal(enManifest.start_url, '/app');
assert.equal(zhManifest.start_url, '/app');
console.log(`PWA build verified: ${urls.length} precached entries including offline.html and hashed assets.`);
