// Drill-down end-to-end (issue #5): impersonates the Stream Deck app,
// backs the plugin with fake-hwinfo (deterministic layout, controllable
// loss/growth), and drives the whole detail flow: entry switches to the
// class's bundled profile, the REAL shipped archive's baked cells become
// the visible slots, pagination and stat cycling render, HWiNFO freeze
// and recovery ride through, Back restores the previous profile with the
// name omitted, and a stateless surface (plugin restart semantics) shows
// honest idle tiles with Back still working. Run with `npm run
// e2e:drilldown` (after `npm run build`).
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { WebSocketServer } from "ws";
import { buildInfo, latestSvg as latestSvgIn, makeCheck, pluginArgv, sleep, waitUntil } from "./lib/e2e-common.mjs";
import { profileCells as sharedProfileCells } from "./lib/profile-cells.mjs";

const PORT = 28994;
const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const pluginDir = path.join(repoRoot, "com.lawrensen.hwinfo.sdPlugin");
const MAPPING_NAME = `Local\\HwinfoE2E_SM2_${process.pid}`;
const MUTEX_NAME = `${MAPPING_NAME}_MUTEX`;

const results = { errors: [] };

const check = makeCheck((name) => results.errors.push(name));

const profileCells = (name) => sharedProfileCells(pluginDir, name);

// --- traffic capture -----------------------------------------------------
const images = []; // { context, svg }
const switches = []; // { device, profile, page }
const setSettings = []; // { context, payload }
const showAlerts = []; // context
const piMessages = []; // every payload the plugin sent to a panel

const latestSvg = (context) => latestSvgIn(images, context);
/** The running plugin's log so far. */
const pluginLog = () => fs.readFileSync(path.join(pluginDir, "logs", "com.lawrensen.hwinfo.0.log"), "utf8");
/** The first text node of a face: a reading tile's label. */
const firstText = (svg) => /<text[^>]*>([^<]*)</.exec(svg ?? "")?.[1];

let fake = null;
let finished = false;
const wss = new WebSocketServer({ host: "127.0.0.1", port: PORT });

wss.on("connection", (ws) => {
	const send = (obj) => ws.send(JSON.stringify(obj));
	ws.on("message", async (data) => {
		const msg = JSON.parse(data.toString());
		switch (msg.event) {
			case "registerPlugin":
				await scenario(send).catch((err) => {
					console.error("scenario crashed:", err);
					results.errors.push(String(err));
					void finish();
				});
				break;
			case "getGlobalSettings":
				send({ event: "didReceiveGlobalSettings", payload: { settings: {} } });
				break;
			case "setImage":
				images.push({ context: msg.context, svg: msg.payload?.image ?? "" });
				break;
			case "switchToProfile":
				switches.push({ device: msg.device, profile: msg.payload?.profile, page: msg.payload?.page });
				break;
			case "setSettings":
				setSettings.push({ context: msg.context, payload: msg.payload });
				break;
			case "showAlert":
				showAlerts.push(msg.context);
				break;
			case "sendToPropertyInspector":
				piMessages.push(msg.payload ?? {});
				// The tree arrives on the PI channel; capture it for the scenario.
				if (msg.payload?.event === "sensorTree") {
					results.tree = msg.payload;
				}
				break;
			default:
				break;
		}
	});
});

// --- the app-side simulation ---------------------------------------------
const OPENER = "ctx-opener";
// `suffix` mints a fresh context id space when the SAME device installs a
// surface a second time in one run (leg R reuses dev1): latestSvg must
// never read a stale frame from an earlier leg's identically named slot.
const slotCtx = (device, coord, suffix = "") => `slot-${device}-${coord.replace(",", "x")}${suffix}`;

function appearOpener(send, context, device, settings, coordinates = { column: 2, row: 1 }) {
	send({ event: "willAppear", action: "com.lawrensen.hwinfo.reading", context, device, payload: { settings, coordinates, controller: "Keypad", isInMultiAction: false } });
}

function keyPress(send, context, device, settings, holdMs = 0) {
	send({ event: "keyDown", action: "com.lawrensen.hwinfo.reading", context, device, payload: { settings, coordinates: { column: 2, row: 1 } } });
	const up = () => send({ event: "keyUp", action: "com.lawrensen.hwinfo.reading", context, device, payload: { settings, coordinates: { column: 2, row: 1 } } });
	if (holdMs === 0) {
		up();
		return Promise.resolve();
	}
	return sleep(holdMs).then(up);
}

/** Simulates the app switching to an installed detail profile: every baked
 * cell of the REAL shipped archive appears under its own action UUID (the
 * revision-2 Back cell is a Sensor Reading; everything else hidden slots). */
function installDetailSurface(send, device, cells, suffix = "") {
	for (const cell of cells) {
		const [column, row] = cell.coord.split(",").map(Number);
		send({
			event: "willAppear",
			action: cell.uuid,
			context: slotCtx(device, cell.coord, suffix),
			device,
			payload: { settings: cell.settings, coordinates: { column, row }, controller: "Keypad", isInMultiAction: false }
		});
	}
}

function removeDetailSurface(send, device, cells, suffix = "") {
	for (const cell of cells) {
		const [column, row] = cell.coord.split(",").map(Number);
		send({
			event: "willDisappear",
			action: cell.uuid,
			context: slotCtx(device, cell.coord, suffix),
			device,
			payload: { settings: cell.settings, coordinates: { column, row }, controller: "Keypad", isInMultiAction: false }
		});
	}
}

function slotPress(send, device, coord, settings, suffix = "") {
	const [column, row] = coord.split(",").map(Number);
	const context = slotCtx(device, coord, suffix);
	send({ event: "keyDown", action: "com.lawrensen.hwinfo.detail-slot", context, device, payload: { settings, coordinates: { column, row } } });
	send({ event: "keyUp", action: "com.lawrensen.hwinfo.detail-slot", context, device, payload: { settings, coordinates: { column, row } } });
}

