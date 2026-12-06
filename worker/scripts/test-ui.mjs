import { chromium } from "playwright-core";

const adminPassword = process.env.ADMIN_PASSWORD || "";
if (!adminPassword) {
  console.error("Set ADMIN_PASSWORD environment variable.");
  process.exit(1);
}

const browser = await chromium.launch({
  executablePath: "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
  headless: true,
});
const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
const logs = [];
page.on("console", (msg) => logs.push(`console.${msg.type()}: ${msg.text()}`));
page.on("pageerror", (err) => logs.push(`pageerror: ${err.stack || err.message}`));
page.on("response", (res) => {
  if (res.status() >= 400) logs.push(`http ${res.status()} ${res.url()}`);
});

await page.goto("http://127.0.0.1:8787/", { waitUntil: "networkidle" });
await page.waitForTimeout(1500);
const before = {
  title: await page.title(),
  heading: await page.locator("#pageTitle").textContent().catch(() => null),
  modal: await page.locator("#modalRoot .modal-panel").count(),
  modalTitle: await page.locator("#modalRoot .modal-head h2").textContent().catch(() => null),
  inputs: await page.locator("#modalRoot input").count(),
  bodyText: (await page.locator("body").innerText()).slice(0, 800),
};
await page.screenshot({ path: ".playwright-login.png", fullPage: true });

if (before.modal > 0) {
  await page.locator("#modalRoot input[type=text]").fill("admin");
  await page.locator("#modalRoot input[type=password]").fill(adminPassword);
  await page.locator("#modalRoot button.btn-primary").click();
  await page.waitForTimeout(2500);
}
const after = {
  title: await page.title(),
  heading: await page.locator("#pageTitle").textContent().catch(() => null),
  modal: await page.locator("#modalRoot .modal-panel").count(),
  navItems: await page.locator("#nav a").allTextContents(),
  bodyText: (await page.locator("body").innerText()).slice(0, 1200),
};
await page.screenshot({ path: ".playwright-dashboard.png", fullPage: true });

console.log(JSON.stringify({ before, after, logs }, null, 2));
await browser.close();
