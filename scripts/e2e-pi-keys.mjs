// The key panel's per-reading alerts, driven for real: the shipped
// sensor-reading.html, pi-*.js and the panel client (ui/pi-client.js) in headless
// Chromium against the simulated host (scripts/lib/pi-sim.mjs), whose plugin
// side builds the preview and the alert notes with the production modules.
// Checks:
//
//   opening the panel, its sections and a preview writes nothing
//   reading 1 keeps Warn at; its edit stamps alertDisplayUnit in one write
//   each other configured reading has a row that writes alertRules, filed
//   under its key, with the unit it is shown in, in the same write
//   numbers keep the unit they were typed in: a °C/°F switch never changes
//   what an untouched number means, and the Alerts line prints that unit
//   limits typed for a unit reading 1 no longer reports come back on when
//   the same number is typed again
//   a reading that is not reporting gets a disabled row and no write
//   one reading has one set of limits: a repeated reading gets no fields,
//   and reading 1's own entry gets a row while Warn at says it is unused
//   Timing writes exactly its own field, and a Back tile hides the snooze
//   choice
//   every write keeps an unknown future field exactly as stored
//   one press, one action: a held Enter on a detail list arrow or a
//   section's summary presses once; a double click on a detail list x or
//   arrow, a section's summary or a checkbox's label
//   presses once (a cell name's double click keeps its rename field); three
//   quick presses on a tile's size or Next detail page step three times;
//   a single press 300 ms after the calculated readings editor's Cancel or
//   Save, where the pointer rests, presses nothing that slid there
//   an empty key's card offers this PC's readings by role; looking at it
//   writes nothing; a row sets this key as a pick does and Fill the page's
//   empty keys, once for a double click; Undo takes back what still holds;
//   the panel's own save waits for the answer; a search finds a reading by
//   its kind and its part, under Suggested; each reason for no data offers
//   what helps against it
//   a reading HWiNFO no longer lists is named, and another is shown in its
//   place on every page by one press, once for a double click, with no key
//   or dial written; Undo and Remove take it out again; focus never drops
//   to the page; the reading itself back shows itself
//   one disabled look: the pointer on a disabled Link lights nothing (no
//   fill, full opacity); Link, Save, the detail pager, and on the dial
//   panel Make the strip, Add a band, the strip arrows and the screen
//   tools, disabled, wear muted words and a faint edge with no fill at
//   full opacity, and GrayText in forced colors
//
// Run: npx tsx scripts/e2e-pi-keys.mjs (no Stream Deck app, no HWiNFO).
// SIMULATED HOST: this proves the shipped panel code and the production
// message shapes, not the Stream Deck app's embedded webview.
import { launch } from "./lib/cdp.mjs";
import { makeCheck, sleep } from "./lib/e2e-common.mjs";
import { startPiSim } from "./lib/pi-sim.mjs";
import { compose } from "../src/actions/sensor-reading.ts";
import { applyStandIns } from "../src/hwinfo/stand-ins.ts";
import { immediateKeyView } from "../src/alerts/key-alerts.ts";
import { PanelFoldMemory } from "../src/panel-folds.ts";
import { sortedJson } from "../src/sorted-json.ts";
import { sampleSnapshot } from "./lib/pi-fixtures.mjs";

const failures = [];
const checksRun = [];
const baseCheck = makeCheck((name) => failures.push(name));
const check = (name, ok, detail = "") => {
	checksRun.push(name);
	baseCheck(name, ok, detail);
};
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const PORT_BASE = Number(process.env.PI_KEYS_PORT_BASE ?? 29340);
const FUTURE_BLOB = { nested: { deep: [1, "two", { three: 3 }] }, keep: "yes" };

const sim = await startPiSim({ httpPort: PORT_BASE + 1, wsPort: PORT_BASE });
const b = await launch({ width: 400, height: 900 });
const pageErrors = [];
b.on("Runtime.exceptionThrown", (p) => pageErrors.push(p.exceptionDetails?.exception?.description ?? p.exceptionDetails?.text));
const watchdog = setTimeout(async () => {
	console.error("[e2e-pi-keys] watchdog: 300 s elapsed, aborting");
	await Promise.race([Promise.allSettled([b.close(), sim.stop()]), sleep(10_000)]);
	process.exit(2);
}, 300_000);
watchdog.unref();

const { cpu, gpu, gpuFan2 } = sim.keys;

async function open(settings, fixture = "key-configured", extra = {}) {
	sim.setFixture(fixture, { ...extra, settings });
	await b.goto(sim.url(fixture));
	const deadline = performance.now() + 4000;
	while (!(await b.evaluate(`document.readyState === "complete" && !!window.__hwPanel?.context && window.__hwPanel?.tree != null && window.__hwPanel?.preview != null && !document.documentElement.hasAttribute("data-folds-pending")`))) {
		if (performance.now() >= deadline) throw new Error("the panel was not ready within 4000 ms");
		await sleep(25);
	}
	await b.evaluate(`document.querySelectorAll("details.hw-sec, details.hw-sub").forEach((d) => { d.open = true; })`);
	await b.evaluate("new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))");
}
const until = async (what, fn, ms = 4000) => {
	const deadline = performance.now() + ms;
	while (!(await fn())) {
		if (performance.now() >= deadline) throw new Error(`timed out waiting for ${what}`);
		await sleep(30);
	}
};
const frames = () => b.evaluate("new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))");
/** Focuses a field, selects what it holds and types `text` like a person. */
async function typeInto(selector, text) {
	await b.evaluate(`(() => { const el = document.querySelector(${JSON.stringify(selector)}); el.focus(); el.select?.(); })()`);
	await b.key("Delete");
	await b.type(text);
	await sleep(450);
}
/** Picks an option the way the native select reports it. */
async function choose(selector, value) {
	await b.evaluate(`(() => { const el = document.querySelector(${JSON.stringify(selector)}); el.value = ${JSON.stringify(value)}; el.dispatchEvent(new Event("change", { bubbles: true })); })()`);
	await sleep(250);
}
const visible = (selector) => b.evaluate(`(() => { const el = document.querySelector(${JSON.stringify(selector)}); return !!el && !el.closest("[hidden]") && el.getClientRects().length > 0; })()`);
const valueOf = (selector) => b.evaluate(`document.querySelector(${JSON.stringify(selector)})?.value ?? null`);
const textOf = (selector) => b.evaluate(`document.querySelector(${JSON.stringify(selector)})?.textContent ?? null`);
const lastWrite = () => sim.writes.at(-1) ?? {};
/** Keys whose values differ between two documents. */
function changedKeys(before, after) {
	const keys = new Set([...Object.keys(before), ...Object.keys(after)]);
	return [...keys].filter((k) => !same(before[k], after[k])).sort();
}