async function scenario(send) {
	const standardCells = profileCells("profiles/detail-standard");
	const cellOfRole = (cells, role) => cells.find((c) => c.settings.slot === role);
	const cellOfIndex = (cells, index) => cells.find((c) => c.settings.slot === "reading" && c.settings.index === index);
	const backCtx = slotCtx("dev1", cellOfRole(standardCells, "back").coord);
	const titleCtx = slotCtx("dev1", cellOfRole(standardCells, "title").coord);
	const slot0Ctx = slotCtx("dev1", cellOfIndex(standardCells, 0).coord);
	const slot1Ctx = slotCtx("dev1", cellOfIndex(standardCells, 1).coord);

	// The fake publishes two readings in one source; learn their stable keys
	// through the same PI channel the panel uses.
	appearOpener(send, OPENER, "dev1", {});
	await sleep(1800);
	send({ event: "propertyInspectorDidAppear", action: "com.lawrensen.hwinfo.reading", context: OPENER, device: "dev1" });
	send({ event: "sendToPlugin", action: "com.lawrensen.hwinfo.reading", context: OPENER, payload: { event: "getSensorTree" } });
	await waitUntil(() => results.tree !== undefined, 600);
	send({ event: "propertyInspectorDidDisappear", action: "com.lawrensen.hwinfo.reading", context: OPENER, device: "dev1" });
	await sleep(200);
	const keys = (results.tree?.groups ?? []).flatMap((g) => g.readings.map((r) => ({ key: r.key, label: r.label })));
	check("fake tree offers two readings", keys.length === 2, `got ${keys.length}`);
	// The filter counter matches on the RAW source name (empty for orphans),
	// not the "Unknown sensor" display fallback; the payload must carry it.
	const treeGroups = results.tree?.groups ?? [];
	check("sensorTree groups carry matchName for the filter counter", treeGroups.length > 0 && treeGroups.every((g) => typeof g.matchName === "string"), JSON.stringify(treeGroups.map((g) => g.matchName)));
	if (keys.length < 2) {
		return finish();
	}
	const [primary] = keys;

	// A. Backward compatibility: a default key press cycles the stat on key
	// DOWN and never touches profiles.
	send({ event: "didReceiveSettings", action: "com.lawrensen.hwinfo.reading", context: OPENER, device: "dev1", payload: { settings: { readingKey: primary.key }, coordinates: { column: 2, row: 1 }, isInMultiAction: false } });
	await sleep(300);
	send({ event: "keyDown", action: "com.lawrensen.hwinfo.reading", context: OPENER, device: "dev1", payload: { settings: { readingKey: primary.key }, coordinates: { column: 2, row: 1 } } });
	await sleep(400);
	results.legacyCycle = setSettings.some((s) => s.context === OPENER && s.payload?.statMode === "min");
	results.legacySwitches = switches.length;
	send({ event: "keyUp", action: "com.lawrensen.hwinfo.reading", context: OPENER, device: "dev1", payload: { settings: { readingKey: primary.key }, coordinates: { column: 2, row: 1 } } });

	// B. Entry: open-details switches this device to its class profile.
	const openerSettings = { readingKey: primary.key, statMode: "current", pressBehavior: "open-details" };
	send({ event: "didReceiveSettings", action: "com.lawrensen.hwinfo.reading", context: OPENER, device: "dev1", payload: { settings: openerSettings, coordinates: { column: 2, row: 1 }, isInMultiAction: false } });
	await sleep(300);
	const switchesBeforeEnter = switches.length;
	await keyPress(send, OPENER, "dev1", openerSettings);
	await waitUntil(() => switches.length > switchesBeforeEnter, 500);
	results.enterSwitch = switches.at(-1);
	// The app now shows the (installed) profile: the opener leaves, the
	// baked cells of the real shipped archive appear.
	send({ event: "willDisappear", action: "com.lawrensen.hwinfo.reading", context: OPENER, device: "dev1", payload: { settings: openerSettings, coordinates: { column: 2, row: 1 }, controller: "Keypad", isInMultiAction: false } });
	installDetailSurface(send, "dev1", standardCells);
	await sleep(1600);
	results.backFace = latestSvg(backCtx);
	results.titleFace = latestSvg(titleCtx);
	results.slot0Face = latestSvg(slot0Ctx);
	results.slot1Face = latestSvg(slot1Ctx);
	results.slotWrites = setSettings.filter((s) => s.context.startsWith("slot-")).length;

	// C. A reading slot press cycles that slot's session stat.
	slotPress(send, "dev1", cellOfIndex(standardCells, 0).coord, cellOfIndex(standardCells, 0).settings);
	await waitUntil(() => (latestSvg(slot0Ctx) ?? "").includes("MIN"), 900);
	results.slot0Min = latestSvg(slot0Ctx);

	// D. Layout growth: a third reading joins the source mid-view.
	fake.stdin.write("grow\n");
	await sleep(2500);
	results.titleAfterGrow = latestSvg(titleCtx);
	results.slot1AfterGrow = latestSvg(slot1Ctx);

	// E. Freeze and recovery: the surface degrades to the stale screen and
	// Back keeps its return mark through it, then live values come back.
	fake.stdin.write("freeze\n");
	await sleep(4200);
	results.backFrozen = latestSvg(backCtx);
	results.slotFrozen = latestSvg(slot0Ctx);
	// A replayed willAppear (reconnect/wake) while nothing changes on the
	// face: the fresh handle must still get a frame (its cache is cold).
	const slot0Cell = cellOfIndex(standardCells, 0);
	const framesBeforeReplay = images.filter((i) => i.context === slot0Ctx).length;
	const [rc, rr] = slot0Cell.coord.split(",").map(Number);
	send({
		event: "willAppear",
		action: slot0Cell.uuid,
		context: slot0Ctx,
		device: "dev1",
		payload: { settings: slot0Cell.settings, coordinates: { column: rc, row: rr }, controller: "Keypad", isInMultiAction: false }
	});
	await waitUntil(() => images.filter((i) => i.context === slot0Ctx).length > framesBeforeReplay, 900);
	results.replayRepaint = images.filter((i) => i.context === slot0Ctx).length > framesBeforeReplay;
	fake.stdin.write("alive\n");
	await sleep(3200);
	results.backRecovered = latestSvg(backCtx);

	// F. Back: previous-profile restore with the name omitted. Through the
	// app's switch beat the just-left tiles paint PURE BLACK (the app
	// caches each key's last image per profile and replays it on the next
	// entry, so black here is what entry flashes); only the Back tile
	// keeps its face, so the way out never blinks away.
	const switchesBeforeBack = switches.length;
	slotPress(send, "dev1", cellOfRole(standardCells, "back").coord, cellOfRole(standardCells, "back").settings);
	// Fixed on purpose: leg G's idle-face read leans on this full window
	// (the post-leave idle repaint lands a beat after the leave debounce).
	await sleep(500);
	results.backSwitch = switches.length > switchesBeforeBack ? switches.at(-1) : undefined;
	results.leftSlotFace = latestSvg(slot0Ctx);
	results.leftTitleFace = latestSvg(titleCtx);
	results.leftBackFace = latestSvg(backCtx);
	removeDetailSurface(send, "dev1", standardCells);
	await sleep(400);

	// G. A stateless surface (the plugin-restart shape): honest idle tiles,
	// Back still gets you out. The pause clears Back's double-press
	// debounce from leg F, as a real restart-later press would.
	// Its own id space ("-g"): leg F's Back frame already reads ">Back<", so
	// a read of the unsuffixed slot could pass on that stale frame.
	installDetailSurface(send, "dev1", standardCells, "-g");
	await sleep(1700);
	results.idleSlotFace = latestSvg(slotCtx("dev1", cellOfIndex(standardCells, 0).coord, "-g"));
	results.idleBackFace = latestSvg(slotCtx("dev1", cellOfRole(standardCells, "back").coord, "-g"));
	const switchesBeforeIdleBack = switches.length;
	slotPress(send, "dev1", cellOfRole(standardCells, "back").coord, cellOfRole(standardCells, "back").settings, "-g");
	await waitUntil(() => switches.length > switchesBeforeIdleBack, 500);
	results.idleBackSwitch = switches.length > switchesBeforeIdleBack ? switches.at(-1) : undefined;
	removeDetailSurface(send, "dev1", standardCells, "-g");
	await sleep(300);

	// H. Honest refusals: an unsupported device (Pedal) and an unresolvable
	// primary both alert without switching.
	const switchesBeforeRefusals = switches.length;
	appearOpener(send, "ctx-ped", "devped", { readingKey: primary.key, pressBehavior: "open-details" }, { column: 0, row: 0 });
	await sleep(300);
	await keyPress(send, "ctx-ped", "devped", { readingKey: primary.key, pressBehavior: "open-details" });
	await waitUntil(() => showAlerts.includes("ctx-ped"), 400);
	results.pedAlerted = showAlerts.includes("ctx-ped");
	appearOpener(send, "ctx-gone", "dev1", { readingKey: "no-such:0:0", pressBehavior: "open-details" }, { column: 3, row: 1 });
	await sleep(300);
	await keyPress(send, "ctx-gone", "dev1", { readingKey: "no-such:0:0", pressBehavior: "open-details" });
	await waitUntil(() => showAlerts.includes("ctx-gone"), 400);
	results.goneAlerted = showAlerts.includes("ctx-gone");
	// refusalSwitches is a nothing-happened assertion: it needs the full
	// window after the alert, not a wait that ends the moment the alert
	// arrives (a switch emitted just after would escape it).
	await sleep(400);
	results.refusalSwitches = switches.length - switchesBeforeRefusals;

	// I. Tap/hold: a short tap cycles once; a hold enters once and its
	// release adds nothing.
	const tapholdSettings = { readingKey: primary.key, pressBehavior: "tap-cycle-hold-details" };
	appearOpener(send, "ctx-th", "dev1", tapholdSettings, { column: 4, row: 2 });
	await sleep(300);
	const writesBeforeTap = setSettings.filter((s) => s.context === "ctx-th").length;
	await keyPress(send, "ctx-th", "dev1", tapholdSettings, 120);
	await sleep(400);
	results.tapCycled = setSettings.filter((s) => s.context === "ctx-th").length === writesBeforeTap + 1;
	const switchesBeforeHold = switches.length;
	const writesBeforeHold = setSettings.filter((s) => s.context === "ctx-th").length;
	await keyPress(send, "ctx-th", "dev1", tapholdSettings, 850);
	await sleep(600);
	results.holdSwitched = switches.length === switchesBeforeHold + 1 ? switches.at(-1) : undefined;
	results.holdGhostWrites = setSettings.filter((s) => s.context === "ctx-th").length - writesBeforeHold;

	// J. Second device: the + XL enters its own bundle independently while
	// dev1 shows nothing; paging devxl repaints only devxl contexts.
	const xlCells = profileCells("profiles/detail-plus-xl");
	const xlOpener = { readingKey: primary.key, pressBehavior: "open-details" };
	appearOpener(send, "ctx-xl", "devxl", xlOpener, { column: 1, row: 1 });
	await sleep(300);
	const switchesBeforeXl = switches.length;
	await keyPress(send, "ctx-xl", "devxl", xlOpener);
	await waitUntil(() => switches.length > switchesBeforeXl, 500);
	results.xlSwitch = switches.at(-1);
	send({ event: "willDisappear", action: "com.lawrensen.hwinfo.reading", context: "ctx-xl", device: "devxl", payload: { settings: xlOpener, coordinates: { column: 1, row: 1 }, controller: "Keypad", isInMultiAction: false } });
	installDetailSurface(send, "devxl", xlCells);
	await sleep(1400);
	const xlTitleCtx = slotCtx("devxl", cellOfRole(xlCells, "title").coord);
	results.xlTitle = latestSvg(xlTitleCtx);
	// The XL page holds this whole list, so Next moves nothing here; the
	// cross-device paging check lives in W2, on a list that pages. (An
	// earlier "no dev1 slot repainted" count here ran over no dev1 surface
	// at all, and a poll tick repaints every device anyway.)
	slotPress(send, "devxl", cellOfRole(xlCells, "next").coord, cellOfRole(xlCells, "next").settings);
	await sleep(700);
	slotPress(send, "devxl", cellOfRole(xlCells, "back").coord, cellOfRole(xlCells, "back").settings);
	await sleep(400);
	removeDetailSurface(send, "devxl", xlCells);

	// K. Virtual Stream Deck (type 11, 10x10): a guest of the + XL keypad
	// (the dial-bearing bundle hosts it with an empty dial bank).
	const vsdOpener = { readingKey: primary.key, pressBehavior: "open-details" };
	appearOpener(send, "ctx-vsd", "devvsd", vsdOpener, { column: 0, row: 0 });
	await sleep(300);
	const switchesBeforeVsd = switches.length;
	await keyPress(send, "ctx-vsd", "devvsd", vsdOpener);
	await waitUntil(() => switches.length > switchesBeforeVsd, 500);
	results.vsdSwitch = switches.at(-1);
	send({ event: "willDisappear", action: "com.lawrensen.hwinfo.reading", context: "ctx-vsd", device: "devvsd", payload: { settings: vsdOpener, coordinates: { column: 0, row: 0 }, controller: "Keypad", isInMultiAction: false } });
	await sleep(200);

	// L. Revision 2: the generated Back cell is a REAL Sensor Reading
	// action carrying only { detailRole: "back" }. The grammar shipped in r2
	// and is unchanged in r3; entry uses the ACTIVE revision's name,
	// the baked cell's willAppear routes into SensorReadingAction, and the
	// unconfigured tile renders the opener fallback with the return hook.
	const r2Cells = profileCells("profiles/detail-r3-standard");
	const r2Back = r2Cells.find((c) => c.uuid === "com.lawrensen.hwinfo.reading");
	const r2BackCtx = slotCtx("devr2", r2Back.coord);
	results.r2OpenerLabel = primary.label;
	const r2Opener = { readingKey: primary.key, pressBehavior: "open-details" };
	appearOpener(send, "ctx-r2", "devr2", r2Opener, { column: 2, row: 1 });
	await sleep(300);
	const switchesBeforeR2 = switches.length;
	await keyPress(send, "ctx-r2", "devr2", r2Opener);
	await waitUntil(() => switches.length > switchesBeforeR2, 500);
	results.r2Switch = switches.at(-1);
	send({ event: "willDisappear", action: "com.lawrensen.hwinfo.reading", context: "ctx-r2", device: "devr2", payload: { settings: r2Opener, coordinates: { column: 2, row: 1 }, controller: "Keypad", isInMultiAction: false } });
	installDetailSurface(send, "devr2", r2Cells);
	await sleep(1600);
	results.r2BackFallback = latestSvg(r2BackCtx);

	// M. Configuring the Back through a real settings echo: it renders its
	// OWN dual face (divider hook) while the press stays pinned to Back.
	const r2BackConfigured = { detailRole: "back", readingKey: keys[1].key, keyLayout: "dual", secondaryReadingKey: primary.key };
	send({ event: "didReceiveSettings", action: "com.lawrensen.hwinfo.reading", context: r2BackCtx, device: "devr2", payload: { settings: r2BackConfigured, coordinates: { column: 0, row: 0 }, isInMultiAction: false } });
	await sleep(900);
	results.r2BackDual = latestSvg(r2BackCtx);

	// S. HWiNFO loss and recovery under the configured Back.
	fake.stdin.write("freeze\n");
	await sleep(4200);
	results.r2BackFrozen = latestSvg(r2BackCtx);
	fake.stdin.write("alive\n");
	await sleep(3200);
	results.r2BackRecovered = latestSvg(r2BackCtx);

	// N. The configured Back press: exactly one previous-profile restore,
	// no stat write, no detail entry, and the release adds nothing.
	const writesBeforeR2Back = setSettings.filter((s) => s.context === r2BackCtx).length;
	const switchesBeforeR2Back = switches.length;
	send({ event: "keyDown", action: "com.lawrensen.hwinfo.reading", context: r2BackCtx, device: "devr2", payload: { settings: r2BackConfigured, coordinates: { column: 0, row: 0 } } });
	send({ event: "keyUp", action: "com.lawrensen.hwinfo.reading", context: r2BackCtx, device: "devr2", payload: { settings: r2BackConfigured, coordinates: { column: 0, row: 0 } } });
	await sleep(500);
	results.r2BackSwitch = switches.length > switchesBeforeR2Back ? switches.at(-1) : undefined;
	results.r2BackWrites = setSettings.filter((s) => s.context === r2BackCtx).length - writesBeforeR2Back;
	removeDetailSurface(send, "devr2", r2Cells);
	await sleep(300);

	// P. A malformed marker ("Back", wrong case) must keep the ordinary
	// press behavior: the stat cycles and no profile switches.
	const malSettings = { detailRole: "Back", readingKey: primary.key };
	appearOpener(send, "ctx-mal", "devr2", malSettings, { column: 3, row: 2 });
	await sleep(300);
	const switchesBeforeMal = switches.length;
	const writesBeforeMal = setSettings.filter((s) => s.context === "ctx-mal").length;
	await keyPress(send, "ctx-mal", "devr2", malSettings);
	await sleep(400);
	results.malformedCycled = setSettings.filter((s) => s.context === "ctx-mal" && s.payload?.statMode === "min").length === writesBeforeMal + 1;
	results.malformedSwitches = switches.length - switchesBeforeMal;
	send({ event: "willDisappear", action: "com.lawrensen.hwinfo.reading", context: "ctx-mal", device: "devr2", payload: { settings: malSettings, coordinates: { column: 3, row: 2 }, controller: "Keypad", isInMultiAction: false } });
	await sleep(200);

	// O. A COPIED marked action on an ordinary page (not 0,0, no managed
	// surface) keeps the Back role: press restores the previous profile.
	// Placed on devxl so devr2's leave debounce cannot swallow the hop.
	const copySettings = { detailRole: "back", readingKey: primary.key };
	appearOpener(send, "ctx-copy", "devxl", copySettings, { column: 5, row: 2 });
	await sleep(300);
	const switchesBeforeCopy = switches.length;
	const writesBeforeCopy = setSettings.filter((s) => s.context === "ctx-copy").length;
	await keyPress(send, "ctx-copy", "devxl", copySettings);
	await sleep(400);
	results.copySwitch = switches.length > switchesBeforeCopy ? switches.at(-1) : undefined;
	results.copyWrites = setSettings.filter((s) => s.context === "ctx-copy").length - writesBeforeCopy;
	send({ event: "willDisappear", action: "com.lawrensen.hwinfo.reading", context: "ctx-copy", device: "devxl", payload: { settings: copySettings, coordinates: { column: 5, row: 2 }, controller: "Keypad", isInMultiAction: false } });
	await sleep(200);

	// Q. Restart-shaped: the r2 surface appears with NO session state. The
	// generated Back renders the idle face and still gets the user out.
	// The pause clears devr2's leave debounce from leg N first.
	await sleep(1400);
	// Its own id space ("-q"): leg N's frames on the unsuffixed Back context
	// already read ">Back<" and would satisfy the idle-face read below.
	installDetailSurface(send, "devr2", r2Cells, "-q");
	await sleep(1700);
	const r2IdleBackCtx = slotCtx("devr2", r2Back.coord, "-q");
	results.r2IdleBack = latestSvg(r2IdleBackCtx);
	const switchesBeforeIdle = switches.length;
	send({ event: "keyDown", action: "com.lawrensen.hwinfo.reading", context: r2IdleBackCtx, device: "devr2", payload: { settings: { detailRole: "back" }, coordinates: { column: 0, row: 0 } } });
	send({ event: "keyUp", action: "com.lawrensen.hwinfo.reading", context: r2IdleBackCtx, device: "devr2", payload: { settings: { detailRole: "back" }, coordinates: { column: 0, row: 0 } } });
	await waitUntil(() => switches.length > switchesBeforeIdle, 500);
	results.r2IdleBackSwitch = switches.length > switchesBeforeIdle ? switches.at(-1) : undefined;
	removeDetailSurface(send, "devr2", r2Cells, "-q");
	await sleep(300);

	// R. Two devices on revision 2: devr2 and dev1 hold independent
	// sessions; leaving devr2 keeps dev1's session and its fallback face,
	// then dev1's own Back leaves with dev1's device id.
	appearOpener(send, "ctx-r2b", "devr2", r2Opener, { column: 2, row: 1 });
	appearOpener(send, "ctx-r2c", "dev1", r2Opener, { column: 2, row: 1 });
	await sleep(1600); // devr2's leave debounce from leg Q, then enter both
	await keyPress(send, "ctx-r2b", "devr2", r2Opener);
	await keyPress(send, "ctx-r2c", "dev1", r2Opener);
	await sleep(500);
	send({ event: "willDisappear", action: "com.lawrensen.hwinfo.reading", context: "ctx-r2b", device: "devr2", payload: { settings: r2Opener, coordinates: { column: 2, row: 1 }, controller: "Keypad", isInMultiAction: false } });
	send({ event: "willDisappear", action: "com.lawrensen.hwinfo.reading", context: "ctx-r2c", device: "dev1", payload: { settings: r2Opener, coordinates: { column: 2, row: 1 }, controller: "Keypad", isInMultiAction: false } });
	installDetailSurface(send, "devr2", r2Cells);
	installDetailSurface(send, "dev1", r2Cells, "-r2");
	await sleep(1600);
	send({ event: "keyDown", action: "com.lawrensen.hwinfo.reading", context: r2BackCtx, device: "devr2", payload: { settings: { detailRole: "back" }, coordinates: { column: 0, row: 0 } } });
	send({ event: "keyUp", action: "com.lawrensen.hwinfo.reading", context: r2BackCtx, device: "devr2", payload: { settings: { detailRole: "back" }, coordinates: { column: 0, row: 0 } } });
	await sleep(600);
	removeDetailSurface(send, "devr2", r2Cells);
	await sleep(900);
	const dev1BackCtx = slotCtx("dev1", r2Back.coord, "-r2");
	results.r2Dev1FaceAfter = latestSvg(dev1BackCtx);
	const switchesBeforeDev1 = switches.length;
	send({ event: "keyDown", action: "com.lawrensen.hwinfo.reading", context: dev1BackCtx, device: "dev1", payload: { settings: { detailRole: "back" }, coordinates: { column: 0, row: 0 } } });
	send({ event: "keyUp", action: "com.lawrensen.hwinfo.reading", context: dev1BackCtx, device: "dev1", payload: { settings: { detailRole: "back" }, coordinates: { column: 0, row: 0 } } });
	await waitUntil(() => switches.length > switchesBeforeDev1, 500);
	results.r2Dev1Switch = switches.length > switchesBeforeDev1 ? switches.at(-1) : undefined;
	removeDetailSurface(send, "dev1", r2Cells, "-r2");
	await sleep(300);
	// Ghost press for a context that never appeared: must be a silent no-op.
	send({ event: "keyDown", action: "com.lawrensen.hwinfo.reading", context: "ctx-ghost", device: "dev1", payload: { settings: { detailRole: "back" }, coordinates: { column: 4, row: 3 } } });
	send({ event: "keyUp", action: "com.lawrensen.hwinfo.reading", context: "ctx-ghost", device: "dev1", payload: { settings: { detailRole: "back" }, coordinates: { column: 4, row: 3 } } });
	await sleep(300);
	results.r2AllBackWrites = setSettings.filter((s) => s.context === r2BackCtx || s.context === dev1BackCtx).length;

	// T. Filter mode + the mirror Back, explicitly on, self-contained on its own
	// device: a glob-driven group opens, and with detailMirrorBack set the
	// reading slot on the OPENER'S OWN CELL renders the opener face with
	// the return mark, the readings flow around it (step shrinks, nothing
	// hides), and pressing that cell leaves exactly like the canonical
	// top-left Back.
	const fltCells = profileCells("profiles/detail-r3-standard");
	const fltOpener = { readingKey: primary.key, pressBehavior: "open-details", detailMode: "filter", detailFilter: "*", detailMirrorBack: true };
	appearOpener(send, "ctx-flt", "devflt", fltOpener, { column: 2, row: 1 });
	await sleep(300);
	const switchesBeforeFlt = switches.length;
	await keyPress(send, "ctx-flt", "devflt", fltOpener);
	await waitUntil(() => switches.length > switchesBeforeFlt, 500);
	results.fltSwitch = switches.at(-1);
	send({ event: "willDisappear", action: "com.lawrensen.hwinfo.reading", context: "ctx-flt", device: "devflt", payload: { settings: fltOpener, coordinates: { column: 2, row: 1 }, controller: "Keypad", isInMultiAction: false } });
	installDetailSurface(send, "devflt", fltCells);
	await sleep(1600);
	const fltMirrorCell = fltCells.find((c) => c.coord === "2,1");
	results.fltMirrorFace = latestSvg(slotCtx("devflt", "2,1"));
	results.fltTitleFace = latestSvg(slotCtx("devflt", cellOfRole(fltCells, "title").coord));
	results.fltSlot0Face = latestSvg(slotCtx("devflt", cellOfIndex(fltCells, 0).coord));
	const switchesBeforeMirror = switches.length;
	slotPress(send, "devflt", fltMirrorCell.coord, fltMirrorCell.settings);
	await waitUntil(() => switches.length > switchesBeforeMirror, 500);
	results.fltMirrorSwitch = switches.length > switchesBeforeMirror ? switches.at(-1) : undefined;
	removeDetailSurface(send, "devflt", fltCells);
	await sleep(300);

	// U. The mirror is the DEFAULT (1.6.0 flip): the same shape WITHOUT
	// detailMirrorBack puts the second Back on the opener's cell, pressing
	// it leaves like Back, and the canonical top-left Back still works.
	const defOpener = { readingKey: primary.key, pressBehavior: "open-details", detailMode: "filter", detailFilter: "*" };
	appearOpener(send, "ctx-def", "devdef", defOpener, { column: 2, row: 1 });
	await sleep(300);
	await keyPress(send, "ctx-def", "devdef", defOpener);
	await sleep(500);
	send({ event: "willDisappear", action: "com.lawrensen.hwinfo.reading", context: "ctx-def", device: "devdef", payload: { settings: defOpener, coordinates: { column: 2, row: 1 }, controller: "Keypad", isInMultiAction: false } });
	installDetailSurface(send, "devdef", fltCells);
	await sleep(1600);
	results.defOpenerCellFace = latestSvg(slotCtx("devdef", "2,1"));
	results.defBackFace = latestSvg(slotCtx("devdef", fltCells.find((c) => c.settings.detailRole === "back").coord));
	const defOpenerCell = fltCells.find((c) => c.coord === "2,1");
	const switchesBeforeDef = switches.length;
	slotPress(send, "devdef", defOpenerCell.coord, defOpenerCell.settings);
	await waitUntil(() => switches.length > switchesBeforeDef, 500);
	results.defCellPressSwitched = switches.length > switchesBeforeDef;
	results.defMirrorSwitch = switches.length > switchesBeforeDef ? switches.at(-1) : undefined;
	// The mirror press above LEFT the view, so this device is inside the
	// 1500 ms leave debounce (navigation.ts LEAVE_DEBOUNCE_MS): a second
	// leave inside it collapses into the first by design. Dwell past the
	// window, as leg G does, so the canonical Back below is a real press
	// and not a swallowed one.
	await sleep(1700);
	// The active-revision Back cell is a real Sensor Reading (detailRole),
	// not a hidden slot binding: press it as the reading action.
	const defBackCell = fltCells.find((c) => c.settings.detailRole === "back");
	const defBackCtx = slotCtx("devdef", defBackCell.coord);
	const [defBackCol, defBackRow] = defBackCell.coord.split(",").map(Number);
	const switchesBeforeDefBack = switches.length;
	send({ event: "keyDown", action: "com.lawrensen.hwinfo.reading", context: defBackCtx, device: "devdef", payload: { settings: defBackCell.settings, coordinates: { column: defBackCol, row: defBackRow } } });
	send({ event: "keyUp", action: "com.lawrensen.hwinfo.reading", context: defBackCtx, device: "devdef", payload: { settings: defBackCell.settings, coordinates: { column: defBackCol, row: defBackRow } } });
	await waitUntil(() => switches.length > switchesBeforeDefBack, 500);
	// Guarded: the mirror press just above now leaves too, and its switch
	// wears the same shape, so an unguarded at(-1) could pass on it.
	results.defBackSwitch = switches.length > switchesBeforeDefBack ? switches.at(-1) : undefined;
	removeDetailSurface(send, "devdef", fltCells);
	await sleep(300);

	// U2. Exactly false is the opt-out: the opener's cell stays an
	// ordinary reading slot and pressing it stays in the view; the
	// top-left Back is then the one way out. Same device as leg U, so the
	// surface takes a suffix: without it latestSvg could read leg U's
	// mirror frame off the identically named slot.
	const def2Opener = { readingKey: primary.key, pressBehavior: "open-details", detailMode: "filter", detailFilter: "*", detailMirrorBack: false };
	appearOpener(send, "ctx-def2", "devdef", def2Opener, { column: 2, row: 1 });
	await sleep(300);
	await keyPress(send, "ctx-def2", "devdef", def2Opener);
	await sleep(500);
	send({ event: "willDisappear", action: "com.lawrensen.hwinfo.reading", context: "ctx-def2", device: "devdef", payload: { settings: def2Opener, coordinates: { column: 2, row: 1 }, controller: "Keypad", isInMultiAction: false } });
	installDetailSurface(send, "devdef", fltCells, "-d2");
	await sleep(1600);
	results.def2OpenerCellFace = latestSvg(slotCtx("devdef", "2,1", "-d2"));
	const def2OpenerCell = fltCells.find((c) => c.coord === "2,1");
	const switchesBeforeDef2 = switches.length;
	slotPress(send, "devdef", def2OpenerCell.coord, def2OpenerCell.settings, "-d2");
	await sleep(400);
	results.def2CellPressSwitched = switches.length > switchesBeforeDef2;
	removeDetailSurface(send, "devdef", fltCells, "-d2");
	await sleep(300);

	// V. Dense tiles, two readings per tile (issue #5 follow-up). The fake
	// first gains four CONSTANT per-core voltages (min = max = avg), so
	// every face asserted below is parked: it cannot move on its own, and
	// a content assertion cannot pass by accident against broken code the
	// way a "did it redraw" check would. Filter "*" over the grown layout
	// is fan + volt + four cores = 6 readings; density 2 packs them onto
	// three dual tiles and the title counts READINGS.
	fake.stdin.write("cores\n");
	await sleep(2600);
	// The opener is itself a QUAD-layout key: a multi-reading key opening a
	// drill-down was always allowed by the code but never covered or
	// pressed anywhere until now.
	const den2Opener = { readingKey: primary.key, pressBehavior: "open-details", detailMode: "filter", detailFilter: "*", detailDensity: "2", keyLayout: "quad", secondaryReadingKey: keys[1].key, quadReadingKey3: keys[1].key };
	appearOpener(send, "ctx-den2", "devden2", den2Opener, { column: 2, row: 1 });
	await sleep(600);
	results.den2OpenerFace = latestSvg("ctx-den2");
	const switchesBeforeDen2 = switches.length;
	await keyPress(send, "ctx-den2", "devden2", den2Opener);
	await waitUntil(() => switches.length > switchesBeforeDen2, 500);
	results.den2Switch = switches.length > switchesBeforeDen2 ? switches.at(-1) : undefined;
	send({ event: "willDisappear", action: "com.lawrensen.hwinfo.reading", context: "ctx-den2", device: "devden2", payload: { settings: den2Opener, coordinates: { column: 2, row: 1 }, controller: "Keypad", isInMultiAction: false } });
	installDetailSurface(send, "devden2", fltCells);
	await sleep(1600);
	results.den2TitleFace = latestSvg(slotCtx("devden2", cellOfRole(fltCells, "title").coord));
	results.den2Slot0Face = latestSvg(slotCtx("devden2", cellOfIndex(fltCells, 0).coord));
	results.den2Slot1Face = latestSvg(slotCtx("devden2", cellOfIndex(fltCells, 1).coord));
	// One press on the tile cycles BOTH of its readings to MIN together.
	slotPress(send, "devden2", cellOfIndex(fltCells, 0).coord, cellOfIndex(fltCells, 0).settings);
	await sleep(900);
	results.den2Slot0Min = latestSvg(slotCtx("devden2", cellOfIndex(fltCells, 0).coord));
	const den2BackCell = fltCells.find((c) => c.settings.detailRole === "back");
	const den2BackCtx = slotCtx("devden2", den2BackCell.coord);
	const [den2BackCol, den2BackRow] = den2BackCell.coord.split(",").map(Number);
	send({ event: "keyDown", action: "com.lawrensen.hwinfo.reading", context: den2BackCtx, device: "devden2", payload: { settings: den2BackCell.settings, coordinates: { column: den2BackCol, row: den2BackRow } } });
	send({ event: "keyUp", action: "com.lawrensen.hwinfo.reading", context: den2BackCtx, device: "devden2", payload: { settings: den2BackCell.settings, coordinates: { column: den2BackCol, row: den2BackRow } } });
	await sleep(400);
	removeDetailSurface(send, "devden2", fltCells);
	await sleep(300);

	// W. Four per tile: the "*core*" glob gathers exactly the four VIDs on
	// ONE quad tile, whose micro-labels drop the shared "Core" token (the
	// live-machine failure was four cells all reading "GPU" with a constant
	// limit posing as a live temperature).
	const den4Opener = { readingKey: primary.key, pressBehavior: "open-details", detailMode: "filter", detailFilter: "*core*", detailDensity: "4" };
	appearOpener(send, "ctx-den4", "devden4", den4Opener, { column: 2, row: 1 });
	await sleep(300);
	const switchesBeforeDen4 = switches.length;
	await keyPress(send, "ctx-den4", "devden4", den4Opener);
	await waitUntil(() => switches.length > switchesBeforeDen4, 500);
	results.den4Switch = switches.length > switchesBeforeDen4 ? switches.at(-1) : undefined;
	send({ event: "willDisappear", action: "com.lawrensen.hwinfo.reading", context: "ctx-den4", device: "devden4", payload: { settings: den4Opener, coordinates: { column: 2, row: 1 }, controller: "Keypad", isInMultiAction: false } });
	installDetailSurface(send, "devden4", fltCells);
	await sleep(1600);
	results.den4TitleFace = latestSvg(slotCtx("devden4", cellOfRole(fltCells, "title").coord));
	results.den4Slot0Face = latestSvg(slotCtx("devden4", cellOfIndex(fltCells, 0).coord));
	const den4BackCtx = slotCtx("devden4", den2BackCell.coord);
	send({ event: "keyDown", action: "com.lawrensen.hwinfo.reading", context: den4BackCtx, device: "devden4", payload: { settings: den2BackCell.settings, coordinates: { column: den2BackCol, row: den2BackRow } } });
	send({ event: "keyUp", action: "com.lawrensen.hwinfo.reading", context: den4BackCtx, device: "devden4", payload: { settings: den2BackCell.settings, coordinates: { column: den2BackCol, row: den2BackRow } } });
	await sleep(400);
	removeDetailSurface(send, "devden4", fltCells);
	await sleep(300);

	// W1. A "|" union (issue #35): "core 3 | test fan" names the last row
	// first, and the view still lists HWiNFO's order: Test Fan (the second
	// row) on slot 0, Core 3 VID (the last) on slot 1, under 1-2 / 2, and
	// nothing on slot 2.
	const orOpener = { readingKey: primary.key, pressBehavior: "open-details", detailMode: "filter", detailFilter: "core 3 | test fan", detailMirrorBack: false };
	appearOpener(send, "ctx-or", "devor", orOpener, { column: 2, row: 1 });
	await sleep(300);
	const switchesBeforeOr = switches.length;
	await keyPress(send, "ctx-or", "devor", orOpener);
	await waitUntil(() => switches.length > switchesBeforeOr, 500);
	results.orSwitch = switches.length > switchesBeforeOr ? switches.at(-1) : undefined;
	send({ event: "willDisappear", action: "com.lawrensen.hwinfo.reading", context: "ctx-or", device: "devor", payload: { settings: orOpener, coordinates: { column: 2, row: 1 }, controller: "Keypad", isInMultiAction: false } });
	installDetailSurface(send, "devor", fltCells);
	await sleep(1600);
	results.orTitleFace = latestSvg(slotCtx("devor", cellOfRole(fltCells, "title").coord));
	results.orSlot0Face = latestSvg(slotCtx("devor", cellOfIndex(fltCells, 0).coord));
	results.orSlot1Face = latestSvg(slotCtx("devor", cellOfIndex(fltCells, 1).coord));
	results.orSlot2Face = latestSvg(slotCtx("devor", cellOfIndex(fltCells, 2).coord));
	const orBackCtx = slotCtx("devor", den2BackCell.coord);
	const switchesBeforeOrBack = switches.length;
	send({ event: "keyDown", action: "com.lawrensen.hwinfo.reading", context: orBackCtx, device: "devor", payload: { settings: den2BackCell.settings, coordinates: { column: den2BackCol, row: den2BackRow } } });
	send({ event: "keyUp", action: "com.lawrensen.hwinfo.reading", context: orBackCtx, device: "devor", payload: { settings: den2BackCell.settings, coordinates: { column: den2BackCol, row: den2BackRow } } });
	await waitUntil(() => switches.length > switchesBeforeOrBack, 500);
	results.orBackSwitch = switches.length > switchesBeforeOrBack ? switches.at(-1) : undefined;
	removeDetailSurface(send, "devor", fltCells);
	await sleep(300);

	// W2. Paging, forward and back, on a page smaller than the list. The
	// Stream Deck + bundle holds four reading slots and the six "*"
	// readings after "cores" take two pages. The opener sits on the
	// bundle's own Back cell (0,0), so no mirror slot is reserved and the
	// ranges stay literal: 1-4 / 6, then Next to 5-6 / 6 with slot 0
	// repainted to the fifth reading and slot 2 emptied, then Previous back
	// to 1-4 / 6 and the first reading. Every other leg's Next press lands
	// on a list that fits its page, which moves nothing.
	const pageCells = profileCells("profiles/detail-r3-plus");
	const pageOpener = { readingKey: primary.key, pressBehavior: "open-details", detailMode: "filter", detailFilter: "*" };
	const pageAt = { column: 0, row: 0 };
	send({ event: "willAppear", action: "com.lawrensen.hwinfo.reading", context: "ctx-page", device: "devpage", payload: { settings: pageOpener, coordinates: pageAt, controller: "Keypad", isInMultiAction: false } });
	await sleep(300);
	const switchesBeforePage = switches.length;
	send({ event: "keyDown", action: "com.lawrensen.hwinfo.reading", context: "ctx-page", device: "devpage", payload: { settings: pageOpener, coordinates: pageAt } });
	send({ event: "keyUp", action: "com.lawrensen.hwinfo.reading", context: "ctx-page", device: "devpage", payload: { settings: pageOpener, coordinates: pageAt } });
	await waitUntil(() => switches.length > switchesBeforePage, 500);
	results.pageSwitch = switches.length > switchesBeforePage ? switches.at(-1) : undefined;
	send({ event: "willDisappear", action: "com.lawrensen.hwinfo.reading", context: "ctx-page", device: "devpage", payload: { settings: pageOpener, coordinates: pageAt, controller: "Keypad", isInMultiAction: false } });
	installDetailSurface(send, "devpage", pageCells);
	await sleep(1600);
	const pageTitleCtx = slotCtx("devpage", cellOfRole(pageCells, "title").coord);
	const pageSlot0Ctx = slotCtx("devpage", cellOfIndex(pageCells, 0).coord);
	const pageSlot2Ctx = slotCtx("devpage", cellOfIndex(pageCells, 2).coord);
	results.pageTitle1 = latestSvg(pageTitleCtx);
	results.pageSlot0First = latestSvg(pageSlot0Ctx);
	// A second device on the SAME list, in its own bundle: dev1's eleven
	// slots hold all six readings (1-6 / 6), and paging the + must leave
	// dev1's page and its first reading exactly where they were. Navigation
	// state is per device, and this is the leg that proves it.
	const w2Dev1At = { column: 4, row: 2 };
	send({ event: "willAppear", action: "com.lawrensen.hwinfo.reading", context: "ctx-w2-dev1", device: "dev1", payload: { settings: pageOpener, coordinates: w2Dev1At, controller: "Keypad", isInMultiAction: false } });
	await sleep(300);
	const switchesBeforeW2Dev1 = switches.length;
	send({ event: "keyDown", action: "com.lawrensen.hwinfo.reading", context: "ctx-w2-dev1", device: "dev1", payload: { settings: pageOpener, coordinates: w2Dev1At } });
	send({ event: "keyUp", action: "com.lawrensen.hwinfo.reading", context: "ctx-w2-dev1", device: "dev1", payload: { settings: pageOpener, coordinates: w2Dev1At } });
	await waitUntil(() => switches.length > switchesBeforeW2Dev1, 500);
	results.w2Dev1Switch = switches.length > switchesBeforeW2Dev1 ? switches.at(-1) : undefined;
	send({ event: "willDisappear", action: "com.lawrensen.hwinfo.reading", context: "ctx-w2-dev1", device: "dev1", payload: { settings: pageOpener, coordinates: w2Dev1At, controller: "Keypad", isInMultiAction: false } });
	installDetailSurface(send, "dev1", standardCells, "-w");
	await sleep(1600);
	const w2Dev1TitleCtx = slotCtx("dev1", cellOfRole(standardCells, "title").coord, "-w");
	const w2Dev1Slot0Ctx = slotCtx("dev1", cellOfIndex(standardCells, 0).coord, "-w");
	results.w2Dev1Title1 = latestSvg(w2Dev1TitleCtx);
	results.w2Dev1Slot0First = latestSvg(w2Dev1Slot0Ctx);
	const pageNext = cellOfRole(pageCells, "next");
	const pagePrevious = cellOfRole(pageCells, "previous");
	slotPress(send, "devpage", pageNext.coord, pageNext.settings);
	await sleep(900);
	results.pageTitle2 = latestSvg(pageTitleCtx);
	results.pageSlot0Second = latestSvg(pageSlot0Ctx);
	results.pageSlot2Second = latestSvg(pageSlot2Ctx);
	// Outlast one poll tick (1 s) before reading dev1: a key repaints only
	// on a byte change, so a page shared across devices by mistake would
	// show on dev1 at its next tick, not inside the 900 ms above.
	await sleep(600);
	results.w2Dev1Title2 = latestSvg(w2Dev1TitleCtx);
	results.w2Dev1Slot0Second = latestSvg(w2Dev1Slot0Ctx);
	const switchesBeforeW2Dev1Back = switches.length;
	slotPress(send, "dev1", cellOfRole(standardCells, "back").coord, cellOfRole(standardCells, "back").settings, "-w");
	await waitUntil(() => switches.length > switchesBeforeW2Dev1Back, 500);
	results.w2Dev1BackSwitch = switches.length > switchesBeforeW2Dev1Back ? switches.at(-1) : undefined;
	removeDetailSurface(send, "dev1", standardCells, "-w");
	await sleep(300);
	slotPress(send, "devpage", pagePrevious.coord, pagePrevious.settings);
	await sleep(900);
	results.pageTitle3 = latestSvg(pageTitleCtx);
	results.pageSlot0Third = latestSvg(pageSlot0Ctx);
	const pageBackCell = pageCells.find((c) => c.settings.detailRole === "back");
	const [pageBackCol, pageBackRow] = pageBackCell.coord.split(",").map(Number);
	const switchesBeforePageBack = switches.length;
	send({ event: "keyDown", action: pageBackCell.uuid, context: slotCtx("devpage", pageBackCell.coord), device: "devpage", payload: { settings: pageBackCell.settings, coordinates: { column: pageBackCol, row: pageBackRow } } });
	send({ event: "keyUp", action: pageBackCell.uuid, context: slotCtx("devpage", pageBackCell.coord), device: "devpage", payload: { settings: pageBackCell.settings, coordinates: { column: pageBackCol, row: pageBackRow } } });
	await waitUntil(() => switches.length > switchesBeforePageBack, 500);
	results.pageBackSwitch = switches.length > switchesBeforePageBack ? switches.at(-1) : undefined;
	removeDetailSurface(send, "devpage", pageCells);
	await sleep(300);

	// X. Three per tile PLUS the mirror (explicitly on): the mirror still costs one
	// TILE (the readings flow around it), the first tile rows three
	// readings, and pressing the mirror cell leaves exactly like Back.
	const den3Opener = { readingKey: primary.key, pressBehavior: "open-details", detailMode: "filter", detailFilter: "*", detailDensity: "3", detailMirrorBack: true };
	appearOpener(send, "ctx-den3", "devden3", den3Opener, { column: 2, row: 1 });
	await sleep(300);
	await keyPress(send, "ctx-den3", "devden3", den3Opener);
	await sleep(500);
	send({ event: "willDisappear", action: "com.lawrensen.hwinfo.reading", context: "ctx-den3", device: "devden3", payload: { settings: den3Opener, coordinates: { column: 2, row: 1 }, controller: "Keypad", isInMultiAction: false } });
	installDetailSurface(send, "devden3", fltCells);
	await sleep(1600);
	results.den3TitleFace = latestSvg(slotCtx("devden3", cellOfRole(fltCells, "title").coord));
	results.den3Slot0Face = latestSvg(slotCtx("devden3", cellOfIndex(fltCells, 0).coord));
	results.den3MirrorFace = latestSvg(slotCtx("devden3", "2,1"));
	const den3MirrorCell = fltCells.find((c) => c.coord === "2,1");
	const switchesBeforeDen3 = switches.length;
	slotPress(send, "devden3", den3MirrorCell.coord, den3MirrorCell.settings);
	await waitUntil(() => switches.length > switchesBeforeDen3, 500);
	results.den3MirrorSwitch = switches.length > switchesBeforeDen3 ? switches.at(-1) : undefined;
	removeDetailSurface(send, "devden3", fltCells);
	await sleep(300);

	// Z. Hand-grouped custom tiles (issue #5 follow-up): a single with a
	// custom label, a dressed quad (identity color + custom micro-label),
	// and a trailing reading flowing at the default density, all on one
	// page. The readings are the CONSTANT ones, so every assertion is
	// against a face that cannot move on its own.
	appearOpener(send, "ctx-tree", "devgrp", {}, { column: 4, row: 2 });
	await sleep(600);
	send({ event: "propertyInspectorDidAppear", action: "com.lawrensen.hwinfo.reading", context: "ctx-tree", device: "devgrp" });
	send({ event: "sendToPlugin", action: "com.lawrensen.hwinfo.reading", context: "ctx-tree", payload: { event: "getSensorTree" } });
	await sleep(600);
	send({ event: "propertyInspectorDidDisappear", action: "com.lawrensen.hwinfo.reading", context: "ctx-tree", device: "devgrp" });
	send({ event: "willDisappear", action: "com.lawrensen.hwinfo.reading", context: "ctx-tree", device: "devgrp", payload: { settings: {}, coordinates: { column: 4, row: 2 }, controller: "Keypad", isInMultiAction: false } });
	const allReadings = (results.tree?.groups ?? []).flatMap((g) => g.readings.map((r) => ({ key: r.key, label: r.label })));
	const keyOf = (label) => allReadings.find((r) => r.label === label)?.key;
	const grpOpener = {
		readingKey: primary.key,
		pressBehavior: "open-details",
		detailMode: "custom",
		detailTitle: "Grouped bench",
		detailKeys: [keyOf("Test Fan"), keyOf("Test Volt"), keyOf("Core 0 VID"), keyOf("Core 1 VID"), keyOf("Core 2 VID"), keyOf("Core 3 VID")],
		detailTiles: [
			{ size: 1, labels: ["Fan spin"] },
			{ size: 4, labels: ["", "", "", "Dcell"], colors: ["#ABCDEF", null, null, null], cellLabels: true }
		]
	};
	results.grpKeysResolved = grpOpener.detailKeys.every((k) => typeof k === "string" && k !== "");
	appearOpener(send, "ctx-grp", "devgrp", grpOpener, { column: 2, row: 1 });
	await sleep(300);
	const switchesBeforeGrp = switches.length;
	await keyPress(send, "ctx-grp", "devgrp", grpOpener);
	await waitUntil(() => switches.length > switchesBeforeGrp, 500);
	results.grpSwitch = switches.length > switchesBeforeGrp ? switches.at(-1) : undefined;
	send({ event: "willDisappear", action: "com.lawrensen.hwinfo.reading", context: "ctx-grp", device: "devgrp", payload: { settings: grpOpener, coordinates: { column: 2, row: 1 }, controller: "Keypad", isInMultiAction: false } });
	installDetailSurface(send, "devgrp", fltCells);
	await sleep(1600);
	results.grpTitleFace = latestSvg(slotCtx("devgrp", cellOfRole(fltCells, "title").coord));
	results.grpSingleFace = latestSvg(slotCtx("devgrp", cellOfIndex(fltCells, 0).coord));
	results.grpQuadFace = latestSvg(slotCtx("devgrp", cellOfIndex(fltCells, 1).coord));
	results.grpTailFace = latestSvg(slotCtx("devgrp", cellOfIndex(fltCells, 2).coord));
	// One press on the dressed quad cycles ALL FOUR readings together.
	slotPress(send, "devgrp", cellOfIndex(fltCells, 1).coord, cellOfIndex(fltCells, 1).settings);
	await sleep(900);
	results.grpQuadMin = latestSvg(slotCtx("devgrp", cellOfIndex(fltCells, 1).coord));
	const grpBackCell = fltCells.find((c) => c.settings.detailRole === "back");
	const [grpBackCol, grpBackRow] = grpBackCell.coord.split(",").map(Number);
	send({ event: "keyDown", action: "com.lawrensen.hwinfo.reading", context: slotCtx("devgrp", grpBackCell.coord), device: "devgrp", payload: { settings: grpBackCell.settings, coordinates: { column: grpBackCol, row: grpBackRow } } });
	send({ event: "keyUp", action: "com.lawrensen.hwinfo.reading", context: slotCtx("devgrp", grpBackCell.coord), device: "devgrp", payload: { settings: grpBackCell.settings, coordinates: { column: grpBackCol, row: grpBackRow } } });
	await sleep(400);
	removeDetailSurface(send, "devgrp", fltCells);
	await sleep(300);

	// GP. The opener's own page layout (detailGaps, 7E): on the Stream Deck +
	// bundle (four reading slots) the opener keeps (3,0) empty on page one
	// only. Page one then holds three readings around the space (1-3 / 6),
	// the space draws the page's blank and its press does nothing, page two
	// holds the next three with no space (4-6 / 6), and Previous lands back
	// on page one. Its own device, so no earlier leg's frames are read.
	const gapCells = profileCells("profiles/detail-r3-plus");
	const gapOpener = { readingKey: primary.key, pressBehavior: "open-details", detailMode: "filter", detailFilter: "*", detailGaps: { plus: [[{ column: 3, row: 0 }]], standard: [[{ column: 2, row: 0 }]] } };
	const gapAt = { column: 0, row: 0 };
	send({ event: "willAppear", action: "com.lawrensen.hwinfo.reading", context: "ctx-gap", device: "devgap", payload: { settings: gapOpener, coordinates: gapAt, controller: "Keypad", isInMultiAction: false } });
	await sleep(300);
	const switchesBeforeGap = switches.length;
	send({ event: "keyDown", action: "com.lawrensen.hwinfo.reading", context: "ctx-gap", device: "devgap", payload: { settings: gapOpener, coordinates: gapAt } });
	send({ event: "keyUp", action: "com.lawrensen.hwinfo.reading", context: "ctx-gap", device: "devgap", payload: { settings: gapOpener, coordinates: gapAt } });
	await waitUntil(() => switches.length > switchesBeforeGap, 500);
	results.gapSwitch = switches.length > switchesBeforeGap ? switches.at(-1) : undefined;
	send({ event: "willDisappear", action: "com.lawrensen.hwinfo.reading", context: "ctx-gap", device: "devgap", payload: { settings: gapOpener, coordinates: gapAt, controller: "Keypad", isInMultiAction: false } });
	installDetailSurface(send, "devgap", gapCells);
	await sleep(1600);
	const gapTitleCtx = slotCtx("devgap", cellOfRole(gapCells, "title").coord);
	const gapSlotCtx = (index) => slotCtx("devgap", cellOfIndex(gapCells, index).coord);
	results.gapTitle1 = latestSvg(gapTitleCtx);
	results.gapPage1 = [0, 1, 2, 3].map((i) => latestSvg(gapSlotCtx(i)));
	const gapSlot = cellOfIndex(gapCells, 1);
	const gapFramesBefore = images.filter((i) => i.context === gapSlotCtx(1)).length;
	slotPress(send, "devgap", gapSlot.coord, gapSlot.settings);
	await sleep(700);
	results.gapPressFrames = images.filter((i) => i.context === gapSlotCtx(1)).length - gapFramesBefore;
	results.gapPressFace = latestSvg(gapSlotCtx(1));
	const gapNext = cellOfRole(gapCells, "next");
	slotPress(send, "devgap", gapNext.coord, gapNext.settings);
	await sleep(900);
	results.gapTitle2 = latestSvg(gapTitleCtx);
	results.gapPage2 = [0, 1, 2, 3].map((i) => latestSvg(gapSlotCtx(i)));
	const gapPrevious = cellOfRole(gapCells, "previous");
	slotPress(send, "devgap", gapPrevious.coord, gapPrevious.settings);
	await sleep(900);
	results.gapTitle3 = latestSvg(gapTitleCtx);
	results.gapSlot1Again = latestSvg(gapSlotCtx(1));
	results.gapWrites = setSettings.filter((s) => s.context === "ctx-gap" || s.context.startsWith("slot-devgap")).length;
	const gapBackCell = gapCells.find((c) => c.settings.detailRole === "back");
	const [gapBackCol, gapBackRow] = gapBackCell.coord.split(",").map(Number);
	const switchesBeforeGapBack = switches.length;
	send({ event: "keyDown", action: gapBackCell.uuid, context: slotCtx("devgap", gapBackCell.coord), device: "devgap", payload: { settings: gapBackCell.settings, coordinates: { column: gapBackCol, row: gapBackRow } } });
	send({ event: "keyUp", action: gapBackCell.uuid, context: slotCtx("devgap", gapBackCell.coord), device: "devgap", payload: { settings: gapBackCell.settings, coordinates: { column: gapBackCol, row: gapBackRow } } });
	await waitUntil(() => switches.length > switchesBeforeGapBack, 500);
	results.gapBackSwitch = switches.length > switchesBeforeGapBack ? switches.at(-1) : undefined;
	removeDetailSurface(send, "devgap", gapCells);
	await sleep(300);

	// SC. Keys placed by hand on the shared detail page, limited by
	// detailScope (7E). Three Sensor Reading keys take the place of three
	// slots: one limited to another sensor ("abcd:0") draws blank and its
	// press does nothing, one limited to this opener's sensor
	// ("f0001234:0", the fake's Test Source) is live and its press cycles
	// as always, and an unscoped one shows as before. Its panel learns the
	// page's source and its scope through a question that writes nothing;
	// the read-only page preview answers the same way. Through the switch
	// beat after Back the limited key stays blank.
	const scCells = profileCells("profiles/detail-r3-standard");
	const placedAt = ["4,2", "3,2", "2,2"];
	const scOpener = { readingKey: primary.key, pressBehavior: "open-details" };
	const placed = [
		{ context: "ctx-sc-other", coord: "4,2", settings: { readingKey: primary.key, detailScope: { sources: ["abcd:0"] } } },
		{ context: "ctx-sc-own", coord: "3,2", settings: { readingKey: primary.key, detailScope: { sources: ["f0001234:0"] } } },
		{ context: "ctx-sc-plain", coord: "2,2", settings: { readingKey: primary.key } }
	];
	appearOpener(send, "ctx-sc", "devsc", scOpener, { column: 2, row: 1 });
	await sleep(300);
	const switchesBeforeSc = switches.length;
	await keyPress(send, "ctx-sc", "devsc", scOpener);
	await waitUntil(() => switches.length > switchesBeforeSc, 500);
	results.scSwitch = switches.length > switchesBeforeSc ? switches.at(-1) : undefined;
	send({ event: "willDisappear", action: "com.lawrensen.hwinfo.reading", context: "ctx-sc", device: "devsc", payload: { settings: scOpener, coordinates: { column: 2, row: 1 }, controller: "Keypad", isInMultiAction: false } });
	for (const key of placed) {
		const [column, row] = key.coord.split(",").map(Number);
		send({ event: "willAppear", action: "com.lawrensen.hwinfo.reading", context: key.context, device: "devsc", payload: { settings: key.settings, coordinates: { column, row }, controller: "Keypad", isInMultiAction: false } });
	}
	installDetailSurface(send, "devsc", scCells.filter((c) => !placedAt.includes(c.coord)));
	await sleep(1600);
	results.scOtherFace = latestSvg("ctx-sc-other");
	results.scOwnFace = latestSvg("ctx-sc-own");
	results.scPlainFace = latestSvg("ctx-sc-plain");
	const scWrites = (context) => setSettings.filter((s) => s.context === context).length;
	const pressPlaced = async (key) => {
		const [column, row] = key.coord.split(",").map(Number);
		send({ event: "keyDown", action: "com.lawrensen.hwinfo.reading", context: key.context, device: "devsc", payload: { settings: key.settings, coordinates: { column, row } } });
		send({ event: "keyUp", action: "com.lawrensen.hwinfo.reading", context: key.context, device: "devsc", payload: { settings: key.settings, coordinates: { column, row } } });
		await sleep(500);
	};
	const switchesBeforeScPress = switches.length;
	const otherFramesBefore = images.filter((i) => i.context === "ctx-sc-other").length;
	await pressPlaced(placed[0]);
	results.scOtherPressWrites = scWrites("ctx-sc-other");
	results.scOtherPressFrames = images.filter((i) => i.context === "ctx-sc-other").length - otherFramesBefore;
	results.scOtherPressAlert = showAlerts.includes("ctx-sc-other");
	await pressPlaced(placed[1]);
	results.scOwnPressCycled = setSettings.some((s) => s.context === "ctx-sc-own" && s.payload?.statMode === "min");
	results.scPressSwitches = switches.length - switchesBeforeScPress;
	// The limited key's panel asks where it is; then the opener-less preview
	// question from the same panel. Neither writes.
	const piBefore = piMessages.length;
	const writesBeforePi = setSettings.length;
	send({ event: "propertyInspectorDidAppear", action: "com.lawrensen.hwinfo.reading", context: "ctx-sc-other", device: "devsc" });
	send({ event: "sendToPlugin", action: "com.lawrensen.hwinfo.reading", context: "ctx-sc-other", payload: { event: "getDetailScope" } });
	send({ event: "sendToPlugin", action: "com.lawrensen.hwinfo.reading", context: "ctx-sc-other", payload: { event: "getDetailPreview", draft: { readingKey: primary.key, detailMode: "filter", detailFilter: "*", detailGaps: { standard: [[{ column: 2, row: 0 }]] } }, page: 0 } });
	await waitUntil(() => piMessages.slice(piBefore).some((p) => p.event === "detailPreview"), 900);
	results.scScopeMsg = piMessages.slice(piBefore).filter((p) => p.event === "detailScope").at(-1);
	results.scPreviewMsg = piMessages.slice(piBefore).filter((p) => p.event === "detailPreview").at(-1);
	send({ event: "propertyInspectorDidDisappear", action: "com.lawrensen.hwinfo.reading", context: "ctx-sc-other", device: "devsc" });
	await sleep(200);
	results.scPiWrites = setSettings.length - writesBeforePi;
	const scBackCell = scCells.find((c) => c.settings.detailRole === "back");
	const [scBackCol, scBackRow] = scBackCell.coord.split(",").map(Number);
	const switchesBeforeScBack = switches.length;
	send({ event: "keyDown", action: scBackCell.uuid, context: slotCtx("devsc", scBackCell.coord), device: "devsc", payload: { settings: scBackCell.settings, coordinates: { column: scBackCol, row: scBackRow } } });
	send({ event: "keyUp", action: scBackCell.uuid, context: slotCtx("devsc", scBackCell.coord), device: "devsc", payload: { settings: scBackCell.settings, coordinates: { column: scBackCol, row: scBackRow } } });
	await waitUntil(() => switches.length > switchesBeforeScBack, 500);
	await sleep(200);
	results.scBackSwitch = switches.length > switchesBeforeScBack ? switches.at(-1) : undefined;
	results.scOtherAfterBack = latestSvg("ctx-sc-other");
	for (const key of placed) {
		const [column, row] = key.coord.split(",").map(Number);
		send({ event: "willDisappear", action: "com.lawrensen.hwinfo.reading", context: key.context, device: "devsc", payload: { settings: key.settings, coordinates: { column, row }, controller: "Keypad", isInMultiAction: false } });
	}
	removeDetailSurface(send, "devsc", scCells.filter((c) => !placedAt.includes(c.coord)));
	await sleep(300);

	// RC. A deck that goes away with its page open and comes back: every
	// sleep and wake, every USB reconnect. The app was seen to send neither
	// willDisappear nor a second willAppear for it, so the connect alone has to
	// bring the page back. Then the other ways back: with replayed appears,
	// left by hand, and on another page with the slots never reported gone. A
	// second deck keeps its own page open throughout. The openers sit on the
	// Back key's cell, the one cell of the page that holds no hidden slot.
	const rcSlots = r2Cells.filter((c) => c.uuid === "com.lawrensen.hwinfo.detail-slot");
	const rcOpener = { readingKey: primary.key, pressBehavior: "open-details", detailMode: "filter", detailFilter: "*" };
	const rcAt = { column: 0, row: 0 };
	const rcOpen = async (device) => {
		appearOpener(send, `ctx-${device}`, device, rcOpener, rcAt);
		await sleep(300);
		const before = switches.length;
		await keyPress(send, `ctx-${device}`, device, rcOpener);
		await waitUntil(() => switches.length > before, 500);
		send({ event: "willDisappear", action: "com.lawrensen.hwinfo.reading", context: `ctx-${device}`, device, payload: { settings: rcOpener, coordinates: rcAt, controller: "Keypad", isInMultiAction: false } });
		installDetailSurface(send, device, r2Cells);
		return switches.slice(before);
	};
	const rcAway = (device) => send({ event: "deviceDidDisconnect", device });
	const rcReturn = (device) => send({ event: "deviceDidConnect", device, deviceInfo: info.devices.find((d) => d.id === device) });
	/** What the page shows: slots drawn since `mark`, slots on the idle face,
	 * the title's range and the first tile's reading. */
	const rcPage = (device, mark = 0) => {
		const contexts = rcSlots.map((c) => slotCtx(device, c.coord));
		return {
			drawn: contexts.filter((context) => images.slice(mark).some((i) => i.context === context)).length,
			idle: contexts.filter((context) => (latestSvg(context) ?? "No detail").includes("No detail")).length,
			range: />(\d+-\d+ \/ \d+)</.exec(latestSvg(slotCtx(device, cellOfRole(r2Cells, "title").coord)) ?? "")?.[1],
			first: firstText(latestSvg(slotCtx(device, cellOfIndex(r2Cells, 0).coord)))
		};
	};
	/** The device's sessions as the support report lists them. */
	const rcSessions = async (device) => {
		const before = piMessages.length;
		send({ event: "sendToPlugin", action: "com.lawrensen.hwinfo.reading", context: "ctx-rc-panel", payload: { event: "getSupportReport" } });
		const reports = () => piMessages.slice(before).filter((p) => p.event === "supportReport");
		await waitUntil(() => reports().length > 0, 900);
		const id = createHash("sha256").update(device).digest("hex").slice(0, 12);
		return JSON.parse(reports().at(-1)?.report ?? "{}").detailNav?.filter((s) => s.device === id).map(({ pending, surfaceCount }) => ({ pending, surfaceCount }));
	};
	appearOpener(send, "ctx-rc-panel", "dev1", { readingKey: primary.key }, { column: 0, row: 0 });
	send({ event: "propertyInspectorDidAppear", action: "com.lawrensen.hwinfo.reading", context: "ctx-rc-panel", device: "dev1" });
	const rcLogged = pluginLog().length;
	await rcOpen("devrcb");
	await rcOpen("devrc");
	await sleep(1300);
	results.rcOpened = rcPage("devrc");
	let rcMark = images.length;
	rcAway("devrc");
	await sleep(2300); // two poll ticks: whatever draws on the absent deck has drawn
	results.rcAwayFrames = rcPage("devrc", rcMark).drawn;
	rcMark = images.length;
	rcReturn("devrc");
	await sleep(700);
	results.rcReturned = rcPage("devrc", rcMark);
	results.rcReturnedBack = latestSvg(slotCtx("devrc", r2Back.coord));
	results.rcLogLines = pluginLog().slice(rcLogged).split("\n").map((l) => /Device (?:dis)?connected: .*/.exec(l)?.[0]).filter((l) => l !== undefined);
	rcMark = images.length;
	rcAway("devrc");
	rcReturn("devrc");
	await sleep(700);
	results.rcReturnedTwice = rcPage("devrc", rcMark);
	results.rcOtherDeck = rcPage("devrcb");
	// With replayed appears: still one count per slot, so leaving by hand
	// (every slot gone, no Back) still ends the session.
	rcAway("devrc");
	rcReturn("devrc");
	installDetailSurface(send, "devrc", r2Cells);
	await sleep(400);
	results.rcReplayed = rcPage("devrc");
	results.rcReplayedSessions = await rcSessions("devrc");
	removeDetailSurface(send, "devrc", r2Cells);
	await sleep(3000); // past the 2.5 s the navigator waits for slots to come back
	results.rcLeftSessions = await rcSessions("devrc");
	results.rcOtherSessions = await rcSessions("devrcb");
	// Back on the opener's page, the slots never reported gone: the press
	// opens the page anew, and the slots the plugin still has registered count
	// in the new session (uncounted, it was dropped as unconfirmed 30 s later).
	await rcOpen("devrc");
	await sleep(1600);
	rcAway("devrc");
	rcReturn("devrc");
	results.rcAgainSwitches = await rcOpen("devrc");
	await sleep(700);
	results.rcAgain = rcPage("devrc");
	results.rcAgainSessions = await rcSessions("devrc");
	// Back on a page with a key where a slot stood: that is no detail page.
	// The key is limited to another sensor's detail pages and draws its reading
	// all the same, and the page nobody sees any more is let go.
	rcAway("devrc");
	rcReturn("devrc");
	const rcScoped = { readingKey: primary.key, detailScope: { sources: ["abcd:0"] } };
	appearOpener(send, "ctx-rc-scoped", "devrc", rcScoped, { column: 3, row: 1 });
	await sleep(300);
	results.rcScopedFace = latestSvg("ctx-rc-scoped");
	await sleep(2700);
	results.rcScopedSessions = await rcSessions("devrc");
	send({ event: "willDisappear", action: "com.lawrensen.hwinfo.reading", context: "ctx-rc-scoped", device: "devrc", payload: { settings: rcScoped, coordinates: { column: 3, row: 1 }, controller: "Keypad", isInMultiAction: false } });
	const switchesBeforeRcBack = switches.length;
	send({ event: "keyDown", action: r2Back.uuid, context: slotCtx("devrcb", r2Back.coord), device: "devrcb", payload: { settings: r2Back.settings, coordinates: rcAt } });
	send({ event: "keyUp", action: r2Back.uuid, context: slotCtx("devrcb", r2Back.coord), device: "devrcb", payload: { settings: r2Back.settings, coordinates: rcAt } });
	await waitUntil(() => switches.length > switchesBeforeRcBack, 500);
	for (const device of ["devrc", "devrcb"]) removeDetailSurface(send, device, r2Cells);
	send({ event: "propertyInspectorDidDisappear", action: "com.lawrensen.hwinfo.reading", context: "ctx-rc-panel", device: "dev1" });
	send({ event: "willDisappear", action: "com.lawrensen.hwinfo.reading", context: "ctx-rc-panel", device: "dev1", payload: { settings: { readingKey: primary.key }, coordinates: { column: 0, row: 0 }, controller: "Keypad", isInMultiAction: false } });
	await sleep(300);

	// Teardown: every action gone, the poller must idle, the process exit.
	for (const ctx of ["ctx-ped", "ctx-gone", "ctx-th"]) {
		const device = ctx === "ctx-ped" ? "devped" : "dev1";
		send({ event: "willDisappear", action: "com.lawrensen.hwinfo.reading", context: ctx, device, payload: { settings: {}, coordinates: { column: 0, row: 0 }, controller: "Keypad", isInMultiAction: false } });
	}
	await sleep(1200);
	const framesAtIdle = images.length;
	await sleep(2500);
	results.idleDelta = images.length - framesAtIdle;
	await finish();
}

