/**
 * A simulated Stream Deck host for the REAL property-inspector pages, for
 * machines without the Stream Deck app or HWiNFO (Linux containers, CI).
 * Run under tsx: the plugin side of the conversation is answered by the
 * production modules themselves (buildSensorTree, buildPreview and the
 * themes payload from src/pi-protocol.ts; compose() and composeDialSvg()
 * for the device faces), fed a fixture snapshot from pi-fixtures.mjs.
 *
 * What this proves and what it does not: the shipped HTML, CSS, scripts and
 * the panel client (ui/pi-client.js) run unmodified in Chromium against the
 * exact message shapes the plugin builds. It does not prove the Stream Deck
 * app's embedded webview, its fonts or its message timing; captures made
 * here are labeled "simulated host, sample data".
 *
 * Every PI message is recorded, and setSettings/setGlobalSettings payloads
 * are kept in arrival order, so suites can assert exact write counts.
 */
import { createServer } from "node:http";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { WebSocketServer } from "ws";

import { compose } from "../../src/actions/sensor-reading.ts";
import { immediateKeyView, keyAlertPanelOf, NORMAL_VIEW } from "../../src/alerts/key-alerts.ts";
import { composeDialSvg } from "../../src/actions/sensor-dial.ts";
import { CalcEditor } from "../../src/editors/calc-editor.ts";
import { drawnOnScreen, drawnReadingKeys } from "../../src/drawn-readings.ts";
import { EditorService } from "../../src/editors/editor-service.ts";
import { LinkEditor } from "../../src/editors/link-editor.ts";
import { StandInEditor } from "../../src/editors/stand-in-editor.ts";
import { GlobalSettingsWriter } from "../../src/global-writer.ts";
import { mintCalculatedId, parseCalculatedReadings, withCalculatedReadings } from "../../src/hwinfo/calculated.ts";
import { ReadingCatalog } from "../../src/hwinfo/link-pairing.ts";
import { applyReadingLinks, parseReadingLinks } from "../../src/hwinfo/reading-links.ts";
import { applyStandIns, parseStandIns, withStandIn } from "../../src/hwinfo/stand-ins.ts";
import { HwinfoError } from "../../src/hwinfo/types.ts";
import { PageFill } from "../../src/page-fill.ts";
import { PanelFoldMemory, panelKindOf } from "../../src/panel-folds.ts";
import { DETAIL_PROFILES } from "../../src/detail/managed-profiles.ts";
import { buildPreview, buildSensorTree, buildThemesPayload, detailPreviewPayloadOf, detailSupportPayloadOf } from "../../src/pi-protocol.ts";
import { looksGenOf, NO_OWN_LOOKS } from "../../src/ui/shared-looks.ts";
import { parseSourceMode, poller } from "../../src/poller.ts";
import { SessionStatsStore } from "../../src/stats.ts";
import { applyGlobalThemeSettings } from "../../src/ui/theme-store.ts";
import { frozenHistory, sampleSnapshot, scenarios } from "./pi-fixtures.mjs";
import { createStripRig } from "./pi-strip-sim.mjs";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
// PI_SIM_PLUGIN_DIR serves another checkout's panels (a baseline worktree)
// against this build's plugin side, for before/after measurements.
// Resolved, so a forward-slash Windows path still passes the served-file
// containment check below.
const pluginDir = path.resolve(process.env.PI_SIM_PLUGIN_DIR ?? path.join(repoRoot, "com.lawrensen.hwinfo.sdPlugin"));

export const PAGES = {
	"sensor-reading.html": { action: "com.lawrensen.hwinfo.reading", controller: "Keypad", kind: "key" },
	"sensor-dial.html": { action: "com.lawrensen.hwinfo.dial", controller: "Encoder", kind: "dial" },
	"control.html": { action: "com.lawrensen.hwinfo.control", controller: "Keypad", kind: "control" },
	"detail-slot.html": { action: "com.lawrensen.hwinfo.detail-slot", controller: "Keypad", kind: "slot" }
};

