#!/usr/bin/env node
// Vite PWA emits one manifest. The two public domains need different language
// metadata and shortcuts; produce one copy per locale at build time.
import fs from 'node:fs/promises';
import path from 'node:path';

const dist = path.resolve(process.cwd(), 'dist');
const source = path.join(dist, 'manifest.webmanifest');
const raw = JSON.parse(await fs.readFile(source, 'utf8'));

const locales = {
  en: {
    lang: 'en',
    name: '360note',
    short_name: '360note',
    description: 'A calm, local-first notebook for ideas, knowledge and publishing.',
    shortcuts: [
      { name: 'Quick capture', short_name: 'New note', url: '/new', icons: raw.shortcuts?.[0]?.icons },
      { name: 'Search', short_name: 'Search', url: '/search', icons: raw.shortcuts?.[0]?.icons },
    ],
  },
  zh: {
    lang: 'zh-CN',
    name: '360笔记',
    short_name: '360笔记',
    description: '一个安静、快速、本地优先的笔记空间。',
    shortcuts: [
      { name: '快速记录', short_name: '新建笔记', url: '/new', icons: raw.shortcuts?.[0]?.icons },
      { name: '搜索', short_name: '搜索', url: '/search', icons: raw.shortcuts?.[0]?.icons },
    ],
  },
};

for (const [key, value] of Object.entries(locales)) {
  await fs.writeFile(
    path.join(dist, `manifest-${key}.webmanifest`),
    JSON.stringify({ ...raw, ...value }, null, 2),
  );
}
