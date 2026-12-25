// Captures the property inspectors (served by scripts/pi-harness.mjs) in
// headless Chrome over CDP with real-time waits, so live WebSocket data and
// the theme gallery are present. States include the key PI's settings view,
// open picker (marketplace shot 4), Display selector on Bar, Text set to
// Custom with the color well and dim checkbox, the Press section on Open
// sensor details, the same block with the Second Back checkbox ticked, the
// custom detail list mid-build (collector rows added,
// ordered chips with move arrows), the same list as a mixed pair, quad
// and single tile plan (the 1.6.0 tile editor), dual, triple and quad layouts
// (quad with the cell-colors row, plus the quad rows clipped on their own);
// the dial PI's rotation-set picker with ticked
// rows, a chip open mid-rename beside two already-renamed chips,
// rows and chips, the rotation-group editor (two named groups with the
// collector radio), the Elite preset view, the Custom gesture rows with
// touch zones, the overview view's Context line + Separators controls, and
// the dial's own Text Custom rows; and the HWiNFO Control PI with a Link ID
// target. The deck-wide Text and Data units selects show in the key PI's
// Advanced section of pi-settings.png.
// Usage: node scripts/capture-pi.mjs <outDir>
// Start a FRESH pi-harness for each run. The harness holds the settings this
// script writes for the lifetime of its process, so a second run against the
// same harness starts from the first run's end state and fails on the steps
// that expect a clean panel (the rotation set is already split, so "Split
// into groups" is gone).
import { spawn } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import WebSocket from "ws";
import { chromePath } from "./lib/cdp.mjs";
import { cleanupBrowser, createBrowserProfile } from "./lib/process-ownership.mjs";

const outDir = process.argv[2] ?? ".";
// PI_CAPTURE_BASE points the run at another host serving the panels (the
// simulated host, for a dry run of this script's steps with sample data);
// the documented run is the live pi-harness below.
const BASE = process.env.PI_CAPTURE_BASE ?? "http://127.0.0.1:28997/ui";
const DEBUG_PORT = 0; // Chrome writes its assigned port into our unique profile.
const CHROME = chromePath();

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const log = (m) => console.log(`[capture] ${m}`);
const chromeProfile = createBrowserProfile("pi-capture-profile-");
const chromeStartedAt = new Date().toISOString();

const chrome = spawn(CHROME, [
	...(process.platform === "linux" && process.getuid?.() === 0 ? ["--no-sandbox"] : []),
	"--headless=new",
	"--disable-gpu",
	`--remote-debugging-port=${DEBUG_PORT}`,
	`--user-data-dir=${chromeProfile}`,
	"--hide-scrollbars",
	"about:blank"
], { stdio: "ignore", windowsHide: true });
let chromeError;
chrome.once("error", (err) => { chromeError = err; });

/** Only this run's disposable profile can authorize browser cleanup. */
function killChromeTree() {
	if (process.platform !== "win32") {
		// Only the browser this script spawned; its renderers exit with it.
		chrome.kill("SIGKILL");
		return;
	}
	try {
		cleanupBrowser(chromeProfile, chromeStartedAt);
	} catch (err) {
		console.error(`[capture] browser cleanup failed; profile ${chromeProfile} left for inspection: ${String(err)}`);
		process.exitCode = 1;
	}
}

// Hard stop so a wedged CDP call can never hang the caller — but never at
// the price of an orphaned chrome tree. The full capture sequence includes
// real-time waits between panel states.
const watchdog = setTimeout(() => {
	console.error("[capture] watchdog: 240s elapsed — aborting");
	killChromeTree();
	process.exit(2);
}, 240000);
watchdog.unref();

