/** 从已打开的抖音页面读取作品文案、作者、音乐与互动数据。 */
import fs from 'node:fs';
import { chromium } from 'playwright';

const out = process.argv[2] ?? '.';
const browser = await chromium.connectOverCDP('http://127.0.0.1:9333');
const context = browser.contexts()[0];
const page = context.pages().find((p) => p.url().includes('douyin.com/video'));
if (!page) {
  console.log('找不到抖音页面');
  process.exit(1);
}
const data = await page.evaluate(() => {
  const pick = (sel) => document.querySelector(sel)?.textContent?.trim() ?? null;
  return {
    url: location.href,
    title: document.title,
    desc: pick('[data-e2e="video-desc"]') ?? pick('h1'),
    author: pick('[data-e2e="video-author-name"]') ?? pick('.author-name'),
    music: pick('[data-e2e="video-music"]'),
    stats: pick('[data-e2e="video-stats"]'),
    bodyText: document.body.innerText.slice(0, 2000),
    videoCount: document.querySelectorAll('video').length,
  };
});
console.log(JSON.stringify(data, null, 2));
fs.writeFileSync(`${out}/douyin-meta.json`, JSON.stringify(data, null, 2), 'utf8');
await browser.close();