async function finish() {
	if (finished) {
		return;
	}
	finished = true;

	check("legacy default press cycled to MIN via setSettings", results.legacyCycle === true);
	check("legacy press touched no profile", results.legacySwitches === 0);
	check("entry switched dev1 to the active-revision profile name", results.enterSwitch?.device === "dev1" && results.enterSwitch?.profile === "profiles/detail-r3-standard", JSON.stringify(results.enterSwitch));
	check("Back tile renders the opener's reading with the return mark", typeof results.backFace === "string" && results.backFace.includes("M33 119"), (results.backFace ?? "no frame").slice(0, 120));
	check("title tile shows the source range 1-1 / 1", typeof results.titleFace === "string" && results.titleFace.includes(">1-1 / 1<"), (results.titleFace ?? "no frame").slice(0, 160));
	check("reading slot 0 shows the source member live", typeof results.slot0Face === "string" && results.slot0Face.includes("<text"), (results.slot0Face ?? "no frame").slice(0, 120));
	check("slot 1 is an empty themed face (group has one member)", typeof results.slot1Face === "string" && !results.slot1Face.includes("<text"), (results.slot1Face ?? "no frame").slice(0, 100));
	check("detail slots never write settings", results.slotWrites === 0, `${results.slotWrites} writes`);
	check("slot press cycles its session stat to MIN", typeof results.slot0Min === "string" && results.slot0Min.includes(">MIN<"), (results.slot0Min ?? "no frame").slice(0, 120));
	check("layout growth re-resolves the source (range 1-2 / 2)", typeof results.titleAfterGrow === "string" && results.titleAfterGrow.includes(">1-2 / 2<"), (results.titleAfterGrow ?? "no frame").slice(0, 160));
	check("the grown reading fills slot 1", typeof results.slot1AfterGrow === "string" && results.slot1AfterGrow.includes("<text"), (results.slot1AfterGrow ?? "no frame").slice(0, 100));
	check("freeze degrades slots to the stale screen", typeof results.slotFrozen === "string" && results.slotFrozen.includes("Not updating"), (results.slotFrozen ?? "no frame").slice(0, 120));
	check("a replayed willAppear repaints the slot despite unchanged bytes", results.replayRepaint === true);
	check("Back keeps its return mark through the freeze", typeof results.backFrozen === "string" && results.backFrozen.includes("Not updating") && results.backFrozen.includes("M33 119"), (results.backFrozen ?? "no frame").slice(0, 140));
	check("recovery restores the live Back tile", typeof results.backRecovered === "string" && !results.backRecovered.includes("Not updating") && results.backRecovered.includes("M33 119"), (results.backRecovered ?? "no frame").slice(0, 120));
	check("Back emitted a previous-profile restore (no profile name)", results.backSwitch !== undefined && results.backSwitch.device === "dev1" && results.backSwitch.profile === undefined, JSON.stringify(results.backSwitch));
	check("a stateless surface shows the idle tiles", typeof results.idleSlotFace === "string" && results.idleSlotFace.includes("No detail"), (results.idleSlotFace ?? "no frame").slice(0, 120));
	check("the stateless Back tile stays a Back affordance", typeof results.idleBackFace === "string" && results.idleBackFace.includes(">Back<"), (results.idleBackFace ?? "no frame").slice(0, 120));
	check("stateless Back still restores the previous profile", results.idleBackSwitch !== undefined && results.idleBackSwitch.profile === undefined, JSON.stringify(results.idleBackSwitch));
	check("unsupported device alerts without switching", results.pedAlerted === true && results.refusalSwitches === 0);
	check("an unresolvable primary alerts without switching", results.goneAlerted === true);
	check("tap cycles exactly once", results.tapCycled === true);
	check("hold enters details exactly once", results.holdSwitched !== undefined && results.holdSwitched.profile === "profiles/detail-r3-standard", JSON.stringify(results.holdSwitched));
	check("the release after a hold writes nothing (no ghost cycle)", results.holdGhostWrites === 0, `${results.holdGhostWrites} writes`);
	check("the + XL entered its own bundle", results.xlSwitch?.device === "devxl" && results.xlSwitch?.profile === "profiles/detail-r3-plus-xl", JSON.stringify(results.xlSwitch));
	check("the + XL title tile rendered", typeof results.xlTitle === "string" && results.xlTitle.includes("<text"));
	check("two devices page independently: dev1 entered the same list on its own bundle", results.w2Dev1Switch?.device === "dev1" && typeof results.w2Dev1Title1 === "string" && results.w2Dev1Title1.includes(">1-6 / 6<"), `${JSON.stringify(results.w2Dev1Switch)} ${(results.w2Dev1Title1 ?? "no frame").slice(0, 120)}`);
	check("two devices page independently: the + moved to 5-6 / 6 and dev1 stayed on 1-6 / 6 with its first reading", typeof results.pageTitle2 === "string" && results.pageTitle2.includes(">5-6 / 6<") && typeof results.w2Dev1Title2 === "string" && results.w2Dev1Title2.includes(">1-6 / 6<") && firstText(results.w2Dev1Slot0Second) !== undefined && firstText(results.w2Dev1Slot0Second) === firstText(results.w2Dev1Slot0First) && firstText(results.w2Dev1Slot0Second) !== firstText(results.pageSlot0Second), `dev1 title ${(results.w2Dev1Title2 ?? "no frame").slice(0, 100)}; dev1 slot 0 ${firstText(results.w2Dev1Slot0First)} -> ${firstText(results.w2Dev1Slot0Second)}; + slot 0 ${firstText(results.pageSlot0Second)}`);
	check("two devices page independently: dev1's own Back left with its device id", results.w2Dev1BackSwitch?.device === "dev1" && results.w2Dev1BackSwitch?.profile === undefined, JSON.stringify(results.w2Dev1BackSwitch));
	check("a 10x10 Virtual Stream Deck enters as a guest of the + XL keypad", results.vsdSwitch?.device === "devvsd" && results.vsdSwitch?.profile === "profiles/detail-r3-plus-xl", JSON.stringify(results.vsdSwitch));

	// Revision-2 configurable Back (the generated Sensor Reading cell)
	check("r2 entry switched devr2 to the active-revision profile name", results.r2Switch?.device === "devr2" && results.r2Switch?.profile === "profiles/detail-r3-standard", JSON.stringify(results.r2Switch));
	check("the generated Back cell reached SensorReadingAction and rendered the opener fallback", typeof results.r2BackFallback === "string" && results.r2BackFallback.includes("M33 119") && results.r2BackFallback.includes(results.r2OpenerLabel), (results.r2BackFallback ?? "no frame").slice(0, 160));
	check("a configured Back renders its own dual face with the divider hook", typeof results.r2BackDual === "string" && results.r2BackDual.includes("M33 66"), (results.r2BackDual ?? "no frame").slice(0, 160));
	check("HWiNFO loss keeps the configured Back on the status screen with the hook", typeof results.r2BackFrozen === "string" && results.r2BackFrozen.includes("Not updating") && results.r2BackFrozen.includes("M33 119"), (results.r2BackFrozen ?? "no frame").slice(0, 160));
	check("recovery restores the configured Back face", typeof results.r2BackRecovered === "string" && results.r2BackRecovered.includes("M33 66") && !results.r2BackRecovered.includes("Not updating"), (results.r2BackRecovered ?? "no frame").slice(0, 160));
	check("pressing the configured Back restored the previous profile (name omitted)", results.r2BackSwitch !== undefined && results.r2BackSwitch.device === "devr2" && results.r2BackSwitch.profile === undefined, JSON.stringify(results.r2BackSwitch));
	check("the Back press wrote no settings and cycled no stat", results.r2BackWrites === 0, `${results.r2BackWrites} writes`);
	check("a malformed marker keeps ordinary behavior (stat cycled, no switch)", results.malformedCycled === true && results.malformedSwitches === 0, `cycled=${results.malformedCycled} switches=${results.malformedSwitches}`);
	check("a copied marked action still acts as Back on an ordinary page", results.copySwitch !== undefined && results.copySwitch.profile === undefined && results.copyWrites === 0, JSON.stringify({ sw: results.copySwitch, writes: results.copyWrites }));
	check("a restart-shaped r2 surface shows the idle Back face", typeof results.r2IdleBack === "string" && results.r2IdleBack.includes(">Back<"), (results.r2IdleBack ?? "no frame").slice(0, 120));
	check("the stateless r2 Back still restores the previous profile", results.r2IdleBackSwitch !== undefined && results.r2IdleBackSwitch.profile === undefined, JSON.stringify(results.r2IdleBackSwitch));
	check("two devices: leaving devr2 kept dev1's session and fallback face", typeof results.r2Dev1FaceAfter === "string" && results.r2Dev1FaceAfter.includes("M33 119") && !results.r2Dev1FaceAfter.includes(">Back<"), (results.r2Dev1FaceAfter ?? "no frame").slice(0, 140));
	check("two devices: dev1's own Back then left with its device id", results.r2Dev1Switch !== undefined && results.r2Dev1Switch.device === "dev1" && results.r2Dev1Switch.profile === undefined, JSON.stringify(results.r2Dev1Switch));
	check("no r2 Back context ever received a setSettings write", results.r2AllBackWrites === 0, `${results.r2AllBackWrites} writes`);

	check("a just-left surface goes black through the switch beat (no idle wall)", typeof results.leftSlotFace === "string" && !results.leftSlotFace.includes("<text") && results.leftSlotFace.includes("#000000") && typeof results.leftTitleFace === "string" && !results.leftTitleFace.includes("<text"), (results.leftSlotFace ?? "no frame").slice(0, 120));
	check("the way out keeps its face while leaving", typeof results.leftBackFace === "string" && results.leftBackFace.includes(">Back<"), (results.leftBackFace ?? "no frame").slice(0, 120));
	check("filter entry switched devflt to the active-revision profile", results.fltSwitch?.device === "devflt" && results.fltSwitch?.profile === "profiles/detail-r3-standard", JSON.stringify(results.fltSwitch));
	check("the mirror Back rides the opener's own cell with the return mark", typeof results.fltMirrorFace === "string" && results.fltMirrorFace.includes("M33 119"), (results.fltMirrorFace ?? "no frame").slice(0, 140));
	check("filter title shows the glob range 1-2 / 2", typeof results.fltTitleFace === "string" && results.fltTitleFace.includes(">1-2 / 2<"), (results.fltTitleFace ?? "no frame").slice(0, 160));
	check("readings flow around the mirror (slot 0 stays live)", typeof results.fltSlot0Face === "string" && results.fltSlot0Face.includes("<text"), (results.fltSlot0Face ?? "no frame").slice(0, 100));
	check("pressing the mirror cell left the view (restore, name omitted)", results.fltMirrorSwitch !== undefined && results.fltMirrorSwitch.device === "devflt" && results.fltMirrorSwitch.profile === undefined, JSON.stringify(results.fltMirrorSwitch));
	check("the default puts the mirror Back on the opener's cell", typeof results.defOpenerCellFace === "string" && results.defOpenerCellFace.includes("M33 119"), (results.defOpenerCellFace ?? "no frame").slice(0, 140));
	check("the canonical Back on that live surface still wears the mark", typeof results.defBackFace === "string" && results.defBackFace.includes("M33 119"), (results.defBackFace ?? "no frame").slice(0, 140));
	check("the default mirror leaves the view on press", results.defCellPressSwitched === true, JSON.stringify(results.defCellPressSwitched));
	check("the default mirror press restored (name omitted)", results.defMirrorSwitch !== undefined && results.defMirrorSwitch.device === "devdef" && results.defMirrorSwitch.profile === undefined, JSON.stringify(results.defMirrorSwitch));
	check("the canonical Back still leaves with the mirror present (restore, name omitted)", results.defBackSwitch !== undefined && results.defBackSwitch.device === "devdef" && results.defBackSwitch.profile === undefined, JSON.stringify(results.defBackSwitch));
	check("exactly false keeps the opener's cell an ordinary reading slot", typeof results.def2OpenerCellFace === "string" && !results.def2OpenerCellFace.includes("M33 119"), (results.def2OpenerCellFace ?? "no frame").slice(0, 140));
	check("exactly false: pressing that cell stays in the view", results.def2CellPressSwitched === false, JSON.stringify(results.def2CellPressSwitched));

	// Dense tiles (readings per tile). Every asserted face is CONSTANT by
	// construction (the fake's fan, volt and core readings never move).
	// A quad micro-label: the 700-weight text centered over a cell's top line.
	const microLabelsOf = (svg) => (typeof svg === "string" ? [...svg.matchAll(/<text x="(?:36|108)" y="(?:20|92)" text-anchor="middle" [^>]*font-weight="700" fill="#[0-9A-Fa-f]{6}">([^<]*)</g)].map((m) => m[1]) : []);
	check(
		"the opener itself renders as a quad key (multi-reading opener)",
		typeof results.den2OpenerFace === "string" && results.den2OpenerFace.includes('<rect x="71" y="12" width="2" height="120"'),
		(results.den2OpenerFace ?? "no frame").slice(0, 160)
	);
	check("a multi-reading opener's press still entered the class profile", results.den2Switch?.device === "devden2" && results.den2Switch?.profile === "profiles/detail-r3-standard", JSON.stringify(results.den2Switch));
	check("density 2 title counts READINGS (1-6 / 6)", typeof results.den2TitleFace === "string" && results.den2TitleFace.includes(">1-6 / 6<"), (results.den2TitleFace ?? "no frame").slice(0, 160));
	check(
		"density 2 tile 0 rows fan and volt together (constant values)",
		typeof results.den2Slot0Face === "string" && results.den2Slot0Face.includes(">Test Fan<") && results.den2Slot0Face.includes(">Test Volt<") && results.den2Slot0Face.includes(">1200<") && results.den2Slot0Face.includes(">12.1<"),
		(results.den2Slot0Face ?? "no frame").slice(0, 200)
	);
	check(
		"density 2 tile 1 carries the next chunk (Core 0 + Core 1)",
		typeof results.den2Slot1Face === "string" && results.den2Slot1Face.includes(">Core 0 VID<") && results.den2Slot1Face.includes(">Core 1 VID<") && results.den2Slot1Face.includes(">1.05<") && results.den2Slot1Face.includes(">1.15<"),
		(results.den2Slot1Face ?? "no frame").slice(0, 200)
	);
	check(
		"one press cycles the WHOLE tile to MIN (both min values, one badge)",
		typeof results.den2Slot0Min === "string" && results.den2Slot0Min.includes(">800<") && results.den2Slot0Min.includes(">11.9<") && (results.den2Slot0Min.match(/>MIN</g) ?? []).length === 1,
		(results.den2Slot0Min ?? "no frame").slice(0, 200)
	);
	check("paging: the Stream Deck + entered its own bundle", results.pageSwitch?.device === "devpage" && results.pageSwitch?.profile === "profiles/detail-r3-plus", JSON.stringify(results.pageSwitch));
	check("paging: page one reads 1-4 / 6", typeof results.pageTitle1 === "string" && results.pageTitle1.includes(">1-4 / 6<"), (results.pageTitle1 ?? "no frame").slice(0, 160));
	check("paging: Next moves the title to 5-6 / 6", typeof results.pageTitle2 === "string" && results.pageTitle2.includes(">5-6 / 6<"), (results.pageTitle2 ?? "no frame").slice(0, 160));
	check(
		"paging: Next repainted slot 0 with the fifth reading",
		typeof results.pageSlot0Second === "string" && results.pageSlot0Second !== results.pageSlot0First && results.pageSlot0Second.includes("VID"),
		(results.pageSlot0Second ?? "no frame").slice(0, 160)
	);
	check("paging: the slot past the list is empty on page two", typeof results.pageSlot2Second === "string" && !results.pageSlot2Second.includes("<text"), (results.pageSlot2Second ?? "no frame").slice(0, 160));
	check(
		"paging: Previous returns to 1-4 / 6 and the first reading",
		typeof results.pageTitle3 === "string" && results.pageTitle3.includes(">1-4 / 6<") && typeof results.pageSlot0Third === "string" && results.pageSlot0Third.includes(">Test Fan<"),
		(results.pageTitle3 ?? "no frame").slice(0, 160)
	);
	check("paging: Back left the paged view", results.pageBackSwitch?.device === "devpage" && results.pageBackSwitch?.profile === undefined, JSON.stringify(results.pageBackSwitch));
	check("density 4 entry switched devden4 to the class profile", results.den4Switch?.device === "devden4" && results.den4Switch?.profile === "profiles/detail-r3-standard", JSON.stringify(results.den4Switch));
	check("density 4 title counts the four matches (1-4 / 4)", typeof results.den4TitleFace === "string" && results.den4TitleFace.includes(">1-4 / 4<"), (results.den4TitleFace ?? "no frame").slice(0, 160));
	check(
		"density 4 quad drops the shared Core token: micro-labels 0/1/2/3",
		JSON.stringify(microLabelsOf(results.den4Slot0Face)) === JSON.stringify(["0", "1", "2", "3"]),
		JSON.stringify(microLabelsOf(results.den4Slot0Face))
	);
	check(
		"density 4 quad shows the four constant voltages",
		typeof results.den4Slot0Face === "string" && [">1.05<", ">1.15<", ">1.25<", ">1.35<"].every((v) => results.den4Slot0Face.includes(v)),
		(results.den4Slot0Face ?? "no frame").slice(0, 200)
	);
	check("a | union entry switched devor to the class profile", results.orSwitch?.device === "devor" && results.orSwitch?.profile === "profiles/detail-r3-standard", JSON.stringify(results.orSwitch));
	check("a | union title counts both patterns' readings (1-2 / 2)", typeof results.orTitleFace === "string" && results.orTitleFace.includes(">1-2 / 2<"), (results.orTitleFace ?? "no frame").slice(0, 160));
	check(
		"a | union keeps HWiNFO's order, not the typed order: Test Fan, then Core 3 VID, then nothing",
		typeof results.orSlot0Face === "string" && results.orSlot0Face.includes(">Test Fan<") && results.orSlot0Face.includes(">1200<") &&
			typeof results.orSlot1Face === "string" && /Core 3 VID/.test(results.orSlot1Face) && results.orSlot1Face.includes(">1.35<") &&
			typeof results.orSlot2Face === "string" && !results.orSlot2Face.includes("<text"),
		`${(results.orSlot0Face ?? "no frame").slice(0, 120)} | ${(results.orSlot1Face ?? "no frame").slice(0, 120)}`
	);
	check("a | union: Back left the view", results.orBackSwitch?.device === "devor" && results.orBackSwitch?.profile === undefined, JSON.stringify(results.orBackSwitch));
	check("density 3 + mirror keeps the READING count honest (1-6 / 6)", typeof results.den3TitleFace === "string" && results.den3TitleFace.includes(">1-6 / 6<"), (results.den3TitleFace ?? "no frame").slice(0, 160));
	check(
		// The three CONSTANT row values plus both separators prove three
		// readings on one tile; labels are free to ellipsize (the triple
		// ladder's own tests lock that behavior).
		"density 3 tile 0 rows three readings around the mirror",
		typeof results.den3Slot0Face === "string" &&
			[">1200<", ">12.1<", ">1.05<"].every((v) => results.den3Slot0Face.includes(v)) &&
			(results.den3Slot0Face.match(/<rect x="12" y="(?:47|95)" width="120" height="2"/g) ?? []).length === 2,
		(results.den3Slot0Face ?? "no frame").slice(0, 300)
	);
	check("the mirror rides the opener's cell at density 3 (return mark)", typeof results.den3MirrorFace === "string" && results.den3MirrorFace.includes("M33 119"), (results.den3MirrorFace ?? "no frame").slice(0, 140));
	check("pressing the dense mirror leaves (restore, name omitted)", results.den3MirrorSwitch !== undefined && results.den3MirrorSwitch.device === "devden3" && results.den3MirrorSwitch.profile === undefined, JSON.stringify(results.den3MirrorSwitch));

	// Hand-grouped custom tiles.
	check("grouping leg resolved every constant reading key", results.grpKeysResolved === true);
	check("grouped entry switched devgrp to the class profile", results.grpSwitch?.device === "devgrp" && results.grpSwitch?.profile === "profiles/detail-r3-standard", JSON.stringify(results.grpSwitch));
	check("grouped title counts readings across mixed tiles (1-6 / 6)", typeof results.grpTitleFace === "string" && results.grpTitleFace.includes(">1-6 / 6<"), (results.grpTitleFace ?? "no frame").slice(0, 160));
	check(
		"tile one is a SINGLE wearing its custom label",
		typeof results.grpSingleFace === "string" && results.grpSingleFace.includes(">Fan spin<") && results.grpSingleFace.includes(">1200<") && !results.grpSingleFace.includes(">Test Fan<"),
		(results.grpSingleFace ?? "no frame").slice(0, 200)
	);
	check(
		"tile two is a QUAD dressed per cell (identity color + custom micro)",
		typeof results.grpQuadFace === "string" && results.grpQuadFace.includes('fill="#ABCDEF">TEST<') && results.grpQuadFace.includes(">DCEL<") && results.grpQuadFace.includes(">12.1<"),
		(results.grpQuadFace ?? "no frame").slice(0, 240)
	);
	check(
		"the trailing reading flows on as a default single",
		typeof results.grpTailFace === "string" && /Core 3 VID/.test(results.grpTailFace) && results.grpTailFace.includes(">1.35<"),
		(results.grpTailFace ?? "no frame").slice(0, 200)
	);
	check(
		"one press cycles the dressed quad's four readings together",
		typeof results.grpQuadMin === "string" && results.grpQuadMin.includes(">11.9<") && (results.grpQuadMin.match(/>MIN</g) ?? []).length === 1,
		(results.grpQuadMin ?? "no frame").slice(0, 240)
	);

	// Opener page layout (detailGaps) and scoped placed keys (detailScope).
	const hasText = (svg) => typeof svg === "string" && svg.includes("<text");
	const blankFace = (svg) => typeof svg === "string" && svg.length > 0 && !svg.includes("<text");
	check("page layout: the + entered its own bundle", results.gapSwitch?.device === "devgap" && results.gapSwitch?.profile === "profiles/detail-r3-plus", JSON.stringify(results.gapSwitch));
	check(
		"page layout: page one holds three readings around the kept-empty cell (1-3 / 6)",
		typeof results.gapTitle1 === "string" && results.gapTitle1.includes(">1-3 / 6<") && hasText(results.gapPage1?.[0]) && blankFace(results.gapPage1?.[1]) && hasText(results.gapPage1?.[2]) && hasText(results.gapPage1?.[3]),
		`${(results.gapTitle1 ?? "no frame").slice(0, 120)} | ${(results.gapPage1 ?? []).map((f) => firstText(f) ?? "(blank)").join(", ")}`
	);
	check("page layout: the kept-empty cell is the same blank as a tile past the list end", blankFace(results.gapPage1?.[1]) && results.gapPage1?.[1] === results.gapPage2?.[3]);
	check("page layout: a press on the kept-empty cell does nothing", results.gapPressFrames === 0 && results.gapPressFace === results.gapPage1?.[1], `${results.gapPressFrames} new frames`);
	check(
		"page layout: page two holds the next three with no space (4-6 / 6)",
		typeof results.gapTitle2 === "string" && results.gapTitle2.includes(">4-6 / 6<") && hasText(results.gapPage2?.[0]) && hasText(results.gapPage2?.[1]) && hasText(results.gapPage2?.[2]) && blankFace(results.gapPage2?.[3]),
		`${(results.gapTitle2 ?? "no frame").slice(0, 120)} | ${(results.gapPage2 ?? []).map((f) => firstText(f) ?? "(blank)").join(", ")}`
	);
	check("page layout: Previous lands back on page one and its kept-empty cell", typeof results.gapTitle3 === "string" && results.gapTitle3.includes(">1-3 / 6<") && results.gapSlot1Again === results.gapPage1?.[1], (results.gapTitle3 ?? "no frame").slice(0, 120));
	check("page layout: nothing writes settings", results.gapWrites === 0, `${results.gapWrites} writes`);
	check("page layout: Back restores the previous profile", results.gapBackSwitch?.device === "devgap" && results.gapBackSwitch?.profile === undefined, JSON.stringify(results.gapBackSwitch));
	check("scoped keys: the opener entered its bundle", results.scSwitch?.device === "devsc" && results.scSwitch?.profile === "profiles/detail-r3-standard", JSON.stringify(results.scSwitch));
	check("scoped keys: a key limited to another sensor draws blank on this sensor's page", blankFace(results.scOtherFace), (results.scOtherFace ?? "no frame").slice(0, 120));
	check("scoped keys: its press writes nothing, opens nothing and repaints nothing", results.scOtherPressWrites === 0 && results.scOtherPressAlert === false && results.scOtherPressFrames === 0, `${results.scOtherPressWrites} writes, ${results.scOtherPressFrames} frames`);
	check("scoped keys: a key limited to this sensor is live, and its press cycles as always", hasText(results.scOwnFace) && results.scOwnPressCycled === true, (results.scOwnFace ?? "no frame").slice(0, 120));
	check("scoped keys: an unscoped placed key shows on every detail page", hasText(results.scPlainFace), (results.scPlainFace ?? "no frame").slice(0, 120));
	check("scoped keys: placed key presses never switch profiles", results.scPressSwitches === 0, `${results.scPressSwitches} switches`);
	check(
		"scoped keys: the panel learns the page's sensor and the key's scope, a sensor that left said to be absent",
		results.scScopeMsg?.onDetailPage === true && results.scScopeMsg?.opener?.id === "f0001234:0" && results.scScopeMsg?.opener?.name === "Test Source" && JSON.stringify(results.scScopeMsg?.sources) === JSON.stringify([{ id: "abcd:0", name: null, state: "absent" }]),
		JSON.stringify(results.scScopeMsg)
	);
	check(
		"scoped keys: the read-only page preview shows the kept-empty cell",
		results.scPreviewMsg?.supported === true && results.scPreviewMsg?.bundle === "standard" && results.scPreviewMsg?.cells?.[0]?.kind === "gap" && results.scPreviewMsg?.cells?.[0]?.column === 2 && results.scPreviewMsg?.cells?.[0]?.row === 0,
		JSON.stringify(results.scPreviewMsg)?.slice(0, 200)
	);
	check("scoped keys: the panel's questions write nothing", results.scPiWrites === 0, `${results.scPiWrites} writes`);
	check("scoped keys: Back leaves, and the limited key stays blank through the beat", results.scBackSwitch?.device === "devsc" && results.scBackSwitch?.profile === undefined && blankFace(results.scOtherAfterBack), JSON.stringify(results.scBackSwitch));

	// A deck that goes away with its page open (RC). Fourteen slots, six
	// readings, and the first of them is Test Fan before and after.
	const rcLive = (page) => page?.idle === 0 && page?.range === "1-6 / 6" && page?.first === "Test Fan";
	check("reconnect: the page is open before the deck goes away", rcLive(results.rcOpened) && results.rcOpened.drawn === 14, JSON.stringify(results.rcOpened));
	check("reconnect: nothing is drawn on the deck while it is away", results.rcAwayFrames === 0, `${results.rcAwayFrames} slots drawn`);
	check("reconnect: with no replayed appear, every slot of the open page draws again at once", rcLive(results.rcReturned) && results.rcReturned.drawn === 14, JSON.stringify(results.rcReturned));
	check("reconnect: the log says when the deck left and when it came back, naming it the same way", JSON.stringify(results.rcLogLines) === JSON.stringify(['Device disconnected: "Harness Deck K" (StreamDeck, 5x3)', 'Device connected: "Harness Deck K" (StreamDeck, 5x3)']), JSON.stringify(results.rcLogLines));
	check("reconnect: the Back tile still shows the opener's reading", typeof results.rcReturnedBack === "string" && results.rcReturnedBack.includes("M33 119") && !results.rcReturnedBack.includes(">Back<"), (results.rcReturnedBack ?? "no frame").slice(0, 120));
	check("reconnect: a second time in a row too", rcLive(results.rcReturnedTwice) && results.rcReturnedTwice.drawn === 14, JSON.stringify(results.rcReturnedTwice));
	check("reconnect: the other deck's page never changed", rcLive(results.rcOtherDeck), JSON.stringify(results.rcOtherDeck));
	const rcOne = JSON.stringify([{ pending: false, surfaceCount: 14 }]);
	check("reconnect: replayed appears keep the page and count each slot once", rcLive(results.rcReplayed) && JSON.stringify(results.rcReplayedSessions) === rcOne, `${JSON.stringify(results.rcReplayed)} ${JSON.stringify(results.rcReplayedSessions)}`);
	check("reconnect: leaving the page by hand still ends the session, and only that deck's", JSON.stringify(results.rcLeftSessions) === "[]" && JSON.stringify(results.rcOtherSessions) === rcOne, `${JSON.stringify(results.rcLeftSessions)} ${JSON.stringify(results.rcOtherSessions)}`);
	check("reconnect: back on the opener's page, its press opens the page with one switch", results.rcAgainSwitches?.length === 1 && results.rcAgainSwitches[0].device === "devrc" && results.rcAgainSwitches[0].profile === "profiles/detail-r3-standard" && rcLive(results.rcAgain), `${JSON.stringify(results.rcAgainSwitches)} ${JSON.stringify(results.rcAgain)}`);
	check("reconnect: slots that never left count in the new session, so it does not expire", JSON.stringify(results.rcAgainSessions) === rcOne, JSON.stringify(results.rcAgainSessions));
	check("reconnect: back on another page, a key limited to other detail pages is an ordinary key", results.rcScopedFace?.includes(">Test Temp<") === true, (results.rcScopedFace ?? "no frame").slice(0, 120));
	check("reconnect: and the detail page left without a word is let go", JSON.stringify(results.rcScopedSessions) === "[]", JSON.stringify(results.rcScopedSessions));

	check("poller idles once every action is gone", results.idleDelta === 0, `${results.idleDelta} frames in 2.5 s`);

	const shutdown = await new Promise((resolve) => {
		let settled = false;
		const timer = setTimeout(() => {
			if (!settled) {
				settled = true;
				plugin.kill();
				resolve({ clean: false, detail: "still alive 5 s after socket close — killed" });
			}
		}, 5000);
		plugin.once("exit", (code) => {
			if (!settled) {
				settled = true;
				clearTimeout(timer);
				// An exit is clean only when it is code 0: a plugin that throws
				// in its close path leaves the same way, one code higher.
				resolve({ clean: code === 0, detail: `self-exited (code ${code})` });
			}
		});
		for (const client of wss.clients) {
			client.close();
		}
		wss.close();
	});
	check("plugin exits when the app socket closes", shutdown.clean, shutdown.detail);

	if (fake !== null && fake.exitCode === null) {
		fake.stdin.write("exit\n");
		await Promise.race([new Promise((r) => fake.once("exit", r)), sleep(3000).then(() => fake.kill())]);
	}
	console.log(results.errors.length === 0 ? "\nE2E DRILLDOWN: ALL CHECKS PASSED" : `\nE2E DRILLDOWN: ${results.errors.length} FAILURES`);
	process.exit(results.errors.length === 0 ? 0 : 1);
}