let cdpSocket = null;
try {
	let target = null;
	for (let i = 0; i < 30 && target === null; i++) {
		await sleep(500);
		if (chromeError) throw chromeError;
		try {
			const debugPort = Number(readFileSync(path.join(chromeProfile, "DevToolsActivePort"), "utf8").split(/\r?\n/)[0]);
			if (!Number.isInteger(debugPort) || debugPort <= 0 || debugPort > 65535) throw new Error("invalid browser debugger port");
			const list = await (await fetch(`http://127.0.0.1:${debugPort}/json/list`)).json();
			target = list.find((t) => t.type === "page") ?? null;
		} catch {
			/* debugger not up yet */
		}
	}
	if (target === null) {
		throw new Error("chrome debugger never came up");
	}
	log(`debugger target: ${target.title}`);

	const ws = new WebSocket(target.webSocketDebuggerUrl, { maxPayload: 64 * 1024 * 1024 });
	cdpSocket = ws;
	await new Promise((resolve, reject) => {
		ws.once("open", resolve);
		ws.once("error", reject);
	});
	log("cdp connected");
	let seq = 0;
	const pending = new Map();
	ws.on("message", (data) => {
		const msg = JSON.parse(data.toString());
		if (msg.id !== undefined && pending.has(msg.id)) {
			pending.get(msg.id)(msg);
			pending.delete(msg.id);
		}
	});
	const cdp = (method, params = {}) =>
		new Promise((resolve, reject) => {
			const id = ++seq;
			pending.set(id, (msg) => (msg.error ? reject(new Error(`${method}: ${msg.error.message}`)) : resolve(msg.result)));
			ws.send(JSON.stringify({ id, method, params }));
		});
	const viewport = (height) => cdp("Emulation.setDeviceMetricsOverride", { width: 400, height, deviceScaleFactor: 2, mobile: false });
	const evaluate = (expression) => cdp("Runtime.evaluate", { expression, returnByValue: true });
	let captureCount = 0;
	const capture = async (name) => {
		const shot = await cdp("Page.captureScreenshot", { format: "png" });
		writeFileSync(path.join(outDir, name), Buffer.from(shot.data, "base64"));
		captureCount++;
		log(`${name} captured`);
	};
	/** Clip-capture one region at the panel's full 400 px width. rectRes must
	 * resolve {y, h}; a renamed-away element fails loudly unless a fallback
	 * clip is given. */
	const captureClipped = async (name, rectRes, fallback) => {
		let clip = rectRes.result?.value;
		if (clip === "missing" || clip === undefined) {
			if (fallback === undefined) {
				throw new Error(`${name} clip rect did not resolve`);
			}
			clip = fallback;
		}
		// The clip is in page coordinates. The header is pinned (sticky), so a
		// page left scrolled would paint it at the scroll offset, over whatever
		// sits there (the theme strip); at the top it is where it belongs.
		await evaluate("window.scrollTo(0, 0)");
		await sleep(100);
		const shot = await cdp("Page.captureScreenshot", { format: "png", captureBeyondViewport: true, clip: { x: 0, y: clip.y, width: 400, height: clip.h, scale: 1 } });
		writeFileSync(path.join(outDir, name), Buffer.from(shot.data, "base64"));
		captureCount++;
		log(`${name} captured`);
	};
	/** Fail loudly when a driven element has been renamed away: a silent miss
	 * would capture the wrong state and ship it. */
	const expectOk = (what, res) => {
		if (res.result?.value !== "ok") {
			throw new Error(`${what} did not resolve (${JSON.stringify(res.result?.value ?? res.exceptionDetails?.text)})`);
		}
	};
	/** Set a panel select bound to `setting` (the action's own, never the
	 * shared default of the same name), opening its section first: controls
	 * in a collapsed section neither render nor take input. */
	const setSelect = async (setting, value) => {
		const res = await evaluate(`(() => {
			const el = document.querySelector('select[data-setting="${setting}"]:not([data-global])');
			if (!el) return "missing";
			for (let n = el.parentElement; n; n = n.parentElement) if (n.tagName === "DETAILS") n.open = true;
			if (el.value !== ${JSON.stringify(value)}) {
				el.value = ${JSON.stringify(value)};
				el.dispatchEvent(new Event("change", { bubbles: true }));
			}
			return "ok";
		})()`);
		expectOk(`select[data-setting="${setting}"]`, res);
	};
	/** Opens one section of the panel (a UI step, never a write). */
	const openSection = async (id) => expectOk(`section ${id}`, await evaluate(`(() => { const d = document.getElementById("${id}"); if (!d) return "missing"; d.open = true; return "ok"; })()`));

	await viewport(880);
	await cdp("Page.enable");

	// ---- key PI: settings view + open picker (marketplace shot 4) ----
	log("navigating: sensor-reading");
	await cdp("Page.navigate", { url: `${BASE}/sensor-reading.html` });
	await sleep(8000); // real time: plugin ticks + sensor tree + themes payload
	// Every section and every Advanced group open (the "How ..." notes stay
	// folded) and the viewport fitted, so the capture shows the whole panel:
	// docs use this one image for the full panel and for the Alerts fields.
	// The folds as they were come back after the Advanced shot below, so the
	// later full-height layout shots keep the panel's own open set.
	expectOk("sections and groups open", await evaluate(`(() => {
		const folds = [...document.querySelectorAll("details.hw-sec[id], details.hw-sub[id]")];
		if (!folds.some((d) => d.dataset.fold === "advanced")) return "missing";
		window.__captureFolds = folds.map((d) => [d.id, d.open]);
		for (const d of folds) d.open = true;
		return "ok";
	})()`));
	await sleep(400);
	const settingsHeight = await evaluate(`Math.ceil([...document.body.children].reduce((m, el) => Math.max(m, el.getBoundingClientRect().bottom), 0))`);
	await viewport(Math.min(2400, Math.max(880, Number(settingsHeight.result?.value ?? 880) + 16)));
	await sleep(300);
	// The shot is the settings panel with its picker closed (the list only
	// renders rows once the search box opens it). What must be there is the
	// live reading: the header says Live and its face (alt text = what the
	// face draws) carries a number. Refuse to shoot a panel the plugin has not
	// fed yet, or a "Connecting" header ships as the documented state.
	let live = { state: "", face: "" };
	const fed = () => /^Live\b/.test(live.state) && /\d/.test(live.face);
	for (let attempt = 0; attempt < 50 && !fed(); attempt++) {
		live = (await evaluate(`({ state: document.getElementById("head-state")?.textContent ?? "", face: document.getElementById("face-img")?.alt ?? "" })`)).result?.value ?? live;
		if (!fed()) await sleep(200);
	}
	if (!fed()) throw new Error(`the key PI never showed a live reading (header ${JSON.stringify(live.state)}, face ${JSON.stringify(live.face)}); refusing to capture a panel the plugin has not fed`);
	await capture("pi-settings.png");
	// The header and the theme band under it, open: the chips, the name of
	// what is drawn and where Default comes from. Feeds
	// docs/assets/img/pi-theme-strip.png.
	await captureClipped("pi-theme-strip.png", await evaluate(`(() => {
		const look = document.getElementById("sec-theme");
		if (!look) return "missing";
		return { y: 0, h: Math.ceil(look.getBoundingClientRect().bottom + window.scrollY + 2) };
	})()`));
	// A theme picked for this key: Make shared takes Change's place. The
	// pick goes to the harness's own settings and is put back after. Feeds
	// docs/assets/img/pi-theme-share.png.
	await evaluate(`document.querySelector('#theme-gallery .hw-theme[data-theme="ember"]').click()`);
	await sleep(400);
	await captureClipped("pi-theme-share.png", await evaluate(`(() => {
		const look = document.getElementById("sec-theme");
		if (!look || document.getElementById("theme-share").hidden) return "missing";
		return { y: 0, h: Math.ceil(look.getBoundingClientRect().bottom + window.scrollY + 2) };
	})()`));
	await evaluate(`document.querySelector('#theme-gallery .hw-theme[data-theme=""]').click()`);
	await sleep(400);
	// The Advanced fold on its own with its four groups open, from its summary
	// to the Configuration documents help line: Shared defaults, Connection,
	// Support and the Config wells with their Copy and Apply buttons, at the
	// panel's real width. Feeds docs/assets/img/pi-live-key-advanced.png.
	await captureClipped("pi-key-advanced.png", await evaluate(`(() => {
		const adv = document.querySelector('details[data-fold="advanced"]');
		if (!adv) return "missing";
		const r = adv.getBoundingClientRect();
		return { y: Math.max(0, Math.floor(r.top + window.scrollY - 6)), h: Math.ceil(r.height + 16) };
	})()`));
	expectOk("folds restored", await evaluate(`(() => {
		for (const [id, open] of window.__captureFolds ?? []) { const d = document.getElementById(id); if (d) d.open = open; }
		return "ok";
	})()`));
	await viewport(880);

	// Open the picker with a query typed in, so the filtered list shows.
	await evaluate(`(() => { const el = document.getElementById("picker-search"); el.focus(); el.value = "gpu"; el.dispatchEvent(new Event("input", { bubbles: true })); })()`);
	await sleep(1500);
	// This shot IS the filtered tree: refuse it with no rows, or a blank list
	// ships as the picker.
	const treeRows = Number((await evaluate(`document.querySelectorAll("#picker-list .hw-row").length`)).result?.value ?? 0);
	if (treeRows === 0) throw new Error("the key picker rendered no rows for \"gpu\"; refusing to capture a blank list");
	await capture("pi-picker.png");
	// The same state clipped to end with the Reading section instead of at
	// whatever row a consumer's height budget lands on: cutting mid-swatch
	// reads as a rendering fault rather than as a scrolled panel.
	await captureClipped("pi-picker-block.png", await evaluate(`(() => {
		const list = document.getElementById("picker-list");
		const sec = document.getElementById("sec-reading");
		if (!list || !sec) return "missing";
		const bottom = Math.max(list.getBoundingClientRect().bottom, sec.getBoundingClientRect().bottom);
		return { y: 0, h: Math.ceil(bottom + window.scrollY + 14) };
	})()`));

	// ---- key PI: Display selector on Bar (the select + its help line) ----
	await evaluate(`document.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }))`);
	expectOk("display-mode select", await evaluate(`(() => {
		const el = document.getElementById("display-mode");
		if (!el) return "missing";
		el.value = "bar";
		el.dispatchEvent(new Event("change", { bubbles: true }));
		return "ok";
	})()`));
	await sleep(600);
	await captureClipped("pi-key-display.png", await evaluate(`(() => {
		const item = document.getElementById("display-item");
		if (!item) return "missing";
		const r = item.getBoundingClientRect();
		return { y: Math.max(0, Math.floor(r.top + window.scrollY - 10)), h: Math.ceil(r.height + 20) };
	})()`));

	// ---- key PI: Text set to Custom (color well + secondary dim checkbox) ----
	await setSelect("textMode", "custom");
	await sleep(900); // the text poll reveals #text-custom within 400 ms
	expectOk("text custom rows revealed", await evaluate(`document.getElementById("text-custom").hidden === false ? "ok" : "hidden"`));
	expectOk("text color well", await evaluate(`(() => {
		const el = document.getElementById("text-color");
		if (!el) return "missing";
		el.value = "#660000";
		el.dispatchEvent(new Event("change", { bubbles: true }));
		return "ok";
	})()`));
	await sleep(900); // preview push carries the custom color back
	await captureClipped("pi-key-text.png", await evaluate(`(() => {
		const sel = document.querySelector('[data-setting="textMode"]:not([data-global])');
		const block = document.getElementById("text-custom");
		if (!sel || !block) return "missing";
		const items = [sel.closest(".hw-field") ?? sel, block];
		const top = Math.min(...items.map((el) => el.getBoundingClientRect().top)) + window.scrollY;
		const bottom = Math.max(...items.map((el) => el.getBoundingClientRect().bottom)) + window.scrollY;
		// Tight top: -10 shears the tail of the theme help line above the row.
		return { y: Math.max(0, Math.floor(top - 2)), h: Math.ceil(bottom - top + 12) };
	})()`));
	// Back to the deck default so the later shots show the plain panel.
	await setSelect("textMode", "");
	await sleep(600);

	// ---- key PI: Press on Open sensor details (the drill-down rows) ----
	await evaluate(`document.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }))`);
	await openSection("sec-interaction");
	await setSelect("pressBehavior", "open-details");
	await sleep(900); // the press poll reveals #detail-config within 400 ms
	expectOk("detail config revealed", await evaluate(`document.getElementById("detail-config").hidden === false ? "ok" : "hidden"`));
	await captureClipped("pi-key-press.png", await evaluate(`(() => {
		const sel = document.querySelector('[data-setting="pressBehavior"]');
		const block = document.getElementById("detail-config");
		if (!sel || !block) return "missing";
		// From the Press section's own title line, so the heading is whole.
		const head = sel.closest("details")?.querySelector("summary");
		const items = [head ?? sel.closest(".hw-field") ?? sel, block];
		const top = Math.min(...items.map((el) => el.getBoundingClientRect().top)) + window.scrollY;
		const bottom = Math.max(...items.map((el) => el.getBoundingClientRect().bottom)) + window.scrollY;
		return { y: Math.max(0, Math.floor(top - 2)), h: Math.ceil(bottom - top + 14) };
	})()`));

	// ---- key PI: the Second Back checkbox, ticked by default (1.6.0) ----
	expectOk("second-back ticked by default", await evaluate(`(() => {
		const input = document.querySelector('input[type=checkbox][data-setting="detailMirrorBack"]');
		if (!input) return "missing";
		// No click: the mirror is on by default, and this pins the
		// default="true" attribute actually rendering ticked in a real
		// webview with no stored setting and no write.
		return input.checked === true ? "ok" : "not ticked by default";
	})()`));
	await sleep(600); // layout settles before the clip is measured
	await captureClipped("pi-key-detail-back.png", await evaluate(`(() => {
		const sel = document.querySelector('[data-setting="pressBehavior"]');
		const block = document.getElementById("detail-config");
		if (!sel || !block) return "missing";
		const items = [sel.closest(".hw-field") ?? sel, block];
		const top = Math.min(...items.map((el) => el.getBoundingClientRect().top)) + window.scrollY;
		const bottom = Math.max(...items.map((el) => el.getBoundingClientRect().bottom)) + window.scrollY;
		return { y: Math.max(0, Math.floor(top - 26)), h: Math.ceil(bottom - top + 38) };
	})()`));
	// Untick: an explicit false (the opt-out), so later states show the
	// single-Back panel and the stored-false path gets exercised too.
	expectOk("second-back cleared", await evaluate(`(() => {
		const input = document.querySelector('input[type=checkbox][data-setting="detailMirrorBack"]');
		input.click();
		return input.checked === false ? "ok" : "still ticked";
	})()`));
	await sleep(400);

	// ---- key PI: the custom detail list mid-build (collector + ordered chips) ----
	await setSelect("detailMode", "custom");
	await sleep(900);
	expectOk("custom detail editor revealed", await evaluate(`document.getElementById("detail-custom").hidden === false ? "ok" : "hidden"`));
	await evaluate(`(() => { const el = document.getElementById("pickerd-search"); el.focus(); el.value = "gpu"; el.dispatchEvent(new Event("input", { bubbles: true })); })()`);
	await sleep(700);
	expectOk("collector rows added", await evaluate(`(() => {
		const rows = [...document.querySelectorAll("#pickerd-list .hw-row:not([hidden])")].slice(0, 3);
		if (rows.length === 0) return "missing";
		for (const row of rows) {
			row.querySelector(".hw-tick")?.click();
		}
		return "ok";
	})()`));
	await sleep(700);
	await captureClipped("pi-key-detail-custom.png", await evaluate(`(() => {
		const block = document.getElementById("detail-config");
		if (!block) return "missing";
		const r = block.getBoundingClientRect();
		return { y: Math.max(0, Math.floor(r.top + window.scrollY - 10)), h: Math.ceil(r.height + 20) };
	})()`));
	// ---- key PI: the tile editor with mixed sizes (1.6.0), at the panel's real width ----
	// "+ all" pulls the open source in, the list is trimmed to seven
	// readings through the chips' own remove buttons, the popup closes, and
	// two tiles are sized through their own control (one click = one step
	// of the 1, 2, 3, 4 cycle): the first to a stacked pair, the second to
	// a quad, leaving one single. The shot shows pair, quad and single
	// tiles with their grips, size and label controls, built the way a
	// person builds them.
	expectOk("+ all added the open source", await evaluate(`(() => {
		const all = document.querySelector("#pickerd-list .hw-group-add");
		if (!all) return "missing";
		all.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true }));
		return "ok";
	})()`));
	await sleep(700);
	await evaluate(`document.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }))`);
	await sleep(400);
	for (let guard = 0; guard < 64; guard++) {
		const res = await evaluate(`(() => {
			const removes = [...document.querySelectorAll("#detail-list .hw-set-remove")];
			if (removes.length <= 7) return "done";
			removes.at(-1).click();
			return "more";
		})()`);
		if (res.result?.value !== "more") break;
		await sleep(350);
	}
	expectOk("list trimmed to seven readings", await evaluate(`(() => {
		const n = document.querySelectorAll("#detail-list .hw-set-remove").length;
		return n === 7 ? "ok" : n + " readings";
	})()`));
	const cycleTile = async (tile, clicks) => {
		for (let i = 0; i < clicks; i++) {
			expectOk(`tile ${tile} size control`, await evaluate(`(() => {
				const size = document.querySelector('.hw-tile-size[data-tile="${tile}"]');
				if (!size) return "missing";
				size.click();
				return "ok";
			})()`));
			await sleep(450); // the setting echo and the list rebuild
		}
	};
	await cycleTile(0, 1); // x2
	await cycleTile(1, 3); // x4
	expectOk("mixed tile sizes rendered", await evaluate(`(() => {
		const sizes = [...document.querySelectorAll(".hw-tile-size")].map((el) => el.textContent);
		return sizes.join(" ") === "\u00d72 \u00d74 \u00d71" ? "ok" : "sizes: " + sizes.join(" ");
	})()`));
	await sleep(400);
	await captureClipped("pi-key-detail-tiles.png", await evaluate(`(() => {
		const block = document.getElementById("detail-custom");
		if (!block) return "missing";
		const r = block.getBoundingClientRect();
		return { y: Math.max(0, Math.floor(r.top + window.scrollY - 10)), h: Math.ceil(r.height + 20) };
	})()`));
	// ---- key PI: the filter mode with its live match count ----
	await evaluate(`document.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }))`);
	await setSelect("detailMode", "filter");
	await sleep(900);
	expectOk("filter editor revealed", await evaluate(`document.getElementById("detail-filter").hidden === false ? "ok" : "hidden"`));
	// The Filter field is a plain labeled input bound to detailFilter. The
	// default matches the GPU of whatever PC runs the capture (the bench has
	// changed cards since `*4090*`, and HWiNFO 8.48 names a discrete card
	// "dGPU [#0]", so the pattern is unanchored); PI_CAPTURE_FILTER names
	// another.
	await evaluate(`(() => { const input = document.getElementById("f-filter"); input.focus(); input.value = ${JSON.stringify(process.env.PI_CAPTURE_FILTER ?? "*GPU*")}; input.dispatchEvent(new Event("input", { bubbles: true })); input.dispatchEvent(new Event("change", { bubbles: true })); })()`);
	await sleep(1200); // the setting echo, the 400 ms follow poll, the count
	expectOk("live match count shown", await evaluate(`(() => { const el = document.getElementById("detail-filter-count"); return el && !el.hidden && /Matches \\d+ readings? right now/.test(el.textContent) ? "ok" : (el ? "text: " + el.textContent : "missing"); })()`));
	// From the "A press" row, not the block under it: the block's top less a
	// margin sheared the bottom edge of that select into the shot (shot 4's
	// third panel), and the row is what its caption names.
	await captureClipped("pi-key-detail-filter.png", await evaluate(`(() => {
		const sel = document.querySelector('[data-setting="pressBehavior"]');
		const block = document.getElementById("detail-config");
		if (!sel || !block) return "missing";
		const top = (sel.closest(".hw-field") ?? sel).getBoundingClientRect().top + window.scrollY;
		const bottom = block.getBoundingClientRect().bottom + window.scrollY;
		return { y: Math.max(0, Math.floor(top - 2)), h: Math.ceil(bottom - top + 14) };
	})()`));

	// Back to the plain panel so the later layout shots stay untouched.
	await evaluate(`document.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }))`);
	await setSelect("detailMode", "source");
	await setSelect("pressBehavior", "");
	await sleep(700);

	// ---- key PI: dual layout (second picker + label + stat, Display row hidden) ----
	await evaluate(`document.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }))`);
	await setSelect("keyLayout", "dual");
	await sleep(900); // the layout poll reveals #dual-rows within 400 ms
	expectOk("dual rows revealed", await evaluate(`document.getElementById("dual-rows").hidden === false ? "ok" : "hidden"`));
	// Pick a second reading the way a user would: search, take the top row.
	await evaluate(`(() => { const el = document.getElementById("picker2-search"); el.focus(); el.value = "gpu temp"; el.dispatchEvent(new Event("input", { bubbles: true })); })()`);
	await sleep(700);
	expectOk("second picker row", await evaluate(`(() => {
		const row = document.querySelector("#picker2-list .hw-row:not([hidden])");
		if (!row) return "missing";
		row.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true }));
		return "ok";
	})()`));
	await sleep(500);
	const dualHeight = await evaluate(`Math.ceil([...document.body.children].reduce((m, el) => Math.max(m, el.getBoundingClientRect().bottom), 0))`);
	await viewport(Math.min(2400, Math.max(880, Number(dualHeight.result?.value ?? 880) + 16)));
	await sleep(300);
	await capture("pi-key-dual.png");
	await viewport(880);

	// ---- key PI: triple layout (third picker + full-length label, triple help) ----
	// The first two rows inherit the single and dual picks made above, so
	// this shot shows the panel the way a user reaches three rows.
	await setSelect("keyLayout", "triple");
	await sleep(900); // the layout poll reveals #third-slot within 400 ms
	expectOk("third slot revealed", await evaluate(`document.getElementById("third-slot").hidden === false ? "ok" : "hidden"`));
	expectOk("triple help revealed", await evaluate(`document.getElementById("triple-help").hidden === false ? "ok" : "hidden"`));
	expectOk("dual-only stat pin hidden", await evaluate(`document.getElementById("dual-rows").hidden === true ? "ok" : "visible"`));
	expectOk("display row hidden on triple", await evaluate(`document.getElementById("display-item").hidden === true ? "ok" : "visible"`));
	expectOk("third label reads as a normal label in triple", await evaluate(`(() => {
		const input = document.getElementById("third-label");
		if (!input) return "missing";
		return input.placeholder === "Own name" ? "ok" : input.placeholder;
	})()`));
	await evaluate(`(() => { const el = document.getElementById("picker3-search"); el.focus(); el.value = "gpu clock"; el.dispatchEvent(new Event("input", { bubbles: true })); })()`);
	await sleep(700);
	expectOk("third picker row", await evaluate(`(() => {
		const row = document.querySelector("#picker3-list .hw-row:not([hidden])");
		if (!row) return "missing";
		row.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true }));
		return "ok";
	})()`));
	await sleep(500);
	const tripleHeight = await evaluate(`Math.ceil([...document.body.children].reduce((m, el) => Math.max(m, el.getBoundingClientRect().bottom), 0))`);
	await viewport(Math.min(2400, Math.max(880, Number(tripleHeight.result?.value ?? 880) + 16)));
	await sleep(300);
	await capture("pi-key-triple.png");
	await viewport(880);

	// ---- key PI: quad layout (fourth picker picked, cell colors row) ----
	// The first three cells inherit the picks made above, so this shot shows
	// all four slots filled the way a user reaches quad.
	await setSelect("keyLayout", "quad");
	await sleep(900); // the layout poll reveals #quad-rows within 400 ms
	expectOk("quad rows revealed", await evaluate(`document.getElementById("quad-rows").hidden === false ? "ok" : "hidden"`));
	expectOk("triple help hidden on quad", await evaluate(`document.getElementById("triple-help").hidden === true ? "ok" : "visible"`));
	expectOk("third label reads as a micro-label in quad", await evaluate(`(() => {
		const input = document.getElementById("third-label");
		if (!input) return "missing";
		return input.placeholder === "4 chars max" ? "ok" : input.placeholder;
	})()`));
	await evaluate(`(() => { const el = document.getElementById("picker4-search"); el.focus(); el.value = "pump"; el.dispatchEvent(new Event("input", { bubbles: true })); })()`);
	await sleep(700);
	expectOk("fourth picker row", await evaluate(`(() => {
		const row = document.querySelector("#picker4-list .hw-row:not([hidden])");
		if (!row) return "missing";
		row.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true }));
		return "ok";
	})()`));
	await sleep(500);
	await evaluate(`document.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }))`);
	await sleep(400);
	const quadHeight = await evaluate(`Math.ceil([...document.body.children].reduce((m, el) => Math.max(m, el.getBoundingClientRect().bottom), 0))`);
	await viewport(Math.min(2400, Math.max(880, Number(quadHeight.result?.value ?? 880) + 16)));
	await sleep(300);
	await capture("pi-key-quad.png");
	// The same state clipped to the Layout select and the four cell rows.
	// The marketplace settings shot needs the part that does the work, not
	// the whole panel scaled down until the labels stop reading.
	await captureClipped("pi-key-quad-rows.png", await evaluate(`(() => {
		const sel = document.querySelector('[data-setting="keyLayout"]');
		const block = document.getElementById("quad-rows");
		if (!sel || !block) return "missing";
		// The select shares a row with "Label on the key", and that row starts
		// where the Reading picker's search box ends: 10 px above the field
		// sheared the box into the top of the shot (shot 4's middle panel).
		// A few px above the labels stays inside the row.
		const field = sel.closest(".hw-field") ?? sel;
		const row = field.closest(".hw-row2") ?? field;
		const top = Math.max(row.getBoundingClientRect().top, field.getBoundingClientRect().top - 6) + window.scrollY;
		const bottom = block.getBoundingClientRect().bottom + window.scrollY;
		return { y: Math.max(0, Math.ceil(top)), h: Math.ceil(bottom - top + 12) };
		})()`));
	await viewport(880);

	// ---- dial PI: the picker's rotation-set checkboxes, mid-tick ----
	log("navigating: sensor-dial");
	await cdp("Page.navigate", { url: `${BASE}/sensor-dial.html` });
	await sleep(8000);
	// The rotation checklist (its own list since F01: ticking picks what
	// rotation moves through, never what is on the dial now).
	await evaluate(`(() => { const el = document.getElementById("pickerr-search"); el.focus(); el.value = "cpu"; el.dispatchEvent(new Event("input", { bubbles: true })); })()`);
	await sleep(700);
	// Two rows ticked so the capture shows checked and unchecked boxes side
	// by side; unticked again after the shot (the chips shot below builds
	// the real cross-sensor set).
	const ticked = await evaluate(`(() => { let n = 0; for (const tick of document.querySelectorAll('#pickerr-list .hw-row:not([hidden]) input.hw-tick:not(:checked)')) { if (n >= 2) break; tick.click(); n++; } return n; })()`);
	if (ticked.result?.value !== 2) throw new Error(`dial picker: expected to tick 2 rows, ticked ${JSON.stringify(ticked.result?.value ?? ticked.exceptionDetails?.text)}; refusing to capture`);
	await sleep(500);
	await capture("pi-dial-picker.png");
	// One at a time: a reading under Suggested has a second row under its
	// sensor, and a click on both would tick it again.
	for (let i = 0; i < 4 && (await evaluate(`(() => { const tick = document.querySelector('#pickerr-list input.hw-tick:checked'); tick?.click(); return tick !== null; })()`)).result?.value === true; i++) await sleep(400);

	// ---- dial PI: rotation set (cross-sensor ticks, shown as chips) ----
	// Tick one reading from three different sensors, the way a user would:
	// search, then click the row's checkbox. A cross-sensor set is the point.
	for (const query of ["tctl", "gpu temp", "pump"]) {
		await evaluate(`(() => { const el = document.getElementById("pickerr-search"); el.focus(); el.value = ${JSON.stringify(query)}; el.dispatchEvent(new Event("input", { bubbles: true })); })()`);
		await sleep(700);
		await evaluate(`document.querySelector('#pickerr-list .hw-row:not([hidden]) input.hw-tick:not(:checked)')?.click()`);
		await sleep(400);
	}
	// Close the checklist (outside mousedown) so the chips under it show.
	await evaluate(`(() => { const el = document.getElementById("pickerr-search"); el.value = ""; el.dispatchEvent(new Event("input", { bubbles: true })); })()`);
	await evaluate(`document.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }))`);
	await sleep(600);
	await capture("pi-dial-rotation.png");

	// ---- dial PI: rename, mid-edit ----
	// Two readings carry custom names, the third is open in the rename field
	// under the rotation list's toolbar: renamed readings and the edit
	// affordance readable in one shot. Renames go through the production path
	// (select the reading in the list, press Rename, then change) rather than
	// writing settings, so the capture proves the interaction the docs
	// describe instead of illustrating it.
	//
	// Commit, then blur, then dispatch focusout by hand. renderRotationSet()
	// deliberately defers while a name field is focused (pi-common.js: a
	// settings echo must not clobber typing), and drops the rename field on
	// focusout. In the real panel Enter blurs and the browser fires focusout;
	// under headless the document never holds focus, so blur() moves
	// activeElement without dispatching the event and the field would stay
	// forever. Same handler, same result, just not relying on a focus event a
	// headless page does not send.
	const openChipRename = async (index, what) => {
		expectOk(what, await evaluate(`(() => {
			const chip = document.querySelectorAll("#rotation-set .hw-set-chip")[${index}];
			if (!chip) return "missing chip";
			// A press is a down and an up: the panel holds outside clicks
			// while a pointer is down, so a lone down leaves the list open.
			chip.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
			chip.dispatchEvent(new PointerEvent("pointerup", { bubbles: true }));
			chip.click();
			const rename = document.querySelector('#rotation-set .hw-set-tools button[data-tool="rename"]');
			if (!rename) return "no Rename in the toolbar";
			rename.click();
			return document.getElementById("rot-rename") ? "ok" : "no rename field";
		})()`));
		await sleep(250);
	};
	const renameChip = async (index, name) => {
		await openChipRename(index, `chip ${index} name`);
		expectOk(`chip ${index} rename commit`, await evaluate(`(() => {
			const input = document.getElementById("rot-rename");
			if (!input) return "missing";
			input.value = ${JSON.stringify(name)};
			input.dispatchEvent(new Event("change", { bubbles: true }));
			input.blur();
			input.dispatchEvent(new FocusEvent("focusout", { bubbles: true }));
			return "ok";
		})()`));
		await sleep(500);
		expectOk(`chip ${index} shows "${name}"`, await evaluate(`(() => {
			const chip = document.querySelectorAll("#rotation-set .hw-set-chip")[${index}];
			const el = chip && chip.querySelector(".hw-set-name");
			if (!el) return "missing";
			return el.textContent === ${JSON.stringify(name)} ? "ok" : el.textContent;
		})()`));
	};
	await renameChip(0, "CPU");
	await renameChip(1, "GPU");
	// Leave the third open mid-edit with its text selected: the state a user
	// is in one click after reading the bullet this shot sits under.
	await openChipRename(2, "third chip opened for rename");
	expectOk("rename input focused", await evaluate(`(() => {
		const input = document.getElementById("rot-rename");
		if (!input) return "missing";
		input.value = "Pump";
		input.focus();
		input.setSelectionRange(0, input.value.length);
		return "ok";
	})()`));
	await sleep(300);
	// Clip from the "Rotation" section heading, not from the item: starting at
	// the item shears the heading in half. The help line under the set is the
	// bottom edge, so the crop is a whole section rather than a floating row.
	await captureClipped("pi-dial-rename.png", await evaluate(`(() => {
		const item = document.getElementById("rotation-set").closest("fieldset");
		const help = document.getElementById("rotation-help");
		if (!item || !help) return "missing";
		const heading = item.previousElementSibling?.classList.contains("hw-section")
			? item.previousElementSibling
			: item;
		const a = heading.getBoundingClientRect();
		const b = help.hidden ? a : help.getBoundingClientRect();
		const top = Math.min(a.top, b.top) + window.scrollY;
		const bottom = Math.max(a.bottom, b.bottom) + window.scrollY;
		return { y: Math.max(0, Math.floor(top - 8)), h: Math.ceil(bottom - top + 18) };
	})()`));
	// Commit and blur the open edit so the group shots below start from chips,
	// never a stranded input.
	await evaluate(`(() => {
		const input = document.querySelector("#rotation-set input.hw-chip-rename");
		if (input) {
			input.dispatchEvent(new Event("change", { bubbles: true }));
			input.blur();
			input.dispatchEvent(new FocusEvent("focusout", { bubbles: true }));
		}
		return "ok";
	})()`);
	await sleep(500);

	// ---- dial PI: rotation groups (split set, named, collector radio) ----
	// Split the set built above: group 1 inherits its three readings, the
	// collector radio lands on the new empty group 2, two GPU readings are
	// ticked into it, and both groups get names. Clipped to the set area
	// plus its help line, which is the group editor itself.
	expectOk("Split into groups button", await evaluate(`(() => {
		const b = document.querySelector('#rotation-set button[data-set-action="split"]');
		if (!b) return "missing";
		b.click();
		return "ok";
	})()`));
	await sleep(500);
	const nameGroup = async (index, name) => {
		const res = await evaluate(`(() => {
			const el = document.querySelector('#rotation-set input.hw-group-name[data-group="${index}"]');
			if (!el) return "missing";
			el.value = ${JSON.stringify(name)};
			el.dispatchEvent(new Event("change", { bubbles: true }));
			return "ok";
		})()`);
		expectOk(`group ${index} name field`, res);
	};
	await nameGroup(0, "Overview");
	await sleep(300);
	for (const query of ["gpu memory junction", "gpu clock"]) {
		await evaluate(`(() => { const el = document.getElementById("pickerr-search"); el.focus(); el.value = ${JSON.stringify(query)}; el.dispatchEvent(new Event("input", { bubbles: true })); })()`);
		await sleep(700);
		await evaluate(`document.querySelector('#pickerr-list .hw-row:not([hidden]) input.hw-tick:not(:checked)')?.click()`);
		await sleep(400);
	}
	await nameGroup(1, "GPU");
	await sleep(300);
	await evaluate(`(() => { const el = document.getElementById("pickerr-search"); el.value = ""; el.dispatchEvent(new Event("input", { bubbles: true })); })()`);
	await evaluate(`document.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }))`);
	await sleep(600);
	await captureClipped("pi-dial-groups.png", await evaluate(`(() => {
		const item = document.getElementById("rotation-set").closest("fieldset");
		const help = document.getElementById("rotation-help");
		if (!item || !help) return "missing";
		const a = item.getBoundingClientRect();
		const b = help.hidden ? a : help.getBoundingClientRect();
		const top = Math.min(a.top, b.top) + window.scrollY;
		const bottom = Math.max(a.bottom, b.bottom) + window.scrollY;
		return { y: Math.max(0, Math.floor(top - 10)), h: Math.ceil(bottom - top + 20) };
	})()`));

	// ---- dial PI: Elite preset in the Controls section ----
	const openGestures = `(() => {
		for (const d of document.querySelectorAll("details")) d.open = false;
		const g = document.getElementById("sec-interaction");
		if (!g) return "missing";
		g.open = true;
		g.scrollIntoView({ block: "start" });
		return "ok";
	})()`;
	expectOk("Controls section", await evaluate(openGestures));
	await setSelect("controlPreset", "elite");
	await sleep(900); // the PI polls its local settings cache every 400 ms
	await evaluate(openGestures);
	await sleep(300);
	await capture("pi-dial-presets.png");

	// ---- dial PI: Custom gesture rows + touch zones ----
	await setSelect("controlPreset", "custom");
	await sleep(900);
	await viewport(1500);
	await evaluate(openGestures);
	await sleep(300);
	// The page cannot always scroll the section to the top, so clip to it.
	await captureClipped("pi-dial-custom.png", await evaluate(`(() => {
		const g = document.getElementById("sec-interaction");
		const r = g.getBoundingClientRect();
		return { y: Math.max(0, Math.floor(r.top + window.scrollY - 10)), h: Math.ceil(r.height + 20) };
	})()`), { y: 0, h: 1500 });

	// ---- dial PI: overview view (Context line + Separators selects) ----
	await viewport(880);
	await evaluate(`(() => { for (const d of document.querySelectorAll("details")) d.open = false; window.scrollTo(0, 0); return "ok"; })()`);
	await setSelect("dialView", "overview");
	await sleep(900); // the view poll reveals #overview-rows within 400 ms
	expectOk("overview rows revealed", await evaluate(
		`document.getElementById("overview-rows").hidden === false && document.getElementById("overview-three-rows").hidden === false ? "ok" : "hidden"`
	));
	// Clip to the View select plus the controls it revealed: row labels,
	// context line and separators, with the help line under them.
	await captureClipped("pi-dial-overview.png", await evaluate(`(() => {
		const sel = document.querySelector('[data-setting="dialView"]');
		const block = document.getElementById("overview-rows");
		if (!sel || !block) return "missing";
		const item = sel.closest(".hw-field") ?? sel;
		const a = item.getBoundingClientRect();
		const b = block.getBoundingClientRect();
		const top = Math.min(a.top, b.top) + window.scrollY;
		const bottom = Math.max(a.bottom, b.bottom) + window.scrollY;
		return { y: Math.max(0, Math.floor(top - 10)), h: Math.ceil(bottom - top + 20) };
	})()`));

	// ---- dial PI: Text set to Custom (same rows as the key PI) ----
	await setSelect("dialView", "single");
	await sleep(600);
	await setSelect("textMode", "custom");
	await sleep(900);
	expectOk("dial text custom rows revealed", await evaluate(`document.getElementById("text-custom").hidden === false ? "ok" : "hidden"`));
	await captureClipped("pi-dial-text.png", await evaluate(`(() => {
		const sel = document.querySelector('[data-setting="textMode"]:not([data-global])');
		const block = document.getElementById("text-custom");
		if (!sel || !block) return "missing";
		const items = [sel.closest(".hw-field") ?? sel, block];
		const top = Math.min(...items.map((el) => el.getBoundingClientRect().top)) + window.scrollY;
		const bottom = Math.max(...items.map((el) => el.getBoundingClientRect().bottom)) + window.scrollY;
		// Tight top: -10 shears the tail of the theme help line above the row.
		return { y: Math.max(0, Math.floor(top - 2)), h: Math.ceil(bottom - top + 12) };
	})()`));
	await setSelect("textMode", "");
	await sleep(400);

	// ---- dial PI: the Advanced section (shared defaults, connection,
	// support and the configuration documents), whole, its four groups open.
	// Feeds docs/assets/img/pi-live-dial-advanced.png.
	await setSelect("controlPreset", "elite");
	await sleep(900);
	await viewport(2400);
	await evaluate(`(() => { for (const d of document.querySelectorAll("details.hw-sec")) d.open = false; const g = document.querySelector('details[data-fold="advanced"]'); g.open = true; for (const s of g.querySelectorAll("details.hw-sub")) s.open = true; g.scrollIntoView({ block: "start" }); return "ok"; })()`);
	await sleep(300);
	await captureClipped("pi-dial-advanced.png", await evaluate(`(() => {
		const g = document.querySelector('details[data-fold="advanced"]');
		if (!g) return "missing";
		const r = g.getBoundingClientRect();
		return { y: Math.max(0, Math.floor(r.top + window.scrollY - 6)), h: Math.ceil(r.height + 16) };
	})()`));

	// ---- HWiNFO Control PI: command + Link ID target ----
	log("navigating: control");
	await viewport(880);
	await cdp("Page.navigate", { url: `${BASE}/control.html` });
	await sleep(4000);
	// Every collapsible open: a capture with folded sections reads as a
	// half-empty panel. Then fit the viewport to the content, no dead space.
	await evaluate(`(() => { for (const d of document.querySelectorAll("details")) d.open = true; return "ok"; })()`);
	await sleep(400);
	// body fills the viewport, so measure the lowest child instead.
	const height = await evaluate(`Math.ceil([...document.body.children].reduce((m, el) => Math.max(m, el.getBoundingClientRect().bottom), 0))`);
	const h = Math.min(1600, Math.max(400, Number(height.result?.value ?? 880) + 16));
	await viewport(h);
	await sleep(300);
	await capture("pi-control.png");

	console.log(`captured ${captureCount} PI states to ${outDir}`);
} finally {
	// The open CDP socket would otherwise hold the event loop until the
	// watchdog fires — close it, then take the browser tree down.
	cdpSocket?.terminate();
	killChromeTree();
}
