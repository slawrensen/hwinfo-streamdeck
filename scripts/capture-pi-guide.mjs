// Captures the two cards of the settings panel's setup guide from the shipped
// panel files, the built plugin and live HWiNFO (scripts/pi-harness.mjs):
//   setup-card-1.9.png         an empty key on a page of eight, its header and card
//   replace-reading-1.9.png    a key whose saved reading HWiNFO does not list
// Never builds, installs or restarts anything, and presses nothing. Writes
// panel-captures-1.9.provenance.json beside them.
// Usage: node scripts/capture-pi-guide.mjs [outDir=docs/assets/img]
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import sharp from "sharp";

import { launch } from "./lib/cdp.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const out = path.resolve(process.argv[2] ?? path.join(root, "docs/assets/img"));
const BASE = "http://127.0.0.1:28997";
const EMPTY_KEYS = 8;
// A Radeon's temperature under the name it was picked by: this PC has another card.
const GONE = "e0001000:0:1000000";
const LOST = { readingKey: GONE, savedAs: { [GONE]: { label: "GPU Temperature", unit: "°C" } } };
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");
mkdirSync(out, { recursive: true });

// Refuse to share the mutable mock socket with another capture session.
if (await fetch(BASE, { signal: AbortSignal.timeout(700) }).then(() => true, () => false)) throw new Error("A PI harness is already running on port 28997. Stop that capture before starting this one.");

const harness = spawn(process.execPath, ["scripts/pi-harness.mjs", String(EMPTY_KEYS)], { cwd: root, stdio: ["pipe", "pipe", "inherit"], windowsHide: true });
let ready = false;
harness.stdout.on("data", (chunk) => { ready ||= chunk.toString().includes("PI at"); });
let browser;
/** Polls an expression until it holds. */
async function until(what, expression, ms = 20_000) {
	for (const end = Date.now() + ms; Date.now() < end; await sleep(100)) if (await browser.evaluate(expression)) return;
	throw new Error(`${what} never showed: ${await browser.evaluate("document.body.innerText.slice(0, 400)")}`);
}
const shown = (selector) => `[...document.querySelectorAll(${JSON.stringify(selector)})].filter((el) => el.getClientRects().length > 0)`;

const captures = [];
/** The panel from its top to the end of the card, at its real 400 px. */
async function capture(file, shows, words) {
	await browser.evaluate("window.scrollTo(0, 0)");
	await sleep(200);
	const bottom = await browser.evaluate(`Math.ceil(document.getElementById("guide").getBoundingClientRect().bottom + 6)`);
	const { data } = await browser.send("Page.captureScreenshot", { format: "png", captureBeyondViewport: true, clip: { x: 0, y: 0, width: 400, height: bottom, scale: 1 } });
	const png = Buffer.from(data, "base64");
	writeFileSync(path.join(out, file), png);
	const { width, height } = await sharp(png).metadata();
	captures.push({ file, width, height, sha256: sha256(png), shows, build: await browser.evaluate("window.__hwPiVersion"), words: await browser.evaluate(words) });
	console.log(`wrote ${file} (${width}x${height})`);
}

try {
	for (let i = 0; i < 80 && !ready; i++) {
		if (harness.exitCode !== null) throw new Error(`pi-harness exited (${harness.exitCode})`);
		await sleep(100);
	}
	assert.ok(ready, "pi-harness did not start");
	browser = await launch({ width: 400, height: 1200, scale: 2 });
	await browser.goto(`${BASE}/ui/sensor-reading.html`);

	// One list, so the words come in the order the card has them.
	const card = `${shown("#guide .hw-guide-title, #guide .hw-guide-name, #guide .hw-guide-card > button")}.map((el) => el.textContent)`;
	await until("the card with a value on each row", `${shown("#guide .hw-guide-row")}.length === ${EMPTY_KEYS} && ${shown("#guide .hw-guide-row .hw-guide-value")}.every((el) => /\\d/.test(el.textContent)) && ${shown("#guide .hw-guide-fill")}.length === 1`);
	await capture("setup-card-1.9.png", "The settings of an empty Sensor Reading key on a page of eight empty keys: its header and the card with eight readings.", card);

	// The saved reading goes in as a person's own Config document.
	await browser.evaluate(`(() => { const el = document.getElementById("config-key"); el.value = ${JSON.stringify(JSON.stringify(LOST))}; el.dispatchEvent(new Event("input", { bubbles: true })); document.getElementById("config-key-apply").click(); })()`);
	await until("the offer", `${shown("#guide .hw-guide-pick .hw-guide-value")}.some((el) => /\\d/.test(el.textContent))`);
	await browser.goto(`${BASE}/ui/sensor-reading.html`);
	await until("the offer", `${shown("#guide .hw-guide-pick .hw-guide-value")}.some((el) => /\\d/.test(el.textContent)) && /missing/i.test(document.getElementById("face-img").alt)`);
	await capture("replace-reading-1.9.png", "The settings of a Sensor Reading key whose saved GPU Temperature HWiNFO no longer lists: the status box and the card with a reading to show in its place.",
		`[document.getElementById("head-state").textContent, ...${shown("#guide .hw-guide-pick button")}.map((el) => el.textContent), ...${shown("#guide .hw-guide-notes > span")}.slice(0, 2).map((el) => el.textContent), ...${shown("#guide > .hw-guide-card > button")}.map((el) => el.textContent)]`);

	const record = { command: "node scripts/capture-pi-guide.mjs", kind: "settings-panel capture", note: "The shipped panel files and the built plugin in a local test host with live HWiNFO, 400 CSS pixels at DPR 2; not a physical-device photograph. The missing reading is a saved key of a graphics card this PC does not have.", captureTime: new Date().toISOString(), captures };
	writeFileSync(path.join(out, "panel-captures-1.9.provenance.json"), `${JSON.stringify(record, null, "\t")}\n`);
} finally {
	await browser?.close();
	if (harness.exitCode === null) {
		const gone = new Promise((resolve) => harness.once("exit", resolve));
		harness.stdin.write("exit\n");
		await Promise.race([gone, sleep(5000)]);
		if (harness.exitCode === null) harness.kill();
	}
}
process.exit(process.exitCode ?? 0);