// --- boot ----------------------------------------------------------------
const info = buildInfo({
	devices: [
		{ id: "dev1", name: "Harness Deck", size: { columns: 5, rows: 3 }, type: 0 },
		{ id: "devr2", name: "Harness Deck B", size: { columns: 5, rows: 3 }, type: 0 },
		{ id: "devflt", name: "Harness Deck C", size: { columns: 5, rows: 3 }, type: 0 },
		{ id: "devdef", name: "Harness Deck D", size: { columns: 5, rows: 3 }, type: 0 },
		{ id: "devden2", name: "Harness Deck E", size: { columns: 5, rows: 3 }, type: 0 },
		{ id: "devden3", name: "Harness Deck F", size: { columns: 5, rows: 3 }, type: 0 },
		{ id: "devden4", name: "Harness Deck G", size: { columns: 5, rows: 3 }, type: 0 },
		{ id: "devgrp", name: "Harness Deck H", size: { columns: 5, rows: 3 }, type: 0 },
		{ id: "devor", name: "Harness Deck I", size: { columns: 5, rows: 3 }, type: 0 },
		// A Stream Deck + (type 7, 4x2): its bundle holds four reading slots,
		// the smallest page the paging leg can overflow with six readings.
		{ id: "devpage", name: "Harness Plus", size: { columns: 4, rows: 2 }, type: 7 },
		{ id: "devxl", name: "Harness + XL", size: { columns: 9, rows: 4 }, type: 13 },
		{ id: "devped", name: "Harness Pedal", size: { columns: 3, rows: 1 }, type: 5 },
		{ id: "devvsd", name: "Harness Virtual", size: { columns: 10, rows: 10 }, type: 11 },
		// The page layout leg (a second Stream Deck +) and the scoped placed
		// keys leg, each on a device no other leg touches.
		{ id: "devgap", name: "Harness Plus B", size: { columns: 4, rows: 2 }, type: 7 },
		{ id: "devsc", name: "Harness Deck J", size: { columns: 5, rows: 3 }, type: 0 },
		// The reconnect leg: the deck that goes away, and one that stays.
		{ id: "devrc", name: "Harness Deck K", size: { columns: 5, rows: 3 }, type: 0 },
		{ id: "devrcb", name: "Harness Deck L", size: { columns: 5, rows: 3 }, type: 0 }
	]
});

