import { chromium } from '@playwright/test';

const browser = await chromium.launch({
  executablePath: 'C:/Program Files/Google/Chrome/Application/chrome.exe',
  headless: true,
  args: ['--enable-webgl', '--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'],
});
const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 });
const errors = [];
page.on('pageerror', error => errors.push(error.message));
page.on('console', message => { if (message.type() === 'error') errors.push(message.text()); });
await page.goto('http://127.0.0.1:3000', { waitUntil: 'domcontentloaded', timeout: 120000 });
await page.waitForFunction(() => document.body.dataset.ready, { timeout: 120000 });
const ready = await page.locator('body').getAttribute('data-ready');
await page.waitForTimeout(2000);
await page.screenshot({ path: 'screenshots/vf7-desktop.png', fullPage: true });
const diagnostics = await page.evaluate(() => ({
  ready: document.body.dataset.ready,
  meshes: window.vehicleScene?.renderer.info.render.calls,
  triangles: window.vehicleScene?.renderer.info.render.triangles,
  parts: window.vehicleScene ? Object.fromEntries(Object.entries(window.vehicleScene.parts).map(([key, group]) => [key, group.children.length])) : {},
  loading: document.getElementById('loading-detail').textContent,
}));
console.log(JSON.stringify({ ready, diagnostics, errors }, null, 2));
await browser.close();
if (ready !== 'true' || errors.length) process.exitCode = 1;