const MIME = { ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".css": "text/css", ".json": "application/json", ".svg": "image/svg+xml", ".png": "image/png" };

/** The data states a fixture can put the provider in. */
function statusFor(data, snapshot) {
	// "unavailable" is no mapping; "unavailable:busy" and so on name another reason.
	if (data.startsWith("unavailable")) return { state: "unavailable", reason: data.split(":")[1] ?? "not-running", message: "No HWiNFO data (simulated)." };
	if (data === "stale") return { state: "stale", snapshot, source: "shared-memory", staleForMs: 42_000 };
	if (data === "gadget") return { state: "ok", snapshot, source: "gadget" };
	// The poller riding out a source reopen: the status is still the last ok
	// one, and the preview says it is held (pushPreview below).
	if (data === "holding") return { state: "ok", snapshot, source: "shared-memory" };
	return { state: "ok", snapshot, source: "shared-memory" };
}

const standardDetail = DETAIL_PROFILES.find((p) => p.key === "standard");

export async function startPiSim({ httpPort, wsPort, tickMs = 0, extraRoutes = {} }) {
	const all = scenarios();
	const sim = {
		fixture: null,
		page: null,
		context: "",
		settings: {},
		globals: {},
		data: "ok",
		snapshot: sampleSnapshot(),
		writes: [],
		globalWrites: [],
		piMessages: [],
		toPiLog: [],
		/** Opt-in detail placement for a reading panel: null answers
		 * getDetailSupport the old way (no grid, so the Page layout editor
		 * stays hidden). { opener, scope } answers as a standard 15-key deck
		 * with the opener on `opener`, the plugin's own preview builder for
		 * getDetailPreview, and `scope(settings)` (a detailScope payload
		 * without its event and context) for getDetailScope and again after
		 * every save, as the plugin pushes it. Set per fixture through
		 * setFixture's overrides.detailPlacement. */
		detailPlacement: null,
		/** Reply latency for sendToPlugin requests (ms), for race suites. */
		replyDelayMs: 0,
		/** Extra latency for the remembered-folds answer alone (ms), so a
		 * late fold answer can be tested while every other reply is prompt. */
		foldsDelayMs: 0,
		/** When true, getGlobalSettings replies wait in heldGlobals until
		 * releaseGlobals(), so a slow first shared-settings answer can be
		 * tested. setFixture drops held replies but keeps the flag. */
		holdGlobalsReplies: false,
		heldGlobals: [],
		stats: new SessionStatsStore(),
		/** The plugin's in-memory fold memory; a fresh sim is a fresh plugin. */
		folds: new PanelFoldMemory(),
		/** The plugin's count of the visible actions keeping their own
		 * Background or Words (the getOwnLooks answer); null is none. */
		ownLooks: null,
		/** The page's other Sensor Reading keys, as the plugin's fill sees
		 * them: { context: { at: { column, row }, settings, ... } }. The open
		 * panel's own key sits at column 0, row 0. Set per fixture through
		 * setFixture's overrides.keysBeside. */
		keysBeside: {},
		/** The settings of the deck's other Sensor Dials, for the count of
		 * keys and dials on screen (a strip fixture has dials of its own).
		 * Set per fixture through setFixture's overrides.dialsBeside. */
		dialsBeside: [],
		/** Settings the plugin wrote (a fill, its undo), in order. */
		pluginWrites: [],
		/** While true the plugin answers no press of the guide, as one that
		 * restarts. */
		muteFill: false,
		/** A fixture with `strip` gets the plugin's real strip runtime over a
		 * simulated deck of Sensor Dials (pi-strip-sim.mjs); else null. */
		strip: null,
		piWs: null
	};
	// Session stats and frozen sparkline history for every fixture reading,
	// so min/max and trend lines draw the way a warmed-up plugin draws them.
	const seedHistory = () => {
		sim.stats = new SessionStatsStore();
		for (const r of sim.snapshot.readings) {
			sim.stats.sample(r.key, r.valueMin);
			sim.stats.sample(r.key, r.valueMax);
			sim.stats.sample(r.key, r.value);
			poller.subscribeSeries(r.key);
			const ring = poller.getSeries(r.key);
			ring.length = 0;
			ring.push(...frozenHistory(r.value));
		}
	};
	seedHistory();

	// The published view the plugin derives: links, then the readings shown
	// in place of missing ones, then calculated readings, from the shared
	// document. With none stored it is the fixture snapshot itself, so every
	// older fixture renders as before.
	const linked = (snapshot) => applyStandIns(applyReadingLinks(snapshot, parseReadingLinks(sim.globals.readingLinks), 0), parseStandIns(sim.globals.readingStandIns));
	const derived = (snapshot) => withCalculatedReadings(linked(snapshot), parseCalculatedReadings(sim.globals.calculatedReadings));
	sim.derived = derived;
	const status = () => statusFor(sim.data, derived(sim.snapshot));
	// The plugin side's serialized global-settings writer: the Reading links
	// and Calculated readings editors commit through it. A commit writes the
	// sim's shared document as the plugin would; the host does not pass it on
	// to the open panel (the model the editors were built for). The plugin
	// draws what it changed before it answers, so the preview goes first.
	const pluginWriter = new GlobalSettingsWriter({
		read: async () => structuredClone(sim.globals),
		write: async (doc) => {
			sim.globals = structuredClone(doc);
			sim.pushPreview();
		}
	});
	// What the two action classes say they draw on screen.
	const isPage = (kind) => PAGES[sim.page]?.kind === kind;
	drawnOnScreen("key", () => (isPage("key") ? [sim.settings] : []).concat(Object.values(sim.keysBeside).map((key) => key.settings)).map((settings) => drawnReadingKeys("key", settings)));
	drawnOnScreen("dial", () => (sim.strip === null ? (isPage("dial") ? [sim.settings] : []).concat(sim.dialsBeside).map((settings) => drawnReadingKeys("dial", settings)) : [...sim.strip.settings].map(([id, settings]) => drawnReadingKeys("dial", settings, sim.strip.ctl.readingKeysOf(id)))));
	// The Reading links and Calculated readings editors, answered by the
	// production modules over the fixture. The other provider cannot be
	// read here.
	const catalog = new ReadingCatalog();
	const rawObservation = () => {
		const st = statusFor(sim.data, sim.snapshot);
		return st.state === "unavailable" ? null : { snapshot: sim.snapshot, source: st.source };
	};
	const editors = new EditorService({
		links: new LinkEditor({
			status,
			raw: () => {
				const raw = rawObservation();
				if (raw !== null) catalog.observe(raw.snapshot, raw.source, performance.now());
				return raw;
			},
			mode: () => parseSourceMode(sim.globals.source),
			catalog,
			now: () => performance.now(),
			globals: () => sim.globals,
			peek: () => {
				throw new HwinfoError("not-running", "The simulated host has no second provider.");
			},
			dataUnits: () => (sim.globals.dataUnits === "binary" ? "binary" : "decimal")
		}),
		calc: new CalcEditor({
			status,
			linked: () => (rawObservation() === null ? null : linked(sim.snapshot)),
			globals: () => sim.globals,
			dataUnits: () => (sim.globals.dataUnits === "binary" ? "binary" : "decimal"),
			mintId: () => mintCalculatedId()
		}),
		standIns: new StandInEditor({ status, catalog, globals: () => sim.globals }),
		writer: pluginWriter,
		send: (payload) => toPi(JSON.parse(JSON.stringify(payload)))
	});
	const face = () => {
		const kind = PAGES[sim.page]?.kind;
		if (kind === "key") {
			const back = sim.settings.detailRole === "back" && typeof sim.settings.readingKey === "string" && sim.settings.readingKey !== "";
			return compose(sim.settings, status(), back);
		}
		if (kind === "dial") {
			// A joined strip member's face is its slice, as the dial action sends.
			const slice = sim.strip?.faceOf();
			if (typeof slice === "string") return slice;
			return composeDialSvg({ settings: sim.settings, stats: sim.stats, statMode: "current", overlay: null, cyclePaused: false, pinned: false }, status());
		}
		return undefined;
	};
	// The Stream Deck app re-serializes a plugin's message to its panel and
	// sorts every object's keys (observed on hardware 2026-09-26: the themes
	// object arrived alphabetized). The sim does the same, so a panel that
	// leans on key order fails here first.
	const sortedKeys = (value) => (Array.isArray(value) ? value.map(sortedKeys) : value !== null && typeof value === "object" ? Object.fromEntries(Object.keys(value).sort().map((k) => [k, sortedKeys(value[k])])) : value);
	/** The plugin's detailScope answer, when the fixture opts in. */
	const pushScope = () => {
		if (typeof sim.detailPlacement?.scope === "function") toPi({ event: "detailScope", context: sim.context, ...sim.detailPlacement.scope(sim.settings) });
	};
	const toPi = (payload) => {
		if (sim.piWs === null) return;
		sim.toPiLog.push(payload);
		sim.piWs.send(JSON.stringify({ event: "sendToPropertyInspector", action: PAGES[sim.page].action, context: sim.context, payload: sortedKeys(payload) }));
	};
	/** The plugin's preview push, through the production builder. The
	 * face rides along when the builder accepts one (the redesigned
	 * protocol); older builders simply ignore the extra argument. */
	sim.pushPreview = () => {
		const kind = PAGES[sim.page]?.kind;
		if (kind !== "key" && kind !== "dial") return;
		const strip = kind === "dial" ? sim.strip?.previewOf() : undefined;
		toPi(buildPreview(status(), sim.settings, kind === "key", { context: sim.context, face: face(), kind, holding: sim.data === "holding", standIns: sim.globals.readingStandIns, ...(kind === "key" ? keyExtras() : {}), stripKeys: sim.strip?.ctl.readingKeysOf(sim.context), ...(strip === undefined ? {} : { strip }) }));
	};
	/** What the key action adds to its preview: the alert path (compared
	 * once, as a key shows it at "Alert after: Immediately"), from the
	 * production builders. */
	const keyExtras = () => {
		const st = status();
		const view = st.state === "ok" ? immediateKeyView(sim.settings, st.snapshot) : NORMAL_VIEW;
		return { keyAlerts: keyAlertPanelOf(sim.settings, st.state === "unavailable" ? null : st.snapshot, view), page: st.state === "ok" ? pageFill.page(sim.context, st.snapshot) : undefined, undo: pageFill.offer(sim.context) };
	};
	// The plugin's own fill over this page. A write to the open panel's key
	// reaches it twice, as in the app: the host's echo, then the answer.
	const pageFill = new PageFill({
		keys: () => [{ context: sim.context, at: { column: 0, row: 0 }, settings: sim.settings }, ...Object.entries(sim.keysBeside).map(([context, key]) => ({ context, ...key }))].map((key) => ({ deviceId: "dev1", onDetailPage: false, ...key })),
		write: (context, settings) => {
			sim.pluginWrites.push({ context, settings: structuredClone(settings) });
			if (context === sim.context) sim.pushSettings(settings);
			else sim.keysBeside[context].settings = settings;
			sim.pushPreview();
		},
		now: () => performance.now()
	});
	/** Answers the guide's cards: a fill, an undo, a reading tried. */
	const answerCard = (payload) => {
		if (sim.muteFill) return payload?.event === "fillKeys" || payload?.event === "undoFill";
		if (payload?.event === "tryReading") {
			const st = status();
			const { opId, key, from } = payload;
			const tried = () => (from === undefined ? compose({ ...sim.settings, readingKey: key }, st) : compose(sim.settings, { ...st, snapshot: withStandIn(st.snapshot, from, key) }));
			toPi({ event: "triedReading", context: sim.context, opId, key, face: st.state === "ok" ? tried() : "" });
			return true;
		}
		const answer = pageFill.answer(sim.context, payload ?? {}, status());
		if (answer === undefined) return false;
		toPi(JSON.parse(JSON.stringify(answer)));
		sim.pushPreview();
		return true;
	};
	sim.face = face;
	sim.status = status;
	/** A plugin message to the open panel, as the plugin would send it. */
	sim.sendToPi = (payload) => toPi(payload);
	/** Answers every held getGlobalSettings with the current globals and
	 * stops holding. */
	sim.releaseGlobals = () => {
		sim.holdGlobalsReplies = false;
		const held = sim.heldGlobals.splice(0);
		for (const ws of held) ws.send(JSON.stringify({ event: "didReceiveGlobalSettings", payload: { settings: sim.globals } }));
	};
	/** This action's settings arrive from the host (an echo, or the plugin
	 * writing them). */
	sim.pushSettings = (doc) => {
		sim.settings = structuredClone(doc);
		sim.piWs?.send(JSON.stringify({ event: "didReceiveSettings", action: PAGES[sim.page].action, context: sim.context, device: "dev1", payload: { settings: sim.settings, coordinates: { column: 0, row: 0 } } }));
	};
	/** The shared settings changed somewhere else (another panel, the
	 * plugin): the host tells this panel. */
	sim.pushGlobals = (doc) => {
		sim.globals = structuredClone(doc);
		applyGlobalThemeSettings(sim.globals);
		sim.piWs?.send(JSON.stringify({ event: "didReceiveGlobalSettings", payload: { settings: sim.globals } }));
	};

	sim.fixtureNames = () => Object.keys(all.list);
	sim.setFixture = (name, overrides = {}) => {
		const fx = all.list[name];
		if (fx === undefined) throw new Error(`unknown fixture ${name}`);
		sim.fixture = name;
		sim.page = fx.page;
		sim.context = `ctx-${name}`;
		sim.settings = structuredClone(overrides.settings ?? fx.settings);
		sim.globals = structuredClone(overrides.globals ?? fx.globals);
		sim.data = overrides.data ?? fx.data;
		sim.snapshot = overrides.snapshot ?? sampleSnapshot();
		sim.detailPlacement = overrides.detailPlacement ?? null;
		sim.ownLooks = overrides.ownLooks ?? null;
		sim.keysBeside = structuredClone(overrides.keysBeside ?? {});
		sim.dialsBeside = structuredClone(overrides.dialsBeside ?? []);
		sim.muteFill = false;
		if (overrides.keepUndo !== true) pageFill.deviceGone("dev1");
		sim.pluginWrites.length = 0;
		sim.writes.length = 0;
		sim.globalWrites.length = 0;
		sim.piMessages.length = 0;
		sim.toPiLog.length = 0;
		sim.heldGlobals.length = 0;
		applyGlobalThemeSettings(sim.globals);
		seedHistory();
		sim.strip?.stop();
		sim.strip = fx.strip === undefined ? null : createStripRig(sim, overrides.strip ?? fx.strip);
	};

	const info = {
		application: { font: "Segoe UI", language: "en", platform: "windows", platformVersion: "10.0.19044", version: "6.9.0.0" },
		colors: {},
		devicePixelRatio: 1,
		devices: [{ id: "dev1", name: "Lab Deck", size: { columns: 4, rows: 2 }, type: 7 }],
		plugin: { uuid: "com.lawrensen.hwinfo", version: "1.6.0.0" }
	};

	const wss = new WebSocketServer({ host: "127.0.0.1", port: wsPort });
	wss.on("connection", (ws) => {
		ws.on("message", (raw) => {
			const msg = JSON.parse(raw.toString());
			sim.piMessages.push(msg);
			switch (msg.event) {
				case "registerPropertyInspector":
					sim.piWs = ws;
					sim.strip?.ready();
					break;
				case "setSettings":
					sim.writes.push(structuredClone(msg.payload ?? {}));
					sim.settings = structuredClone(msg.payload ?? {});
					sim.strip?.panelWrote(sim.settings);
					// The plugin repaints on didReceiveSettings and the redesigned
					// actions push the new face to the open panel at once.
					setTimeout(sim.pushPreview, 5);
					setTimeout(pushScope, 5);
					break;
				case "getGlobalSettings":
					if (sim.holdGlobalsReplies) sim.heldGlobals.push(ws);
					else ws.send(JSON.stringify({ event: "didReceiveGlobalSettings", payload: { settings: sim.globals } }));
					break;
				case "setGlobalSettings": {
					// "Use it everywhere" (a higher looksResetGen): the plugin resets
					// every own look it can see and the open panel hears the count.
					const reset = looksGenOf(msg.payload?.looksResetGen) > looksGenOf(sim.globals?.looksResetGen);
					sim.globalWrites.push(structuredClone(msg.payload ?? {}));
					sim.globals = structuredClone(msg.payload ?? {});
					if (reset) {
						sim.ownLooks = null;
						setTimeout(() => toPi({ event: "ownLooks", ...NO_OWN_LOOKS }), 5);
					}
					applyGlobalThemeSettings(sim.globals);
					ws.send(JSON.stringify({ event: "didReceiveGlobalSettings", payload: { settings: sim.globals } }));
					setTimeout(() => {
						toPi(JSON.parse(JSON.stringify(buildThemesPayload())));
						sim.pushPreview();
					}, 5);
					break;
				}
				case "sendToPlugin": {
					const event = msg.payload?.event;
					const reply = () => {
						if (answerCard(msg.payload)) return;
						if (event === "getSensorTree") toPi(buildSensorTree(status()));
						else if (event === "getThemes") toPi(JSON.parse(JSON.stringify(buildThemesPayload())));
						else if (event === "getDetailSupport" && sim.detailPlacement !== null) toPi(detailSupportPayloadOf(standardDetail, "Stream Deck", sim.detailPlacement.opener ?? null));
						else if (event === "getDetailSupport") toPi({ event: "detailSupport", supported: true, model: "Stream Deck +" });
						else if (event === "getDetailPreview" && sim.detailPlacement !== null) {
							const now = status();
							toPi(detailPreviewPayloadOf(now.state === "unavailable" ? null : now.snapshot, msg.payload?.draft, standardDetail, sim.detailPlacement.opener ?? null, msg.payload?.page, sim.context));
						} else if (event === "getDetailScope") pushScope();
						else if (event === "getSupportReport") toPi({ event: "supportReport", requestId: msg.payload.requestId, report: "(simulated support report)" });
						else if (event === "getPreview") sim.pushPreview();
						else if (event === "getOwnLooks") toPi({ event: "ownLooks", ...(sim.ownLooks ?? NO_OWN_LOOKS) });
						else if (sim.muteFill && event === "editStandIn") return;
						else if (editors.handle(msg.payload ?? {})) return;
						else if (typeof event === "string" && event.startsWith("strip")) sim.strip?.request(msg.payload);
						else if (event === "getPanelFolds" || event === "setPanelFolds") {
							const kind = panelKindOf(msg.payload?.kind);
							if (kind === undefined) return;
							if (event === "setPanelFolds") sim.folds.set(kind, msg.payload?.folds);
							else if (sim.foldsDelayMs > 0) {
								const folds = sim.folds.get(kind);
								setTimeout(() => toPi({ event: "panelFolds", kind, folds }), sim.foldsDelayMs);
							} else toPi({ event: "panelFolds", kind, folds: sim.folds.get(kind) });
						}
					};
					if (sim.replyDelayMs > 0) setTimeout(reply, sim.replyDelayMs);
					else reply();
					break;
				}
				default:
					break;
			}
		});
	});

	let ticker = null;
	if (tickMs > 0) ticker = setInterval(() => sim.pushPreview(), tickMs);

	// Fixture text is data: "<" and the two JavaScript line separators are
	// escaped, so a "</script>" inside a label cannot end this inline script
	// and run what follows it (external review AX52).
	const scriptLiteral = (value) => JSON.stringify(JSON.stringify(value)).replace(/<|\u2028|\u2029/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`);
	const bootstrap = () => {
		const page = PAGES[sim.page];
		const actionInfo = { action: page.action, context: sim.context, device: "dev1", payload: { settings: sim.settings, coordinates: { column: 0, row: 0 }, controller: page.controller } };
		return `<script>window.addEventListener("load",()=>{if(typeof connectElgatoStreamDeckSocket==="function")connectElgatoStreamDeckSocket(String(${wsPort}),"pi-ctx","registerPropertyInspector",${scriptLiteral(info)},${scriptLiteral(actionInfo)});});</script>`;
	};

	const server = createServer((req, res) => {
		const url = new URL(req.url ?? "/", `http://127.0.0.1:${httpPort}`);
		const route = extraRoutes[url.pathname];
		if (route !== undefined) {
			const body = route(url);
			res.writeHead(200, { "content-type": body.type, "cache-control": "no-store" }).end(body.body);
			return;
		}
		const file = path.join(pluginDir, path.normalize(url.pathname).replace(/^([\\/.])+/, ""));
		if (!file.startsWith(pluginDir)) {
			res.writeHead(403).end();
			return;
		}
		try {
			let body = readFileSync(file);
			if (file.endsWith(".html")) {
				// No fixture named (the capture script's live-harness URLs): a
				// page switch picks that page's configured fixture.
				const DEFAULTS = { "sensor-reading.html": "key-configured", "sensor-dial.html": "dial-configured", "control.html": "control-reset", "detail-slot.html": "slot-reading" };
				const fx = url.searchParams.get("fx") ?? (sim.page !== path.basename(file) ? (DEFAULTS[path.basename(file)] ?? null) : null);
				if (fx !== null && sim.fixture !== fx) sim.setFixture(fx);
				const inject = [bootstrap(), ...(url.searchParams.getAll("inject").map((src) => (src.split("?")[0].endsWith(".css") ? `<link rel="stylesheet" href="${src}">` : `<script defer src="${src}"></script>`)))].join("");
				body = Buffer.from(body.toString("utf8").replace("</head>", () => `${inject}</head>`));
			}
			res.writeHead(200, { "content-type": MIME[path.extname(file)] ?? "application/octet-stream", "cache-control": "no-store" }).end(body);
		} catch {
			res.writeHead(404).end("not found");
		}
	});
	await new Promise((resolve) => server.listen(httpPort, "127.0.0.1", resolve));

	sim.url = (fixture, extra = "") => {
		const fx = all.list[fixture];
		return `http://127.0.0.1:${httpPort}/ui/${fx.page}?fx=${encodeURIComponent(fixture)}${extra}`;
	};
	sim.keys = all.keys;
	sim.fixtures = all.list;
	sim.stop = async () => {
		if (ticker !== null) clearInterval(ticker);
		sim.strip?.stop();
		for (const client of wss.clients) client.terminate();
		await new Promise((resolve) => wss.close(resolve));
		// A browser that outlived its launcher keeps connections open;
		// close() alone would wait on them.
		server.closeAllConnections?.();
		await new Promise((resolve) => server.close(resolve));
	};
	return sim;
}