try {
	// ---- per-reading alerts ------------------------------------------------
	const triple = { readingKey: cpu, secondaryReadingKey: gpu, quadReadingKey3: gpuFan2, keyLayout: "triple", warnValue: "80", alertRules: { [gpu]: { warn: "70", unit: "°C", future: 1 }, dormant: { crit: "5" } }, futureBlob: FUTURE_BLOB };
	await open(triple);
	sim.pushPreview();
	await sleep(300);
	check("opening the panel, its sections and a preview writes nothing", sim.writes.length === 0 && sim.globalWrites.length === 0, JSON.stringify({ settings: sim.writes.length, globals: sim.globalWrites.length }));
	check("a row for each configured reading after the first", (await b.evaluate(`document.querySelectorAll("#alert-rows .hw-alert-row").length`)) === 2 && (await visible("#alert-rows")));
	check("a row shows the limits saved for its reading and names it with its unit", (await valueOf("#f-warn-s1")) === "70" && /Reading 2: GPU Temperature \(°C\)/.test((await textOf("#alert-name-1")) ?? ""), await textOf("#alert-name-1"));
	check("reading 1 keeps its own Warn at field", (await valueOf("#f-warn")) === "80");

	let before = structuredClone(sim.settings);
	await typeInto("#f-warn-s2", "500");
	check("a row edit is one write", sim.writes.length === 1, `${sim.writes.length} writes`);
	check("the row writes only alertRules", same(changedKeys(before, lastWrite()), ["alertRules"]), JSON.stringify(changedKeys(before, lastWrite())));
	check("the entry is filed under the reading's key with the unit it shows, in the same write", same(lastWrite().alertRules?.[gpuFan2], { warn: "500", unit: "RPM" }), JSON.stringify(lastWrite().alertRules?.[gpuFan2]));
	check("every other entry and unknown field stays as stored", same(lastWrite().alertRules?.[gpu], triple.alertRules[gpu]) && same(lastWrite().alertRules?.dormant, { crit: "5" }) && same(lastWrite().futureBlob, FUTURE_BLOB));

	before = structuredClone(sim.settings);
	await b.click("#alert-rows .hw-alert-row:first-child input[type=checkbox]");
	await sleep(250);
	check("a row's direction box writes below on that reading alone", same(lastWrite().alertRules?.[gpu], { ...triple.alertRules[gpu], below: true, unit: "°C" }) && same(changedKeys(before, lastWrite()), ["alertRules"]), JSON.stringify(lastWrite().alertRules?.[gpu]));

	before = structuredClone(sim.settings);
	const writesBefore = sim.writes.length;
	await typeInto("#f-warn", "85");
	const legacy = sim.writes.slice(writesBefore);
	check("reading 1's edit writes the number and the unit it was typed in together", legacy.length === 1 && legacy[0].warnValue === "85" && legacy[0].alertDisplayUnit === "°C" && same(legacy[0].alertDisplayUnitFor, { warn: "85" }) && same(changedKeys(before, legacy[0]), ["alertDisplayUnit", "alertDisplayUnitFor", "warnValue"]), JSON.stringify(legacy.map((w) => changedKeys(before, w))));

	before = structuredClone(sim.settings);
	await choose("#f-dwell", "5000");
	check("Alert after writes exactly alertDwellMs", lastWrite().alertDwellMs === "5000" && same(changedKeys(before, lastWrite()), ["alertDwellMs"]));
	before = structuredClone(sim.settings);
	await choose("#f-snooze", "900000");
	check("the snooze choice writes exactly alertSnoozeMs", lastWrite().alertSnoozeMs === "900000" && same(changedKeys(before, lastWrite()), ["alertSnoozeMs"]));
	check("the Timing line names what is set", /After 5 s · a press snoozes 15 min/.test((await textOf('[data-summary="alert-timing"]')) ?? ""), await textOf('[data-summary="alert-timing"]'));

	await open({ readingKey: cpu, secondaryReadingKey: gpu, keyLayout: "dual", alertRules: { [gpu]: { warn: "70", unit: "V" } } });
	check("a rule saved for another unit says so under its row", /set for V/.test((await textOf("#alert-rows .hw-alert-row p.hw-help")) ?? ""), await textOf("#alert-rows .hw-alert-row p.hw-help"));
	// A °C row on a key switched to °F: labeled, noted and written in °C,
	// so an edit of Critical at never changes what Warn at means.
	await open({ readingKey: cpu, secondaryReadingKey: gpu, keyLayout: "dual", fahrenheit: true, alertRules: { [gpu]: { warn: "80", unit: "°C" } } });
	check("a row typed in °C on a °F key is labeled with °C and says the key converts", /\(°C\)/.test((await textOf("#alert-name-1")) ?? "") && /typed in\. The key shows °F/.test((await textOf("#alert-rows .hw-alert-row p.hw-help")) ?? ""), `${await textOf("#alert-name-1")} | ${await textOf("#alert-rows .hw-alert-row p.hw-help")}`);
	await typeInto("#f-crit-s1", "200");
	check("an edit of one field keeps the unit the others were typed in", same(lastWrite().alertRules?.[gpu], { warn: "80", unit: "°C", crit: "200" }), JSON.stringify(lastWrite().alertRules?.[gpu]));

	await open({ readingKey: cpu, warnValue: "80", critValue: "90", alertDisplayUnit: "°C", alertDisplayUnitFor: { warn: "80", crit: "90" }, fahrenheit: true });
	check("Warn at typed in °C on a °F key says so under the fields", /Warn at and Critical at are in °C/.test((await textOf("#alert-notes-0")) ?? ""), await textOf("#alert-notes-0"));
	check("the Alerts line prints the numbers in the unit they are compared in", /Warn ≥ 80 °C/.test((await textOf('[data-summary="alerts"]')) ?? ""), await textOf('[data-summary="alerts"]'));
	before = structuredClone(sim.settings);
	await typeInto("#f-crit", "200");
	check("an edit of Critical at keeps the stamped unit, so Warn at keeps its meaning", same(changedKeys(before, lastWrite()), ["alertDisplayUnitFor", "critValue"]) && lastWrite().alertDisplayUnit === "°C" && same(lastWrite().alertDisplayUnitFor, { warn: "80", crit: "200" }), JSON.stringify(changedKeys(before, lastWrite())));
	// Downgrade, then re-upgrade: 1.7.1 kept the stamp and its record while
	// the person retyped the numbers in °F, so the stamp no longer counts.
	await open({ readingKey: cpu, warnValue: "176", critValue: "194", alertDisplayUnit: "°C", alertDisplayUnitFor: { warn: "80", crit: "90" }, fahrenheit: true });
	check("numbers retyped by a version that kept the stamp are shown in the unit on the face", /Warn ≥ 176 °F/.test((await textOf('[data-summary="alerts"]')) ?? "") && !/Warn at and Critical at are in °C/.test((await textOf("#alert-notes-0")) ?? ""), `${await textOf('[data-summary="alerts"]')} | ${await textOf("#alert-notes-0")}`);
	check("opening that document writes nothing", sim.writes.length === 0);
	before = structuredClone(sim.settings);
	await typeInto("#f-warn", "170");
	check("the next edit stamps the unit on the face, with a record of the text", lastWrite().alertDisplayUnit === "°F" && same(lastWrite().alertDisplayUnitFor, { warn: "170", crit: "194" }) && same(changedKeys(before, lastWrite()), ["alertDisplayUnit", "alertDisplayUnitFor", "warnValue"]), JSON.stringify(changedKeys(before, lastWrite())));

	// Typed for °C, then a reading in % is put on the key. The note asks for
	// an edit, and the same number is an ordinary one for both units.
	const usage = sim.snapshot.readings.find((r) => r.unit === "%");
	const past = String(Math.floor(usage.value) - 1);
	const faceLevel = () => immediateKeyView(sim.settings, sim.snapshot).face.level;
	await open({ readingKey: usage.key, warnValue: past, alertDisplayUnit: "°C", alertDisplayUnitFor: { warn: past } });
	check("limits typed for °C are off on a reading in %, and the note asks for an edit", faceLevel() === "normal" && /set for °C.*reports %.*off until you edit them/.test((await textOf("#alert-notes-0")) ?? ""), await textOf("#alert-notes-0"));
	before = structuredClone(sim.settings);
	await typeInto("#f-warn", past);
	check("typing the same number again is that edit: one write, of the unit on the face", sim.writes.length === 1 && same(changedKeys(before, sim.settings), ["alertDisplayUnit"]) && sim.settings.alertDisplayUnit === "%", JSON.stringify({ writes: sim.writes.length, changed: changedKeys(before, sim.settings), unit: sim.settings.alertDisplayUnit }));
	sim.pushPreview();
	await sleep(250);
	check("and the limits are back on, on the key and in the panel", faceLevel() === "warn" && (await textOf("#alert-notes-0")) === "" && /%.*warning now/.test((await textOf('[data-summary="alerts"]')) ?? ""), `${faceLevel()} | ${await textOf('[data-summary="alerts"]')} | ${await textOf("#alert-notes-0")}`);

	// A reading that is not reporting has no unit to save: its row waits.
	await open({ readingKey: cpu, secondaryReadingKey: "f0099999:0:1000000", keyLayout: "dual" });
	check("a missing reading's row is disabled and says why", (await b.evaluate(`document.querySelector("#f-warn-s1")?.disabled === true`)) && /once this reading reports/.test((await textOf("#alert-rows .hw-alert-row p.hw-help")) ?? ""), await textOf("#alert-rows .hw-alert-row p.hw-help"));
	await open({ readingKey: cpu, secondaryReadingKey: gpu, keyLayout: "dual" }, "key-unavailable");
	await b.evaluate(`(() => { const el = document.querySelector("#f-warn-s1"); el.disabled = false; el.focus(); el.value = "80"; el.dispatchEvent(new Event("input", { bubbles: true })); el.dispatchEvent(new Event("change", { bubbles: true })); })()`);
	await sleep(450);
	check("with HWiNFO closed a row edit writes nothing", sim.writes.length === 0, JSON.stringify(sim.writes));

	// One reading has one set of limits.
	await open({ readingKey: cpu, secondaryReadingKey: cpu, secondaryStatMode: "max", keyLayout: "dual", warnValue: "85" });
	check("the same reading on a second row has no fields and points at Warn at", (await b.evaluate(`document.querySelector("#f-warn-s1") === null`)) && /same reading as reading 1/.test((await textOf("#alert-rows .hw-alert-row p.hw-help")) ?? ""), await textOf("#alert-rows .hw-alert-row p.hw-help"));
	await open({ readingKey: gpu, secondaryReadingKey: cpu, keyLayout: "dual", warnValue: "80", alertRules: { [gpu]: { warn: "95", unit: "°C" } } });
	check("limits saved under reading 1's own reading get a row, and Warn at says it is not in use", (await valueOf("#f-warn-s0")) === "95" && /not in use/.test((await textOf("#alert-notes-0")) ?? ""), await textOf("#alert-notes-0"));
	check("the Alerts line stops saying first reading", !/first reading/.test((await textOf('[data-summary="alerts"]')) ?? ""), await textOf('[data-summary="alerts"]'));
	check("opening a key whose reading 1 has its own entry writes nothing", sim.writes.length === 0);

	await open({ readingKey: cpu, warnValue: "80" });
	check("a one-reading key shows no rows", !(await visible("#alert-rows")));
	check("a one-reading key opens without a write", sim.writes.length === 0);

	await open({ readingKey: cpu, detailRole: "back", pressBehavior: "open-details" }, "key-back");
	check("a Back tile hides the snooze choice", !(await visible("#f-snooze")));
	check("a Back tile opens without a write", sim.writes.length === 0);

	// ---- one press, one action: a held Enter presses once, a double click
	// presses a button once, and a control built for chained presses takes
	// each quick press while it still acts on the same thing.
	{
		const enter = (autoRepeat) => b.send("Input.dispatchKeyEvent", { type: "keyDown", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13, text: "\r", autoRepeat });
		/** Enter held on the focused control: one press, then the system's
		 * repeats (after 500 ms, every 33 ms). */
		const holdEnter = async () => {
			await enter(false);
			await sleep(500);
			for (let i = 0; i < 15; i++) {
				await enter(true);
				await sleep(33);
			}
			await b.send("Input.dispatchKeyEvent", { type: "keyUp", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13 });
			await sleep(500);
		};
		/** A real double click at the middle of `selector`: two presses 120 ms
		 * apart, the pointer still. */
		const doubleClick = async (selector) => {
			const p = await b.evaluate(`(() => { const el = document.querySelector(${JSON.stringify(selector)}); el.scrollIntoView({ block: "center" }); const r = el.getBoundingClientRect(); return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) }; })()`);
			await sleep(100);
			await b.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: p.x, y: p.y });
			await b.send("Input.dispatchMouseEvent", { type: "mousePressed", x: p.x, y: p.y, button: "left", clickCount: 1 });
			await b.send("Input.dispatchMouseEvent", { type: "mouseReleased", x: p.x, y: p.y, button: "left", clickCount: 1 });
			await sleep(120);
			await b.send("Input.dispatchMouseEvent", { type: "mousePressed", x: p.x, y: p.y, button: "left", clickCount: 2 });
			await b.send("Input.dispatchMouseEvent", { type: "mouseReleased", x: p.x, y: p.y, button: "left", clickCount: 2 });
			await sleep(500);
		};
		const details = sim.fixtures["key-details"].settings;
		const order = () => lastWrite().detailKeys ?? null;
		await open(details, "key-details");
		let w0 = sim.writes.length;
		const down = `#detail-list .hw-detail-move[aria-label^="Move GPU Temperature down"]`;
		await b.evaluate(`document.querySelector(${JSON.stringify(down)}).focus()`);
		await holdEnter();
		check("one press (held Enter): a detail list arrow moves its reading once, though focus follows the reading to the arrow that moves it back", sim.writes.length === w0 + 1 && same(order()?.slice(0, 2), [details.detailKeys[1], details.detailKeys[0]]), JSON.stringify({ writes: sim.writes.length - w0, order: order() }));
		const folds = () => sim.piMessages.filter((m) => m.event === "sendToPlugin" && m.payload?.event === "setPanelFolds").length;
		const f0 = folds();
		const wasOpen = await b.evaluate(`document.getElementById("sec-display").open`);
		await b.evaluate(`document.querySelector("#sec-display > summary").focus()`);
		await holdEnter();
		check("one press (held Enter): a section's summary folds it once, and the fold memory is written once", folds() === f0 + 1 && (await b.evaluate(`document.getElementById("sec-display").open`)) === !wasOpen, JSON.stringify({ folds: folds() - f0, open: await b.evaluate(`document.getElementById("sec-display").open`) }));

		// The double clicks on the detail list at the app's narrow 189 by 410
		// px, where the list wraps and the next chip lands under the pointer.
		await b.viewport(189, 410);
		await open(details, "key-details");
		w0 = sim.writes.length;
		await doubleClick("#detail-list .hw-set-remove");
		check("double click (a detail list x): removes that reading only; the next reading's x, under the pointer after the first click, takes no press", sim.writes.length === w0 + 1 && same(order(), details.detailKeys.slice(1)), JSON.stringify({ writes: sim.writes.length - w0, order: order() }));
		await open(details, "key-details");
		w0 = sim.writes.length;
		await doubleClick(down);
		check("double click (a detail list arrow): one move; the arrow that then sits under the pointer takes no press", sim.writes.length === w0 + 1 && same(order()?.slice(0, 2), [details.detailKeys[1], details.detailKeys[0]]), JSON.stringify({ writes: sim.writes.length - w0, order: order() }));
		await open(details, "key-details");
		w0 = sim.writes.length;
		await doubleClick('#detail-list .hw-set-name[aria-label$="now GPU Temperature"]');
		const renaming = await b.evaluate(`document.activeElement?.classList.contains("hw-cell-rename") === true`);
		check("double click (a detail cell's name): its rename field opens and keeps focus, nothing written; the disabled arrow then under the pointer takes no press", renaming && sim.writes.length === w0, JSON.stringify({ renaming, writes: sim.writes.length - w0, focus: await b.evaluate(`document.activeElement?.className || document.activeElement?.tagName`) }));
		await b.viewport(400, 900);

		/** `n` presses at the middle of `selector`, `gap` ms apart, the pointer
		 * still: Chromium counts them 1, 2, 3 inside the double-click time. */
		const presses = async (selector, n, gap) => {
			const p = await b.evaluate(`(() => { const el = document.querySelector(${JSON.stringify(selector)}); el.scrollIntoView({ block: "center" }); const r = el.getBoundingClientRect(); return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) }; })()`);
			await sleep(100);
			await b.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: p.x, y: p.y });
			for (let clickCount = 1; clickCount <= n; clickCount++) {
				await b.send("Input.dispatchMouseEvent", { type: "mousePressed", x: p.x, y: p.y, button: "left", clickCount });
				await b.send("Input.dispatchMouseEvent", { type: "mouseReleased", x: p.x, y: p.y, button: "left", clickCount });
				if (clickCount < n) await sleep(gap);
			}
			await sleep(500);
		};
		// A tile's size is built for chained presses: the rebuilt button for
		// the same tile stays under the pointer, and each press steps it.
		await open(details, "key-details");
		w0 = sim.writes.length;
		const sizeLabel = () => b.evaluate(`document.querySelector("#detail-list .hw-tile-size")?.getAttribute("aria-label") ?? null`);
		await presses("#detail-list .hw-tile-size", 3, 300);
		check("three quick presses (a tile's size, 300 ms apart, counted 1, 2, 3): the size steps once per press, 2 to 3 to 4 to 1", sim.writes.length === w0 + 3 && /^Tile 1: 1 cell;/.test((await sizeLabel()) ?? ""), JSON.stringify({ writes: sim.writes.length - w0, label: await sizeLabel() }));
		// Everything else acts once per double click: a fold, a checkbox.
		await open({ readingKey: cpu, futureBlob: FUTURE_BLOB });
		const f1 = folds();
		const display = () => b.evaluate(`document.getElementById("sec-display").open`);
		const open1 = await display();
		await doubleClick("#sec-display > summary");
		check("double click (a section's summary): it folds once, and the fold memory is written once", folds() === f1 + 1 && (await display()) === !open1, JSON.stringify({ folds: folds() - f1, open: await display() }));
		w0 = sim.writes.length;
		await doubleClick('label.hw-check:has(> input[data-setting="alertBelow"]) > span');
		check("double click (a checkbox's label): it ticks the box once, in one write", sim.writes.length === w0 + 1 && lastWrite().alertBelow === true, JSON.stringify({ writes: sim.writes.length - w0, below: lastWrite().alertBelow }));
		// The detail page arrows step through pages and take each quick press.
		await open({ readingKey: cpu, pressBehavior: "open-details", detailMode: "custom", detailKeys: sim.snapshot.readings.map((r) => r.key).filter((k) => k !== cpu) }, "key-configured", {
			detailPlacement: { opener: { column: 4, row: 2 }, scope: () => ({ onDetailPage: true, opener: { id: "f0000501:0", name: "CPU" }, sources: [] }) }
		});
		await sleep(400);
		const page = () => b.evaluate(`document.getElementById("layout-page")?.textContent ?? null`);
		const page0 = await page();
		await presses("#layout-next", 3, 300);
		check("three quick presses (Next detail page): three pages on, from Page 1", page0 === "Page 1 of 4" && (await page()) === "Page 4 of 4", JSON.stringify({ page0, page: await page() }));

		// The calculated readings editor closes under a resting pointer, in
		// the app's 378 and 189 by 410 px panel: after Cancel, New slides to
		// where Cancel was; after Save, the next section's controls. A single
		// press 300 ms later at the same point, past a short double-click
		// time, presses nothing there.
		/** A press at the middle of `selector`, then one more at the same point
		 * `gap` ms later (each a single click); what was under the pointer
		 * once the first had acted. */
		const pressThenAgain = async (selector, gap) => {
			const p = await b.evaluate(`(() => { const el = document.querySelector(${JSON.stringify(selector)}); el.scrollIntoView({ block: "center" }); const r = el.getBoundingClientRect(); return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) }; })()`);
			await sleep(100);
			await b.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: p.x, y: p.y });
			await sleep(100);
			const press = async () => {
				await b.send("Input.dispatchMouseEvent", { type: "mousePressed", x: p.x, y: p.y, button: "left", clickCount: 1 });
				await b.send("Input.dispatchMouseEvent", { type: "mouseReleased", x: p.x, y: p.y, button: "left", clickCount: 1 });
			};
			await press();
			await sleep(40);
			const under = await b.evaluate(`document.elementFromPoint(${p.x}, ${p.y})?.closest("button")?.id ?? null`);
			await sleep(gap - 40);
			await press();
			await sleep(300);
			return under;
		};
		for (const width of [378, 189]) {
			await b.viewport(width, 410);
			await open({ readingKey: cpu });
			await b.evaluate(`document.getElementById("calc-new").click()`);
			await sleep(200);
			const under = await pressThenAgain("#calc-cancel", 300);
			const after = { under, editor: await visible("#calc-form"), focus: await b.evaluate(`document.activeElement?.id ?? null`) };
			check(`calculated readings (${width} px): after Cancel, a single press 300 ms later where Cancel was opens no editor, though New slid there`, after.under === "calc-new" && !after.editor && after.focus === "calc-new", JSON.stringify(after));
		}
		await b.viewport(378, 410);
		await open({ readingKey: cpu });
		await b.evaluate(`document.getElementById("calc-new").click()`);
		await sleep(200);
		await choose("#calc-op", "avg");
		await b.evaluate(`(() => { for (const [i, s] of [...document.querySelectorAll("#calc-inputs select")].entries()) { s.value = [...s.options].filter((o) => o.value !== "" && o.textContent.includes("°C")).map((o) => o.value)[i]; s.dispatchEvent(new Event("change", { bubbles: true })); } })()`);
		await sleep(500);
		const saved0 = (sim.globals.calculatedReadings ?? []).length;
		const underSave = await pressThenAgain("#calc-save", 300);
		const saved = { under: underSave, saved: (sim.globals.calculatedReadings ?? []).length - saved0, editor: await visible("#calc-form"), focus: await b.evaluate(`document.activeElement?.id ?? null`) };
		check("calculated readings (378 px): after Save, a single press 300 ms later where Save was presses nothing there", saved.saved === 1 && !saved.editor && (saved.under === null || saved.focus !== saved.under), JSON.stringify(saved));
		await b.viewport(400, 900);
	}

	// ---- one disabled look: every disabled button in the family (the owner's pick, 2026-11-08) ----
	{
		/** A control's computed look, and whether the pointer is on it. */
		const lookOf = (selector) => b.evaluate(`(() => { const el = document.querySelector(${JSON.stringify(selector)}); if (el === null) return null; const s = getComputedStyle(el); return { disabled: el.getAttribute("aria-disabled"), background: s.backgroundColor, opacity: s.opacity, color: s.color, border: s.borderTopColor, hover: el.matches(":hover") }; })()`);
		const pointerOn = async (selector) => {
			const p = await b.evaluate(`(() => { const el = document.querySelector(${JSON.stringify(selector)}); el.scrollIntoView({ block: "center" }); const r = el.getBoundingClientRect(); return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) }; })()`);
			await b.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: p.x, y: p.y });
			await sleep(120);
		};
		const pointerOff = async () => {
			await b.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: 1, y: 1 });
			await sleep(60);
		};
		const forced = async (on) => {
			await b.send("Emulation.setEmulatedMedia", { features: [{ name: "forced-colors", value: on ? "active" : "none" }] });
			await frames();
			await sleep(60);
		};
		/** A color as the page resolves it: GrayText, or the panel's muted and rule tokens. */
		const resolved = (prop, value) => b.evaluate(`(() => { const p = document.createElement("span"); p.style.border = "1px solid"; p.style[${JSON.stringify(prop)}] = ${JSON.stringify(value)}; document.body.append(p); const c = getComputedStyle(p)[${JSON.stringify(prop)}]; p.remove(); return c; })()`);
		/** Each control's look at rest, in normal and in forced colors. */
		const rest = {};
		const gray = {};
		const record = async (name, selector) => {
			await pointerOff();
			rest[name] = { ...(await lookOf(selector)), muted: await resolved("color", "var(--hw-muted)"), rule: await resolved("borderTopColor", "var(--hw-rule)") };
			await forced(true);
			const look = await lookOf(selector);
			gray[name] = { disabled: look?.disabled ?? null, color: look?.color ?? null, border: look?.border ?? null, grayText: await resolved("color", "GrayText") };
			await forced(false);
		};
		const openDial = async (fixture, overrides) => {
			sim.setFixture(fixture, overrides);
			await b.goto(sim.url(fixture));
			await until(`${fixture} ready`, () => b.evaluate(`document.readyState === "complete" && !!window.__hwPanel?.context && window.__hwPanel?.tree != null && !document.documentElement.hasAttribute("data-folds-pending")`));
			await until(`${fixture} strip state`, () => b.evaluate(`!/Waiting/.test(document.getElementById("strip-device").textContent)`), 3000);
			await b.evaluate(`document.getElementById("sec-strip").open = true`);
			await frames();
		};

		// The key panel: Link waits for a matching reading, Save for a
		// complete definition.
		await open({ readingKey: cpu });
		await until("a disabled Link", async () => (await visible("#links-link")) && (await b.evaluate(`document.getElementById("links-link").getAttribute("aria-disabled") === "true"`)));
		await pointerOn("#links-link");
		const lit = await lookOf("#links-link");
		check("one disabled look: the pointer on a disabled Link lights nothing (no fill, full opacity)", lit?.disabled === "true" && lit.hover === true && lit.background === "rgba(0, 0, 0, 0)" && lit.opacity === "1", JSON.stringify(lit));
		await record("link", "#links-link");
		await b.evaluate(`document.getElementById("calc-new").click()`);
		await until("the calculated readings form", () => visible("#calc-save"));
		await record("save", "#calc-save");
		// The detail page pager on page 1.
		await open({ readingKey: cpu, pressBehavior: "open-details", detailMode: "custom", detailKeys: sim.snapshot.readings.map((r) => r.key).filter((k) => k !== cpu) }, "key-configured", {
			detailPlacement: { opener: { column: 4, row: 2 }, scope: () => ({ onDetailPage: true, opener: { id: "f0000501:0", name: "CPU" }, sources: [] }) }
		});
		await b.evaluate(`document.querySelectorAll("details.hw-layout").forEach((d) => { d.open = true; })`);
		await until("Previous on page 1", async () => (await visible("#layout-prev")) && (await b.evaluate(`document.getElementById("layout-prev").getAttribute("aria-disabled") === "true"`)));
		await record("pager", "#layout-prev");
		// The dial panel: Make the strip waiting for a dial.
		await openDial("dial-strip-missing");
		await b.click(`input[name="strip-layout"][value="whole"]`);
		await until("Make the strip waits", () => b.evaluate(`document.getElementById("strip-build-use").getAttribute("aria-disabled") === "true" && document.getElementById("strip-build-use").getClientRects().length > 0`));
		await record("make", "#strip-build-use");
		// Add a band at four bands, and the strip arrows and screen tools on
		// screen 1 of a Whole strip of two screens.
		const { hot } = sim.keys;
		const bands = [{ key: hot, warn: 80, below: false }, { key: hot, crit: 95, below: false }, { key: gpu, warn: 75, below: false }, { key: gpu, crit: 90, below: false }];
		const xl = sim.fixtures["dial-strip-xl"].strip;
		await openDial("dial-strip-xl", { strip: { ...xl, create: { layout: "whole", from: 2, patch: [{ op: "set", path: "panes.0.series", value: [{ key: hot }, { key: gpu }] }, { op: "set", path: "panes.0.bands", value: bands }, { op: "addScreen", at: 1, from: "group" }] } } });
		await until("a running strip", () => visible("#strip-edit"));
		await b.evaluate(`document.getElementById("sec-stripmore").open = true`);
		await frames();
		await until("Add a band at its limit", () => b.evaluate(`document.getElementById("sp0-band-add").getAttribute("aria-disabled") === "true"`));
		await record("band", "#sp0-band-add");
		if ((await b.evaluate(`document.getElementById("strip-screen-prev").getAttribute("aria-disabled")`)) !== "true") {
			await b.click("#strip-screen-prev");
			await until("screen 1", () => b.evaluate(`document.getElementById("strip-screen-prev").getAttribute("aria-disabled") === "true"`));
		}
		await record("arrows", "#strip-screen-prev");
		await b.click("#strip-screen-edit");
		await until("the screen tools", () => visible("#strip-screen-tools"));
		const tool = await b.evaluate(`[...document.querySelectorAll("#strip-screen-tools button")].find((x) => x.getAttribute("aria-disabled") === "true")?.dataset.tool ?? null`);
		await record("tools", `#strip-screen-tools button[data-tool="${tool}"]`);
		const looks = Object.values(rest);
		check("one disabled look: Link, Save, the pager, Make the strip, Add a band, the strip arrows and the screen tools, disabled, wear one look at rest: muted words, a faint edge, no fill, full opacity", looks.length === 7 && looks.every((l) => l.disabled === "true" && l.background === "rgba(0, 0, 0, 0)" && l.opacity === "1" && l.color === l.muted && l.border === l.rule), JSON.stringify(rest));
		const grays = Object.values(gray);
		check("one disabled look (forced colors): all 7 wear GrayText for their words and edge", grays.length === 7 && grays.every((g) => g.disabled === "true" && g.color === g.grayText && g.border === g.grayText), JSON.stringify(gray));
	}

	// ---- an empty key: this PC's readings by role, Fill, Undo, and the search
	// by the words people use. At the app's own panel size.
	{
		const SIZE = [373, 410];
		await b.viewport(...SIZE);
		const others = (n, settings = {}) => Object.fromEntries(Array.from({ length: n }, (_, i) => [`beside-${i + 1}`, { at: { column: (i + 1) % 5, row: Math.floor((i + 1) / 5) }, settings: structuredClone(settings) }]));
		const ready = `document.readyState === "complete" && !!window.__hwPanel?.context && window.__hwPanel?.tree != null && window.__hwPanel?.preview != null && !document.documentElement.hasAttribute("data-folds-pending")`;
		/** Opens the panel as a person first sees it, folds at their defaults. */
		const openEmpty = async (settings = {}, extra = {}) => {
			sim.folds = new PanelFoldMemory();
			sim.setFixture("key-empty", { settings, ...extra });
			await b.goto(sim.url("key-empty"));
			await until("the panel", () => b.evaluate(ready));
			sim.pushPreview();
			await frames();
			await sleep(60);
		};
		const card = () => b.evaluate(`(() => {
			const box = document.querySelector(".hw-guide-card");
			const rows = [...document.querySelectorAll(".hw-guide-row")].map((row) => ({ words: row.children[0].textContent, label: row.children[1].textContent.slice(3), value: row.children[2].textContent, key: row.dataset.key, uses: row.hasAttribute("data-uses"), stop: row.tabIndex, height: Math.round(row.getBoundingClientRect().height), title: row.title, cut: row.children[1].scrollWidth > row.children[1].clientWidth }));
			const shown = (el) => el !== null && el.getClientRects().length > 0;
			const fill = document.querySelector(".hw-guide-fill");
			const done = document.querySelector(".hw-guide-done");
			return { shown: shown(box), top: Math.round(box.getBoundingClientRect().top), height: Math.round(box.getBoundingClientRect().height), rows, fill: shown(fill) ? fill.textContent : null, done: shown(done) ? done.querySelector("p").textContent : null, undo: shown(done.querySelector("button")), focus: document.activeElement?.className ?? null, overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth };
		})()`);
		/** Settings are compared whatever their key order: the app sorts keys. */
		const sameDoc = (a, c) => sortedJson(a) === sortedJson(c);
		const wrote = () => ({ panel: sim.writes.length, globals: sim.globalWrites.length, plugin: sim.pluginWrites.length });
		const at = (selector) => b.evaluate(`(() => { const r = document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect(); return { x: Math.round(r.left + Math.min(40, r.width / 2)), y: Math.round(r.top + r.height / 2) }; })()`);
		const mouse = (type, p, clickCount = 0) => b.send("Input.dispatchMouseEvent", { type, ...p, ...(clickCount > 0 ? { button: "left", clickCount } : {}) });
		const twice = async (selector) => {
			const p = await at(selector);
			await mouse("mouseMoved", p);
			for (const n of [1, 2]) {
				await mouse("mousePressed", p, n);
				await mouse("mouseReleased", p, n);
				if (n === 1) await sleep(120);
			}
			await sleep(400);
		};
		/** Whole, on screen, and not under the pinned header. */
		const inView = (selector) => b.evaluate(`(() => { const el = document.querySelector(${JSON.stringify(selector)}); if (el === null || el.getClientRects().length === 0) return false; const r = el.getBoundingClientRect(); const hit = (y) => { const top = document.elementFromPoint(r.left + r.width / 2, y); return top !== null && (el.contains(top) || top.contains(el)); }; return r.top > -1 && r.bottom < innerHeight + 1 && hit(r.top + 2) && hit(r.bottom - 2); })()`);
		const row = (n) => `.hw-guide-row:nth-child(${n})`;
		const UNDO = ".hw-guide-done button";

		await openEmpty({}, { keysBeside: others(7) });
		let c = await card();
		check("an empty key offers this PC's readings by role under the header, whole at the app's panel size, with no scroll", c.shown && same(c.rows.map((r) => r.words), ["CPU temperature", "CPU usage", "CPU power", "GPU temperature", "GPU usage", "GPU power", "Fan or pump", "Fan or pump"]) && c.rows[0].label === "CPU (Tctl/Tdie)" && c.rows[0].value === "67.4 °C" && c.fill === "Fill 8 empty keys on this page" && c.top + c.height <= SIZE[1] && c.rows.every((r) => r.height >= 24) && c.overflow === 0, JSON.stringify(c));
		check("the rows are one Tab stop, and each says HWiNFO's own name with its source", c.rows.filter((r) => r.stop === 0).length === 1 && c.rows[3].title === "GPU Temperature · GPU [#0]: Example Graphics 24GB", JSON.stringify(c.rows.map((r) => [r.stop, r.title])));

		// The panel's room in the app's normal window, measured on the + XL
		// with app 7.6.1 (2026-12-24): the header takes 89 of its 197 px.
		await b.viewport(SIZE[0], 197);
		check("in the app's normal window Fill and the first reading are in sight, with no scroll", (await b.evaluate("scrollY")) === 0 && (await inView(".hw-guide-fill")) && (await inView(row(1))));
		await b.viewport(...SIZE);

		// Looking writes nothing: pointing, focus, arrows, a search.
		const face = () => b.evaluate(`document.getElementById("face-img").dataset.face`);
		await mouse("mouseMoved", await at(row(4)));
		await b.evaluate(`document.querySelector(".hw-guide-row").focus()`);
		await b.key("ArrowDown");
		await b.key("ArrowUp");
		await b.key("ArrowUp");
		check("arrow keys walk the rows and wrap", (await b.evaluate(`[...document.querySelectorAll(".hw-guide-row")].indexOf(document.activeElement)`)) === 7);
		await b.evaluate(`document.querySelector(".hw-guide-fill").focus()`);
		await b.key("Tab");
		const afterFill = (await card()).focus;
		await b.key("Tab");
		check("Fill, the rows and Search all readings are three Tab stops, in that order", afterFill.includes("hw-guide-row") && (await b.evaluate(`document.activeElement.textContent`)) === "Search all readings", afterFill);
		await b.key("Enter");
		await until("the reading list", () => b.evaluate(`document.activeElement?.id === "picker-search" && !document.getElementById("picker-list").hidden`));
		check("looking wrote nothing: open, point, focus, arrows and Search all readings", same(wrote(), { panel: 0, globals: 0, plugin: 0 }), JSON.stringify(wrote()));

		// The words people type, against the shipped picker.
		const typed = async (words) => {
			await b.evaluate(`document.getElementById("picker-search").select()`);
			await b.type(words);
			await sleep(60);
			return b.evaluate(`[...document.querySelectorAll("#picker-list .hw-optgroup:not([hidden])")].map((g) => ({ group: g.querySelector(".hw-group > span").textContent, rows: [...g.querySelectorAll(".hw-row:not([hidden])")].map((r) => r.dataset.key) }))`);
		};
		let list = await typed("cpu temp");
		check('"cpu temp" puts the CPU\'s temperature first, under Suggested, and keeps it under its own source', list[0]?.group === "Suggested" && same(list[0].rows, [cpu]) && list.slice(1).some((g) => g.rows.includes(cpu)), JSON.stringify(list.map((g) => [g.group, g.rows.length])));
		const walked = [];
		for (let i = 0; i < 4; i++) {
			await b.key("ArrowDown");
			walked.push(await b.evaluate(`(() => { const row = document.getElementById(document.getElementById("picker-search").getAttribute("aria-activedescendant")); return row.dataset.at; })()`));
		}
		check("arrow keys pass from the suggested row through the same reading's own row and on", walked[0] === `suggested ${cpu}` && walked.includes(cpu) && new Set(walked).size === 4, JSON.stringify(walked));
		await typed("cpu temp");
		await b.key("Enter");
		await sleep(150);
		const pickedDoc = structuredClone(sim.settings);
		check("Enter picks it, and the pick saves its label and unit in the one write", sim.writes.length === 1 && sameDoc(pickedDoc, { readingKey: cpu, savedAs: { [cpu]: { label: "CPU (Tctl/Tdie)", unit: "°C" } } }), JSON.stringify(sim.writes));

		// One press is one reading, for a double click too; what slides up
		// under the pointer takes nothing.
		await openEmpty({}, { keysBeside: others(7) });
		await twice(row(1));
		c = await card();
		check("a double click on a row sets this key alone, once, exactly as a pick does; the theme that slid there is untouched", same(wrote(), { panel: 0, globals: 0, plugin: 1 }) && sameDoc(sim.settings, pickedDoc) && sim.pluginWrites[0].context === sim.context, JSON.stringify({ wrote: wrote(), settings: sim.settings }));
		check("the row after it says so, and focus is on Undo", !c.shown && c.done === "This key is set." && c.undo && c.focus === "hw-link", JSON.stringify({ done: c.done, focus: c.focus }));

		// Fill, and the undo.
		await openEmpty({ theme: "forest", futureBlob: FUTURE_BLOB }, { keysBeside: { ...others(8), "beside-3": { at: { column: 3, row: 0 }, settings: { label: "Water" } }, "beside-5": { at: { column: 0, row: 1 }, settings: { readingKey: gpu } } } });
		c = await card();
		check("a reading on the page already is not offered, and more fans take its place; keys somebody set up are not counted", !c.rows.some((r) => r.key === gpu) && c.rows.filter((r) => r.words === "Fan or pump").length === 3 && c.fill === "Fill 7 empty keys on this page", JSON.stringify([c.fill, c.rows.map((r) => r.words)]));
		await mouse("mouseMoved", await at(".hw-guide-fill"));
		await sleep(80);
		const marked = await b.evaluate(`[...document.querySelectorAll(".hw-guide-row")].map((r) => getComputedStyle(r).backgroundColor !== "rgba(0, 0, 0, 0)")`);
		check("pointing at Fill marks the seven rows it will use and moves nothing", same(marked, [true, true, true, true, true, true, true, false]) && (await card()).height === c.height, JSON.stringify(marked));
		await twice(".hw-guide-fill");
		const filled = sim.pluginWrites.map((w) => [w.context, w.settings.readingKey]);
		check("a double click on Fill fills the seven once, by row then column, in the rows' order; the theme is untouched", same(wrote(), { panel: 0, globals: 0, plugin: 7 }) && same(filled.map(([, key]) => key), c.rows.slice(0, 7).map((r) => r.key)) && same(filled.map(([context]) => context), [sim.context, "beside-1", "beside-2", "beside-4", "beside-6", "beside-7", "beside-8"]) && sim.settings.theme === "forest" && same(sim.settings.futureBlob, FUTURE_BLOB), JSON.stringify({ wrote: wrote(), filled }));
		check("and says how many", (await card()).done === "7 keys filled.", (await card()).done);

		// The undo is the plugin's: it is there after a reload, and while
		// HWiNFO is stopped.
		sim.data = "unavailable";
		await b.goto(sim.url("key-empty"));
		await until("the panel again", () => b.evaluate(ready));
		await frames();
		c = await card();
		check("Undo is offered after the panel is opened again, beside a stopped HWiNFO", c.done === "7 keys filled." && c.undo && (await textOf("#head-state")) === "Start HWiNFO", JSON.stringify([c.done, await textOf("#head-state")]));
		sim.keysBeside["beside-2"].settings = { ...sim.keysBeside["beside-2"].settings, readingKey: cpu };
		sim.keysBeside["beside-4"].settings = { ...sim.keysBeside["beside-4"].settings, statMode: "max" };
		sim.data = "ok";
		sim.pushPreview();
		await frames();
		await b.click(UNDO);
		await until("the undo", async () => (await card()).done !== "6 keys filled.");
		c = await card();
		check("Undo empties what still holds the fill, a pressed key included, keeps a key changed since, and puts focus back on the rows", c.done === "6 keys are empty again. 1 changed since and stays." && !c.undo && c.focus === "hw-guide-row" && same(sim.settings, { theme: "forest", futureBlob: FUTURE_BLOB }) && same(sim.keysBeside["beside-4"].settings, { statMode: "max" }) && sim.keysBeside["beside-2"].settings.readingKey === cpu, JSON.stringify([c.done, c.focus, sim.settings, sim.keysBeside["beside-4"].settings]));

		// Text typed as the press goes out is kept, on the reading it set.
		await openEmpty({}, { keysBeside: others(1) });
		sim.replyDelayMs = 300;
		await b.click(row(1));
		await frames();
		await typeInto("#f-label", "Water");
		await until("the answer", async () => (await card()).done === "This key is set.");
		await sleep(150);
		sim.replyDelayMs = 0;
		check("a label typed while the plugin answers is saved with the reading it set, in one save", sim.writes.length === 1 && sameDoc(sim.settings, { ...pickedDoc, label: "Water" }), JSON.stringify(sim.writes));
		await openEmpty({}, { keysBeside: others(1) });
		sim.muteFill = true;
		await b.click(row(1));
		await frames();
		await typeInto("#f-label", "Water");
		check("while no answer comes the save waits", sim.writes.length === 0);
		await until("the plugin's silence", async () => (await card()).done === "No answer from the plugin.");
		check("after 3 s it goes out as typed, and the panel says there was no answer", sim.writes.length === 1 && same(sim.settings, { label: "Water" }), JSON.stringify(sim.writes));

		// A list HWiNFO changed since.
		await openEmpty({}, { keysBeside: others(1) });
		const smaller = sampleSnapshot();
		smaller.readings = smaller.readings.filter((r) => r.key !== cpu);
		smaller.byKey = new Map(smaller.readings.map((r) => [r.key, r]));
		sim.snapshot = smaller;
		await b.click(row(1));
		await until("the refusal", async () => /^Nothing was set/.test((await card()).done ?? ""));
		await until("the new list", async () => (await card()).rows[0].key !== cpu);
		check("a reading HWiNFO stopped listing sets nothing, and the rows follow its new list", sim.pluginWrites.length === 0 && (await card()).shown, JSON.stringify((await card()).rows[0]));

		// Two GPUs: the select names the one its rows read.
		const two = sampleSnapshot();
		const second = two.sensors.length;
		two.sensors.push({ index: second, id: 0xe0002001, instance: 1, name: "GPU [#1]: Example Graphics 8GB: Example Maker Example Graphics 8GB Low Profile" });
		two.readings.push({ ...two.readings.find((r) => r.key === gpu), key: "e0002001:1:1000000", sensorIndex: second, value: 33 });
		two.byKey = new Map(two.readings.map((r) => [r.key, r]));
		await openEmpty({}, { snapshot: two, keysBeside: others(3) });
		const height = (await card()).height;
		await b.evaluate(`(() => { const s = document.querySelector(".hw-guide-gpu"); s.value = "1"; s.dispatchEvent(new Event("change", { bubbles: true })); })()`);
		await frames();
		c = await card();
		const gpus = await b.evaluate(`(() => { const s = document.querySelector(".hw-guide-gpu"); return { options: [...s.options].map((o) => o.textContent), title: s.title }; })()`);
		check("with two GPUs a select names the one the GPU rows read; its choice changes them alone, moves nothing and writes nothing", same(gpus.options, ["Example Graphics 24GB", "Example Graphics 8GB"]) && /Low Profile$/.test(gpus.title) && c.rows.find((r) => r.words === "GPU temperature")?.value === "33.0 °C" && !c.rows.some((r) => r.words === "GPU usage") && c.height === height && same(wrote(), { panel: 0, globals: 0, plugin: 0 }), JSON.stringify({ gpus, rows: c.rows.map((r) => [r.words, r.value]) }));

		// Two cards of one name: the search numbers them as the select does.
		const TWIN = "NVIDIA GeForce RTX 5080";
		const twins = { ...two, sensors: two.sensors.map((s) => (/^GPU/.test(s.name) ? { ...s, name: `GPU [#${s.instance}]: ${TWIN}: Example Maker ${TWIN}` } : s)) };
		await openEmpty({}, { snapshot: twins });
		await b.click("#picker-search");
		await b.type("gpu temp");
		await sleep(80);
		const named = await b.evaluate(`({ options: [...document.querySelectorAll(".hw-guide-gpu option")].map((o) => o.textContent), rows: [...document.querySelectorAll('#picker-list .hw-row[data-at^="suggested"]:not([hidden]) .hw-label')].map((l) => l.textContent + (l.scrollWidth > l.clientWidth ? " (cut)" : "")) })`);
		check("two cards of one name are numbered in the search as in the select, and the number is on screen", same(named, { options: [`${TWIN} (1)`, `${TWIN} (2)`], rows: [`GPU Temperature · ${TWIN} (1)`, `GPU Temperature · ${TWIN} (2)`] }), JSON.stringify(named));

		// A long name is cut on its row, and the row's title has it whole.
		const long = sampleSnapshot();
		const renamed = `CPU (Tctl/Tdie) ${"as the embedded controller reports it ".repeat(2)}`.trim();
		long.readings = long.readings.map((r) => (r.key === cpu ? { ...r, label: renamed } : r));
		long.byKey = new Map(long.readings.map((r) => [r.key, r]));
		await openEmpty({}, { snapshot: long });
		c = await card();
		check("a name too long for its row is cut beside the plain one, and pointing at the row says it whole; with one empty key there is no Fill", c.rows[0].cut && c.rows[0].words === "CPU temperature" && c.rows[0].title === `${renamed} · CPU [#0]: Example 16-Core Processor: Enhanced` && c.rows[0].height === c.rows[1].height && c.overflow === 0 && c.fill === null, JSON.stringify([c.rows[0], c.overflow, c.fill]));

		// Where there is no card: a dial, a Back tile, a held or stopped source.
		for (const [why, settings, extra] of [["a Back tile", { detailRole: "back" }, {}], ["a source being reopened", {}, { data: "holding" }], ["a stopped source", {}, { data: "stale" }], ["no data", {}, { data: "unavailable" }]]) {
			await openEmpty(settings, extra);
			check(`no card for ${why}`, !(await card()).shown);
		}

		// A dial's rotation list: a suggested reading has two boxes there.
		sim.folds = new PanelFoldMemory();
		sim.setFixture("dial-configured", { settings: { readingKey: gpu, rotationKeys: [gpu], savedAs: { [gpu]: { label: "GPU Temperature", unit: "°C" }, gone: { label: "Old", unit: "V" } } } });
		await b.goto(sim.url("dial-configured"));
		await until("the dial panel", () => b.evaluate(ready));
		await b.click("#pickerr-search");
		await b.type("cpu temp");
		await sleep(80);
		await b.click(`#pickerr-list .hw-row[data-at="suggested ${cpu}"] .hw-tick`);
		await sleep(150);
		const boxes = await b.evaluate(`[...document.querySelectorAll('#pickerr-list .hw-row[data-key="${cpu}"] .hw-tick')].map((t) => t.checked)`);
		check("ticking a suggested reading for a dial's rotation ticks its own row too, and saves its label in the one write", same(boxes, [true, true]) && sim.writes.length === 1 && same(sim.settings.rotationKeys, [gpu, cpu]) && sameDoc(sim.settings.savedAs, { [gpu]: { label: "GPU Temperature", unit: "°C" }, [cpu]: { label: "CPU (Tctl/Tdie)", unit: "°C" } }), JSON.stringify({ boxes, writes: sim.writes }));
		check("an empty dial has no card", await b.evaluate(`document.getElementById("guide").hidden`));

		// The box under the header offers what helps against its reason.
		const box = () => b.evaluate(`({ steps: [...document.querySelectorAll("#reading-status li")].map((li) => li.textContent), actions: [...document.querySelectorAll("#reading-status button")].map((x) => [x.textContent, x.className]) })`);
		await openEmpty({}, { data: "unavailable" });
		check("no mapping: the two steps in the box, Check again, and a quiet way to every setup step", same(await box(), { steps: ["Open HWiNFO.", "In its Settings, tick Shared Memory Support."], actions: [["Check again", "hw-btn"], ["All setup steps", "hw-link"]] }), JSON.stringify(await box()));
		await openEmpty({ readingKey: cpu }, { data: "unavailable:access-denied" });
		await b.click('#reading-status [data-status-action="support"]');
		await until("the report asked for", () => sim.piMessages.some((m) => m.payload?.event === "getSupportReport"));
		await until("what became of it", async () => /Copied|failed/.test((await textOf("#support-report")) ?? ""));
		check("access denied offers the support report itself, and its own button says how that went", await visible("#support-report"), await textOf("#support-report"));

		// ---- a reading HWiNFO no longer lists: another in its place, one press
		// for every page. The card was changed; names as long as HWiNFO's own.
		const NEW_CARD = "dGPU [#0]: Example Graphics 16GB: Example Maker Example Graphics 16GB Triple Fan Overclocked Edition (EX-G16TF3OC-16GD)";
		const changed = sampleSnapshot();
		changed.sensors = changed.sensors.map((s) => (s.index === 1 ? { ...s, id: 0xe0001000, name: NEW_CARD } : s));
		const row1 = { sensorIndex: 1, valueMin: 30, valueMax: 90, valueAvg: 50 };
		changed.readings = [
			...changed.readings.filter((r) => r.sensorIndex !== 1),
			{ ...row1, key: "e0001000:0:1000000", id: 0x1000000, type: 1, label: "GPU Temperature", unit: "°C", value: 44 },
			{ ...row1, key: "e0001000:0:7000000", id: 0x7000000, type: 7, label: "GPU Utilization", unit: "%", value: 3 },
			{ ...row1, key: "e0001000:0:7000001", id: 0x7000001, type: 7, label: "GPU D3D Usage", unit: "%", value: 4 }
		];
		const listing = (readings) => ({ ...changed, readings, byKey: new Map(readings.map((r) => [r.key, r])) });
		const swap = listing(changed.readings);
		const TEMP = "e0002000:0:1000000";
		const LOAD = "e0002000:0:7000000";
		const label = { [TEMP]: { label: "GPU Temperature", unit: "°C" }, [LOAD]: { label: "GPU Core Load", unit: "%" } };
		const PRESS = ".hw-guide-pick button";
		const pair = (from, to, unit, sensorType) => ({ from, to, unit, sensorType });
		const TEMP_PAIR = pair(TEMP, "e0001000:0:1000000", "°C", 1);
		const openLost = async (settings, extra = {}, fixture = "key-empty") => {
			sim.folds = new PanelFoldMemory();
			sim.setFixture(fixture, { snapshot: swap, settings, ...extra });
			await b.goto(sim.url(fixture));
			await until("the panel", () => b.evaluate(ready));
			sim.pushPreview();
			await frames();
			await sleep(60);
		};
		const lost = () => b.evaluate(`(() => {
			const shown = (el) => el !== null && el.getClientRects().length > 0;
			const text = (el) => (shown(el) ? el.innerText.replace(/\\s+/g, " ").trim() : null);
			const picks = [...document.querySelectorAll(".hw-guide-pick")].filter(shown);
			const notes = document.getElementById("offer-notes");
			const active = document.activeElement;
			return {
				box: text(document.getElementById("reading-status")), notes: text(notes), bottom: Math.round(notes.parentElement.getBoundingClientRect().bottom),
				picks: picks.map((p) => [...p.children].map((c) => c.innerText.replace(/\\s+/g, " ").trim())), names: picks.map((p) => p.querySelector("button").getAttribute("aria-label")), tall: picks.map((p) => Math.round(p.querySelector("button").getBoundingClientRect().height)),
				cut: picks.flatMap((p) => [...p.querySelectorAll("p, span")]).filter((el) => el.scrollWidth > el.clientWidth + 1 && getComputedStyle(el).display !== "inline").length,
				done: text(document.querySelector(".hw-guide-done p")), undo: shown(document.querySelector(".hw-guide-done button")), served: text(document.getElementById("reading-standin")),
				head: ["head-reading", "head-source"].map((id) => document.getElementById(id).textContent).join(" / "), state: document.getElementById("head-state").textContent, focus: active === document.body ? "the page" : active.closest("summary") ? \`\${active.parentElement.id} summary\` : active.textContent || active.id, overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth
			};
		})()`);
		const presses = () => sim.piMessages.filter((m) => m.payload?.event === "editStandIn").map((m) => m.payload);
		const stored = () => sim.globals.readingStandIns ?? null;
		const untouched = (settings) => sameDoc(sim.settings, settings) && same(wrote(), { panel: 0, globals: 0, plugin: 0 });

		const one = { readingKey: TEMP, theme: "forest", warnValue: "40", readingFormats: { [TEMP]: { decimals: "2" } }, savedAs: { [TEMP]: label[TEMP] }, futureBlob: FUTURE_BLOB };
		await openLost(one, { keysBeside: { ...others(1, { readingKey: TEMP }), other: { at: { column: 2, row: 0 }, settings: { readingKey: LOAD } } }, dialsBeside: [{ readingKey: cpu, rotationKeys: [cpu, TEMP] }] });
		let l = await lost();
		check("a missing reading is named by its saved label in the header and the box, says it may come back, and another is offered in its place on every page, with how many keys and dials on screen that reaches", l.head === "GPU Temperature / Saved reading" && l.box === "HWiNFO no longer lists GPU Temperature. If it comes back, it shows again by itself." && l.notes === "It then shows on every page. Labels, colors and alerts stay. On screen now: 2 keys and 1 dial." && l.state === "Sensor missing", JSON.stringify(l));
		check("the offer has its name and value, its whole source and a press; nothing is cut, wide or below the app's panel", same(l.picks, [["GPU Temperature 44.0 °C", "Show this instead", NEW_CARD]]) && same(l.names, [`Show this instead: GPU Temperature, ${NEW_CARD}`]) && l.cut === 0 && l.overflow === 0 && l.bottom <= SIZE[1] && l.tall.every((h) => h >= 24) && NEW_CARD.length >= 110, JSON.stringify(l));
		check("a screen reader hears how far the press reaches before it is made", await b.evaluate(`document.getElementById(document.querySelector(${JSON.stringify(PRESS)}).getAttribute("aria-describedby"))?.textContent.includes("on every page")`));
		// The panel's room in the app's normal window (as for Fill above).
		await b.viewport(SIZE[0], 197);
		check("in the app's normal window the press is whole in sight on a key, with no scroll", (await b.evaluate("scrollY")) === 0 && (await inView(PRESS)));
		await b.viewport(...SIZE);
		await mouse("mouseMoved", await at(PRESS));
		await b.evaluate(`document.querySelector(${JSON.stringify(PRESS)}).focus()`);
		await b.key("Tab");
		check("the way to pick another for this key alone is the next Tab stop", (await lost()).focus === "Pick another for this key only");
		check("looking wrote nothing: open, point and focus", untouched(one) && presses().length === 0 && stored() === null, JSON.stringify(wrote()));

		await twice(PRESS);
		l = await lost();
		check("a double click on Show this instead is one edit of the shared list, and no key is written; the theme that slid there is untouched", presses().length === 1 && same(stored(), [TEMP_PAIR]) && untouched(one), JSON.stringify({ presses: presses(), stored: stored(), wrote: wrote() }));
		const inPlaceFace = compose(one, { ...sim.status(), snapshot: applyStandIns(swap, [TEMP_PAIR]) });
		check("the row after it says where it shows, focus is on Undo, and the key keeps its own theme, limit and the format saved under the missing reading", l.done === "Shown in its place on every page." && l.undo && l.focus === "Undo" && l.notes === null && /44\.00/.test(inPlaceFace) && (await face()) === inPlaceFace && l.state === "Live · Shared Memory", JSON.stringify(l));
		await until("the reading list with the pair", () => b.evaluate(`document.getElementById("picker-search").value.startsWith("GPU Temperature")`));
		check("the line under Reading says what it stands in for, and its button how far a press reaches", l.served === "In place of GPU Temperature, which HWiNFO no longer lists. Remove on every page", l.served);
		const saveCount = sim.globalWrites.length;
		await choose("#shared-accents", "off");
		check("a later shared save from this panel keeps the pair", sim.globalWrites.length === saveCount + 1 && sameDoc(sim.globalWrites.at(-1).readingStandIns, [TEMP_PAIR]), JSON.stringify(sim.globalWrites.at(-1)));
		await b.evaluate("window.scrollTo(0, 0)");
		await twice(UNDO);
		l = await lost();
		check("Undo takes the pair out again, once, and focus is back on the offer", presses().length === 2 && same(stored(), []) && l.notes !== null && l.done === null && l.focus === "Show this instead" && sameDoc(sim.settings, one) && sim.writes.length === 0, JSON.stringify({ stored: stored(), l }));

		// Remove, further down; the reading itself back while a press waits there.
		await openLost(one, { globals: { readingStandIns: [TEMP_PAIR] } });
		await b.click("#reading-standin button");
		await sleep(200);
		l = await lost();
		check("the button under Reading takes the pair out in one press; the line goes, and focus is on the offer that returned, in view", presses().length === 1 && same(stored(), []) && l.served === null && l.focus === "Show this instead" && (await inView(PRESS)) && untouched(one), JSON.stringify({ stored: stored(), l }));
		await b.evaluate(`document.querySelector(${JSON.stringify(PRESS)}).focus()`);
		sim.snapshot = listing([...swap.readings, { ...row1, key: TEMP, id: 0x1000000, type: 1, label: "GPU Temperature", unit: "°C", value: 58 }]);
		sim.pushPreview();
		await sleep(200);
		l = await lost();
		check("the missing reading back by itself: the box and the offer go, and focus moves on to the section, not to the page", l.notes === null && l.box === "" && l.focus === "sec-reading summary" && l.state === "Live · Shared Memory", JSON.stringify(l));
		check("and the reading list was asked for again, so the search box names it", await b.evaluate(`document.getElementById("picker-search").value.startsWith("GPU Temperature")`));

		// A drive that sleeps and wakes while another shows in its place.
		await openLost(one, { globals: { readingStandIns: [TEMP_PAIR] } });
		sim.snapshot = listing([...swap.readings, { ...row1, key: TEMP, id: 0x1000000, type: 1, label: "GPU Temperature", unit: "°C", value: 58 }]);
		sim.pushPreview();
		await sleep(200);
		l = await lost();
		check("the missing reading back shows itself: no line, no card, and the pair stays stored for the next time", l.served === null && l.notes === null && l.done === null && same(stored(), [TEMP_PAIR]) && /58\.00/.test(await face()), JSON.stringify(l));

		// Refused, and no answer at all.
		await openLost(one);
		sim.globals = { readingStandIns: [pair("e0002000:0:1000009", "e0001000:0:1000000", "°C", 1)] };
		await b.click(PRESS);
		await sleep(200);
		l = await lost();
		check("a press the plugin refuses says why, changes nothing and keeps focus on the press", /^The list changed in another panel/.test(l.done ?? "") && !l.undo && stored().length === 1 && l.focus === "Show this instead", JSON.stringify(l));
		await b.click(PRESS);
		await sleep(200);
		check("and the next press, with the list as it is now, goes through beside the other pair", stored().length === 2 && same(stored()[1], TEMP_PAIR) && (await lost()).focus === "Undo", JSON.stringify(stored()));
		await openLost(one);
		sim.globals = { readingStandIns: [pair("e0002000:0:1000009", "e0001000:0:1000000", "°C", 1)] };
		sim.pushPreview();
		await frames();
		await b.click(PRESS);
		await sleep(200);
		check("a list changed elsewhere, told by a preview, is what the next press is made on", stored().length === 2 && (await lost()).focus === "Undo", JSON.stringify(stored()));
		await openLost(one);
		sim.muteFill = true;
		await b.click(PRESS);
		await sleep(400);
		check("while no answer comes the offer stands still", (await lost()).notes !== null && (await lost()).done === null);
		await b.click(PRESS);
		await until("the plugin's silence", async () => (await lost()).done === "No answer from the plugin.");
		check("a second press meanwhile sent nothing more, and nothing was stored", presses().length === 1 && stored() === null && untouched(one));
		// The plugin draws the change before it answers: until the answer the
		// pressed button stands where it is, with its focus.
		await openLost(one);
		sim.muteFill = true;
		await b.evaluate(`document.querySelector(${JSON.stringify(PRESS)}).focus()`);
		await b.key("Enter");
		await until("the press", () => presses().length === 1);
		sim.globals = { readingStandIns: [TEMP_PAIR] };
		sim.pushPreview();
		await sleep(150);
		l = await lost();
		check("the change drawn before its answer takes nothing from under the press", l.state === "Live · Shared Memory" && l.notes !== null && l.focus === "Show this instead", JSON.stringify(l));
		sim.sendToPi({ event: "standInEdited", requestId: presses()[0].requestId, opId: presses()[0].opId, ok: true, reasonText: "", op: "set", field: "readingStandIns", previous: null, previousPresent: false, next: [TEMP_PAIR], signature: "of-the-new-list", standIns: { signature: "of-the-new-list", rows: [] } });
		await sleep(150);
		l = await lost();
		check("and with the answer Undo takes its place, and the focus", l.notes === null && l.undo && l.focus === "Undo", JSON.stringify(l));
		// Remove, refused, from further down the panel.
		await openLost(one, { globals: { readingStandIns: [TEMP_PAIR] } });
		sim.globals = { readingStandIns: [] };
		await b.evaluate(`document.getElementById("reading-standin").scrollIntoView({ block: "end" })`);
		await b.click("#reading-standin button");
		await sleep(200);
		check("a refused Remove is answered where the person can see it", await b.evaluate(`(() => { const r = document.querySelector(".hw-guide-done").getBoundingClientRect(); return r.height > 0 && r.top >= document.getElementById("hw-head").getBoundingClientRect().bottom - 1 && r.bottom <= innerHeight; })()`), JSON.stringify(await lost()));

		// Reading 2 of a pair, both cards' loads on offer; then both missing.
		const dual = { readingKey: cpu, secondaryReadingKey: LOAD, keyLayout: "dual", savedAs: { [LOAD]: label[LOAD] } };
		await openLost(dual);
		l = await lost();
		check("a missing second reading has its card, under a header that says reading 1 is live; the best match first, two at most", l.box === "HWiNFO no longer lists GPU Core Load. If it comes back, it shows again by itself." && l.state === "Live · Shared Memory" && same(l.picks.map((p) => p[0]), ["GPU Utilization 3.00 %", "GPU D3D Usage 4.00 %"]) && l.bottom <= SIZE[1], JSON.stringify(l));
		await b.click('.hw-guide [data-status-action="pick"]');
		await until("the second reading's list", () => b.evaluate(`document.activeElement?.id === "picker2-search" && !document.getElementById("picker2-list").hidden`));
		check("Pick another for this key only opens the list of the reading that is missing, and writes nothing", untouched(dual));
		await openLost({ readingKey: TEMP, secondaryReadingKey: LOAD, keyLayout: "dual", savedAs: label });
		check("two missing on one key: the first is named, and the other is counted", (await lost()).box.endsWith("shows again by itself. This key misses 1 more."), (await lost()).box);
		await b.click(PRESS);
		await sleep(200);
		l = await lost();
		check("after the first press the card is the second reading's, Undo is the first's, and focus is on it", l.done === "Shown in its place on every page." && l.focus === "Undo" && l.picks[0]?.[0] === "GPU Utilization 3.00 %" && l.served === "In place of GPU Temperature, which HWiNFO no longer lists. Remove on every page", JSON.stringify(l));
		await b.click(PRESS);
		await sleep(200);
		l = await lost();
		check("with both in place the line under Reading names one, counts the rest and leads to the list of them", l.notes === null && l.done === "Shown in its place on every page." && l.served === "In place of GPU Temperature and 1 more, which HWiNFO no longer lists. Reading links" && stored().length === 2, JSON.stringify(l));
		await b.click("#reading-standin button");
		const PAIRS = "#links-standins li";
		await until("the list of pairs", () => b.evaluate(`document.getElementById("sec-links").open && document.querySelectorAll(${JSON.stringify(PAIRS)}).length === 2`));
		await frames();
		check("that press lands on the first of them, named as the line named it, with its own two-press Remove", (await inView(PAIRS)) && (await textOf(PAIRS)).startsWith("In place of GPU Temperature") && !(await textOf(PAIRS)).includes(TEMP) && (await b.evaluate(`document.querySelector(${JSON.stringify(PAIRS)}).contains(document.activeElement) && document.activeElement.textContent === "Remove"`)), JSON.stringify([await textOf(PAIRS), (await lost()).focus]));

		// No saved name, and nothing like it.
		await openLost({ readingKey: TEMP });
		check("with no saved name the kind its key tells stands in the sentence, and the same number on the new card is offered", /^HWiNFO no longer lists a temperature saved here\./.test((await lost()).box) && (await lost()).picks.length === 1, JSON.stringify(await lost()));
		await openLost({ readingKey: "e0002000:0:3000000", savedAs: { "e0002000:0:3000000": { label: "GPU Fan1", unit: "RPM" } } });
		l = await lost();
		check("with nothing to offer the box has the one way on", l.notes === null && l.box === "HWiNFO no longer lists GPU Fan1. If it comes back, it shows again by itself. Pick another for this key only", JSON.stringify(l));

		// A dial: one its rotation holds, and no picture to try.
		const turning = { readingKey: cpu, rotationKeys: [cpu, TEMP, LOAD], savedAs: label, futureBlob: FUTURE_BLOB };
		await openLost(turning, {}, "dial-configured");
		l = await lost();
		check("a dial whose rotation lacks two names the first and counts the other, and its links speak of the dial", l.box === "HWiNFO no longer lists GPU Temperature. If it comes back, it shows again by itself. This dial misses 1 more." && l.notes === "It then shows on every page. Labels, colors and alerts stay. On screen now: 1 dial." && l.state === "Live · Shared Memory" && l.bottom <= SIZE[1], JSON.stringify(l));
		// A dial's picture makes the header 16 px taller: the press loses its
		// lower edge there, and is still read and pressed.
		await b.viewport(SIZE[0], 197);
		check("in the app's normal window the press is seen and pressed on a dial, with no scroll", (await b.evaluate("scrollY")) === 0 && (await b.evaluate(`(() => { const press = document.querySelector(${JSON.stringify(PRESS)}); const r = press.getBoundingClientRect(); return document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2 + 4) === press; })()`)));
		await b.viewport(...SIZE);
		await twice(PRESS);
		l = await lost();
		check("one press puts another in its place, and the dial's own settings stay as they were", same(stored(), [TEMP_PAIR]) && presses().length === 1 && untouched(turning) && l.focus === "Undo" && l.picks[0]?.[0] === "GPU Utilization 3.00 %", JSON.stringify({ stored: stored(), l }));
		check("its rotation list names the reading shown", await b.evaluate(`[...document.querySelectorAll("#rotation-set .hw-set-chip")].map((c) => c.classList.contains("missing")).join() === "false,false,true"`));
		await b.click('.hw-guide [data-status-action="pick"]');
		await until("the rotation's list", () => b.evaluate(`document.activeElement?.id === "pickerr-search"`));
		const shownTick = `#pickerr-list .hw-row[data-at="${TEMP_PAIR.to}"] .hw-tick`;
		// Saved before 1.9, so neither lost temperature has a name.
		await openLost({ readingKey: cpu, rotationKeys: [cpu, TEMP, "e0002000:0:1000001"] }, {}, "dial-configured");
		const chips = await b.evaluate(`[...document.querySelectorAll("#rotation-set .hw-set-chip.missing")].map((c) => c.innerText.replace(/\\s+/g, " ").trim())`);
		check("two lost readings of one kind with no saved name are told apart in the rotation list", chips.length === 2 && chips[0] !== chips[1] && /no\. 1/.test(chips[0]) && /no\. 2/.test(chips[1]), JSON.stringify(chips));
		await openLost(turning, { globals: { readingStandIns: [TEMP_PAIR] } }, "dial-configured");
		await b.click('.hw-guide [data-status-action="pick"]');
		await until("the rotation's list again", () => b.evaluate(`document.activeElement?.id === "pickerr-search"`));
		check("where the reading shown is ticked: the set holds it as the missing one", await b.evaluate(`document.querySelector(${JSON.stringify(shownTick)}).checked`));

		// The answer to a mouse press comes into view wherever the panel is
		// scrolled to, at the app's size and at 200 %, and what the panel
		// moves under the resting pointer takes nothing.
		for (const [size, zoom] of [[SIZE, "100 %"], [[187, 205], "200 %"]]) {
			await b.viewport(...size);
			const scrolled = [];
			// Fill is first under the pinned header: at the app's size any scroll
			// that matters hides it.
			const scrollTo = (selector, least = 60) => b.evaluate(`(() => { window.scrollBy(0, Math.max(${least}, document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect().bottom - innerHeight + 30)); return scrollY; })()`);
			await openEmpty({}, { keysBeside: others(7) });
			scrolled.push(await scrollTo(".hw-guide-fill", 0));
			await twice(".hw-guide-fill");
			check(`${zoom}: after Fill, what it did and Undo are in view, and a double click filled once`, (await card()).done === "8 keys filled." && (await inView(UNDO)) && (await inView(".hw-guide-done")) && same(wrote(), { panel: 0, globals: 0, plugin: 8 }), JSON.stringify([await card(), wrote()]));
			await openLost({ readingKey: TEMP, secondaryReadingKey: LOAD, keyLayout: "dual", savedAs: label });
			scrolled.push(await scrollTo(PRESS));
			await twice(PRESS);
			check(`${zoom}: after Show this instead, where it shows and Undo are in view, and a double click left the second reading's offer alone`, (await lost()).done === "Shown in its place on every page." && (await inView(UNDO)) && (await inView(".hw-guide-done")) && same(stored(), [TEMP_PAIR]), JSON.stringify([await lost(), stored()]));
			console.log(`  scrolled at ${zoom}: ${scrolled.join(", ")} px`);
		}
		await b.viewport(400, 900);
	}

	check("no page errors", pageErrors.length === 0, pageErrors.slice(0, 3).join(" | "));
} catch (error) {
	console.error(error);
	failures.push(String(error));
} finally {
	await Promise.race([Promise.allSettled([b.close(), sim.stop()]), sleep(10_000)]);
}

for (const required of [
	"opening the panel, its sections and a preview writes nothing",
	"the entry is filed under the reading's key with the unit it shows, in the same write",
	"reading 1's edit writes the number and the unit it was typed in together",
	"a Back tile hides the snooze choice",
	"looking wrote nothing: open, point, focus, arrows and Search all readings",
	"a double click on Show this instead is one edit of the shared list, and no key is written; the theme that slid there is untouched"
]) {
	if (!checksRun.includes(required)) {
		console.log(`FAIL  required check did not run: ${required}`);
		failures.push(required);
	}
}
console.log(failures.length === 0 ? `\nPI KEYS E2E: ALL ${checksRun.length} CHECKS PASSED` : `\nPI KEYS E2E: ${failures.length} FAILURES`);
process.exit(failures.length === 0 ? 0 : 1);
