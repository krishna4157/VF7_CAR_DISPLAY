import { chromium } from '@playwright/test';
const browser = await chromium.launch({ executablePath: 'C:/Program Files/Google/Chrome/Application/chrome.exe', headless: true, args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
const page = await browser.newPage({ viewport: { width: 560, height: 400 } });
await page.goto('http://127.0.0.1:3000');
await page.waitForFunction(() => document.body.dataset.ready === 'true', { timeout: 120000 });
await page.addStyleTag({ content: '#app{display:block}.status-bar,.control-panel,.climate-bar,.vehicle-heading,.view-tools,.hotspots,.scene-footer{display:none!important}#viewport{width:100vw;height:100vh}.scene-vignette{display:none}' });
await page.evaluate(() => {
  const v = window.vehicleScene;
  v.resize();
  v.camera.position.set(4.2, 2.1, 5.1);
  v.controls.target.set(0, .7, 0);
  v.controls.update();
  v.vehicle.traverse(o => { if (o.isMesh && o.name.startsWith('model_')) o.material = v.paint; });
});
for (let id = 0; id < 27; id++) {
  await page.evaluate(id => {
    window.vehicleScene.vehicle.traverse(o => { if (o.isMesh && o.name.startsWith('model_')) o.visible = o.name.startsWith(`model_${id}_`); });
  }, id);
  await page.waitForTimeout(80);
  await page.screenshot({ path: `screenshots/mesh-${id}.png` });
}
await browser.close();
