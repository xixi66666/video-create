/**
 * 通过 CDP 接管已登录的 Chrome，从抖音作品页抓出真实播放地址并下载原片。
 * 用法：node douyin-grab.mjs <videoId> <outDir>
 */
import fs from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright';

const [videoId = '7718421732318563618', outDir = '.'] = process.argv.slice(2);
fs.mkdirSync(outDir, { recursive: true });

const browser = await chromium.connectOverCDP('http://127.0.0.1:9333');
const context = browser.contexts()[0];
const pages = context.pages();
console.log('pages:', pages.map((p) => p.url()).join(' | '));

let page = pages.find((p) => p.url().includes('douyin.com')) ?? (await context.newPage());
const media = new Map();
page.on('response', (response) => {
  const url = response.url();
  if (!/douyinvod|\/aweme\/v1\/web\/aweme\/detail|video\/tos|\.mp4/.test(url)) return;
  const headers = response.headers();
  media.set(url.split('?')[0], {
    url,
    status: response.status(),
    type: headers['content-type'] ?? '',
    length: headers['content-length'] ?? '',
  });
});

if (!page.url().includes(videoId)) {
  await page.goto(`https://www.douyin.com/video/${videoId}`, { waitUntil: 'domcontentloaded', timeout: 90000 });
}
await page.waitForTimeout(8000);

// 尝试点一下播放，触发媒体加载
try {
  const video = page.locator('video').first();
  if (await video.count()) await video.click({ timeout: 3000 });
} catch {
  /* 播放器可能被遮罩挡住，忽略 */
}
await page.waitForTimeout(5000);

const info = await page.evaluate(() => {
  const videos = [...document.querySelectorAll('video')].map((v) => ({
    src: v.currentSrc || v.src,
    duration: v.duration,
    width: v.videoWidth,
    height: v.videoHeight,
    paused: v.paused,
  }));
  const resources = performance
    .getEntriesByType('resource')
    .map((r) => r.name)
    .filter((n) => /douyinvod|\.mp4|video\/tos/.test(n));
  return { title: document.title, videos, resources, text: (document.body?.innerText ?? '').slice(0, 500) };
});

console.log('title:', info.title);
console.log('videos:', JSON.stringify(info.videos));
console.log('resources:', info.resources.length);
console.log('text:', info.text.replace(/\s+/g, ' ').slice(0, 300));

fs.writeFileSync(path.join(outDir, 'page.html'), await page.content(), 'utf8');
fs.writeFileSync(path.join(outDir, 'network.json'), JSON.stringify([...media.values()], null, 2), 'utf8');
fs.writeFileSync(path.join(outDir, 'page-info.json'), JSON.stringify(info, null, 2), 'utf8');

const candidates = [
  ...info.videos.map((v) => v.src),
  ...info.resources,
  ...[...media.values()].map((m) => m.url),
].filter((u) => typeof u === 'string' && u.startsWith('http'));
const unique = [...new Set(candidates)];
console.log('candidates:', unique.length);
unique.slice(0, 6).forEach((u) => console.log('  ', u.slice(0, 140)));

let saved = null;
for (const url of unique) {
  // 只尝试真正像视频分片的地址
  if (!/douyinvod|video\/tos|\.mp4/i.test(url)) continue;
  const response = await context.request.get(url, { headers: { Referer: 'https://www.douyin.com/' } });
  const type = response.headers()['content-type'] ?? '';
  console.log('try', response.status(), type, url.slice(0, 100));
  if (!response.ok() || !/video|octet-stream/.test(type)) continue;
  const body = await response.body();
  if (body.length < 200 * 1024) {
    console.log('  too small:', body.length);
    continue;
  }
  const file = path.join(outDir, 'reference-douyin.mp4');
  fs.writeFileSync(file, body);
  saved = { file, bytes: body.length, url };
  console.log('saved', file, body.length);
  break;
}
if (saved) fs.writeFileSync(path.join(outDir, 'source.json'), JSON.stringify(saved, null, 2), 'utf8');
await browser.close();
