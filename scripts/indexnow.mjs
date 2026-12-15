import fs from 'node:fs/promises';
import path from 'node:path';

const publicDir = path.resolve('apps/web/public');
const keyFile = (await fs.readdir(publicDir)).find((name) => /^[0-9a-f]{32}\.txt$/i.test(name));
if (!keyFile) {
  console.error('IndexNow key file not found in apps/web/public.');
  process.exit(1);
}
const key = (await fs.readFile(path.join(publicDir, keyFile), 'utf8')).trim();
const urls = ['/', '/about', '/privacy', '/terms'];
const hosts = ['360note.com', '360biji.com'];
let failed = false;

for (const host of hosts) {
  const body = {
    host,
    key,
    keyLocation: `https://${host}/${keyFile}`,
    urlList: urls.map((url) => `https://${host}${url}`),
  };
  const response = await fetch('https://api.indexnow.org/indexnow', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json; charset=utf-8' },
    body: JSON.stringify(body),
  });
  console.log(`${host}: HTTP ${response.status}`);
  if (![200, 202].includes(response.status)) failed = true;
}

if (failed) process.exit(1);