fake = spawn(process.execPath, [path.join(repoRoot, "scripts", "fake-hwinfo.mjs")], {
	stdio: ["pipe", "pipe", "inherit"],
	env: { ...process.env, HWINFO_SM2_NAME: MAPPING_NAME, HWINFO_SM2_MUTEX_NAME: MUTEX_NAME }
});
const fakeReady = new Promise((resolve, reject) => {
	let buffer = "";
	fake.stdout.on("data", (chunk) => {
		buffer += chunk.toString();
		if (buffer.includes("READY")) {
			resolve();
		}
	});
	fake.once("exit", () => reject(new Error("fake-hwinfo died before READY")));
});
await fakeReady;

const plugin = spawn(process.execPath, pluginArgv(PORT, "e2e-drilldown", info), {
	cwd: pluginDir,
	stdio: ["ignore", "inherit", "inherit"],
	env: {
		...process.env,
		HWINFO_LOG_LEVEL: "debug",
		HWINFO_SM2_NAME: MAPPING_NAME,
		HWINFO_SM2_MUTEX_NAME: MUTEX_NAME,
		HWINFO_STALE_AFTER_MS: "2500",
		HWINFO_REOPEN_PROBE_MS: "1000"
	}
});
plugin.on("exit", (code) => {
	if (!finished) {
		console.error(`plugin exited early with code ${code}`);
		process.exit(1);
	}
});

setTimeout(() => {
	if (!finished) {
		console.error("E2E DRILLDOWN: timeout — scenario never completed");
		plugin.kill();
		if (fake !== null) {
			fake.kill();
		}
		process.exit(1);
	}
}, 150000);
