// End-to-end check with a fake microphone: node scripts/test-voice.mjs <wav> [url]
import { chromium } from "playwright";
const [wav, url = "https://memory-lane-bhai.web.app/"] = process.argv.slice(2);
const browser = await chromium.launch({
  headless: true,
  args: ["--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream", `--use-file-for-fake-audio-capture=${wav}`, "--autoplay-policy=no-user-gesture-required"],
});
const ctx = await browser.newContext({ permissions: ["microphone"], viewport: { width: 430, height: 900 } });
const page = await ctx.newPage();
page.on("console", (m) => m.type() === "error" && console.log("console:", m.text().slice(0, 200)));
await page.goto(url);
await page.locator(".sample").first().click();
await page.waitForFunction(() => { const b = document.getElementById("notes-body"); return b && !b.classList.contains("loading") && b.textContent; }, null, { timeout: 40000 });
await page.fill("#narrator", "Grandma Rose");
await page.click("#btn-talk");
await page.waitForTimeout(48000);
const t = await page.evaluate(() => [...document.querySelectorAll("#transcript .bubble")].map((b) => b.className.split(" ")[1] + ": " + b.textContent.slice(0, 120)));
console.log("transcript:\n " + t.join("\n "));
console.log("saved:", await page.evaluate(() => [...document.querySelectorAll("#saved .chip")].map((c) => c.textContent).join(", ")));
await page.click("#btn-finish");
await page.waitForSelector("#v-story:not([hidden])", { timeout: 120000 });
console.log("story:", await page.textContent("#story-title"), "|", (await page.textContent("#story-badge")).trim());
console.log("voices:", await page.evaluate(() => [...document.querySelectorAll("#story-voices .voice")].map((b) => b.textContent.slice(0, 90))));
await page.click("#btn-save");
await page.waitForFunction(() => document.getElementById("save-out").textContent || !document.getElementById("error").hidden, null, { timeout: 30000 });
console.log("save:", await page.textContent("#save-out"), await page.textContent("#error"));
await page.click('#v-story [data-go="home"]');
await page.waitForSelector("#btn-open-book:not([hidden])", { timeout: 15000 });
await page.click("#btn-open-book");
await page.waitForTimeout(3000);
console.log("book:", await page.textContent("#cover-sub"), "| pages:", await page.locator(".book-page").count(), "| voice buttons:", await page.locator(".book-page .voice").count());
const played = await page.evaluate(async () => {
  const src = document.querySelector(".book-page .voice");
  if (!src) return "no clip";
  src.click();
  await new Promise((r) => setTimeout(r, 1500));
  return "clicked";
});
console.log("playback:", played);
// Loudness of each saved clip: speech is roughly -30 to -15 dBFS RMS, silence is below -60.
console.log("clip levels:", await page.evaluate(() => [...document.querySelectorAll(".book-page .voice")].map((b) => {
  const bytes = Uint8Array.from(atob(b.dataset.audio.split(",")[1]), (c) => c.charCodeAt(0));
  const pcm = new Int16Array(bytes.buffer, 44, (bytes.length - 44) >> 1);
  let sum = 0; for (const v of pcm) sum += v * v;
  return `${(pcm.length / 8000).toFixed(1)} s @ ${(20 * Math.log10(Math.sqrt(sum / pcm.length) / 32768)).toFixed(0)} dBFS`;
})));
await browser.close();
