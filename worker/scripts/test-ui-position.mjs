import { chromium } from "playwright-core";

const browser = await chromium.launch({
  executablePath: "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
  headless: true,
});
const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
await page.goto("http://127.0.0.1:8787/", { waitUntil: "networkidle" });
await page.waitForTimeout(1000);
const box = await page.locator("#modalRoot .modal-panel").boundingBox();
const modalBox = await page.locator("#modalRoot .modal").boundingBox();
const backdrop = await page.locator("#modalRoot .modal-backdrop").boundingBox();
console.log(JSON.stringify({ modalBox, panel: box, backdrop, viewport: page.viewportSize() }, null, 2));
await page.screenshot({ path: ".playwright-login-fixed.png", fullPage: true });
await browser.close();
