/**
 * The property inspector's alias contract, proven through the PRODUCTION
 * panel: ui/pi-model.js, ui/pi-shell.js and ui/pi-common.js are loaded, in
 * the panels' order, into one node vm over a minimal fake DOM and a fake
 * SDPIComponents store, then fed the REAL sensorTree and
 * preview payloads that src/pi-protocol.ts builds over applyReadingLinks
 * snapshots. Whatever the runtime resolves through a confirmed link (a
 * saved Shared Memory key while the Gadget provider is live, and the
 * reverse) the editor must name, tick and color the same way, and it may
 * never rewrite a saved key to do so. The config document half drives
 * Copy and Apply through their own buttons on the same file, and the
 * identity table runs the extracted bareKey, namedKey and mapReadingKeys
 * helpers verbatim over every whitespace edge a Gadget label can carry.
 * After it come the checks the external review's class 11 asked for: the
 * shell's pointer-start notes run alone, the Config wells, picker option
 * ids and the no-answer status.
 *
 * The panel header and status block (pi-shell.js) are read where 1.7 read
 * its Live value line: the header names the reading and its data state,
 * and the face beside it is the plugin's own SVG, passed through as is.
 *
 * The fake DOM supports exactly the selectors and element behavior the two
 * settings panels use; it is not a browser, so nothing here speaks for
 * layout, focus timing or native drag. Those stay with the e2e PI harness.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import vm from "node:vm";

import { composeDialSvg, type DialRenderState } from "../src/actions/sensor-dial";
import { resolveDetailGroup } from "../src/detail/detail-group";
import { composeChunkFace } from "../src/detail/detail-faces";
import { detailTilesOf } from "../src/detail/detail-settings";
import { DETAIL_PROFILES } from "../src/detail/managed-profiles";
import { DetailNavigator, type DeviceDetailState } from "../src/detail/navigation";
import { layoutSlotIndexByCell } from "../src/detail/placement";
import { applyReadingLinks, parseReadingLinks } from "../src/hwinfo/reading-links";
import { applyStandIns } from "../src/hwinfo/stand-ins";
import { SensorType, type Reading, type SensorSnapshot } from "../src/hwinfo/types";
import { buildPreview, buildSensorTree, detailPreviewPayloadOf, detailSupportPayloadOf } from "../src/pi-protocol";
import type { PollerStatus } from "../src/poller";
import { rotationReadings } from "../src/rotation";
import { SessionStatsStore } from "../src/stats";
import { applyGlobalThemeSettings, effectiveThemeFor } from "../src/ui/theme-store";
import { loadThemes, resolvePalette } from "../src/ui/themes";
import { DIM_VALUE_BLEND, mixToward } from "../src/ui/text-colors";
import { contrast } from "./wcag";

/** A status with data: every fixture here is one. */
type OkStatus = Extract<PollerStatus, { state: "ok" }>;

const PI_PATH = new URL("../com.lawrensen.hwinfo.sdPlugin/ui/pi-common.js", import.meta.url);
const PI_SOURCE = readFileSync(PI_PATH, "utf8");
/** The panels load these before pi-common.js (sensor-reading.html, sensor-dial.html). */
const PI_PRELUDE = ["pi-model.js", "pi-shell.js"].map((name) => ({ name, source: readFileSync(new URL(`../com.lawrensen.hwinfo.sdPlugin/ui/${name}`, import.meta.url), "utf8") }));

// ------------------------------------------------------------- fixtures
const SM = ["f0000501:0:1000000", "e0002000:0:1000000", "f7006687:0:3000001"] as const;
const G = ["g:Sample sensors:CPU Temp", "g:Sample sensors:GPU Temp", "g:Sample sensors:Pump"] as const;
const LABELS = ["CPU Temp", "GPU Temp", "Pump"] as const;
const LINKS = [
	{ sharedMemory: SM[0], gadget: G[0], unit: "°C", sensorType: SensorType.Temperature },
	{ sharedMemory: SM[1], gadget: G[1], unit: "°C", sensorType: SensorType.Temperature },
	{ sharedMemory: SM[2], gadget: G[2], unit: "RPM", sensorType: SensorType.Fan }
];
// The panel says what the face says: a Shared Memory reading while the
// plugin reads Gadget is off with its source, any other one is missing.
const SOURCE_OFF = "Shared Memory off";
const PICK_ANOTHER = "Search to pick another";
const RESTING = "Search readings";

function sample(key: string, id: number, label: string, type: SensorType, unit: string, value: number, sensorIndex = 0): Reading {
	return { key, sensorIndex, id, label, type, unit, value, valueMin: value, valueMax: value, valueAvg: value, statistics: "unavailable" };
}

/** The snapshot as the Gadget provider publishes it: gadget keys only. */
function gadgetSnapshot(): SensorSnapshot {
	const readings = [sample(G[0], 1, LABELS[0], SensorType.Temperature, "°C", 71.4), sample(G[1], 2, LABELS[1], SensorType.Temperature, "°C", 76.2), sample(G[2], 3, LABELS[2], SensorType.Fan, "RPM", 2850)];
	return { pollTime: 1, valueRevision: 1, version: 2, revision: 0, sensors: [{ index: 0, id: 0x31, instance: 0, name: "Sample sensors" }], readings, byKey: new Map(readings.map((r) => [r.key, r])) };
}

/** The same snapshot with the confirmed links applied, as poller.tick does. */
function linkedStatus(links: readonly unknown[] = LINKS): OkStatus {
	return { state: "ok", source: "gadget", snapshot: applyReadingLinks(gadgetSnapshot(), parseReadingLinks(links), 1) };
}

const values = (svg: string): string[] => [...svg.matchAll(/font-weight="700" fill="([^"]+)">[^<]+<\/text>/g)].map((m) => m[1]!);
const OVERVIEW = { dialView: "overview", theme: "void", textMode: "theme", overviewLabels: "full" };
function dialState(settings: Record<string, unknown>): DialRenderState {
	return { settings: settings as DialRenderState["settings"], stats: new SessionStatsStore(), statMode: "current", overlay: null, pinned: false, cyclePaused: false };
}
const paint = (settings: Record<string, unknown>, status: OkStatus): string[] => values(composeDialSvg(dialState(settings), status, () => []));
/** Settings objects come back from the vm realm; compare by value. */
const plain = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;

// ------------------------------------------------------------- fake DOM
type FakeEvent = Record<string, unknown> & { type: string; target: FakeElement };
type Listener = (ev: FakeEvent) => void;

class FakeClassList {
	constructor(private readonly el: FakeElement) {}
	private read(): Set<string> {
		return new Set(this.el.className.split(/\s+/).filter(Boolean));
	}
	private write(set: Set<string>): void {
		this.el.className = [...set].join(" ");
	}
	add(...names: string[]): void {
		const s = this.read();
		for (const n of names) s.add(n);
		this.write(s);
	}
	remove(...names: string[]): void {
		const s = this.read();
		for (const n of names) s.delete(n);
		this.write(s);
	}
	contains(name: string): boolean {
		return this.read().has(name);
	}
	toggle(name: string, force?: boolean): boolean {
		const s = this.read();
		const on = force ?? !s.has(name);
		if (on) s.add(name);
		else s.delete(name);
		this.write(s);
		return on;
	}
}

class FakeElement {
	readonly tagName: string;
	id = "";
	className = "";
	hidden = false;
	textContent = "";
	value = "";
	placeholder = "";
	title = "";
	type = "";
	disabled = false;
	checked = false;
	tabIndex = -1;
	innerHTML = "";
	htmlFor = "";
	draggable = false;
	/** A details element's open state (the Page layout fold). */
	open = false;
	spellcheck = true;
	dataset: Record<string, string> = {};
	style: Record<string, string> = {};
	attrs: Record<string, string> = {};
	children: FakeElement[] = [];
	parent: FakeElement | null = null;
	listeners: Record<string, Listener[]> = {};
	readonly classList = new FakeClassList(this);
	constructor(
		tagName: string,
		private readonly doc: FakeDocument
	) {
		this.tagName = tagName.toUpperCase();
	}
	get shadowRoot(): null {
		return null;
	}
	addEventListener(type: string, fn: Listener): void {
		(this.listeners[type] ??= []).push(fn);
	}
	removeEventListener(): void {}
	fire(type: string, extra: Record<string, unknown> = {}): void {
		for (const fn of [...(this.listeners[type] ?? [])]) {
			fn({ type, target: this, preventDefault() {}, stopPropagation() {}, stopImmediatePropagation() {}, composedPath: () => this.path(), ...extra });
		}
	}
	path(): FakeElement[] {
		return ancestors(this);
	}
	appendChild(child: FakeElement): FakeElement {
		if (child.tagName === "#FRAGMENT") {
			for (const c of [...child.children]) this.appendChild(c);
			child.children = [];
			return child;
		}
		child.parent?.removeChild(child);
		child.parent = this;
		this.children.push(child);
		return child;
	}
	append(...nodes: FakeElement[]): void {
		for (const n of nodes) this.appendChild(n);
	}
	removeChild(child: FakeElement): void {
		this.children = this.children.filter((c) => c !== child);
		child.parent = null;
	}
	replaceChildren(...nodes: FakeElement[]): void {
		for (const c of this.children) c.parent = null;
		this.children = [];
		this.append(...nodes);
	}
	replaceWith(node: FakeElement): void {
		const p = this.parent;
		if (p === null) return;
		const i = p.children.indexOf(this);
		p.children[i] = node;
		node.parent = p;
		this.parent = null;
	}
	remove(): void {
		this.parent?.removeChild(this);
	}
	/** Inserts `node` right after this element (the rotation toolbar moves this way). */
	after(node: FakeElement): void {
		const p = this.parent;
		if (p === null) return;
		node.parent?.removeChild(node);
		p.children.splice(p.children.indexOf(this) + 1, 0, node);
		node.parent = p;
	}
	get nextElementSibling(): FakeElement | null {
		const p = this.parent;
		return p === null ? null : (p.children[p.children.indexOf(this) + 1] ?? null);
	}
	contains(node: unknown): boolean {
		let n = node as FakeElement | null;
		while (n !== null) {
			if (n === this) return true;
			n = n.parent;
		}
		return false;
	}
	closest(selector: string): FakeElement | null {
		return ancestors(this).find((n) => matches(n, selector)) ?? null;
	}
	querySelector(selector: string): FakeElement | null {
		return this.querySelectorAll(selector)[0] ?? null;
	}
	querySelectorAll(selector: string): FakeElement[] {
		const out: FakeElement[] = [];
		const walk = (n: FakeElement): void => {
			for (const c of n.children) {
				if (matches(c, selector)) out.push(c);
				walk(c);
			}
		};
		walk(this);
		return out;
	}
	setAttribute(k: string, v: unknown): void {
		this.attrs[k] = String(v);
		if (k === "placeholder") this.placeholder = String(v);
	}
	getAttribute(k: string): string | null {
		return this.attrs[k] ?? null;
	}
	hasAttribute(k: string): boolean {
		return k in this.attrs;
	}
	removeAttribute(k: string): void {
		delete this.attrs[k];
	}
	toggleAttribute(k: string, force?: boolean): boolean {
		const on = force ?? !(k in this.attrs);
		if (on) this.attrs[k] = "";
		else delete this.attrs[k];
		return on;
	}
	matches(selector: string): boolean {
		return matches(this, selector);
	}
	focus(): void {
		this.doc.activeElement = this;
	}
	blur(): void {
		if (this.doc.activeElement === this) this.doc.activeElement = this.doc.body;
	}
	select(): void {}
	scrollIntoView(): void {}
	click(): void {
		this.fire("click");
	}
	dispatchEvent(ev: { type: string }): boolean {
		this.fire(ev.type, ev as unknown as Record<string, unknown>);
		return true;
	}
	getBoundingClientRect(): Record<string, number> {
		return { left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0 };
	}
}

/** The element and its parents, nearest first (composedPath order). */
function ancestors(el: FakeElement): FakeElement[] {
	const out: FakeElement[] = [];
	for (let n: FakeElement | null = el; n !== null; n = n.parent) out.push(n);
	return out;
}

/** A CSS subset: tag, .class, #id, [attr], [attr=value] (data-* through
 * dataset, else an attribute, else the property) and :not(simple). */
function matches(el: FakeElement, selectorList: string): boolean {
	return selectorList.split(",").some((selector) => {
		let s = selector.trim();
		for (const [whole, inner] of s.matchAll(/:not\(([^)]*)\)/g)) {
			if (matches(el, inner!)) return false;
			s = s.replace(whole, "");
		}
		const tag = /^[a-z][a-z0-9-]*/i.exec(s)?.[0];
		if (tag !== undefined && tag.toUpperCase() !== el.tagName) return false;
		for (const [, cls] of s.matchAll(/\.([A-Za-z0-9_-]+)/g)) if (!el.classList.contains(cls!)) return false;
		for (const [, id] of s.matchAll(/#([A-Za-z0-9_-]+)/g)) if (el.id !== id) return false;
		for (const [, name, , , val] of s.matchAll(/\[([a-z-]+)(=("?)([^\]"]*)"?)?\]/g)) {
			const actual = name!.startsWith("data-") ? el.dataset[name!.slice(5)] : (el.attrs[name!] ?? (el as unknown as Record<string, unknown>)[name!]);
			if (val === undefined ? actual === undefined || actual === false : String(actual) !== val) return false;
		}
		return true;
	});
}

class FakeDocument {
	readonly documentElement: FakeElement;
	readonly body: FakeElement;
	activeElement: FakeElement;
	private readonly elements = new Map<string, FakeElement>();
	constructor(readonly title: string) {
		this.documentElement = new FakeElement("html", this);
		this.body = new FakeElement("body", this);
		this.documentElement.appendChild(this.body);
		this.activeElement = this.body;
	}
	getElementById(id: string): FakeElement | null {
		return this.elements.get(id) ?? null;
	}
	createElement(tag: string): FakeElement {
		return new FakeElement(tag, this);
	}
	createDocumentFragment(): FakeElement {
		return new FakeElement("#fragment", this);
	}
	querySelector(selector: string): FakeElement | null {
		return this.body.querySelector(selector);
	}
	querySelectorAll(selector: string): FakeElement[] {
		return this.body.querySelectorAll(selector);
	}
	addEventListener(): void {}
	execCommand(): boolean {
		return true;
	}
	/** An element with an id, parented under `parent` (the body by default). */
	make(id: string, tag = "div", parent: FakeElement = this.body): FakeElement {
		const el = new FakeElement(tag, this);
		el.id = id;
		this.elements.set(id, el);
		parent.appendChild(el);
		return el;
	}
}

// ------------------------------------------------------ mounted panel
type Write = { name: string; value: unknown };
type Mounted = {
	doc: FakeDocument;
	store: Record<string, unknown>;
	writes: Write[];
	sent: { event: string; payload: unknown }[];
	/** Every whole document Apply pushed through setSettings. */
	applied: unknown[];
	clipboard: { text: string };
	el(id: string): FakeElement;
	feed(payload: unknown): void;
	/** Runs every followSetting poll once and lets timers and microtasks settle. */
	flush(): Promise<void>;
	/** Simulates the app echoing didReceiveSettings for one field. */
	echo(name: string, value: unknown): void;
	/** Simulates a shared-settings change made outside this panel. */
	echoGlobal(name: string, value: unknown): void;
	/** The last write of one field, by value. */
	lastWrite(name: string): unknown;
};

const SHARED_IDS = ["hw-head", "head-reading", "head-source", "head-state", "reading-status", "face", "face-img", "theme-gallery", "picker-list", "picker-refresh", "config-key", "config-deck", "config-note", "config-key-copy", "config-key-apply", "config-deck-copy", "config-deck-apply"];
const DIAL_IDS = ["rotation-set", "rotation-help", "pickerr-list", "reading-color-list", "overview-rows", "sensor-value-colors", "accent-words", "f-accent-words", "background-help"];
const READING_IDS = ["accent-words", "f-accent-words", "background-help", "detail-config", "detail-custom", "detail-filter", "detail-list", "detail-filter-count", "pickerd-list", "show-help", "press-block", "role-note", "detail-unsupported"];

/** Loads the production panel over a fresh DOM, store and socket. */
function mountPanel(shape: "dial" | "reading", seed: Record<string, unknown>, globalSeed: Record<string, unknown> = {}, replies?: { settings?: () => Promise<Record<string, unknown>>; globals?: () => Promise<Record<string, unknown>>; textControls?: boolean; placement?: boolean }): Mounted {
	const doc = new FakeDocument(shape === "dial" ? "Sensor Dial settings" : "Sensor Reading settings");
	doc.body.dataset.kind = shape === "dial" ? "dial" : "key";
	for (const id of [...SHARED_IDS, ...(shape === "dial" ? DIAL_IDS : READING_IDS)]) doc.make(id, id.endsWith("-copy") || id.endsWith("-apply") ? "button" : id.startsWith("config-") && !id.endsWith("-note") ? "textarea" : id.startsWith("f-") ? "select" : "div");
	const pickerWrap = doc.createElement("div");
	pickerWrap.className = "hw-picker";
	doc.body.appendChild(pickerWrap);
	doc.make("picker-search", "input", pickerWrap);
	if (replies?.textControls) {
		doc.make("text-custom", "div");
		doc.make("text-color", "input");
	}
	if (replies?.placement === true) {
		// The Page layout editor (a fold inside #detail-layout) and the
		// detail-page scope lede, as sensor-reading.html nests them.
		const box = doc.make("detail-layout", "div");
		const fold = doc.createElement("details");
		box.appendChild(fold);
		doc.make("layout-page", "span", fold);
		doc.make("layout-prev", "button", fold);
		doc.make("layout-next", "button", fold);
		doc.make("layout-grid", "div", fold);
		const notes = doc.make("layout-note", "div", fold);
		for (const note of ["unresolved", "ignored", "limit"]) {
			const line = doc.createElement("p");
			line.dataset.note = note;
			line.dataset.shown = "false";
			notes.appendChild(line);
		}
		doc.make("detail-scope", "div");
		doc.make("scope-help", "p");
		doc.make("scope-add", "button");
		doc.make("scope-list", "ul");
	}
	if (shape === "dial") {
		doc.make("reading-color-preset", "select").value = "automatic";
		const rotationWrap = doc.createElement("div");
		rotationWrap.className = "hw-picker";
		doc.body.appendChild(rotationWrap);
		doc.make("pickerr-search", "input", rotationWrap);
	} else {
		const collectorWrap = doc.createElement("div");
		collectorWrap.className = "hw-picker";
		doc.body.appendChild(collectorWrap);
		doc.make("pickerd-search", "input", collectorWrap);
	}

	const store: Record<string, unknown> = { ...seed };
	const globalStore: Record<string, unknown> = { ...globalSeed };
	const subs = new Map<string, ((v: unknown) => void)[]>();
	const writes: Write[] = [];
	const applied: unknown[] = [];
	const sent: { event: string; payload: unknown }[] = [];
	const clipboard = { text: "" };
	// A store saves its WHOLE document through the client, as sdpi's does,
	// so the shell sees every save; only Apply's documents count as applied.
	let storeSaving = false;
	const useStore = (target: Record<string, unknown>, save: (docValue: Record<string, unknown>) => void) => (name: string, cb?: (v: unknown) => void) => {
		if (cb !== undefined) (subs.get(name) ?? subs.set(name, []).get(name)!).push(cb);
		return [
			() => Promise.resolve(target[name]),
			(v: unknown) => {
				// A field set to nothing leaves the document, as in its JSON.
				if (v === undefined) return void delete target[name];
				target[name] = v;
				writes.push({ name, value: plain(v) });
				storeSaving = true;
				try {
					save({ ...target });
				} finally {
					storeSaving = false;
				}
			}
		];
	};
	// The shell, the fold memory and pi-common each subscribe; every one hears every message.
	const piSubscribers: ((ev: { payload: unknown }) => void)[] = [];
	// The app sends each document on connect and again on every change made
	// outside this panel; the shell keeps its own copy from these.
	const settingsSubscribers: ((ev: { payload: { settings: unknown } }) => void)[] = [];
	const globalSubscribers: ((ev: { payload: { settings: unknown } }) => void)[] = [];
	const deliver = (subscribers: typeof settingsSubscribers, target: Record<string, unknown>): void => {
		for (const cb of subscribers) cb({ payload: { settings: { ...target } } });
	};
	const SDPIComponents = {
		useSettings: useStore(store, (docValue) => SDPIComponents.streamDeckClient.setSettings(docValue)),
		useGlobalSettings: useStore(globalStore, (docValue) => SDPIComponents.streamDeckClient.setGlobalSettings(docValue)),
		streamDeckClient: {
			send: (event: string, payload: unknown) => sent.push({ event, payload }),
			sendToPropertyInspector: {
				subscribe: (cb: (ev: { payload: unknown }) => void) => {
					piSubscribers.push(cb);
				}
			},
			didReceiveSettings: { subscribe: (cb: (typeof settingsSubscribers)[number]) => settingsSubscribers.push(cb) },
			didReceiveGlobalSettings: { subscribe: (cb: (typeof globalSubscribers)[number]) => globalSubscribers.push(cb) },
			getConnectionInfo: async () => ({ actionInfo: { context: "" } }),
			getSettings: async () => ({ settings: replies?.settings === undefined ? store : await replies.settings() }),
			getGlobalSettings: async () => replies?.globals === undefined ? globalStore : await replies.globals(),
			setSettings: (docValue: unknown) => {
				if (!storeSaving) applied.push(plain(docValue));
			},
			setGlobalSettings: (() => {}) as (docValue: unknown) => void
		}
	};
	const intervals: (() => void)[] = [];
	const sandbox: Record<string, unknown> = {
		document: doc,
		console: { log() {}, warn() {}, error() {} },
		SDPIComponents,
		setTimeout,
		clearTimeout,
		queueMicrotask,
		requestAnimationFrame: (fn: () => void) => setTimeout(fn, 0),
		cancelAnimationFrame: clearTimeout,
		setInterval: (fn: () => void) => {
			intervals.push(fn);
			return intervals.length;
		},
		clearInterval() {},
		Event,
		HTMLInputElement: FakeElement,
		Element: FakeElement,
		Node: FakeElement,
		navigator: {
			clipboard: {
				writeText: async (text: string) => {
					clipboard.text = text;
				}
			}
		},
		performance,
		location: { reload() {} },
		addEventListener() {},
		removeEventListener() {}
	};
	sandbox.window = sandbox;
	sandbox.self = sandbox;
	const context = vm.createContext(sandbox);
	for (const { name, source } of PI_PRELUDE) vm.runInContext(source, context, { filename: name });
	vm.runInContext(PI_SOURCE, context, { filename: "pi-common.js" });
	setTimeout(() => {
		deliver(settingsSubscribers, store);
		deliver(globalSubscribers, globalStore);
	}, 0);
	return {
		doc,
		store,
		writes,
		sent,
		applied,
		clipboard,
		el: (id) => {
			const found = doc.getElementById(id);
			assert.ok(found !== null, `#${id} exists`);
			return found;
		},
		feed: (payload) => {
			assert.ok(piSubscribers.length > 0, "the panel subscribed to sendToPropertyInspector");
			for (const cb of piSubscribers) cb({ payload });
		},
		flush: async () => {
			for (const fn of intervals) fn();
			await new Promise((resolve) => setTimeout(resolve, 20));
		},
		echo: (name, value) => {
			store[name] = value;
			for (const cb of subs.get(name) ?? []) cb(value);
			deliver(settingsSubscribers, store);
		},
		echoGlobal: (name, value) => {
			globalStore[name] = value;
			deliver(globalSubscribers, globalStore);
		},
		lastWrite: (name) => writes.filter((w) => w.name === name).at(-1)?.value
	};
}

/** Mounts, settles, and feeds the real tree and preview for `status`. */
async function openPanel(shape: "dial" | "reading", seed: Record<string, unknown>, status: OkStatus, globalSeed: Record<string, unknown> = {}): Promise<Mounted> {
	const m = mountPanel(shape, seed, globalSeed);
	await m.flush();
	assert.ok(m.sent.some((msg) => (msg.payload as { event?: string }).event === "getSensorTree"), "the panel asked for the tree");
	m.feed(buildSensorTree(status));
	m.feed(buildPreview(status, m.store as { readingKey?: string }, false));
	await m.flush();
	return m;
}

it("the preview carries the selected overview row color, and the panel shows the face the plugin drew", async () => {
	applyGlobalThemeSettings({ theme: "void", typeAccents: "on", textMode: "theme" });
	const status = linkedStatus();
	for (const dialView of ["overview", "tworow"]) {
		const seed = { readingKey: SM[0], rotationKeys: [...G], dialView, theme: "void", textMode: "theme", readingColors: { [SM[0]]: "#4CC2FF", [G[0]]: "#FF7E8E" } };
		const m = await openPanel("dial", seed, status);
		const face = composeDialSvg(dialState(m.store), status, () => []);
		const preview = buildPreview(status, m.store as { readingKey?: string }, false, { kind: "dial", face });
		assert.equal(preview.display?.valueColor, "#FF7E8E", "the row's exact color wins over the selection alias");
		assert.equal(preview.display?.valueColor, paint(m.store, status)[0]);
		assert.equal(`${preview.display?.value}${preview.display?.unit}`, "71.4°C");
		m.feed(preview);
		await m.flush();
		assert.equal(m.el("face-img").dataset.face, face, "the header shows the face exactly as drawn");
		assert.deepEqual(header(m), { reading: LABELS[0], state: "Live · Gadget registry" });
		assert.deepEqual(plain(m.store), seed);
	}
});

/** The header the shell draws from the preview (pi-shell.js renderHeader). */
const header = (m: Mounted): { reading: string; state: string } => ({ reading: m.el("head-reading").textContent, state: m.el("head-state").textContent });

const chips = (m: Mounted, list = "rotation-set"): FakeElement[] => m.el(list).querySelectorAll(".hw-set-chip");
const chipNames = (m: Mounted, list = "rotation-set"): string[] => chips(m, list).map((c) => c.querySelector(".hw-set-name")!.textContent);
/** The list's rows, one per reading: the Suggested group a typed search
 * shows repeats some of them. */
const pickerRows = (m: Mounted, list = "picker-list"): FakeElement[] => m.el(list).querySelectorAll(".hw-row").filter((row) => row.dataset.at === row.dataset.key);
const tickOf = (row: FakeElement): FakeElement => {
	const tick = row.querySelector(".hw-tick");
	assert.ok(tick !== null, `${row.dataset.key} has a membership tick`);
	return tick;
};
type ColorRow = { key: string; name: string; well: FakeElement; auto: FakeElement };
const colorRows = (m: Mounted): ColorRow[] => m.el("reading-color-list").children.map((row) => ({ key: row.children[0]!.dataset.key!, name: row.children[1]!.textContent, well: row.children[0]!, auto: row.children[2]! }));
const colorRow = (m: Mounted, key: string): ColorRow => {
	const row = colorRows(m).find((r) => r.key === key);
	assert.ok(row !== undefined, `a color row for ${key}`);
	return row;
};
/** Ticks one checklist row as the browser would: the box has already
 * flipped to `checked` when the delegated change handler runs. */
const clickTick = (m: Mounted, key: string, checked: boolean, list = "pickerr-list"): void => {
	const row = pickerRows(m, list).find((r) => r.dataset.key === key);
	assert.ok(row !== undefined, `picker row ${key}`);
	const tick = tickOf(row);
	tick.checked = checked;
	m.el(list).fire("change", { target: tick });
};
const clickChip = (m: Mounted, key: string, selector: string): void => {
	const control = chips(m, "detail-list").find((c) => c.dataset.key === key)?.querySelector(selector);
	assert.ok(control, `${key} has ${selector}`);
	m.el("detail-list").fire("click", { target: control });
};
const choosePreset = (m: Mounted, preset: string): void => {
	const select = m.el("reading-color-preset");
	select.value = preset;
	select.fire("change");
};
const copiedDocument = async (m: Mounted): Promise<Record<string, unknown>> => {
	m.el("config-key-copy").fire("click");
	await m.flush();
	return JSON.parse(m.el("config-key").value) as Record<string, unknown>;
};
const applyDocument = async (m: Mounted, docValue: Record<string, unknown>): Promise<Record<string, unknown>> => {
	const well = m.el("config-key");
	well.value = JSON.stringify(docValue);
	well.fire("input");
	const before = m.applied.length;
	m.el("config-key-apply").fire("click");
	await m.flush();
	assert.equal(m.applied.length, before + 1, "Apply pushed exactly one document");
	return m.applied.at(-1) as Record<string, unknown>;
};

applyGlobalThemeSettings({ theme: "void", typeAccents: "off", textMode: "theme" });

describe("the dial's Words in the accent color select", () => {
	it("shows on Glass, Tint and Outline only, follows the Background as it changes, and writes nothing", async () => {
		const m = mountPanel("dial", { readingKey: SM[0], dialBackground: "outline", dialAccentWords: true });
		await m.flush();
		assert.equal(m.el("accent-words").hidden, false, "outline");
		for (const [look, hidden] of [["glass", false], ["tint", false], ["clear", true], ["theme", true], ["Outline", true], [undefined, true], ["outline", false]] as const) {
			m.echo("dialBackground", look);
			await m.flush();
			assert.equal(m.el("accent-words").hidden, hidden, JSON.stringify(look));
		}
		assert.equal(m.writes.length, 0, "showing and hiding the select never saves");
		assert.equal(m.store.dialAccentWords, true, "a hidden select keeps its value");
	});

	it("follows the shared Background where the dial has none, and its own look wins", async () => {
		const m = mountPanel("dial", { readingKey: SM[0] }, { dialBackground: "tint" });
		await m.flush();
		assert.equal(m.el("accent-words").hidden, false, "Default follows the shared Tint");
		assert.equal(m.el("background-help").hidden, false, "a see-through look shows its one help line");
		m.echo("dialBackground", "theme");
		await m.flush();
		assert.equal(m.el("accent-words").hidden, true, "the dial's own Theme wins over the shared Tint");
		assert.equal(m.el("background-help").hidden, true, "Theme shows no help line");
		m.echo("dialBackground", "");
		await m.flush();
		assert.equal(m.el("accent-words").hidden, false, "Default (the empty value) follows the shared look again");
		m.echoGlobal("dialBackground", "clear");
		await m.flush();
		assert.equal(m.el("accent-words").hidden, true, "a shared Clear takes no accent words");
		m.echoGlobal("keyBackground", "glass");
		await m.flush();
		assert.equal(m.el("accent-words").hidden, true, "a dial panel ignores the key's shared look");
		assert.equal(m.writes.length, 0, "following a shared look never saves");
	});
	it("previews a see-through face over the board its drawn theme calls for, Dimmed and accent words included", async () => {
		const status = linkedStatus();
		const config = loadThemes();
		for (const [theme, textMode, accent, tone] of [["midnight", "dim", true, "dark"], ["void", "dim", true, "dark"], ["ember", "dim", false, "dark"], ["ember", "dim", true, "dark"], ["graphite", "theme", true, "dark"], ["paper", "theme", false, "light"], ["paper", "dim", true, "light"]] as const) {
			for (const dialBackground of ["glass", "tint", "outline", "clear"]) {
				const where = `${theme} ${textMode}${accent ? " accent words" : ""} ${dialBackground}`;
				const seed = { readingKey: SM[0], theme, textMode, dialBackground, ...(accent ? { dialAccentWords: true } : {}) };
				const m = await openPanel("dial", seed, status);
				const face = composeDialSvg(dialState(m.store), status, () => []);
				m.feed(buildPreview(status, m.store as { readingKey?: string }, false, { kind: "dial", face }));
				await m.flush();
				// The palettes arrive after the first face: the board follows.
				m.feed({ event: "themes", ...config });
				await m.flush();
				assert.equal(m.el("face-img").dataset.clear, tone, where);
			}
		}
	});

	it("shows On and Off only for the exact booleans the plugin reads, Default for anything else, and saves nothing on open", async () => {
		for (const [raw, shown] of [[true, "on"], [false, "off"], ["true", ""], [1, ""], ["", ""], [undefined, ""]] as const) {
			const m = mountPanel("dial", { readingKey: SM[0], dialBackground: "tint", ...(raw === undefined ? {} : { dialAccentWords: raw }) });
			await m.flush();
			assert.equal(m.el("f-accent-words").value, shown, JSON.stringify(raw));
			assert.equal(m.lastWrite("dialAccentWords"), undefined, `${JSON.stringify(raw)}: opening the panel saves nothing`);
		}
	});

	it("a pick saves the boolean, and Default saves the empty value, as Text color's Default does", async () => {
		const m = mountPanel("dial", { readingKey: SM[0], dialBackground: "tint", dialAccentWords: "true" });
		await m.flush();
		const select = m.el("f-accent-words");
		for (const [pick, saved] of [["on", true], ["off", false], ["", ""]] as const) {
			select.value = pick;
			select.fire("change");
			await m.flush();
			assert.equal(m.lastWrite("dialAccentWords"), saved, pick);
		}
		assert.deepEqual(m.writes.map((w) => w.name), ["dialAccentWords", "dialAccentWords", "dialAccentWords"], "each pick is one write of that field alone");
	});
});

describe("the key's Words in the accent color select", () => {
	it("shows on Glass, Tint and Outline only, follows the key's Background, and writes nothing", async () => {
		const m = mountPanel("reading", { readingKey: SM[0], keyBackground: "glass", keyAccentWords: true });
		await m.flush();
		assert.equal(m.el("accent-words").hidden, false, "glass");
		assert.equal(m.el("f-accent-words").value, "on");
		for (const [look, hidden] of [["tint", false], ["clear", true], ["theme", true], ["Glass", true], [undefined, true], ["outline", false]] as const) {
			m.echo("keyBackground", look);
			await m.flush();
			assert.equal(m.el("accent-words").hidden, hidden, JSON.stringify(look));
		}
		m.echo("dialBackground", "clear");
		await m.flush();
		assert.equal(m.el("accent-words").hidden, false, "a key panel ignores the dial's field");
		assert.equal(m.writes.length, 0, "showing and hiding the select never saves");
	});

	it("follows the shared key Background where the key has none, never the dial's", async () => {
		const m = mountPanel("reading", { readingKey: SM[0] }, { keyBackground: "glass", dialBackground: "clear" });
		await m.flush();
		assert.equal(m.el("accent-words").hidden, false, "Default follows the shared Glass");
		assert.equal(m.el("background-help").hidden, false);
		m.echoGlobal("keyBackground", "theme");
		await m.flush();
		assert.equal(m.el("accent-words").hidden, true, "a shared Theme hides it at once");
		assert.equal(m.el("background-help").hidden, true);
		assert.equal(m.writes.length, 0, "following a shared look never saves");
	});

	it("shows On and Off only for the exact booleans, saves nothing on open, and a pick saves keyAccentWords", async () => {
		for (const [raw, shown] of [[true, "on"], [false, "off"], ["true", ""], [1, ""], [undefined, ""]] as const) {
			const m = mountPanel("reading", { readingKey: SM[0], keyBackground: "tint", ...(raw === undefined ? {} : { keyAccentWords: raw }) });
			await m.flush();
			assert.equal(m.el("f-accent-words").value, shown, JSON.stringify(raw));
			assert.equal(m.writes.length, 0, `${JSON.stringify(raw)}: opening the panel saves nothing`);
		}
		const m = mountPanel("reading", { readingKey: SM[0], keyBackground: "tint" });
		await m.flush();
		const select = m.el("f-accent-words");
		select.value = "on";
		select.fire("change");
		await m.flush();
		assert.equal(m.lastWrite("keyAccentWords"), true);
		select.value = "";
		select.fire("change");
		await m.flush();
		assert.equal(m.lastWrite("keyAccentWords"), "", "Default saves the empty value, which follows the shared default");
		assert.equal(m.lastWrite("dialAccentWords"), undefined);
	});
});

describe("remaining PI review regressions", () => {
	it("an unknown local theme seeds Custom text from its runtime fallback under a nondefault deck", async () => {
		const config = loadThemes();
		for (const theme of ["__proto__", "constructor", "unknown-theme"]) {
			const m = mountPanel("dial", { readingKey: SM[0], theme }, {}, { textControls: true });
			await m.flush();
			m.echo("theme", theme);
			m.feed({ event: "themes", ...config, effectiveDeckTheme: "paper" });
			await m.flush();
			assert.equal(m.el("text-color").value, resolvePalette(config, effectiveThemeFor({ theme }), null, "normal").value.toLowerCase(), theme);
			assert.equal(m.el("theme-gallery").children[0]!.getAttribute("aria-label"), "Default: follow the shared theme, currently Paper");
			assert.equal(m.store.theme, theme, "salvage does not rewrite the setting");
			assert.equal(m.writes.length, 0);
			m.echo("theme", "");
			await m.flush();
			assert.equal(m.el("text-color").value, config.themes.paper!.value.toLowerCase(), "an absent override still follows the deck");
		}
	});

	it("prototype-named theme settings keep the gallery and custom color seed usable", async () => {
		const m = mountPanel("dial", { readingKey: SM[0] }, {}, { textControls: true });
		await m.flush();
		m.echo("theme", "__proto__");
		m.feed({ event: "themes", ...loadThemes(), effectiveDeckTheme: "constructor" });
		await m.flush();
		assert.equal(m.el("text-color").value, loadThemes().themes.void!.value.toLowerCase());
		assert.equal(m.el("theme-gallery").children[0]!.getAttribute("aria-label"), "Default: follow the shared theme, currently Void");
		assert.equal(m.writes.length, 0);
	});

	it("real preview-only loss and recovery request a fresh sensor tree", async () => {
		const status = linkedStatus();
		const m = await openPanel("dial", { readingKey: SM[0] }, status);
		const before = m.sent.length;
		m.feed(buildPreview({ ...status, state: "stale", staleForMs: 16_000 }, { readingKey: SM[0] }, false));
		m.feed(buildPreview({ state: "unavailable", reason: "not-running", message: "Stopped" }, { readingKey: SM[0] }, false));
		m.feed(buildPreview(status, { readingKey: SM[0] }, false));
		assert.equal(m.sent.length, before + 1, "production tick sends previews, not unsolicited sensor trees");
		m.feed(buildPreview(status, { readingKey: SM[0] }, false));
		assert.equal(m.sent.length, before + 1, "one request stays in flight until its reply");
		assert.equal(m.writes.length, 0);
	});

	it("an ok preview from a changed provider refreshes the tree once", async () => {
		const status = linkedStatus();
		const m = await openPanel("dial", { readingKey: SM[0] }, status);
		const before = m.sent.length;
		const recovered = { ...status, source: "shared-memory" as const };
		m.feed(buildPreview(recovered, { readingKey: SM[0] }, false));
		m.feed(buildPreview(recovered, { readingKey: SM[0] }, false));
		assert.equal(m.sent.length, before + 1);
		m.feed(buildSensorTree(recovered));
		m.feed(buildPreview(recovered, { readingKey: SM[0] }, false));
		assert.equal(m.sent.length, before + 1);
		assert.equal(m.writes.length, 0);
	});

	it("the config document preserves an unknown own __proto__ field", async () => {
		const seed = JSON.parse('{"readingKey":"cpu:0:0","__proto__":{"future":"value"}}') as Record<string, unknown>;
		const m = mountPanel("dial", seed);
		await m.flush();
		const copied = await copiedDocument(m);
		assert.deepEqual(copied, seed);
		assert.deepEqual(await applyDocument(m, copied), seed);
	});

	for (const scope of ["key", "deck"] as const) {
		it(`a draft typed right after a ${scope} Copy stays`, async () => {
			let answer: (value: Record<string, unknown>) => void = () => {};
			const reply = new Promise<Record<string, unknown>>((resolve) => { answer = resolve; });
			const m = mountPanel("dial", {}, {}, scope === "key" ? { settings: () => reply } : { globals: () => reply });
			await m.flush();
			m.el(`config-${scope}-copy`).fire("click");
			const well = m.el(`config-${scope}`);
			const draft = '{"readingLinks": [{"draft": true}]}';
			well.value = draft;
			well.fire("input");
			answer({ old: "saved" });
			await m.flush();
			assert.equal(well.value, draft);
			assert.equal(m.clipboard.text, draft);
			assert.equal(m.writes.length, 0);
		});

		// Contract changed on purpose (external review AX77): a Copy used to
		// read its document from the host, and the host's answer reached
		// every control, so a late one rolled the panel back. It now shows
		// the newest document the panel holds and asks the host for none.
		it(`a ${scope} Copy shows the newest document the panel holds and asks the host for none`, async () => {
			let reads = 0;
			const read = async (): Promise<Record<string, unknown>> => {
				reads++;
				return { old: true };
			};
			const m = mountPanel("dial", { theme: "void" }, { theme: "void" }, scope === "key" ? { settings: read } : { globals: read });
			await m.flush();
			if (scope === "key") m.echo("theme", "paper");
			else m.echoGlobal("theme", "paper");
			await m.flush();
			m.el(`config-${scope}-copy`).fire("click");
			await m.flush();
			assert.equal(reads, 0, "the well asked the host for nothing");
			assert.equal(JSON.parse(m.el(`config-${scope}`).value).theme, "paper");
			assert.equal(JSON.parse(m.clipboard.text).theme, "paper");
			assert.equal(m.writes.length, 0);
		});
	}

	it("a stale snapshot retains missing cues, unavailable clears them, and recovery requests a fresh tree", async () => {
		const status = linkedStatus();
		const m = await openPanel("dial", { readingKey: "gone:0:1", rotationKeys: ["gone:0:1"] }, status);
		const stale: PollerStatus = { ...status, state: "stale", staleForMs: 16_000 };
		m.feed(buildSensorTree(stale));
		m.feed(buildPreview(stale, { readingKey: "gone:0:1" }, false));
		await m.flush();
		assert.equal(header(m).state, "Age unknown", "the face says the data stopped before it says a reading is gone");
		assert.match(m.el("reading-status").children[0]!.textContent, /^HWiNFO no longer lists a reading saved here\. If it comes back, it shows again by itself\.$/);
		assert.equal(m.el("picker-search").placeholder, `Sensor missing. ${PICK_ANOTHER}`);
		assert.ok(chips(m)[0]!.classList.contains("missing"));
		const before = m.sent.length;
		m.feed(buildPreview(status, { readingKey: "gone:0:1" }, false));
		assert.equal(m.sent.length, before + 1, "ok after stale still requests a fresh tree");
		m.feed({ event: "sensorTree", state: "unavailable", groups: [], hint: "Down" });
		assert.equal(m.el("picker-search").placeholder, "Saved reading kept (no HWiNFO data to show it)", "unknown, not missing");
		assert.equal(m.el("picker-search").title, "", "the missing tooltip goes with the missing mark");
		assert.ok(!m.el("picker-search").classList.contains("missing"));
		assert.ok(!chips(m)[0]!.classList.contains("missing"));
		assert.equal(m.writes.length, 0);
	});

	it("linked duplicate cells cannot lend their label to the next tile, in the panel or an open detail session", async () => {
		const status = linkedStatus();
		const seed = { readingKey: SM[0], detailMode: "custom", detailKeys: [SM[1], G[1], SM[2]], detailTiles: [{ size: 1, labels: ["GPU"] }, { size: 1, labels: ["DUPLICATE"] }, { size: 1, labels: ["PUMP"] }] };
		const original = JSON.stringify(seed);
		const nav = new DetailNavigator({ switchProfile: async () => {} });
		assert.equal(await nav.enter({ deviceId: "review", deviceType: 0, settings: seed, snapshot: status.snapshot }), "entered");
		assert.deepEqual(nav.pageFor(nav.stateFor("review")!).specs.slice(0, 2).map((s) => s?.labels), [["GPU"], ["PUMP"]]);
		const m = await openPanel("reading", seed, status);
		assert.deepEqual(chipNames(m, "detail-list"), ["GPU", "PUMP"]);
		assert.equal(m.writes.length, 0);
		assert.equal(JSON.stringify(seed), original);
		nav.shutdown();
	});

	it("a plan saved by 1.7.0 (no detailTilesVersion): unlinking before an edit restores source cells and styles without writing settings", async () => {
		const status = linkedStatus();
		const seed = { readingKey: SM[0], detailMode: "custom", detailKeys: [G[0], SM[1], G[1], SM[2], "gone:0:1"], detailTiles: [{ size: 4, labels: ["GPU", "DUPLICATE", "PUMP", "MISSING"], colors: ["#AAAA11", "#FF0000", "#00FF00", "#0000FF"], automaticColors: [true, false, false, true], cellLabels: false }] };
		const m = await openPanel("reading", seed, status);
		const nav = new DetailNavigator({ switchProfile: async () => {} });
		await nav.enter({ deviceId: "review", deviceType: 0, settings: seed, snapshot: status.snapshot });
		const projected = nav.pageFor(nav.stateFor("review")!);
		assert.deepEqual(projected.chunks[0], [SM[1], SM[2], "gone:0:1"]);
		assert.deepEqual(projected.specs[0], { size: 3, labels: ["GPU", "PUMP", "MISSING"], colors: ["#AAAA11", "#00FF00", "#0000FF"], automaticColors: [true, false, true], cellLabels: false });
		assert.deepEqual(chipNames(m, "detail-list"), ["CPU Temp (Back tile)", "GPU", "PUMP", "MISSING"]);
		for (let i = 0; i < 3; i++) m.feed(buildSensorTree(status));
		m.echo("detailDensity", "2");
		m.echo("readingKey", G[0]); // the same primary via its other endpoint
		await m.flush();
		assert.equal(m.writes.length, 0, "tree and unrelated setting adoption never commits the projection");
		const unlinked = linkedStatus([]);
		m.feed(buildSensorTree(unlinked));
		nav.refresh("review", unlinked.snapshot);
		assert.deepEqual(chipNames(m, "detail-list").slice(1), ["GPU", "DUPLICATE", "PUMP", "MISSING"]);
		// Navigation retains its own raw primary, so an unlink makes the
		// Gadget primary a listed reading again, just as before projection.
		assert.deepEqual(nav.pageFor(nav.stateFor("review")!).specs[0], detailTilesOf(seed)[0]);
		assert.deepEqual(plain(m.store.detailTiles), seed.detailTiles);
		assert.deepEqual(plain(m.store.detailKeys), seed.detailKeys);
		assert.equal(m.writes.length, 0);
		nav.shutdown();
	});

	it("editing a survivor after projection commits one visible layout and unlink cannot resurrect hidden cells", async () => {
		const status = linkedStatus();
		const seed = { readingKey: SM[0], detailMode: "custom", detailKeys: [SM[1], G[1], SM[2]], detailTiles: [{ size: 1, labels: ["GPU"] }, { size: 1, labels: ["DUPLICATE"] }, { size: 1, labels: ["PUMP"] }] };
		const m = await openPanel("reading", seed, status);
		assert.ok(m.el("detail-list").querySelectorAll(".hw-set-note").some((n) => n.textContent.includes("Editing this list saves the shown layout")));
		const pump = chips(m, "detail-list").find((c) => c.dataset.key === SM[2])!;
		m.el("detail-list").fire("click", { target: pump.querySelector('.hw-detail-move[data-move="-1"]')! });
		assert.deepEqual(plain(m.store.detailKeys), [SM[2], SM[1]]);
		assert.deepEqual(detailTilesOf(m.store).map((s) => s.labels), [["PUMP"], ["GPU"]]);
		assert.equal(m.writes.filter((w) => w.name === "detailKeys").length, 1);
		m.feed(buildSensorTree(linkedStatus([])));
		assert.deepEqual(chipNames(m, "detail-list"), ["PUMP", "GPU"]);
		const remove = chips(m, "detail-list")[0]!.querySelector(".hw-set-remove")!;
		m.el("detail-list").fire("click", { target: remove });
		assert.deepEqual(plain(m.store.detailKeys), [SM[1]]);
		assert.deepEqual(detailTilesOf(m.store).map((s) => s.labels), [["GPU"]]);
	});

	it("a link update during a rename still edits the same saved reading", async () => {
		const seed = { readingKey: SM[0], detailMode: "custom", detailKeys: [SM[1], G[1], SM[2]], detailTiles: [{ size: 1, labels: ["GPU"] }, { size: 1, labels: ["DUPLICATE"] }, { size: 1, labels: ["PUMP"] }] };
		const m = await openPanel("reading", seed, linkedStatus([]));
		const pump = chips(m, "detail-list").find((c) => c.dataset.key === SM[2])!;
		m.el("detail-list").fire("click", { target: pump.querySelector(".hw-set-name")! });
		const input = m.el("detail-list").querySelector(".hw-cell-rename")!;
		input.value = "COOLANT";
		m.feed(buildSensorTree(linkedStatus()));
		m.el("detail-list").fire("change", { target: input });
		assert.deepEqual(detailTilesOf(m.store).map((s) => s.labels), [["GPU"], ["COOLANT"]]);
		assert.deepEqual(plain(m.store.detailKeys), [SM[1], SM[2]]);
	});

	for (const gesture of ["held size press", "whole tile drag"] as const) {
		it(`a link projection safely cancels an obsolete ${gesture}`, async () => {
			const seed = { readingKey: SM[0], detailMode: "custom", detailKeys: [SM[1], G[1], SM[2], "gone:0:1"], detailTiles: [{ size: 1, labels: ["GPU"] }, { size: 1, labels: ["DUPLICATE"] }, { size: 1, labels: ["PUMP"] }, { size: 1, labels: ["OTHER"] }] };
			const m = await openPanel("reading", seed, linkedStatus([]));
			const holder = chips(m, "detail-list").find((c) => c.dataset.key === SM[2])!.closest(".hw-tile")!;
			const button = holder.querySelector(".hw-tile-size")!;
			const data = new Map<string, string>();
			const dataTransfer = { setData: (type: string, value: string) => data.set(type, value), getData: (type: string) => data.get(type) ?? "", effectAllowed: "", dropEffect: "" };
			if (gesture === "held size press") m.el("detail-list").fire("mousedown", { target: button });
			else holder.querySelector(".hw-tile-grip")!.fire("dragstart", { dataTransfer });
			m.feed(buildSensorTree(linkedStatus()));
			if (gesture === "held size press") m.el("detail-list").fire("click", { target: button });
			else chips(m, "detail-list")[0]!.closest(".hw-tile")!.fire("drop", { dataTransfer, clientX: -1 });
			assert.equal(m.writes.length, 0, "an obsolete index cannot resize or move its new occupant");
			assert.deepEqual(plain(m.store.detailKeys), seed.detailKeys);
		});
	}
});

// A version 2 tile plan (detailTilesVersion) gives every listed key a cell,
// the opener's own reading included, hidden in place while it is the
// opener's reading. A link that makes a listed key the opener's reading,
// or a Reading pick onto a listed reading, then moves no label or color in
// the panel or on the deck. Plans saved by 1.7.0 carry no marker and read
// exactly as 1.7.0 read them until their next edit.
describe("version 2 tile plans keep each label on its reading through links and picks", () => {
	const NAMES = ["CPU", "GPU", "PUMP", "VRM", "SSD"] as const;
	const L5 = NAMES.map((n) => `${n} Temp`);
	const G5 = L5.map((l) => `g:Sample sensors:${l}`);
	const S5 = NAMES.map((_, i) => `f0000501:0:100000${i}`);
	const RGBY = ["#FF0000", "#00FF00", "#0000FF", "#FFFF00"];
	const QUAD = ["#4CC2FF", "#FF7E8E", "#38CD89", "#D4AB33"];
	const pair = (i: number): unknown => ({ sharedMemory: S5[i], gadget: G5[i], unit: "°C", sensorType: SensorType.Temperature });
	const NO_LINKS: unknown[] = [];
	const PAIR0 = [pair(0)];
	const ALL5 = [0, 1, 2, 3, 4].map(pair);
	function snap5(keys: readonly string[]): SensorSnapshot {
		const readings = keys.map((k, i) => sample(k, i + 1, L5[i]!, SensorType.Temperature, "°C", 40 + i * 7));
		return { pollTime: 1, valueRevision: 1, version: 2, revision: 0, sensors: [{ index: 0, id: 0x31, instance: 0, name: "Sample sensors" }], readings, byKey: new Map(readings.map((r) => [r.key, r])) };
	}
	const gst = (links: unknown[]): OkStatus => ({ state: "ok", source: "gadget", snapshot: applyReadingLinks(snap5(G5), parseReadingLinks(links), links.length === 0 ? 0 : 1) });
	const sst = (links: unknown[]): OkStatus => ({ state: "ok", source: "shared-memory", snapshot: applyReadingLinks(snap5(S5), parseReadingLinks(links), links.length === 0 ? 0 : 1) });
	const nameOf = (key: string): string => NAMES[G5.indexOf(key)] ?? NAMES[S5.indexOf(key)] ?? key;
	const base = { pressBehavior: "open-details", detailMode: "custom" };
	const perReading = (labels: string[]): { size: number; labels: string[] }[] => labels.map((l) => ({ size: 1, labels: [l] }));

	/** Each visible cell in order: the reading, the label it wears, its
	 * quad color and its tile, the way the panel shows it. */
	function panelCells(m: Mounted): string[] {
		const cells = chips(m, "detail-list").filter((c) => c.dataset.tile !== undefined);
		return cells.map((c) => {
			const nameEl = c.querySelector(".hw-set-name")!;
			const well = c.querySelector(".hw-tile-color");
			const label = nameEl.classList.contains("renamed") ? nameEl.textContent : "";
			const size = cells.filter((d) => d.dataset.tile === c.dataset.tile).length;
			return `${nameOf(c.dataset.key!)}=${label}${well !== null ? `@${well.value}` : ""}[t${c.dataset.tile}/${size}]`;
		});
	}
	/** The same cells as a detail session the deck enters with `settings`. */
	async function deckCells(settings: Record<string, unknown>, status: OkStatus, refreshTo?: OkStatus): Promise<string[]> {
		const nav = new DetailNavigator({ switchProfile: async () => {} });
		assert.equal(await nav.enter({ deviceId: "v2", deviceType: 0, settings: plain(settings), snapshot: status.snapshot }), "entered");
		if (refreshTo !== undefined) nav.refresh("v2", refreshTo.snapshot);
		const page = nav.pageFor(nav.stateFor("v2")!);
		nav.shutdown();
		return page.chunks.flatMap((chunk, t) => chunk.map((key, i) => `${nameOf(key)}=${page.specs[t]?.labels[i] ?? ""}${chunk.length === 4 ? `@${page.specs[t]?.colors[i] ?? QUAD[i]}` : ""}[t${t}/${chunk.length}]`));
	}
	const parked = (m: Mounted): string[] => chips(m, "detail-list").filter((c) => c.dataset.tile === undefined).map((c) => nameOf(c.dataset.key!));
	const notes = (m: Mounted): string[] => m.el("detail-list").querySelectorAll(".hw-set-note").map((n) => n.textContent);
	const ownNote = (m: Mounted): boolean => notes(m).some((n) => n.startsWith("This key's own reading is in the list"));
	const keysOf = (m: Mounted): string[] => (plain(m.store.detailKeys) as string[]).map(nameOf);
	async function rename(m: Mounted, key: string, value: string): Promise<void> {
		const chip = chips(m, "detail-list").find((c) => c.dataset.key === key);
		assert.ok(chip !== undefined, `a chip for ${key}`);
		m.el("detail-list").fire("click", { target: chip.querySelector(".hw-set-name")! });
		const input = chip.querySelector(".hw-cell-rename");
		assert.ok(input !== null, `a rename field for ${key}`);
		input.value = value;
		m.el("detail-list").fire("change", { target: input });
		input.blur();
		m.el("detail-list").fire("focusout", { target: input });
		await m.flush();
	}
	async function relink(m: Mounted, status: OkStatus): Promise<void> {
		m.feed(buildSensorTree(status));
		await m.flush();
	}
	/** A Reading pick through the primary picker's own list. */
	async function pick(m: Mounted, key: string): Promise<void> {
		m.el("picker-search").fire("focus");
		const row = pickerRows(m).find((r) => r.dataset.key === key);
		assert.ok(row !== undefined, `a primary picker row for ${key}`);
		m.el("picker-list").fire("mousedown", { target: row });
		await m.flush();
	}
	/** Opens `seed` under `status`; the panel and a deck session agree and
	 * nothing is written. */
	async function opened(seed: Record<string, unknown>, status: OkStatus): Promise<Mounted> {
		const m = await openPanel("reading", seed, status);
		assert.equal(m.writes.length, 0, "opening the panel writes nothing");
		assert.deepEqual(panelCells(m), await deckCells(m.store, status));
		return m;
	}

	it("authored before the link: the first edit marks the plan, a link writes nothing and unlinking restores every cell", async () => {
		const m = await opened({ ...base, readingKey: S5[0], detailKeys: [...G5] }, gst(NO_LINKS));
		await rename(m, G5[0]!, "CPU");
		assert.equal(m.store.detailTilesVersion, 2, "the first rename writes the marker");
		assert.deepEqual(plain(m.store.detailKeys), G5, "and leaves the keys as they were");
		for (const i of [1, 2, 3, 4]) await rename(m, G5[i]!, NAMES[i]!);
		const authored = ["CPU=CPU[t0/1]", "GPU=GPU[t1/1]", "PUMP=PUMP[t2/1]", "VRM=VRM[t3/1]", "SSD=SSD[t4/1]"];
		assert.deepEqual(panelCells(m), authored);
		const writes = m.writes.length;
		const stored = JSON.stringify(m.store);
		for (const status of [gst(PAIR0), gst(ALL5), sst(ALL5)]) {
			await relink(m, status);
			const linked = ["GPU=GPU[t0/1]", "PUMP=PUMP[t1/1]", "VRM=VRM[t2/1]", "SSD=SSD[t3/1]"];
			assert.deepEqual(panelCells(m), linked);
			assert.deepEqual(parked(m), ["CPU"]);
			assert.deepEqual(await deckCells(m.store, status), linked);
			assert.deepEqual(await deckCells(m.store, gst(NO_LINKS), status), linked, "an open session refreshed onto the link agrees");
		}
		await relink(m, gst(NO_LINKS));
		assert.deepEqual(panelCells(m), authored);
		assert.deepEqual(await deckCells(m.store, gst(NO_LINKS)), authored);
		assert.equal(m.writes.length, writes, "links and unlinking write nothing");
		assert.equal(JSON.stringify(m.store), stored);
	});

	it("a quad holding the opener's reading shows a triple and the note under the link, and the quad comes back unlinked", async () => {
		const seed = { ...base, readingKey: S5[0], detailKeys: [...G5], detailTilesVersion: 2, detailTiles: [{ size: 4, labels: ["CPU", "GPU", "PUMP", "VRM"], colors: RGBY }, { size: 1, labels: ["SSD"] }] };
		const quad = ["CPU=CPU@#FF0000[t0/4]", "GPU=GPU@#00FF00[t0/4]", "PUMP=PUMP@#0000FF[t0/4]", "VRM=VRM@#FFFF00[t0/4]", "SSD=SSD[t1/1]"];
		const unlinked = await opened(seed, gst(NO_LINKS));
		assert.deepEqual(panelCells(unlinked), quad);
		assert.ok(!ownNote(unlinked));
		const m = await opened(seed, gst(PAIR0));
		assert.deepEqual(panelCells(m), ["GPU=GPU[t0/3]", "PUMP=PUMP[t0/3]", "VRM=VRM[t0/3]", "SSD=SSD[t1/1]"]);
		assert.ok(ownNote(m), JSON.stringify(notes(m)));
		await relink(m, gst(NO_LINKS));
		assert.deepEqual(panelCells(m), quad);
		assert.ok(!ownNote(m));
		assert.equal(m.writes.length, 0);
		// An edit under the link saves the shown layout: the hidden reading
		// leads the list in a tile of its own, wearing its label and color.
		await relink(m, gst(PAIR0));
		await rename(m, G5[4]!, "NVME");
		assert.deepEqual(plain(m.store.detailKeys), G5);
		assert.deepEqual(plain(m.store.detailTiles), [{ size: 1, labels: ["CPU"], colors: ["#FF0000"], cellLabels: true }, { size: 3, labels: ["GPU", "PUMP", "VRM"], colors: ["#00FF00", "#0000FF", "#FFFF00"] }, { size: 1, labels: ["NVME"] }]);
		assert.ok(!ownNote(m), "the hidden cell is in its normal form now");
		assert.deepEqual(await deckCells(m.store, gst(NO_LINKS)), ["CPU=CPU[t0/1]", "GPU=GPU[t1/3]", "PUMP=PUMP[t1/3]", "VRM=VRM[t1/3]", "SSD=NVME[t2/1]"]);
	});

	it("authored under the link: unlinking shows the opener's reading first with no label and the rest unchanged", async () => {
		const seed = { ...base, readingKey: S5[0], detailKeys: [...G5], detailTilesVersion: 2, detailTiles: [{ size: 1 }, ...perReading(["GPU", "PUMP", "VRM", "SSD"])] };
		const m = await opened(seed, gst(PAIR0));
		assert.deepEqual(panelCells(m), ["GPU=GPU[t0/1]", "PUMP=PUMP[t1/1]", "VRM=VRM[t2/1]", "SSD=SSD[t3/1]"]);
		assert.ok(!ownNote(m));
		await relink(m, gst(NO_LINKS));
		const unlinked = ["CPU=[t0/1]", "GPU=GPU[t1/1]", "PUMP=PUMP[t2/1]", "VRM=VRM[t3/1]", "SSD=SSD[t4/1]"];
		assert.deepEqual(panelCells(m), unlinked);
		assert.deepEqual(await deckCells(m.store, gst(NO_LINKS)), unlinked);
		assert.equal(m.writes.length, 0);
		// The panel writes the same shape when the list is authored under the link.
		const fresh = await opened({ ...base, readingKey: S5[0], detailKeys: [G5[1], G5[0], G5[2], G5[3], G5[4]] }, gst(PAIR0));
		for (const i of [1, 2, 3, 4]) await rename(fresh, G5[i]!, NAMES[i]!);
		assert.deepEqual(plain(fresh.store.detailKeys), G5);
		assert.deepEqual(plain(fresh.store.detailTiles), [{ size: 1 }, ...["GPU", "PUMP", "VRM", "SSD"].map((l) => ({ size: 1, labels: [l], colors: [null], cellLabels: true }))]);
		assert.equal(fresh.store.detailTilesVersion, 2);
	});

	it("a label set in this session survives an edit made while its reading is hidden by a link", async () => {
		const m = await opened({ ...base, readingKey: S5[0], detailKeys: [G5[1], G5[2], G5[0], G5[3], G5[4]] }, gst(NO_LINKS));
		for (const i of [1, 2, 0, 3, 4]) await rename(m, G5[i]!, NAMES[i]!);
		await relink(m, gst(PAIR0));
		assert.ok(ownNote(m), "the hidden cell sits mid-list");
		await rename(m, G5[3]!, "VRM2");
		assert.deepEqual(keysOf(m), ["CPU", "GPU", "PUMP", "VRM", "SSD"], "the edit moves it to the front");
		assert.deepEqual(detailTilesOf(m.store).map((t) => t.labels[0]), ["CPU", "GPU", "PUMP", "VRM2", "SSD"]);
		await relink(m, gst(NO_LINKS));
		const unlinked = ["CPU=CPU[t0/1]", "GPU=GPU[t1/1]", "PUMP=PUMP[t2/1]", "VRM=VRM2[t3/1]", "SSD=SSD[t4/1]"];
		assert.deepEqual(panelCells(m), unlinked);
		assert.deepEqual(await deckCells(m.store, gst(NO_LINKS)), unlinked);
	});

	it("a label set in this session survives an edit made while a re-pick hides its reading", async () => {
		const seed = { ...base, readingKey: G5[0], detailKeys: [G5[1], G5[2], G5[3], G5[4]], detailTiles: perReading(["GPU", "PUMP", "VRM", "SSD"]) };
		const m = await opened(seed, gst(NO_LINKS));
		await rename(m, G5[2]!, "PUMPX");
		m.echo("readingKey", G5[2]);
		await m.flush();
		await rename(m, G5[1]!, "GPU2");
		assert.deepEqual(keysOf(m), ["PUMP", "GPU", "VRM", "SSD"]);
		assert.deepEqual(panelCells(m), ["GPU=GPU2[t0/1]", "VRM=VRM[t1/1]", "SSD=SSD[t2/1]"]);
		const writes = m.writes.length;
		m.echo("readingKey", G5[0]);
		await m.flush();
		const back = ["PUMP=PUMPX[t0/1]", "GPU=GPU2[t1/1]", "VRM=VRM[t2/1]", "SSD=SSD[t3/1]"];
		assert.deepEqual(panelCells(m), back);
		assert.deepEqual(await deckCells(m.store, gst(NO_LINKS)), back);
		assert.equal(m.writes.length, writes);
	});

	it("a re-pick by settings echo on a version 2 plan hides the cell in place, writes nothing, and picking back restores it", async () => {
		const seed = { ...base, readingKey: G5[0], detailKeys: [G5[1], G5[2], G5[3], G5[4]], detailTilesVersion: 2, detailTiles: perReading(["GPU", "PUMP", "VRM", "SSD"]) };
		const m = await opened(seed, gst(NO_LINKS));
		m.echo("readingKey", G5[2]);
		await m.flush();
		assert.deepEqual(panelCells(m), ["GPU=GPU[t0/1]", "VRM=VRM[t1/1]", "SSD=SSD[t2/1]"]);
		assert.deepEqual(parked(m), ["PUMP"]);
		assert.ok(ownNote(m));
		assert.deepEqual(await deckCells(m.store, gst(NO_LINKS)), panelCells(m));
		m.echo("readingKey", G5[0]);
		await m.flush();
		assert.deepEqual(panelCells(m), ["GPU=GPU[t0/1]", "PUMP=PUMP[t1/1]", "VRM=VRM[t2/1]", "SSD=SSD[t3/1]"]);
		assert.equal(m.writes.length, 0);
	});

	it("an opener reading past the plan's cells shows no note, an edit leaves it in place, and picking back shows it there", async () => {
		const seed = { ...base, readingKey: G5[0], detailKeys: [G5[1], G5[2], G5[3], G5[4]], detailTilesVersion: 2, detailTiles: perReading(["GPU"]) };
		const m = await opened(seed, gst(NO_LINKS));
		m.echo("readingKey", G5[3]);
		await m.flush();
		const shown = ["GPU=GPU[t0/1]", "PUMP=[t1/1]", "SSD=[t2/1]"];
		assert.deepEqual(panelCells(m), shown);
		assert.ok(!ownNote(m), "nothing moves on the next edit, so there is nothing to say");
		// The rename grows the plan to two cells, and VRM still has two
		// listed readings before it: past the plan, it keeps its place.
		await rename(m, G5[2]!, "PUMP");
		assert.deepEqual(panelCells(m), ["GPU=GPU[t0/1]", "PUMP=PUMP[t1/1]", "SSD=[t2/1]"]);
		assert.deepEqual(keysOf(m), ["GPU", "PUMP", "VRM", "SSD"]);
		assert.deepEqual(plain(m.store.detailTiles), [{ size: 1, labels: ["GPU"] }, { size: 1, labels: ["PUMP"], colors: [null], cellLabels: true }]);
		assert.deepEqual(await deckCells(m.store, gst(NO_LINKS)), panelCells(m));
		const writes = m.writes.length;
		m.echo("readingKey", G5[0]);
		await m.flush();
		const back = ["GPU=GPU[t0/1]", "PUMP=PUMP[t1/1]", "VRM=[t2/1]", "SSD=[t3/1]"];
		assert.deepEqual(panelCells(m), back, "VRM shows where it was, as 1.7.0 showed it");
		assert.deepEqual(await deckCells(m.store, gst(NO_LINKS)), back);
		assert.equal(m.writes.length, writes);
	});

	// An opener spelling listed past the plan stays in
	// place through an edit, so unlinking or picking back shows that reading
	// where it was, as 1.7.0 showed it, in the panel and on the deck.
	it("a linked alias past the plan stays in place through an edit, and unlinking shows it where it was", async () => {
		const m = await opened({ ...base, readingKey: S5[0], detailKeys: [G5[1], G5[2], G5[3], G5[0]], detailTilesVersion: 2, detailTiles: perReading(["GPU", "PUMP"]) }, gst(NO_LINKS));
		await relink(m, gst(PAIR0));
		assert.deepEqual(panelCells(m), ["GPU=GPU[t0/1]", "PUMP=PUMP[t1/1]", "VRM=[t2/1]"]);
		assert.ok(!ownNote(m));
		await rename(m, G5[1]!, "GPU2");
		assert.deepEqual(keysOf(m), ["GPU", "PUMP", "VRM", "CPU"], "the alias keeps its place");
		assert.deepEqual(plain(m.store.detailTiles), [{ size: 1, labels: ["GPU2"] }, { size: 1, labels: ["PUMP"] }]);
		assert.equal(m.store.detailTilesVersion, 2);
		const writes = m.writes.length;
		await relink(m, gst(NO_LINKS));
		const unlinked = ["GPU=GPU2[t0/1]", "PUMP=PUMP[t1/1]", "VRM=[t2/1]", "CPU=[t3/1]"];
		assert.deepEqual(panelCells(m), unlinked);
		assert.deepEqual(await deckCells(m.store, gst(NO_LINKS)), unlinked);
		assert.equal(m.writes.length, writes, "unlinking writes nothing");
	});

	it("a Reading pick through this panel past a 1.7.0 plan, an edit, and picking back show the list in its own order", async () => {
		const m = await opened({ ...base, readingKey: G5[0], detailKeys: [G5[1], G5[2], G5[3], G5[4]], detailTiles: perReading(["GPU"]) }, gst(NO_LINKS));
		await pick(m, G5[3]!);
		assert.deepEqual(panelCells(m), ["GPU=GPU[t0/1]", "PUMP=[t1/1]", "SSD=[t2/1]"]);
		await rename(m, G5[2]!, "PUMP");
		assert.equal(m.store.detailTilesVersion, 2);
		assert.deepEqual(keysOf(m), ["GPU", "PUMP", "VRM", "SSD"]);
		await pick(m, G5[0]!);
		const back = ["GPU=GPU[t0/1]", "PUMP=PUMP[t1/1]", "VRM=[t2/1]", "SSD=[t3/1]"];
		assert.deepEqual(panelCells(m), back);
		assert.deepEqual(await deckCells(m.store, gst(NO_LINKS)), back);
	});

	// The note says the next edit can move the hidden reading to the front,
	// so it shows exactly when an edit that keeps the shown sizes does that:
	// a hidden cell with a grouped reading after it. One at the end of its
	// group keeps its place and its cell, label or not, so unlinking shows
	// the group as it was.
	const noteCases: { name: string; keys: string[]; tiles: unknown[]; note: boolean; after: string[]; unlinked: string[] }[] = [
		{
			name: "wearing nothing at the end of a triple",
			keys: [G5[1]!, G5[2]!, G5[0]!, G5[3]!],
			tiles: [{ size: 3, labels: ["GPU", "PUMP", ""] }],
			note: false,
			after: ["GPU", "PUMP", "CPU", "VRM"],
			unlinked: ["GPU=GPU2[t0/3]", "PUMP=PUMP[t0/3]", "CPU=[t0/3]", "VRM=[t1/1]"]
		},
		{
			name: "wearing a label at the end of a triple",
			keys: [G5[1]!, G5[2]!, G5[0]!, G5[3]!],
			tiles: [{ size: 3, labels: ["GPU", "PUMP", "CPU"] }],
			note: false,
			after: ["GPU", "PUMP", "CPU", "VRM"],
			unlinked: ["GPU=GPU2[t0/3]", "PUMP=PUMP[t0/3]", "CPU=CPU[t0/3]", "VRM=[t1/1]"]
		},
		{
			name: "wearing nothing mid-triple",
			keys: [G5[1]!, G5[0]!, G5[2]!, G5[3]!],
			tiles: [{ size: 3, labels: ["GPU", "", "PUMP"] }],
			note: true,
			after: ["CPU", "GPU", "PUMP", "VRM"],
			unlinked: ["CPU=[t0/1]", "GPU=GPU2[t1/2]", "PUMP=PUMP[t1/2]", "VRM=[t2/1]"]
		},
		{
			name: "wearing a label mid-triple",
			keys: [G5[1]!, G5[0]!, G5[2]!, G5[3]!],
			tiles: [{ size: 3, labels: ["GPU", "CPU", "PUMP"] }],
			note: true,
			after: ["CPU", "GPU", "PUMP", "VRM"],
			unlinked: ["CPU=CPU[t0/1]", "GPU=GPU2[t1/2]", "PUMP=PUMP[t1/2]", "VRM=[t2/1]"]
		}
	];
	for (const { name, keys, tiles, note, after, unlinked } of noteCases) {
		it(`the hidden-cell note forecasts the next edit: ${name}`, async () => {
			const m = await opened({ ...base, readingKey: S5[0], detailKeys: keys, detailTilesVersion: 2, detailTiles: tiles }, gst(PAIR0));
			assert.equal(ownNote(m), note, JSON.stringify(notes(m)));
			await rename(m, G5[1]!, "GPU2");
			assert.deepEqual(keysOf(m), after);
			await relink(m, gst(NO_LINKS));
			assert.deepEqual(panelCells(m), unlinked);
			assert.deepEqual(await deckCells(m.store, gst(NO_LINKS)), unlinked);
		});
	}

	// A Reading pick never converts a plan saved by 1.7.0. An unmarked plan
	// cannot say which walk saved it, so a pick writes the reading alone, as
	// 1.7.0 did, and leaves the stored list and plan exactly as they were.
	// The labels can sit one reading off while the pick lasts; picking back,
	// or unlinking, shows the plan as saved. Only an explicit list or tile
	// edit stores the version 2 form.
	const pickCases: { name: string; seed: Record<string, unknown>; links: unknown[]; open: string[]; picks: [string, string[]][]; unlinked?: string[] }[] = [
		{
			name: "the opener listed, picking a listed reading and back",
			seed: { readingKey: G5[0], detailKeys: [G5[0], G5[1], G5[2], G5[3]], detailTiles: [{ size: 2, labels: ["L1", "L2"] }, { size: 2, labels: ["L3", "L4"] }] },
			links: NO_LINKS,
			open: ["GPU=L1[t0/2]", "PUMP=L2[t0/2]", "VRM=L3[t1/1]"],
			picks: [
				[G5[2]!, ["CPU=L1[t0/2]", "GPU=L2[t0/2]", "VRM=L3[t1/1]"]],
				[G5[0]!, ["GPU=L1[t0/2]", "PUMP=L2[t0/2]", "VRM=L3[t1/1]"]]
			]
		},
		{
			// The reported case: authored before the pair, which now hides CPU.
			name: "a pair hides a listed key, picking an unlisted reading",
			seed: { readingKey: S5[0], detailKeys: [G5[0], G5[1], G5[2], G5[3]], detailTiles: perReading(["CPU", "GPU", "PUMP", "VRM"]) },
			links: PAIR0,
			open: ["GPU=CPU[t0/1]", "PUMP=GPU[t1/1]", "VRM=PUMP[t2/1]"],
			picks: [[G5[4]!, ["CPU=CPU[t0/1]", "GPU=GPU[t1/1]", "PUMP=PUMP[t2/1]", "VRM=VRM[t3/1]"]]],
			unlinked: ["CPU=CPU[t0/1]", "GPU=GPU[t1/1]", "PUMP=PUMP[t2/1]", "VRM=VRM[t3/1]"]
		},
		{
			// 1.7.0 re-picked the opener onto a listed reading; picking the
			// earlier Reading brings the quad back as stored.
			name: "a re-pick shifted the quad, picking the earlier Reading back",
			seed: { readingKey: G5[2], detailKeys: [G5[1], G5[2], G5[3], G5[4]], detailTiles: [{ size: 4, labels: ["GPU", "PUMP", "VRM", "SSD"], colors: RGBY }] },
			links: NO_LINKS,
			open: ["GPU=GPU[t0/3]", "VRM=PUMP[t0/3]", "SSD=VRM[t0/3]"],
			picks: [[G5[0]!, ["GPU=GPU@#FF0000[t0/4]", "PUMP=PUMP@#00FF00[t0/4]", "VRM=VRM@#0000FF[t0/4]", "SSD=SSD@#FFFF00[t0/4]"]]]
		},
		{
			// A hidden linked duplicate keeps its key and its own cell in storage.
			name: "a hidden linked duplicate, picking a listed reading and back",
			seed: { readingKey: G5[0], detailKeys: [G5[1], S5[1], G5[2], G5[3], G5[4]], detailTiles: perReading(["GPU", "GPU-S", "PUMP", "VRM", "SSD"]) },
			links: [pair(1)],
			open: ["GPU=GPU[t0/1]", "PUMP=PUMP[t1/1]", "VRM=VRM[t2/1]", "SSD=SSD[t3/1]"],
			picks: [
				[G5[2]!, ["GPU=GPU[t0/1]", "VRM=PUMP[t1/1]", "SSD=VRM[t2/1]"]],
				[G5[0]!, ["GPU=GPU[t0/1]", "PUMP=PUMP[t1/1]", "VRM=VRM[t2/1]", "SSD=SSD[t3/1]"]]
			],
			unlinked: ["GPU=GPU[t0/1]", "GPU=GPU-S[t1/1]", "PUMP=PUMP[t2/1]", "VRM=VRM[t3/1]", "SSD=SSD[t4/1]"]
		},
		{
			// The old opener sits past the plan's cells: nothing moves at all.
			name: "the opener past the plan, picking an unlisted reading",
			seed: { readingKey: G5[3], detailKeys: [G5[0], G5[1], G5[2], G5[3]], detailTiles: perReading(["CPU", "GPU"]) },
			links: NO_LINKS,
			open: ["CPU=CPU[t0/1]", "GPU=GPU[t1/1]", "PUMP=[t2/1]"],
			picks: [[G5[4]!, ["CPU=CPU[t0/1]", "GPU=GPU[t1/1]", "PUMP=[t2/1]", "VRM=[t3/1]"]]]
		}
	];
	for (const { name, seed, links, open, picks, unlinked } of pickCases) {
		it(`a Reading pick on a plan saved by 1.7.0 writes the reading alone: ${name}`, async () => {
			const m = await opened({ ...base, ...seed }, gst(links));
			assert.deepEqual(panelCells(m), open);
			const stored = JSON.stringify({ detailKeys: m.store.detailKeys, detailTiles: m.store.detailTiles });
			for (const [key, cells] of picks) {
				const writes = m.writes.length;
				await pick(m, key);
				assert.deepEqual(m.writes.slice(writes).map((w) => w.name), ["readingKey"], `picking ${nameOf(key)} writes the reading alone`);
				assert.equal(m.store.readingKey, key);
				assert.equal(m.store.detailTilesVersion, undefined, "no marker");
				assert.equal(JSON.stringify({ detailKeys: m.store.detailKeys, detailTiles: m.store.detailTiles }), stored, "the list and the plan stay as stored");
				assert.deepEqual(panelCells(m), cells, `after picking ${nameOf(key)}`);
				assert.deepEqual(await deckCells(m.store, gst(links)), cells, "the deck agrees");
			}
			if (unlinked !== undefined) {
				const writes = m.writes.length;
				await relink(m, gst(NO_LINKS));
				assert.deepEqual(panelCells(m), unlinked);
				assert.deepEqual(await deckCells(m.store, gst(NO_LINKS)), unlinked);
				assert.equal(m.writes.length, writes, "unlinking writes nothing");
			}
		});
	}

	it("picking the same reading, or picking with a flat list, writes only the reading", async () => {
		const plan = { ...base, readingKey: G5[0], detailKeys: [G5[0], G5[1], G5[2]], detailTiles: perReading(["L1", "L2"]) };
		const same = await opened(plan, gst(NO_LINKS));
		await pick(same, G5[0]!);
		assert.ok(same.writes.every((w) => w.name === "readingKey"), JSON.stringify(same.writes.map((w) => w.name)));
		assert.equal(same.store.detailTilesVersion, undefined);
		const flat = await opened({ ...base, readingKey: G5[0], detailKeys: [G5[0], G5[1], G5[2]] }, gst(NO_LINKS));
		await pick(flat, G5[2]!);
		assert.deepEqual(flat.writes.map((w) => w.name), ["readingKey"]);
		assert.equal(flat.store.detailTilesVersion, undefined);
		assert.deepEqual(plain(flat.store.detailKeys), [G5[0], G5[1], G5[2]]);
		const filter = await openPanel("reading", { ...plan, detailMode: "filter", detailFilter: "Temp" }, gst(NO_LINKS));
		assert.equal(filter.writes.length, 0);
		await pick(filter, G5[2]!);
		assert.deepEqual(filter.writes.map((w) => w.name), ["readingKey"], "a filter view writes the reading alone");
	});

	// Plans saved by 1.7.0 render exactly as 1.7.0 rendered them, labels one
	// cell off included where a link or a re-pick hides a listed key, until
	// their next edit. Opening never writes, and the panel matches the deck.
	const quadPlusOne = [{ size: 4, labels: ["CPU", "GPU", "PUMP", "VRM"], colors: RGBY }, { size: 1, labels: ["SSD"] }];
	const legacy: [string, Record<string, unknown>, OkStatus, string[]][] = [
		["S1d Gadget, the opener linked", { readingKey: S5[0], detailKeys: [...G5], detailTiles: quadPlusOne }, gst(PAIR0), ["GPU=CPU@#FF0000[t0/4]", "PUMP=GPU@#00FF00[t0/4]", "VRM=PUMP@#0000FF[t0/4]", "SSD=VRM@#FFFF00[t0/4]"]],
		["S2 opener alias mid-list", { readingKey: S5[0], detailKeys: [G5[1], G5[2], G5[0], G5[3], G5[4]], detailTiles: perReading(["GPU", "PUMP", "CPU", "VRM", "SSD"]) }, gst(ALL5), ["GPU=GPU[t0/1]", "PUMP=PUMP[t1/1]", "VRM=CPU[t2/1]", "SSD=VRM[t3/1]"]],
		["S3 opener alias and a duplicate", { readingKey: S5[0], detailKeys: [G5[0], G5[1], S5[1], G5[2], G5[3]], detailTiles: perReading(["CPU", "GPU", "GPU", "PUMP", "VRM"]) }, gst(ALL5), ["GPU=CPU[t0/1]", "PUMP=GPU[t1/1]", "VRM=PUMP[t2/1]"]],
		["S3c a duplicate only", { readingKey: S5[0], detailKeys: [G5[1], S5[1], G5[2], G5[3]], detailTiles: perReading(["GPU", "GPU", "PUMP", "VRM"]) }, gst(ALL5), ["GPU=GPU[t0/1]", "PUMP=PUMP[t1/1]", "VRM=VRM[t2/1]"]],
		["S4b no links, opener re-picked onto a listed reading", { readingKey: G5[2], detailKeys: [G5[1], G5[2], G5[3], G5[4]], detailTiles: perReading(["GPU", "PUMP", "VRM", "SSD"]) }, gst(NO_LINKS), ["GPU=GPU[t0/1]", "VRM=PUMP[t1/1]", "SSD=VRM[t2/1]"]]
	];
	for (const [name, seed, status, cells] of legacy) {
		it(`a plan saved by 1.7.0 reads as 1.7.0 read it: ${name}`, async () => {
			const m = await opened({ ...base, ...seed }, status);
			assert.deepEqual(panelCells(m), cells);
			assert.equal(m.store.detailTilesVersion, undefined);
			// Its hidden cell is not kept in place, so the note would be false.
			assert.ok(!ownNote(m), JSON.stringify(notes(m)));
		});
	}

	it("a flat list with the opener's alias parked mid-list stays flat and unmarked through an edit", async () => {
		const m = await opened({ ...base, readingKey: S5[0], detailKeys: [G5[1], G5[0], G5[2], G5[3]] }, gst(PAIR0));
		clickChip(m, G5[3]!, '.hw-detail-move[data-move="-1"]');
		await m.flush();
		assert.deepEqual(keysOf(m), ["GPU", "CPU", "VRM", "PUMP"]);
		assert.deepEqual(plain(m.store.detailTiles), []);
		assert.equal(m.store.detailTilesVersion, undefined);
		assert.ok(m.writes.every((w) => w.name !== "detailTilesVersion"));
	});

	it("the filter view leaves out the opener on the deck and in the panel's count, after a re-pick too", async () => {
		// "U Temp" matches CPU Temp and GPU Temp only, so each opener leaves a
		// different count: a count that did not follow the pick would show.
		const seed = { ...base, detailMode: "filter", detailFilter: "U Temp", readingKey: S5[0] };
		const status = gst(PAIR0);
		const m = await openPanel("reading", seed, status);
		const deckKeys = async (readingKey: string): Promise<string[]> => {
			const nav = new DetailNavigator({ switchProfile: async () => {} });
			assert.equal(await nav.enter({ deviceId: "f", deviceType: 0, settings: { ...seed, readingKey }, snapshot: status.snapshot }), "entered");
			const keys = nav.stateFor("f")!.group.keys.map(nameOf);
			assert.deepEqual(nav.stateFor("f")!.tilePlan, [], "a filter view has no tile plan");
			nav.shutdown();
			return keys;
		};
		const counted = (n: number): string => `Matches ${n} reading${n === 1 ? "" : "s"} right now.`;
		const count = (): string => m.el("detail-filter-count").textContent;
		const first = await deckKeys(S5[0]!);
		assert.deepEqual(first, ["GPU"], "the linked opener CPU is left out");
		assert.equal(count(), counted(first.length));
		// A re-pick another panel or the app delivers as a settings echo.
		m.echo("readingKey", G5[2]);
		await m.flush();
		const echoed = await deckKeys(G5[2]!);
		assert.deepEqual(echoed, ["CPU", "GPU"], "PUMP is not a match, so nothing is left out");
		assert.equal(count(), counted(echoed.length));
		assert.equal(m.writes.length, 0);
		// This panel's own pick, which the app never echoes back.
		await pick(m, G5[1]!);
		const own = await deckKeys(G5[1]!);
		assert.deepEqual(own, ["CPU"]);
		assert.equal(count(), counted(own.length));
		assert.deepEqual(m.writes.map((w) => w.name), ["readingKey"]);
	});

	it("a | union counts in the panel what the deck lists, and an all-empty union refuses on both", async () => {
		// Issue #35: the panel's live count and the deck's list come from two
		// copies of the grammar; both run here through production code.
		const seed = { ...base, detailMode: "filter", detailFilter: "pump | ssd|gpu temp", readingKey: S5[0] };
		const status = gst(PAIR0);
		const m = await openPanel("reading", seed, status);
		const deckKeys = async (detailFilter: string): Promise<string[] | "unresolved"> => {
			const nav = new DetailNavigator({ switchProfile: async () => {} });
			const entered = await nav.enter({ deviceId: "u", deviceType: 0, settings: { ...seed, detailFilter }, snapshot: status.snapshot });
			const keys = entered === "entered" ? nav.stateFor("u")!.group.keys.map(nameOf) : "unresolved";
			nav.shutdown();
			return keys;
		};
		const count = (): string => m.el("detail-filter-count").textContent;
		assert.deepEqual(await deckKeys(seed.detailFilter), ["GPU", "PUMP", "SSD"], "HWiNFO's order, not the typed order");
		assert.equal(count(), "Matches 3 readings right now.");
		m.echo("detailFilter", "cpu|gpu|U Temp");
		await m.flush();
		assert.deepEqual(await deckKeys("cpu|gpu|U Temp"), ["GPU"], "the linked opener CPU stays out, and GPU is listed once");
		assert.equal(count(), "Matches 1 reading right now.");
		m.echo("detailFilter", " | | ");
		await m.flush();
		assert.equal(await deckKeys(" | | "), "unresolved");
		assert.equal(count(), "Type a pattern; the view refuses to open while it is empty.");
		assert.equal(m.writes.length, 0, "following the filter writes nothing");
	});

	it("a plan marked with the string \"2\" reads as version 2 in the panel and on the deck", async () => {
		const m = await opened({ ...base, readingKey: S5[0], detailKeys: [...G5], detailTilesVersion: "2", detailTiles: quadPlusOne }, gst(PAIR0));
		assert.deepEqual(panelCells(m), ["GPU=GPU[t0/3]", "PUMP=PUMP[t0/3]", "VRM=VRM[t0/3]", "SSD=SSD[t1/1]"]);
		assert.ok(ownNote(m));
	});

	it("a flat move under the link keeps the hidden reading's label and color, and unlinking shows them", async () => {
		const lead = { size: 1, labels: ["CPU"], colors: ["#FF0000"] };
		const m = await opened({ ...base, readingKey: S5[0], detailKeys: [G5[0], G5[1], G5[2]], detailTilesVersion: 2, detailTiles: [lead] }, gst(PAIR0));
		assert.deepEqual(panelCells(m), ["GPU=[t0/1]", "PUMP=[t1/1]"]);
		clickChip(m, G5[2]!, '.hw-detail-move[data-move="-1"]');
		await m.flush();
		assert.deepEqual(keysOf(m), ["CPU", "PUMP", "GPU"]);
		assert.deepEqual(plain(m.store.detailTiles), [lead], "the hidden reading's tile is stored as it was");
		assert.equal(m.store.detailTilesVersion, 2);
		await relink(m, gst(NO_LINKS));
		const unlinked = ["CPU=CPU[t0/1]", "PUMP=[t1/1]", "GPU=[t2/1]"];
		assert.deepEqual(panelCells(m), unlinked);
		assert.deepEqual(await deckCells(m.store, gst(NO_LINKS)), unlinked);
		assert.deepEqual(detailTilesOf(m.store)[0]?.colors, ["#FF0000"]);
	});

	it("an edit under the link stores the hidden reading's leading tile byte for byte, unknown fields included", async () => {
		const lead = { size: 1, labels: ["CPU"], futureTile: { keep: 1 } };
		const m = await opened({ ...base, readingKey: S5[0], detailKeys: [...G5], detailTilesVersion: 2, detailTiles: [lead, ...perReading(["GPU", "PUMP", "VRM", "SSD"])] }, gst(PAIR0));
		await rename(m, G5[4]!, "NVME");
		const stored = plain(m.store.detailTiles) as Record<string, unknown>[];
		assert.deepEqual(stored[0], lead);
		assert.deepEqual(stored.slice(1).map((t) => (t.labels as string[])[0]), ["GPU", "PUMP", "VRM", "NVME"]);
		assert.deepEqual(plain(m.store.detailKeys), G5);
	});

	it("two edits under the link keep the hidden reading's label and color", async () => {
		const seed = { ...base, readingKey: S5[0], detailKeys: [...G5], detailTilesVersion: 2, detailTiles: quadPlusOne };
		const m = await opened(seed, gst(PAIR0));
		const lead = { size: 1, labels: ["CPU"], colors: ["#FF0000"], cellLabels: true };
		await rename(m, G5[4]!, "NVME");
		assert.deepEqual((plain(m.store.detailTiles) as unknown[])[0], lead, "after the first edit");
		await rename(m, G5[1]!, "GPU2");
		assert.deepEqual((plain(m.store.detailTiles) as unknown[])[0], lead, "after the second edit");
		await relink(m, gst(NO_LINKS));
		assert.equal(panelCells(m)[0], "CPU=CPU[t0/1]");
		assert.deepEqual(await deckCells(m.store, gst(NO_LINKS)), panelCells(m));
	});

	it("an automatic hue on the hidden cell stays automatic through an edit under the link", async () => {
		const seed = { ...base, readingKey: S5[0], detailKeys: [...G5], detailTilesVersion: 2, detailTiles: [{ size: 4, labels: ["CPU", "GPU", "PUMP", "VRM"], colors: ["#4CC2FF", "#00FF00", "#0000FF", "#FFFF00"], automaticColors: [true, false, false, false] }, { size: 1, labels: ["SSD"] }] };
		const m = await opened(seed, gst(PAIR0));
		await rename(m, G5[4]!, "NVME");
		const lead = detailTilesOf(m.store)[0];
		assert.deepEqual(lead?.colors, ["#4CC2FF"]);
		assert.deepEqual(lead?.automaticColors, [true], JSON.stringify((plain(m.store.detailTiles) as unknown[])[0]));
	});

	it("a hidden cell past a tile's first cell leads with its own label and color after an edit", async () => {
		const seed = { ...base, readingKey: S5[0], detailKeys: [G5[1], G5[0], G5[2], G5[3], G5[4]], detailTilesVersion: 2, detailTiles: [{ size: 4, labels: ["GPU", "CPU", "PUMP", "VRM"], colors: RGBY }, { size: 1, labels: ["SSD"] }] };
		const m = await opened(seed, gst(PAIR0));
		assert.deepEqual(panelCells(m), ["GPU=GPU[t0/3]", "PUMP=PUMP[t0/3]", "VRM=VRM[t0/3]", "SSD=SSD[t1/1]"]);
		await rename(m, G5[4]!, "NVME");
		assert.deepEqual((plain(m.store.detailTiles) as unknown[])[0], { size: 1, labels: ["CPU"], colors: ["#00FF00"], cellLabels: true });
		await relink(m, gst(NO_LINKS));
		assert.equal(panelCells(m)[0], "CPU=CPU[t0/1]");
		assert.deepEqual(await deckCells(m.store, gst(NO_LINKS)), panelCells(m));
	});

	it("the documented remedy: an edit made while a 1.7.0 plan's labels sit right stores version 2, and the pair then moves nothing", async () => {
		// Authored before the pair: remove it, edit, add it again.
		const before = await opened({ ...base, readingKey: S5[0], detailKeys: [...G5], detailTiles: quadPlusOne }, gst(PAIR0));
		assert.deepEqual(panelCells(before), ["GPU=CPU@#FF0000[t0/4]", "PUMP=GPU@#00FF00[t0/4]", "VRM=PUMP@#0000FF[t0/4]", "SSD=VRM@#FFFF00[t0/4]"]);
		await relink(before, gst(NO_LINKS));
		await rename(before, G5[4]!, "SSD2");
		assert.equal(before.store.detailTilesVersion, 2);
		await relink(before, gst(PAIR0));
		const linked = ["GPU=GPU[t0/3]", "PUMP=PUMP[t0/3]", "VRM=VRM[t0/3]", "SSD=SSD2[t1/1]"];
		assert.deepEqual(panelCells(before), linked);
		assert.deepEqual(await deckCells(before.store, gst(PAIR0)), linked);
		// Authored under the pair: edit while it stands, then remove it.
		const under = await opened({ ...base, readingKey: S5[0], detailKeys: [...G5], detailTiles: perReading(["GPU", "PUMP", "VRM", "SSD"]) }, gst(PAIR0));
		await rename(under, G5[4]!, "SSD2");
		assert.equal(under.store.detailTilesVersion, 2);
		await relink(under, gst(NO_LINKS));
		const unlinked = ["CPU=[t0/1]", "GPU=GPU[t1/1]", "PUMP=PUMP[t2/1]", "VRM=VRM[t3/1]", "SSD=SSD2[t4/1]"];
		assert.deepEqual(panelCells(under), unlinked);
		assert.deepEqual(await deckCells(under.store, gst(NO_LINKS)), unlinked);
	});

	// A hidden opener spelling with no listed reading after it inside the
	// plan keeps its place and its cell through every edit (the unfilled end
	// of a partly filled tile included), so unlinking or picking back shows
	// its tile as 1.7.0 showed it.
	async function removeChip(m: Mounted, key: string): Promise<void> {
		clickChip(m, key, ".hw-set-remove");
		await m.flush();
	}

	it("a 1.7.0 quad whose last cell the opener's alias fills keeps that reading in the quad through edits under the link and a reopen", async () => {
		const m = await opened({ ...base, readingKey: S5[0], detailKeys: [G5[1], G5[2], G5[3], G5[0]], detailTiles: [{ size: 4, labels: ["GPU", "PUMP", "VRM"] }] }, gst(NO_LINKS));
		assert.deepEqual(panelCells(m), ["GPU=GPU@#4CC2FF[t0/4]", "PUMP=PUMP@#FF7E8E[t0/4]", "VRM=VRM@#38CD89[t0/4]", "CPU=@#D4AB33[t0/4]"]);
		await relink(m, gst(PAIR0));
		await rename(m, G5[1]!, "GPU2");
		assert.deepEqual(keysOf(m), ["GPU", "PUMP", "VRM", "CPU"], "the alias keeps its place, as 1.7.0 kept it");
		assert.deepEqual(plain(m.store.detailTiles), [{ size: 4, labels: ["GPU2", "PUMP", "VRM"] }]);
		assert.equal(m.store.detailTilesVersion, 2);
		assert.ok(!ownNote(m), "the next edit moves nothing either");
		await rename(m, G5[2]!, "PUMP2");
		assert.deepEqual(plain(m.store.detailTiles), [{ size: 4, labels: ["GPU2", "PUMP2", "VRM"] }], "a second edit keeps the quad");
		const again = await opened(plain(m.store) as Record<string, unknown>, gst(PAIR0));
		await rename(again, G5[3]!, "VRM2");
		assert.deepEqual(keysOf(again), ["GPU", "PUMP", "VRM", "CPU"]);
		await relink(again, gst(NO_LINKS));
		const back = ["GPU=GPU2@#4CC2FF[t0/4]", "PUMP=PUMP2@#FF7E8E[t0/4]", "VRM=VRM2@#38CD89[t0/4]", "CPU=@#D4AB33[t0/4]"];
		assert.deepEqual(panelCells(again), back, "unlinking shows the quad as 1.7.0 shows it");
		assert.deepEqual(await deckCells(again.store, gst(NO_LINKS)), back);
	});

	it("a Reading pick onto a 1.7.0 quad's last reading, two edits and picking back keep that reading's label and color in the quad", async () => {
		const m = await opened({ ...base, readingKey: G5[0], detailKeys: [G5[1], G5[2], G5[4], G5[3]], detailTiles: [{ size: 4, labels: ["GPU", "PUMP", "SSD", "VRM"], colors: RGBY }] }, gst(NO_LINKS));
		await pick(m, G5[3]!);
		assert.deepEqual(panelCells(m), ["GPU=GPU[t0/3]", "PUMP=PUMP[t0/3]", "SSD=SSD[t0/3]"], "the labels sit right while VRM is the opener");
		await rename(m, G5[1]!, "GPU2");
		assert.ok(!ownNote(m));
		await rename(m, G5[2]!, "PUMP2");
		assert.deepEqual(keysOf(m), ["GPU", "PUMP", "SSD", "VRM"]);
		assert.deepEqual(plain(m.store.detailTiles), [{ size: 4, labels: ["GPU2", "PUMP2", "SSD", "VRM"], colors: RGBY }]);
		await pick(m, G5[0]!);
		const back = ["GPU=GPU2@#FF0000[t0/4]", "PUMP=PUMP2@#00FF00[t0/4]", "SSD=SSD@#0000FF[t0/4]", "VRM=VRM@#FFFF00[t0/4]"];
		assert.deepEqual(panelCells(m), back, "VRM wears its own label and color in its own cell, as on 1.7.0");
		assert.deepEqual(await deckCells(m.store, gst(NO_LINKS)), back);
	});

	it("a 1.7.0 quad's last reading keeps its stored entries this build cannot read through two edits while it is the opener", async () => {
		const tile = { size: 4, labels: ["GPU", "PUMP", "SSD", " VRM "], colors: [null, null, null, "red"] };
		const m = await opened({ ...base, readingKey: G5[0], detailKeys: [G5[1], G5[2], G5[4], G5[3]], detailTiles: [tile] }, gst(NO_LINKS));
		await pick(m, G5[3]!);
		await rename(m, G5[1]!, "GPU2");
		assert.deepEqual(plain(m.store.detailTiles), [{ ...tile, labels: ["GPU2", "PUMP", "SSD", " VRM "] }], "the first edit keeps them in VRM's cell");
		await rename(m, G5[2]!, "PUMP2");
		assert.deepEqual(plain(m.store.detailTiles), [{ ...tile, labels: ["GPU2", "PUMP2", "SSD", " VRM "] }], "and so does the second");
		await pick(m, G5[0]!);
		assert.equal(panelCells(m)[3], "VRM=VRM@#D4AB33[t0/4]");
		assert.deepEqual(await deckCells(m.store, gst(NO_LINKS)), panelCells(m));
	});

	it("a version 2 quad whose last reading becomes the opener keeps it in the quad through an edit, with no note", async () => {
		const seed = { ...base, readingKey: G5[0], detailKeys: [G5[1], G5[2], G5[4], G5[3]], detailTilesVersion: 2, detailTiles: [{ size: 4, labels: ["GPU", "PUMP", "SSD", "VRM"], colors: RGBY }] };
		const m = await opened(seed, gst(NO_LINKS));
		m.echo("readingKey", G5[3]);
		await m.flush();
		assert.deepEqual(panelCells(m), ["GPU=GPU[t0/3]", "PUMP=PUMP[t0/3]", "SSD=SSD[t0/3]"]);
		assert.ok(!ownNote(m), "nothing moves on the next edit, so there is nothing to say");
		await rename(m, G5[1]!, "GPU2");
		assert.deepEqual(plain(m.store.detailKeys), seed.detailKeys);
		assert.deepEqual(plain(m.store.detailTiles), [{ size: 4, labels: ["GPU2", "PUMP", "SSD", "VRM"], colors: RGBY }]);
		assert.deepEqual(await deckCells(m.store, gst(NO_LINKS)), panelCells(m));
		m.echo("readingKey", G5[0]);
		await m.flush();
		const back = ["GPU=GPU2@#FF0000[t0/4]", "PUMP=PUMP@#00FF00[t0/4]", "SSD=SSD@#0000FF[t0/4]", "VRM=VRM@#FFFF00[t0/4]"];
		assert.deepEqual(panelCells(m), back);
		assert.deepEqual(await deckCells(m.store, gst(NO_LINKS)), back);
	});

	it("a hidden cell before its tile's unfilled cell keeps its place through an edit, and unlinking shows the tile as before", async () => {
		const seed = { ...base, readingKey: S5[0], detailKeys: [G5[1], G5[2], G5[0]], detailTilesVersion: 2, detailTiles: [{ size: 4, labels: ["GPU", "PUMP"] }] };
		const m = await opened(seed, gst(NO_LINKS));
		assert.deepEqual(panelCells(m), ["GPU=GPU[t0/3]", "PUMP=PUMP[t0/3]", "CPU=[t0/3]"]);
		await relink(m, gst(PAIR0));
		assert.ok(!ownNote(m));
		await rename(m, G5[1]!, "GPU2");
		assert.deepEqual(keysOf(m), ["GPU", "PUMP", "CPU"]);
		assert.deepEqual(plain(m.store.detailTiles), [{ size: 4, labels: ["GPU2", "PUMP"] }]);
		await relink(m, gst(NO_LINKS));
		const unlinked = ["GPU=GPU2[t0/3]", "PUMP=PUMP[t0/3]", "CPU=[t0/3]"];
		assert.deepEqual(panelCells(m), unlinked);
		assert.deepEqual(await deckCells(m.store, gst(NO_LINKS)), unlinked);
	});

	it("a hidden cell before an unfilled cell's stored label keeps its place and never wears that label", async () => {
		const seed = { ...base, readingKey: S5[0], detailKeys: [G5[1], G5[2], G5[0]], detailTilesVersion: 2, detailTiles: [{ size: 4, labels: ["GPU", "PUMP", "", "X"] }] };
		const m = await opened(seed, gst(PAIR0));
		await rename(m, G5[1]!, "GPU2");
		assert.deepEqual(keysOf(m), ["GPU", "PUMP", "CPU"]);
		assert.deepEqual(plain(m.store.detailTiles), [{ size: 4, labels: ["GPU2", "PUMP", "", "X"] }]);
		await relink(m, gst(NO_LINKS));
		const unlinked = ["GPU=GPU2[t0/3]", "PUMP=PUMP[t0/3]", "CPU=[t0/3]"];
		assert.deepEqual(panelCells(m), unlinked);
		assert.deepEqual(await deckCells(m.store, gst(NO_LINKS)), unlinked);
	});

	it("a hidden cell that had a tile of its own gets it back in place, at the plan's end or before tiles past the list", async () => {
		const end = await opened({ ...base, readingKey: S5[0], detailKeys: [G5[1], G5[2], G5[0], G5[3]], detailTilesVersion: 2, detailTiles: perReading(["GPU", "PUMP", "CPU"]) }, gst(PAIR0));
		await rename(end, G5[1]!, "GPU2");
		assert.deepEqual(keysOf(end), ["GPU", "PUMP", "CPU", "VRM"]);
		assert.deepEqual(detailTilesOf(end.store).map((t) => t.labels), [["GPU2"], ["PUMP"], ["CPU"]]);
		await relink(end, gst(NO_LINKS));
		const unlinked = ["GPU=GPU2[t0/1]", "PUMP=PUMP[t1/1]", "CPU=CPU[t2/1]", "VRM=[t3/1]"];
		assert.deepEqual(panelCells(end), unlinked);
		assert.deepEqual(await deckCells(end.store, gst(NO_LINKS)), unlinked);
		const before = await opened({ ...base, readingKey: S5[0], detailKeys: [G5[1], G5[0]], detailTilesVersion: 2, detailTiles: [{ size: 1, labels: ["GPU"] }, { size: 1, labels: ["CPU"] }, { size: 2 }] }, gst(PAIR0));
		await rename(before, G5[1]!, "GPU2");
		assert.deepEqual(plain(before.store.detailTiles), [{ size: 1, labels: ["GPU2"] }, { size: 1, labels: ["CPU"] }, { size: 2 }]);
	});

	const sizesShown = (m: Mounted): string[] => m.el("detail-list").querySelectorAll(".hw-tile-size").map((b) => b.textContent);
	async function resize(m: Mounted, key: string): Promise<void> {
		const holder = chips(m, "detail-list").find((c) => c.dataset.key === key)!.closest(".hw-tile")!;
		m.el("detail-list").fire("click", { target: holder.querySelector(".hw-tile-size")! });
		await m.flush();
	}

	// The edit that moves a 1.7.0 plan to version 2 gives the
	// hidden alias the empty cell it walks into, the cell 1.7.0 shows it in
	// once unlinked, so the stored size stays the one 1.7.0 keeps. Under the
	// link that tile shows one reading fewer; unlinked, its size control and
	// the next reading added read exactly as on 1.7.0.
	it("an edit on a 1.7.0 plan keeps the tile size 1.7.0 stored when the hidden alias walks into an empty cell of it", async () => {
		const m = await opened({ ...base, readingKey: S5[0], detailKeys: [G5[1], G5[2], G5[0]], detailTiles: [{ size: 3, labels: ["GPU", "PUMP"] }] }, gst(PAIR0));
		assert.deepEqual(sizesShown(m), ["×3"]);
		await rename(m, G5[1]!, "GPU2");
		assert.deepEqual(plain(m.store.detailTiles), [{ size: 3, labels: ["GPU2", "PUMP"] }], "the rename stores the size 1.7.0 stores");
		assert.equal(m.store.detailTilesVersion, 2);
		assert.deepEqual(sizesShown(m), ["×2"], "the hidden alias holds the third cell, so the tile shows one reading fewer");
		assert.deepEqual(keysOf(m), ["GPU", "PUMP", "CPU"]);
		assert.deepEqual(await deckCells(m.store, gst(PAIR0)), panelCells(m));
		await relink(m, gst(NO_LINKS));
		assert.deepEqual(sizesShown(m), ["×3"], "unlinked, the size control reads x3, as on 1.7.0");
		const unlinked = ["GPU=GPU2[t0/3]", "PUMP=PUMP[t0/3]", "CPU=[t0/3]"];
		assert.deepEqual(panelCells(m), unlinked, "as 1.7.0 shows it unlinked");
		assert.deepEqual(await deckCells(m.store, gst(NO_LINKS)), unlinked);
	});

	it("an edit on a 1.7.0 plan gives the hidden reading the stored cell 1.7.0 gives it, even in a tile with room", async () => {
		const m = await opened({ ...base, readingKey: G5[0], detailKeys: [G5[1], G5[2], G5[3]], detailTiles: [{ size: 3, labels: ["GPU", "PUMP", "VRM"], colors: [null, null, "#FFFF00"] }] }, gst(NO_LINKS));
		await pick(m, G5[3]!);
		await rename(m, G5[1]!, "GPU2");
		assert.deepEqual(plain(m.store.detailTiles), [{ size: 3, labels: ["GPU2", "PUMP", "VRM"], colors: [null, null, "#FFFF00"] }]);
		await pick(m, G5[0]!);
		const back = ["GPU=GPU2[t0/3]", "PUMP=PUMP[t0/3]", "VRM=VRM[t0/3]"];
		assert.deepEqual(panelCells(m), back, "VRM wears its own label, as on 1.7.0");
		assert.deepEqual(await deckCells(m.store, gst(NO_LINKS)), back);
	});

	it("a hidden cell that led its tile goes back at the head of what is left of it", async () => {
		const m = await opened({ ...base, readingKey: S5[0], detailKeys: [G5[1], G5[0]], detailTilesVersion: 2, detailTiles: [{ size: 1, labels: ["GPU"] }, { size: 3, labels: ["CPU"] }] }, gst(PAIR0));
		await rename(m, G5[1]!, "GPU2");
		assert.deepEqual(plain(m.store.detailTiles), [{ size: 1, labels: ["GPU2"] }, { size: 3, labels: ["CPU"] }]);
		assert.deepEqual(await deckCells(m.store, gst(PAIR0)), panelCells(m));
	});

	it("moving another tile keeps a hidden cell in the tile it came from", async () => {
		const seed = { ...base, readingKey: S5[0], detailKeys: [G5[4], G5[3], G5[1], G5[2], G5[0]], detailTilesVersion: 2, detailTiles: [{ size: 1, labels: ["S"] }, { size: 1, labels: ["V"] }, { size: 3, labels: ["GPU", "PUMP", "CPU"] }] };
		const m = await opened(seed, gst(PAIR0));
		const grip = m.el("detail-list").querySelector('.hw-tile-grip[data-tile="0"]');
		assert.ok(grip);
		m.el("detail-list").fire("keydown", { target: grip, key: "ArrowDown" });
		await m.flush();
		assert.deepEqual(keysOf(m), ["VRM", "SSD", "GPU", "PUMP", "CPU"]);
		assert.deepEqual(detailTilesOf(m.store).map((t) => t.labels), [["V"], ["S"], ["GPU", "PUMP", "CPU"]]);
		await relink(m, gst(NO_LINKS));
		const unlinked = ["VRM=V[t0/1]", "SSD=S[t1/1]", "GPU=GPU[t2/3]", "PUMP=PUMP[t2/3]", "CPU=CPU[t2/3]"];
		assert.deepEqual(panelCells(m), unlinked);
		assert.deepEqual(await deckCells(m.store, gst(NO_LINKS)), unlinked);
	});

	it("growing the tile a hidden cell sits in to four cells keeps the size you chose and moves that reading to the front", async () => {
		const seed = { ...base, readingKey: S5[0], detailKeys: [G5[1], G5[2], G5[0]], detailTilesVersion: 2, detailTiles: [{ size: 4, labels: ["GPU", "PUMP"] }] };
		const m = await opened(seed, gst(PAIR0));
		assert.deepEqual(sizesShown(m), ["×3"]);
		await resize(m, G5[1]!);
		assert.deepEqual(sizesShown(m), ["×4"], "the tile keeps the size you chose");
		assert.deepEqual(keysOf(m), ["CPU", "GPU", "PUMP"], "its cell has no room left in the tile");
		assert.deepEqual(plain(m.store.detailTiles), [{ size: 1 }, { size: 4, labels: ["GPU", "PUMP"] }]);
		assert.deepEqual(await deckCells(m.store, gst(PAIR0)), panelCells(m));
	});

	it("growing a tile over the opener's reading past the plan to four cells moves that reading to the front and leaves the stored label where it was", async () => {
		const seed = { ...base, readingKey: S5[0], detailKeys: [G5[1], G5[2], G5[3], G5[0]], detailTilesVersion: 2, detailTiles: [{ size: 3, labels: ["GPU", "PUMP", "VRM", "X"] }] };
		const m = await opened(seed, gst(PAIR0));
		await resize(m, G5[1]!);
		assert.deepEqual(sizesShown(m), ["×4"]);
		assert.deepEqual(keysOf(m), ["CPU", "GPU", "PUMP", "VRM"]);
		assert.deepEqual(detailTilesOf(m.store).map((t) => t.labels), [[""], ["GPU", "PUMP", "VRM", "X"]]);
		await relink(m, gst(NO_LINKS));
		const unlinked = ["CPU=[t0/1]", "GPU=GPU[t1/3]", "PUMP=PUMP[t1/3]", "VRM=VRM[t1/3]"];
		assert.deepEqual(panelCells(m), unlinked, "CPU does not wear the stored X");
		assert.deepEqual(await deckCells(m.store, gst(NO_LINKS)), unlinked);
	});

	it("clearing the tile before a hidden cell keeps the hidden reading in place, labelled or not", async () => {
		// The cleared tile is pruned from the shown plan; a hidden cell that
		// wears a label keeps its place behind a default tile in its stead.
		const labelled = await opened({ ...base, readingKey: S5[0], detailKeys: [G5[1], G5[2], G5[0], G5[3]], detailTilesVersion: 2, detailTiles: perReading(["GPU", "PUMP", "CPU"]) }, gst(PAIR0));
		assert.ok(!ownNote(labelled));
		await rename(labelled, G5[2]!, "");
		assert.deepEqual(keysOf(labelled), ["GPU", "PUMP", "CPU", "VRM"]);
		assert.deepEqual(plain(labelled.store.detailTiles), [{ size: 1, labels: ["GPU"] }, { size: 1, labels: [""], colors: [null], cellLabels: true }, { size: 1, labels: ["CPU"] }]);
		assert.deepEqual(await deckCells(labelled.store, gst(PAIR0)), panelCells(labelled));
		assert.ok(!ownNote(labelled));
		await relink(labelled, gst(NO_LINKS));
		const back = ["GPU=GPU[t0/1]", "PUMP=[t1/1]", "CPU=CPU[t2/1]", "VRM=[t3/1]"];
		assert.deepEqual(panelCells(labelled), back);
		assert.deepEqual(await deckCells(labelled.store, gst(NO_LINKS)), back);
		// A second spelling wearing a label behind one that went past the plan
		// has no place to keep, so it leads.
		const two = await opened({ ...base, readingKey: S5[0], detailKeys: [G5[1], G5[2], G5[0], S5[0]], detailTilesVersion: 2, detailTiles: [{ size: 1, labels: ["GPU"] }, { size: 1, labels: ["PUMP"] }, { size: 2, labels: ["", "SM"] }] }, gst(PAIR0));
		await rename(two, G5[2]!, "");
		assert.deepEqual(plain(two.store.detailKeys), [S5[0], G5[1], G5[2], G5[0]]);
		assert.deepEqual(detailTilesOf(two.store).map((t) => t.labels), [["SM"], ["GPU"]]);
		assert.deepEqual(await deckCells(two.store, gst(PAIR0)), panelCells(two));
		const plainCell = await opened({ ...base, readingKey: S5[0], detailKeys: [G5[1], G5[2], G5[0]], detailTilesVersion: 2, detailTiles: [{ size: 1, labels: ["GPU"] }, { size: 1, labels: ["PUMP"] }, { size: 2 }] }, gst(PAIR0));
		await rename(plainCell, G5[2]!, "");
		assert.deepEqual(keysOf(plainCell), ["GPU", "PUMP", "CPU"], "a cell wearing nothing needs no room");
		assert.deepEqual(plain(plainCell.store.detailTiles), [{ size: 1, labels: ["GPU"] }]);
		assert.deepEqual(await deckCells(plainCell.store, gst(PAIR0)), panelCells(plainCell));
		await relink(plainCell, gst(NO_LINKS));
		const unlinked = ["GPU=GPU[t0/1]", "PUMP=[t1/1]", "CPU=[t2/1]"];
		assert.deepEqual(panelCells(plainCell), unlinked, "CPU shows in its place");
		assert.deepEqual(await deckCells(plainCell.store, gst(NO_LINKS)), unlinked);
	});

	it("a hidden cell whose tile an edit removed gets a tile of its own in place, written plain when it wears nothing", async () => {
		const shared = await opened({ ...base, readingKey: S5[0], detailKeys: [G5[1], G5[2], G5[3], G5[4], G5[0]], detailTilesVersion: 2, detailTiles: [{ size: 3, labels: ["GPU", "PUMP", "VRM"] }, { size: 2, labels: ["SSD", "CPU"] }] }, gst(PAIR0));
		await removeChip(shared, G5[4]!);
		assert.deepEqual(keysOf(shared), ["GPU", "PUMP", "VRM", "CPU"]);
		assert.deepEqual(detailTilesOf(shared.store).map((t) => t.labels), [["GPU", "PUMP", "VRM"], ["CPU"]], "CPU does not join the triple");
		await relink(shared, gst(NO_LINKS));
		const unlinked = ["GPU=GPU[t0/3]", "PUMP=PUMP[t0/3]", "VRM=VRM[t0/3]", "CPU=CPU[t1/1]"];
		assert.deepEqual(panelCells(shared), unlinked);
		assert.deepEqual(await deckCells(shared.store, gst(NO_LINKS)), unlinked);
		const pruned = await opened({ ...base, readingKey: S5[0], detailKeys: [G5[1], G5[0]], detailTilesVersion: 2, detailTiles: [{ size: 1, labels: ["GPU"] }, { size: 2 }] }, gst(PAIR0));
		await rename(pruned, G5[1]!, "GPU2");
		assert.deepEqual(plain(pruned.store.detailTiles), [{ size: 1, labels: ["GPU2"] }, { size: 1 }]);
	});

	it("two spellings at a tile's end keep their places and cells in order", async () => {
		const seed = { ...base, readingKey: S5[0], detailKeys: [G5[1], G5[2], G5[0], S5[0]], detailTilesVersion: 2, detailTiles: [{ size: 4, labels: ["GPU", "PUMP", "G", "S"] }] };
		const m = await opened(seed, gst(PAIR0));
		assert.ok(!ownNote(m));
		await rename(m, G5[1]!, "GPU2");
		assert.deepEqual(plain(m.store.detailKeys), seed.detailKeys);
		assert.deepEqual(plain(m.store.detailTiles), [{ size: 4, labels: ["GPU2", "PUMP", "G", "S"] }]);
		assert.deepEqual(await deckCells(m.store, gst(PAIR0)), panelCells(m));
	});

	it("a hidden cell's automatic hue stays automatic when it goes back in place", async () => {
		const seed = { ...base, readingKey: G5[0], detailKeys: [G5[1], G5[2], G5[4], G5[3]], detailTilesVersion: 2, detailTiles: [{ size: 4, labels: ["GPU", "PUMP", "SSD", "VRM"], colors: [null, null, null, "#D4AB33"], automaticColors: [false, false, false, true] }] };
		const m = await opened(seed, gst(NO_LINKS));
		m.echo("readingKey", G5[3]);
		await m.flush();
		await rename(m, G5[1]!, "GPU2");
		assert.deepEqual(detailTilesOf(m.store)[0]?.automaticColors, [false, false, false, true]);
		assert.deepEqual(await deckCells(m.store, gst(NO_LINKS)), panelCells(m));
	});

	it("removing a fill tile's last reading under the link keeps the alias after it in place", async () => {
		const m = await opened({ ...base, readingKey: S5[0], detailKeys: [G5[1], G5[2], G5[3], G5[4], G5[0]], detailDensity: "3" }, gst(PAIR0));
		await removeChip(m, G5[4]!);
		assert.deepEqual(keysOf(m), ["GPU", "PUMP", "VRM", "CPU"], "CPU stays last, as 1.7.0 kept it");
		assert.equal(m.store.detailTilesVersion, 2);
		await relink(m, gst(NO_LINKS));
		const unlinked = ["GPU=[t0/3]", "PUMP=[t0/3]", "VRM=[t0/3]", "CPU=[t1/1]"];
		assert.deepEqual(panelCells(m), unlinked);
		assert.deepEqual(await deckCells(m.store, gst(NO_LINKS)), unlinked);
	});

	it("a tile grown over the opener's reading past the plan gives it a cell of its own and leaves a stored label to the cell after it", async () => {
		const seed = { ...base, readingKey: S5[0], detailKeys: [G5[1], G5[2], G5[0]], detailTilesVersion: 2, detailTiles: [{ size: 2, labels: ["GPU", "PUMP", "X"] }] };
		const m = await opened(seed, gst(PAIR0));
		await resize(m, G5[1]!);
		// Version 2: the size picked under the link counts
		// the readings shown, and the hidden cell is kept on top of it, as
		// docs/sensor-details.md says.
		assert.deepEqual(sizesShown(m), ["×3"], "the tile shows the size picked");
		assert.deepEqual(detailTilesOf(m.store).map((t) => t.size), [4], "the hidden cell is stored on top of it");
		assert.deepEqual(keysOf(m), ["GPU", "PUMP", "CPU"], "CPU keeps its place");
		assert.deepEqual(detailTilesOf(m.store)[0]?.labels, ["GPU", "PUMP", "", "X"]);
		assert.deepEqual(await deckCells(m.store, gst(PAIR0)), panelCells(m));
		await relink(m, gst(NO_LINKS));
		assert.deepEqual(sizesShown(m), ["×4"], "unlinked, the tile shows the hidden cell again");
		const unlinked = ["GPU=GPU[t0/3]", "PUMP=PUMP[t0/3]", "CPU=[t0/3]"];
		assert.deepEqual(panelCells(m), unlinked, "CPU does not wear the stored X");
		assert.deepEqual(await deckCells(m.store, gst(NO_LINKS)), unlinked);
	});

	// Two spellings of the opener's reading, both inside the plan, both lead:
	// the count is listed readings, never raw positions.
	it("two spellings of the opener's reading inside the plan both lead, and the deck agrees after the edit", async () => {
		const seed = { ...base, readingKey: S5[0], detailKeys: [G5[1], G5[0], S5[0], G5[2]], detailTilesVersion: 2, detailTiles: [{ size: 4, labels: ["GPU", "", "", "PUMP"] }] };
		const m = await opened(seed, gst(PAIR0));
		assert.deepEqual(panelCells(m), ["GPU=GPU[t0/2]", "PUMP=PUMP[t0/2]"]);
		await rename(m, G5[1]!, "GPU2");
		assert.deepEqual(plain(m.store.detailKeys), [G5[0], S5[0], G5[1], G5[2]]);
		assert.deepEqual(panelCells(m), ["GPU=GPU2[t0/2]", "PUMP=PUMP[t0/2]"]);
		assert.deepEqual(await deckCells(m.store, gst(PAIR0)), panelCells(m), "the deck shows what the panel shows");
		const again = await opened(plain(m.store) as Record<string, unknown>, gst(PAIR0));
		assert.deepEqual(panelCells(again), ["GPU=GPU2[t0/2]", "PUMP=PUMP[t0/2]"], "a reopen shows the same layout");
	});

	it("one spelling leads from mid-tile while another keeps its place at the tile's end in the same edit", async () => {
		const seed = { ...base, readingKey: S5[0], detailKeys: [G5[1], G5[0], G5[2], S5[0]], detailTilesVersion: 2, detailTiles: [{ size: 4, labels: ["GPU", "", "PUMP", "SM"] }] };
		const m = await opened(seed, gst(PAIR0));
		assert.deepEqual(panelCells(m), ["GPU=GPU[t0/2]", "PUMP=PUMP[t0/2]"]);
		await rename(m, G5[1]!, "GPU2");
		assert.deepEqual(plain(m.store.detailKeys), [G5[0], G5[1], G5[2], S5[0]], "G0 leads, S0 keeps its place");
		assert.deepEqual(plain(m.store.detailTiles), [{ size: 1 }, { size: 3, labels: ["GPU2", "PUMP", "SM"], colors: [null, null, null] }]);
		assert.deepEqual(await deckCells(m.store, gst(PAIR0)), panelCells(m));
		const again = await opened(plain(m.store) as Record<string, unknown>, gst(PAIR0));
		assert.deepEqual(panelCells(again), ["GPU=GPU2[t0/2]", "PUMP=PUMP[t0/2]"]);
	});

	it("the note counts listed readings when a spelling in its normal form leads the list", async () => {
		const seed = { ...base, readingKey: S5[0], detailKeys: [G5[0], G5[1], S5[0], G5[2]], detailTilesVersion: 2, detailTiles: [{ size: 1 }, { size: 3, labels: ["GPU", "", "PUMP"] }] };
		const m = await opened(seed, gst(PAIR0));
		assert.deepEqual(panelCells(m), ["GPU=GPU[t0/2]", "PUMP=PUMP[t0/2]"]);
		assert.ok(ownNote(m), "S0 sits mid-pair, so the next edit moves it");
		await rename(m, G5[1]!, "GPU2");
		assert.deepEqual(plain(m.store.detailKeys), [G5[0], S5[0], G5[1], G5[2]], "the edit moved it, as the note said");
	});

	it("the note counts listed readings past a hidden linked duplicate", async () => {
		const seed = { ...base, readingKey: S5[0], detailKeys: [G5[1], S5[1], G5[0], G5[2], G5[3]], detailTilesVersion: 2, detailTiles: [{ size: 3, labels: ["GPU", "GPU-S", ""] }, { size: 1, labels: ["PUMP"] }] };
		const m = await opened(seed, gst([pair(0), pair(1)]));
		assert.deepEqual(panelCells(m), ["GPU=GPU[t0/1]", "PUMP=PUMP[t1/1]", "VRM=[t2/1]"]);
		assert.ok(ownNote(m), JSON.stringify(notes(m)));
		await rename(m, G5[2]!, "PUMP2");
		assert.deepEqual(keysOf(m), ["CPU", "GPU", "PUMP", "VRM"], "the edit moved it, as the note said");
	});

	it("a hidden cell wearing only a color keeps that color through an edit under the link", async () => {
		const seed = { ...base, readingKey: S5[0], detailKeys: [...G5], detailTilesVersion: 2, detailTiles: [{ size: 4, labels: ["", "GPU", "PUMP", "VRM"], colors: RGBY }, { size: 1, labels: ["SSD"] }] };
		const unlinked = await opened(seed, gst(NO_LINKS));
		assert.equal(panelCells(unlinked)[0], "CPU=@#FF0000[t0/4]", "CPU shows red in the quad");
		const m = await opened(seed, gst(PAIR0));
		await rename(m, G5[4]!, "NVME");
		assert.deepEqual((plain(m.store.detailTiles) as unknown[])[0], { size: 1, labels: [""], colors: ["#FF0000"], cellLabels: true });
		await relink(m, gst(NO_LINKS));
		assert.equal(panelCells(m)[0], "CPU=[t0/1]");
		assert.deepEqual(detailTilesOf(m.store)[0]?.colors, ["#FF0000"]);
	});

	it("an unlabelled stored lead tile keeps its unknown fields through an edit under the link", async () => {
		const lead = { size: 1, futureTile: { keep: 1 } };
		const m = await opened({ ...base, readingKey: S5[0], detailKeys: [...G5], detailTilesVersion: 2, detailTiles: [lead, ...perReading(["GPU", "PUMP", "VRM", "SSD"])] }, gst(PAIR0));
		await rename(m, G5[4]!, "NVME");
		assert.deepEqual((plain(m.store.detailTiles) as unknown[])[0], lead);
	});

	// A stored entry this build cannot read travels with its hidden reading,
	// whether it keeps its place or leads.
	it("a hidden cell holding only an unreadable stored entry keeps it, in place at its tile's end or leading from mid-tile", async () => {
		const end = await opened({ ...base, readingKey: S5[0], detailKeys: [G5[1], G5[2], G5[0], G5[3]], detailTilesVersion: 2, detailTiles: [{ size: 3, labels: ["GPU", "PUMP", ""], colors: [null, null, "red"] }] }, gst(PAIR0));
		await rename(end, G5[1]!, "GPU2");
		assert.deepEqual(keysOf(end), ["GPU", "PUMP", "CPU", "VRM"]);
		assert.deepEqual(plain(end.store.detailTiles), [{ size: 3, labels: ["GPU2", "PUMP", ""], colors: [null, null, "red"] }]);
		const mid = await opened({ ...base, readingKey: S5[0], detailKeys: [G5[1], G5[0], G5[2], G5[3]], detailTilesVersion: 2, detailTiles: [{ size: 3, labels: ["GPU", "", "PUMP"], colors: [null, "red", null] }] }, gst(PAIR0));
		await rename(mid, G5[1]!, "GPU2");
		assert.deepEqual(keysOf(mid), ["CPU", "GPU", "PUMP", "VRM"]);
		assert.deepEqual((plain(mid.store.detailTiles) as unknown[])[0], { size: 1, labels: [""], colors: ["red"], cellLabels: true });
	});

	it("removing the last visible reading keeps a hidden cell's unreadable stored entry", async () => {
		const m = await opened({ ...base, readingKey: S5[0], detailKeys: [G5[1], G5[0], G5[2]], detailTilesVersion: 2, detailTiles: [{ size: 2, labels: ["", ""], colors: [null, "red"] }] }, gst(PAIR0));
		await removeChip(m, G5[1]!);
		assert.deepEqual(keysOf(m), ["CPU", "PUMP"]);
		assert.equal(m.store.detailTilesVersion, 2);
		assert.deepEqual(plain(m.store.detailTiles), [{ size: 1, labels: [""], colors: ["red"], cellLabels: true }]);
	});

	// An edit that keeps the sizes on a 1.7.0
	// plan whose alias is listed last stores the sizes 1.7.0 stores, so after
	// unlinking the size control and the next reading added land as on 1.7.0.
	async function addReading(m: Mounted, key: string): Promise<void> {
		m.el("pickerd-search").fire("focus");
		await m.flush();
		clickTick(m, key, true, "pickerd-list");
		await m.flush();
	}

	it("a rename under the link keeps a 1.7.0 tile at its stored size, so the next reading after unlinking gets its own tile as on 1.7.0", async () => {
		const m = await opened({ ...base, readingKey: G5[0], detailKeys: [G5[1], G5[2], S5[0]], detailTiles: [{ size: 3, labels: ["GPU", "PUMP", ""] }] }, gst(PAIR0));
		await rename(m, G5[1]!, "GPU2");
		assert.deepEqual(detailTilesOf(m.store).map((t) => t.size), [3], "the rename keeps the size 1.7.0 keeps");
		await relink(m, gst(NO_LINKS));
		assert.deepEqual(sizesShown(m), ["×3"], "unlinked, the tile is the x3 the plan stored, as on 1.7.0");
		await addReading(m, G5[3]!);
		const added = ["GPU=GPU2[t0/3]", "PUMP=PUMP[t0/3]", "CPU=[t0/3]", "VRM=[t1/1]"];
		assert.deepEqual(panelCells(m), added, "VRM gets a tile of its own, as on 1.7.0");
		assert.deepEqual(await deckCells(m.store, gst(NO_LINKS)), added);
	});

	it("a rename under the link leaves the next reading on the labelled tile 1.7.0 gives it", async () => {
		const m = await opened({ ...base, readingKey: G5[0], detailKeys: [G5[1], S5[0]], detailTiles: [{ size: 2, labels: ["GPU", ""] }, { size: 1, labels: ["NEXT"] }] }, gst(PAIR0));
		await rename(m, G5[1]!, "GPU2");
		assert.deepEqual(plain(m.store.detailTiles), [{ size: 2, labels: ["GPU2", ""] }, { size: 1, labels: ["NEXT"] }]);
		await relink(m, gst(NO_LINKS));
		await addReading(m, G5[3]!);
		const added = ["GPU=GPU2[t0/2]", "CPU=[t0/2]", "VRM=NEXT[t1/1]"];
		assert.deepEqual(panelCells(m), added, "VRM wears the NEXT label stored for it, as on 1.7.0");
		assert.deepEqual(await deckCells(m.store, gst(NO_LINKS)), added);
	});

	// The cost of keeping 1.7.0's sizes, pinned on purpose: on the edit that
	// moves a 1.7.0 plan to version 2, a tile grown over the alias listed last
	// gives it the new cell, as 1.7.0 does once unlinked, so under the link
	// that tile shows the size it had. The next size click grows it.
	it("a size click under the link on a 1.7.0 plan stores the size 1.7.0 stores, and the hidden alias takes the new cell", async () => {
		const m = await opened({ ...base, readingKey: G5[0], detailKeys: [G5[1], G5[2], S5[0]], detailTiles: [{ size: 2, labels: ["GPU", "PUMP"] }] }, gst(PAIR0));
		await resize(m, G5[1]!);
		assert.deepEqual(detailTilesOf(m.store).map((t) => t.size), [3], "x3, as 1.7.0 stores the click");
		assert.equal(m.store.detailTilesVersion, 2);
		assert.deepEqual(sizesShown(m), ["×2"], "the hidden alias holds the new cell");
		assert.deepEqual(await deckCells(m.store, gst(PAIR0)), panelCells(m));
		await resize(m, G5[1]!);
		assert.deepEqual(sizesShown(m), ["×3"], "the next click grows the tile you see");
		assert.deepEqual(detailTilesOf(m.store).map((t) => t.size), [4]);
		await relink(m, gst(NO_LINKS));
		const unlinked = ["GPU=GPU[t0/3]", "PUMP=PUMP[t0/3]", "CPU=[t0/3]"];
		assert.deepEqual(panelCells(m), unlinked);
		assert.deepEqual(await deckCells(m.store, gst(NO_LINKS)), unlinked);
	});

	it("a three-cell tile made in this session that the hidden cell led keeps its size through an edit under the link", async () => {
		const m = await opened({ ...base, readingKey: S5[0], detailKeys: [G5[1], G5[0]], detailTilesVersion: 2, detailTiles: [{ size: 1, labels: ["GPU"] }] }, gst(NO_LINKS));
		await resize(m, G5[0]!);
		await resize(m, G5[0]!);
		await relink(m, gst(PAIR0));
		await rename(m, G5[1]!, "GPU2");
		assert.deepEqual(plain(m.store.detailTiles), [{ size: 1, labels: ["GPU2"] }, { size: 3, labels: ["", "", ""], colors: [null, null, null], cellLabels: true }], "the hidden cell goes back at the head of its tile, which keeps its size");
		assert.deepEqual(await deckCells(m.store, gst(PAIR0)), panelCells(m));
		await relink(m, gst(NO_LINKS));
		assert.deepEqual(sizesShown(m), ["×1", "×3"]);
	});

	it("at two readings per tile, clearing the tile before a labelled hidden cell keeps the hidden reading in place", async () => {
		const m = await opened({ ...base, readingKey: S5[0], detailDensity: "2", detailKeys: [G5[1], G5[2], G5[0], G5[3]], detailTilesVersion: 2, detailTiles: [{ size: 2, labels: ["GPU", "PUMP"] }, { size: 1, labels: ["CPU"] }] }, gst(PAIR0));
		await rename(m, G5[1]!, "");
		await rename(m, G5[2]!, "");
		assert.deepEqual(keysOf(m), ["GPU", "PUMP", "CPU", "VRM"], "CPU keeps its place");
		assert.deepEqual(await deckCells(m.store, gst(PAIR0)), panelCells(m));
		await relink(m, gst(NO_LINKS));
		const back = ["GPU=[t0/2]", "PUMP=[t0/2]", "CPU=CPU[t1/1]", "VRM=[t2/1]"];
		assert.deepEqual(panelCells(m), back);
		assert.deepEqual(await deckCells(m.store, gst(NO_LINKS)), back);
	});

	it("a label cleared while unlinked stays cleared through an edit after relinking", async () => {
		const m = await opened({ ...base, readingKey: S5[0], detailKeys: [G5[1], G5[0]], detailTilesVersion: 2, detailTiles: [{ size: 1, labels: ["GPU"] }, { size: 1, labels: ["CPU"] }] }, gst(PAIR0));
		await relink(m, gst(NO_LINKS));
		await rename(m, G5[0]!, "");
		await relink(m, gst(PAIR0));
		await rename(m, G5[1]!, "GPU2");
		assert.deepEqual(plain(m.store.detailTiles), [{ size: 1, labels: ["GPU2"] }]);
		await relink(m, gst(NO_LINKS));
		const back = ["GPU=GPU2[t0/1]", "CPU=[t1/1]"];
		assert.deepEqual(panelCells(m), back, "the cleared label stays cleared");
		assert.deepEqual(await deckCells(m.store, gst(NO_LINKS)), back);
	});

	// Two spellings of the opener's reading that share
	// a tile at a 1.7.0 plan's end stay one tile through every later edit
	// made while both are hidden, as 1.7.0 kept them, stored entry and all.
	it("two spellings of the opener's reading sharing a pair tile at a 1.7.0 plan's end stay one tile through two edits, as 1.7.0 kept them", async () => {
		const pairTile = { size: 2, labels: ["G", "S"], futureTile: { keep: 1 } };
		const seed = { ...base, readingKey: G5[4], detailKeys: [G5[1], G5[2], G5[0], S5[0]], detailTiles: [{ size: 2, labels: ["GPU", "PUMP"] }, pairTile] };
		const m = await opened(seed, gst(NO_LINKS));
		m.echo("readingKey", S5[0]);
		await m.flush();
		await relink(m, gst(PAIR0));
		await rename(m, G5[1]!, "GPU2");
		assert.deepEqual(plain(m.store.detailTiles), [{ size: 2, labels: ["GPU2", "PUMP"] }, pairTile], "the first edit keeps the pair tile as stored");
		await rename(m, G5[2]!, "PUMP2");
		assert.deepEqual(plain(m.store.detailTiles), [{ size: 2, labels: ["GPU2", "PUMP2"] }, pairTile], "and so does the second, unknown field included");
		assert.deepEqual(await deckCells(m.store, gst(PAIR0)), panelCells(m));
		await relink(m, gst(NO_LINKS));
		m.echo("readingKey", G5[4]);
		await m.flush();
		const back = ["GPU=GPU2[t0/2]", "PUMP=PUMP2[t0/2]", "CPU=G[t1/2]", "CPU=S[t1/2]"];
		assert.deepEqual(panelCells(m), back);
		assert.deepEqual(await deckCells(m.store, gst(NO_LINKS)), back);
	});

	it("two spellings of the opener's reading that shared a tile with a hidden linked duplicate stay one tile through an edit", async () => {
		const seed = { ...base, readingKey: S5[0], detailKeys: [G5[1], G5[0], S5[0], S5[1]], detailTilesVersion: 2, detailTiles: [{ size: 1, labels: ["GPU"] }, { size: 3, labels: ["G", "S", "D"] }] };
		const m = await opened(seed, gst([pair(0), pair(1)]));
		await rename(m, G5[1]!, "GPU2");
		assert.deepEqual(plain(m.store.detailKeys), [G5[1], G5[0], S5[0]], "the edit saves the shown layout, without the duplicate");
		assert.deepEqual(plain(m.store.detailTiles), [{ size: 1, labels: ["GPU2"] }, { size: 2, labels: ["G", "S"], colors: [null, null], cellLabels: true }], "G and S stay in one tile");
		await relink(m, gst(NO_LINKS));
		m.echo("readingKey", G5[4]);
		await m.flush();
		const back = ["GPU=GPU2[t0/1]", "CPU=G[t1/2]", "CPU=S[t1/2]"];
		assert.deepEqual(panelCells(m), back);
		assert.deepEqual(await deckCells(m.store, gst(NO_LINKS)), back);
	});

	it("removing one of two hidden spellings that share a stored tile keeps that tile's stored entry for the other", async () => {
		const seed = { ...base, readingKey: S5[0], detailKeys: [G5[1], G5[0], S5[0]], detailTilesVersion: 2, detailTiles: [{ size: 1, labels: ["GPU"] }, { size: 2, labels: ["G", "S"], futureTile: { keep: 1 } }] };
		const m = await opened(seed, gst(PAIR0));
		await removeChip(m, S5[0]!);
		assert.deepEqual(plain(m.store.detailKeys), [G5[1], G5[0]]);
		assert.deepEqual(plain(m.store.detailTiles), [{ size: 1, labels: ["GPU"] }, { size: 1, labels: ["G"], colors: [null], futureTile: { keep: 1 } }], "the tile loses the removed cell and keeps the rest of its stored entry");
		await relink(m, gst(NO_LINKS));
		const back = ["GPU=GPU[t0/1]", "CPU=G[t1/1]"];
		assert.deepEqual(panelCells(m), back);
		assert.deepEqual(await deckCells(m.store, gst(NO_LINKS)), back);
	});

	// A plan saved by 1.7.0 that lists two spellings of the opener's reading
	// after its last shown reading: 1.7.0 shows whichever one is visible in
	// the same cell, and a version 2 cell holds one key. An edit made while
	// both are hidden keeps the 1.7.0 rule, so unlinking, and then picking
	// the other spelling, read as 1.7.0 reads them.
	it("a 1.7.0 plan listing the opener's own key before its alias: after an edit under the link, unlinking shows the alias as 1.7.0 does", async () => {
		const seed = { ...base, readingKey: S5[0], detailKeys: [G5[1], G5[2], S5[0], G5[0]], detailTiles: [{ size: 3, labels: ["GPU", "PUMP", "CPU"] }] };
		const m = await opened(seed, gst(NO_LINKS));
		assert.deepEqual(panelCells(m), ["GPU=GPU[t0/3]", "PUMP=PUMP[t0/3]", "CPU=CPU[t0/3]"], "as authored in 1.7.0");
		await relink(m, gst(PAIR0));
		await rename(m, G5[1]!, "GPU2");
		await relink(m, gst(NO_LINKS));
		assert.equal(m.store.detailTilesVersion, undefined, "the edit keeps the 1.7.0 rule");
		const back = ["GPU=GPU2[t0/3]", "PUMP=PUMP[t0/3]", "CPU=CPU[t0/3]"];
		assert.deepEqual(panelCells(m), back, "1.7.0 shows CPU with its own label, in its own tile");
		assert.deepEqual(await deckCells(m.store, gst(NO_LINKS)), back);
		m.echo("readingKey", G5[0]);
		await m.flush();
		const picked = panelCells(m);
		assert.deepEqual(picked, ["GPU=GPU2[t0/3]", "PUMP=PUMP[t0/3]", "CPU=CPU[t0/3]"], "picking the other spelling shows it as 1.7.0 does");
		assert.deepEqual(await deckCells(m.store, gst(NO_LINKS)), picked);
	});

	it("a 1.7.0 plan listing the opener's own key before its alias, with the alias's own labelled one-cell tile after the plan's readings", async () => {
		const seed = { ...base, readingKey: S5[0], detailKeys: [G5[1], G5[2], S5[0], G5[0]], detailTiles: [{ size: 2, labels: ["GPU", "PUMP"] }, { size: 1, labels: ["CPU"], colors: ["#FF0000"] }] };
		const m = await opened(seed, gst(NO_LINKS));
		await relink(m, gst(PAIR0));
		await rename(m, G5[1]!, "GPU2");
		await relink(m, gst(NO_LINKS));
		const back = ["GPU=GPU2[t0/2]", "PUMP=PUMP[t0/2]", "CPU=CPU[t1/1]"];
		assert.deepEqual(panelCells(m), back);
		assert.deepEqual(await deckCells(m.store, gst(NO_LINKS)), back);
	});

	it("a 1.7.0 plan listing a Gadget opener before its Shared Memory alias, under a Shared Memory source", async () => {
		const seed = { ...base, readingKey: G5[0], detailKeys: [S5[1], S5[2], G5[0], S5[0]], detailTiles: [{ size: 4, labels: ["GPU", "PUMP", "CPU", ""], colors: ["#FF0000", "#00FF00", "#0000FF", null] }] };
		const m = await opened(seed, sst(NO_LINKS));
		await relink(m, sst(PAIR0));
		await rename(m, S5[1]!, "GPU2");
		await relink(m, sst(NO_LINKS));
		const back = ["GPU=GPU2[t0/3]", "PUMP=PUMP[t0/3]", "CPU=CPU[t0/3]"];
		assert.deepEqual(panelCells(m), back);
		assert.deepEqual(await deckCells(m.store, sst(NO_LINKS)), back);
	});

	it("removing the first of two hidden spellings that share a stored tile leaves the other its own label", async () => {
		const seed = { ...base, readingKey: S5[0], detailKeys: [G5[1], G5[0], S5[0]], detailTilesVersion: 2, detailTiles: [{ size: 1, labels: ["GPU"] }, { size: 2, labels: ["G", "S"], futureTile: { keep: 1 } }] };
		const m = await opened(seed, gst(PAIR0));
		await removeChip(m, G5[0]!);
		assert.deepEqual(plain(m.store.detailKeys), [G5[1], S5[0]]);
		assert.deepEqual(plain(m.store.detailTiles), [{ size: 1, labels: ["GPU"] }, { size: 1, labels: ["S"], futureTile: { keep: 1 }, colors: [null] }], "S keeps its own label and the tile's stored entry");
		await relink(m, gst(NO_LINKS));
		m.echo("readingKey", G5[4]);
		await m.flush();
		const back = ["GPU=GPU[t0/1]", "CPU=S[t1/1]"];
		assert.deepEqual(panelCells(m), back);
		assert.deepEqual(await deckCells(m.store, gst(NO_LINKS)), back);
	});

	it("moving a hidden cell's visible tile-mate away leaves the stored tile entry on that tile alone", async () => {
		const seed = { ...base, readingKey: S5[0], detailKeys: [G5[2], G5[1], G5[0], S5[0]], detailTilesVersion: 2, detailTiles: [{ size: 1, labels: ["P"] }, { size: 2, labels: ["X", "G"], futureTile: { keep: 1 } }, { size: 1, labels: ["S"] }] };
		const m = await opened(seed, gst(PAIR0));
		const grip = m.el("detail-list").querySelector('.hw-tile-grip[data-tile="1"]');
		assert.ok(grip);
		m.el("detail-list").fire("keydown", { target: grip, key: "ArrowUp" });
		await m.flush();
		assert.deepEqual(plain(m.store.detailTiles), [{ size: 1, labels: ["X"], futureTile: { keep: 1 }, colors: [null] }, { size: 1, labels: ["P"] }, { size: 1, labels: ["G"], colors: [null], cellLabels: true }, { size: 1, labels: ["S"] }]);
		await relink(m, gst(NO_LINKS));
		m.echo("readingKey", G5[4]);
		await m.flush();
		const back = ["GPU=X[t0/1]", "PUMP=P[t1/1]", "CPU=G[t2/1]", "CPU=S[t3/1]"];
		assert.deepEqual(panelCells(m), back);
		assert.deepEqual(await deckCells(m.store, gst(NO_LINKS)), back);
	});

	it("an all-hidden pair tile keeps its stored entries past its end byte for byte through an edit", async () => {
		const pairTile = { size: 2, labels: ["G", "S", "EXTRA"], colors: [null, null, "#123456"] };
		const m = await opened({ ...base, readingKey: S5[0], detailKeys: [G5[1], G5[0], S5[0]], detailTilesVersion: 2, detailTiles: [{ size: 1, labels: ["GPU"] }, pairTile] }, gst(PAIR0));
		await rename(m, G5[1]!, "GPU2");
		assert.deepEqual(plain(m.store.detailTiles), [{ size: 1, labels: ["GPU2"] }, pairTile]);
	});

	it("a bare-values quad holding the hidden reading keeps its 123 setting through an edit under the link", async () => {
		const quad = { size: 4, labels: ["GPU", "PUMP", "VRM", "CPU"], colors: RGBY, cellLabels: false };
		const m = await opened({ ...base, readingKey: S5[0], detailKeys: [G5[1], G5[2], G5[3], G5[0]], detailTilesVersion: 2, detailTiles: [quad] }, gst(PAIR0));
		await addReading(m, G5[4]!);
		assert.deepEqual(keysOf(m), ["GPU", "PUMP", "VRM", "CPU", "SSD"]);
		assert.deepEqual(plain(m.store.detailTiles), [quad]);
		await relink(m, gst(NO_LINKS));
		assert.deepEqual(m.el("detail-list").querySelectorAll(".hw-tile-abc").map((b) => b.textContent), ["123"], "the quad still shows bare values once the reading is back");
	});

});

describe("detail colors retain automatic provenance through the production panel", () => {
	const readings = Array.from({ length: 9 }, (_, i) => sample(`tile:0:${i}`, i, `Reading ${i}`, SensorType.Voltage, "V", i + 1));
	const snapshot: SensorSnapshot = { pollTime: 1, version: 2, revision: 0, sensors: [{ index: 0, id: 1, instance: 0, name: "Tile fixture" }], readings, byKey: new Map(readings.map((r) => [r.key, r])) };
	const status: OkStatus = { state: "ok", source: "shared-memory", snapshot };
	const keys = readings.slice(1, 5).map((r) => r.key);
	const seed = { readingKey: readings[0]!.key, detailKeys: keys, detailMode: "custom", detailDensity: "4", detailTiles: [{ size: 4, cellLabels: false }] };
	const config = loadThemes();
	const colors = (m: Mounted, theme: string, mode: "theme" | "dim"): Map<string, string> => {
		const svg = composeChunkFace({ presentation: { theme } } as DeviceDetailState, m.store.detailKeys as string[], "current", status, {
			config, deckThemeId: theme, typeAccents: false,
			measure: { decimals: "auto", fahrenheit: false, dataUnits: "decimal" },
			text: { mode, color: undefined, dimSecondary: false }
		}, detailTilesOf(m.store)[0]);
		return new Map([...svg.matchAll(/font-weight="700" fill="([^"]+)">([^<]+)<\/text>/g)].map((match) => [match[2]!, match[1]!]));
	};
	for (const mode of ["theme", "dim"] as const) {
		it(`${mode}: an ordinary move preserves each automatic number color on Paper and after a theme change`, async () => {
			const m = await openPanel("reading", seed, status);
			const before = colors(m, "paper", mode);
			const darkBefore = colors(m, "void", mode);
			clickChip(m, keys[0]!, '.hw-detail-move[data-move="1"]');
			assert.deepEqual(plain(m.store.detailKeys), [keys[1], keys[0], keys[2], keys[3]]);
			assert.deepEqual(colors(m, "paper", mode), before, "moving cannot turn an automatic color into a chosen color");
			assert.deepEqual(colors(m, "void", mode), darkBefore, "the same hue follows the reading on another theme");
			for (const color of colors(m, "paper", mode).values()) assert.ok(contrast(color, config.themes.paper!.bg) >= 4.5);
			const reopened = await openPanel("reading", plain(m.store), status);
			assert.deepEqual(colors(reopened, "paper", mode), before, "saved provenance survives panel reload");
		});
	}

	it("a chosen color equal to the slot default survives pruning and a later automatic move", async () => {
		const m = await openPanel("reading", { ...seed, detailTiles: [{ size: 4, colors: ["#4CC2FF", null, null, null] }] }, status);
		const first = chips(m, "detail-list")[0]!;
		const well = first.querySelector(".hw-tile-color")!;
		well.value = "#4CC2FF";
		well.fire("change");
		assert.equal(detailTilesOf(m.store)[0]?.colors[0], "#4CC2FF", "a chosen default hue is not equivalent to automatic");
		clickChip(m, keys[0]!, '.hw-detail-move[data-move="1"]');
		assert.equal(detailTilesOf(m.store)[0]?.colors[1], "#4CC2FF");
	});

	it("removing a quad cell and growing the tile retains an already carried automatic hue and labels", async () => {
		const m = await openPanel("reading", { ...seed, detailTiles: [{ size: 4, cellLabels: false, labels: ["A", "B", "C", "D"] }] }, status);
		clickChip(m, keys[0]!, '.hw-detail-move[data-move="1"]');
		const before = colors(m, "paper", "theme");
		clickChip(m, keys[0]!, ".hw-set-remove");
		assert.deepEqual(detailTilesOf(m.store)[0]?.labels, ["B", "C", "D"]);
		const arm = m.el("detail-list").querySelector('.hw-add[data-arm="0"]');
		assert.ok(arm);
		m.el("detail-list").fire("click", { target: arm });
		m.el("pickerd-search").fire("focus");
		clickTick(m, readings[5]!.key, true, "pickerd-list");
		const after = colors(m, "paper", "theme");
		assert.equal(after.get("3.00"), before.get("3.00"), "the previously moved hue keeps its automatic correction");
		assert.deepEqual(detailTilesOf(m.store)[0]?.automaticColors, [true, false, false, false]);
	});

	it("returning automatic hues to their original cells prunes a redundant plan", async () => {
		const m = await openPanel("reading", { ...seed, detailTiles: [] }, status);
		clickChip(m, keys[0]!, '.hw-detail-move[data-move="1"]');
		assert.ok(detailTilesOf(m.store).length > 0);
		clickChip(m, keys[0]!, '.hw-detail-move[data-move="-1"]');
		assert.deepEqual(plain(m.store.detailTiles), []);
	});

	it("choosing a carried hue clears its automatic flag and keeps exact Theme and blended Dim colors", async () => {
		const m = await openPanel("reading", seed, status);
		clickChip(m, keys[0]!, '.hw-detail-move[data-move="1"]');
		const well = chips(m, "detail-list").find((c) => c.dataset.key === keys[0])!.querySelector(".hw-tile-color")!;
		well.value = "#4CC2FF";
		well.fire("change");
		assert.equal(detailTilesOf(m.store)[0]?.automaticColors?.[1], false);
		assert.equal(colors(m, "paper", "theme").get("2.00"), "#4CC2FF");
		assert.equal(colors(m, "paper", "dim").get("2.00"), mixToward("#4CC2FF", config.themes.paper!.bg, DIM_VALUE_BLEND));
		clickChip(m, keys[0]!, '.hw-detail-move[data-move="-1"]');
		assert.equal(colors(m, "paper", "theme").get("2.00"), "#4CC2FF", "chosen semantics also survive another move");
	});

	it("an automatic hue never freezes an implicit partial tail or ghost into the plan", async () => {
		const m = await openPanel("reading", { ...seed, detailKeys: readings.slice(1, 7).map((r) => r.key) }, status);
		clickChip(m, keys[3]!, '.hw-detail-move[data-move="1"]');
		assert.equal(detailTilesOf(m.store).length, 1, "the partial tail remains uniform fill");
		m.echo("detailDensity", "1");
		await m.flush();
		assert.deepEqual(m.el("detail-list").querySelectorAll(".hw-tile:not(.ghost)").map((tile) => tile.querySelectorAll(".hw-set-chip").length), [4, 1, 1]);
		const g = await openPanel("reading", seed, status);
		const ghost = g.el("detail-list").querySelector(".hw-tile.ghost");
		assert.ok(ghost);
		ghost.fire("drop", { dataTransfer: { getData: () => keys[0] } });
		assert.equal(detailTilesOf(g.store).length, 1, "auto-only ghost leaver does not create its own tile");
		assert.equal(detailTilesOf(g.store)[0]?.size, 3);
	});

	it("shrinking untouched automatic cells back to the uniform density still prunes the plan", async () => {
		const m = await openPanel("reading", { ...seed, detailDensity: "3", detailKeys: readings.slice(1, 7).map((r) => r.key), detailTiles: [{ size: 4 }] }, status);
		clickChip(m, keys[0]!, ".hw-set-remove");
		assert.deepEqual(plain(m.store.detailTiles), []);
		m.echo("detailDensity", "1");
		await m.flush();
		assert.deepEqual(m.el("detail-list").querySelectorAll(".hw-tile:not(.ghost)").map((tile) => tile.querySelectorAll(".hw-set-chip").length), [1, 1, 1, 1, 1]);
	});

	it("a cross-tile drop that grows a quad carries an automatic hue without making it chosen", async () => {
		const m = await openPanel("reading", { ...seed, detailKeys: readings.slice(1, 8).map((r) => r.key), detailTiles: [{ size: 4, cellLabels: false }, { size: 3, cellLabels: false }] }, status);
		const before = colors(m, "paper", "theme").get("2.00");
		const target = chips(m, "detail-list").find((c) => c.dataset.key === readings[7]!.key)!;
		target.fire("drop", { clientX: 1, dataTransfer: { getData: () => keys[0] } });
		const plan = detailTilesOf(m.store);
		assert.equal(plan[0]?.size, 3);
		assert.equal(plan[1]?.size, 4);
		assert.equal(plan[1]?.automaticColors?.[3], true);
		const targetPanel = { ...m, store: { ...m.store, detailKeys: (m.store.detailKeys as string[]).slice(3), detailTiles: [plan[1]] } };
		assert.equal(colors(targetPanel, "paper", "theme").get("2.00"), before);
	});

	it("whole-tile movement clones the automatic flags with the colors", async () => {
		const m = await openPanel("reading", { ...seed, detailKeys: readings.slice(1).map((r) => r.key), detailTiles: [{ size: 4, cellLabels: false }, { size: 4, cellLabels: false }] }, status);
		clickChip(m, keys[0]!, '.hw-detail-move[data-move="1"]');
		const before = colors(m, "paper", "dim");
		const grip = m.el("detail-list").querySelector('.hw-tile-grip[data-tile="0"]');
		assert.ok(grip);
		m.el("detail-list").fire("keydown", { target: grip, key: "ArrowDown" });
		const plan = detailTilesOf(m.store);
		assert.deepEqual(plan[1]?.automaticColors, [true, true, false, false]);
		const movedPanel = { ...m, store: { ...m.store, detailKeys: (m.store.detailKeys as string[]).slice(4), detailTiles: [plan[1]] } };
		assert.deepEqual(colors(movedPanel, "paper", "dim"), before);
	});

	for (const destination of ["small tile", "ghost"] as const) {
		it(`a previously stored automatic hue still travels to a ${destination}`, async () => {
			const m = await openPanel("reading", { ...seed, detailKeys: destination === "ghost" ? keys : readings.slice(1, 7).map((r) => r.key) }, status);
			clickChip(m, keys[0]!, '.hw-detail-move[data-move="1"]');
			const target = destination === "ghost" ? m.el("detail-list").querySelector(".hw-tile.ghost") : chips(m, "detail-list").find((c) => c.dataset.key === readings[6]!.key);
			assert.ok(target);
			target.fire("drop", { clientX: 1, dataTransfer: { getData: () => keys[0] } });
			const plan = detailTilesOf(m.store);
			const tile = plan.at(-1)!;
			const index = destination === "ghost" ? 0 : 2;
			assert.equal(tile.colors[index], "#4CC2FF", "storage still controls whether a hue travels to a smaller tile");
			assert.equal(tile.automaticColors?.[index], true, "travel does not make the stored hue chosen");
		});
	}

	it("the panel and runtime salvage provenance identically without rewriting on open", async () => {
		for (const automaticColors of [undefined, "true", true, 1, null, [true, "true", true, 1, true]]) {
			const raw = [{ size: 4, colors: ["#4CC2FF", "#FF7E8E", "junk", "#FFFFFF"], automaticColors }];
			const before = JSON.stringify(raw);
			const m = await openPanel("reading", { ...seed, detailTiles: raw }, status);
			assert.equal(m.writes.length, 0);
			assert.equal(JSON.stringify(raw), before);
			const abc = m.el("detail-list").querySelector(".hw-tile-abc");
			assert.ok(abc);
			m.el("detail-list").fire("click", { target: abc });
			assert.deepEqual(detailTilesOf(m.store), detailTilesOf({ detailTiles: raw.map((tile) => ({ ...tile, cellLabels: false })) }));
		}
	});
});

describe("a saved Shared Memory selection and set while the Gadget provider is live", () => {
	const status = linkedStatus();
	const seed = { readingKey: SM[0], rotationKeys: [...SM], ...OVERVIEW, readingColors: { [SM[1]]: "#FF7E8E" } };
	let m: Mounted;

	it("the picker names the linked selection instead of asking to pick again, exactly as the preview line and the face resolve it", async () => {
		m = await openPanel("dial", seed, status);
		const search = m.el("picker-search");
		assert.equal(search.value, `${LABELS[0]}  ·  Sample sensors`);
		assert.equal(search.placeholder, RESTING);
		assert.ok(!search.classList.contains("missing"), "no missing mark on a resolvable key");
		assert.deepEqual(header(m), { reading: LABELS[0], state: "Live · Gadget registry" });
		assert.ok(!composeDialSvg(dialState(m.store), status, () => []).includes("Sensor missing"));
		assert.equal(m.store.readingKey, SM[0], "the saved key is never rewritten");
	});

	it("every rotation chip resolves to its label and none is marked missing, like the rotation the dial runs", () => {
		assert.deepEqual(chipNames(m), [...LABELS]);
		assert.ok(chips(m).every((chip) => !chip.classList.contains("missing")));
		assert.equal(rotationReadings(m.store.rotationKeys as string[], SM[0], status.snapshot).length, 3);
	});

	it("reading color rows keep the saved keys and carry labels", () => {
		assert.deepEqual(colorRows(m).map((r) => r.key), [...SM], "one row per set member, under the saved key");
		assert.deepEqual(colorRows(m).map((r) => r.name), [...LABELS]);
		assert.equal(colorRow(m, SM[1]).well.value, "#FF7E8E");
	});

	it("the live rows tick as members through their aliases and the selection highlights its live row", () => {
		m.el("pickerr-search").fire("focus");
		const rows = pickerRows(m, "pickerr-list");
		assert.deepEqual(rows.map((r) => r.dataset.key), [...G], "the tree lists live keys only");
		for (const row of rows) assert.equal(tickOf(row).checked, true, `${row.dataset.key} ticks as a member`);
		const onDial = rows.filter((r) => r.querySelector(".hw-now")?.textContent === "on dial").map((r) => r.dataset.key);
		assert.deepEqual(onDial, [G[0]], "the saved key's live twin is the row marked on the dial");
		m.el("picker-search").fire("focus");
		const picked = pickerRows(m);
		assert.deepEqual(picked.map((r) => r.dataset.key), [...G]);
		assert.deepEqual(picked.filter((r) => r.classList.contains("selected")).map((r) => r.dataset.key), [G[0]]);
	});

	it("a second tick on the live twin writes nothing: a key and its aliases are one member", () => {
		const before = m.writes.length;
		clickTick(m, G[0], true);
		assert.equal(m.writes.length, before, "no write");
		assert.deepEqual(plain(m.store.rotationKeys), [...SM]);
		assert.equal(chips(m).length, 3);
	});

	it("unticking the live twin removes the saved key and every alias of that reading in one write", () => {
		const before = m.writes.length;
		clickTick(m, G[0], false);
		assert.equal(m.writes.filter((w) => w.name === "rotationKeys").length - m.writes.slice(0, before).filter((w) => w.name === "rotationKeys").length, 1, "one rotationKeys write");
		assert.deepEqual(m.lastWrite("rotationKeys"), [SM[1], SM[2]]);
		assert.deepEqual(chipNames(m), [LABELS[1], LABELS[2]]);
		assert.equal(rotationReadings(m.store.rotationKeys as string[], SM[1], status.snapshot).length, 2);
		assert.equal(tickOf(pickerRows(m, "pickerr-list").find((r) => r.dataset.key === G[0])!).checked, false, "the tick follows the set");
	});

	it("the config document names a hex key that resolves only through its alias", async () => {
		const exported = await copiedDocument(m);
		assert.equal(exported.readingKey, `${SM[0]}  ${LABELS[0]}`);
		assert.deepEqual(exported.rotationKeys, [`${SM[1]}  ${LABELS[1]}`, `${SM[2]}  ${LABELS[2]}`]);
		assert.deepEqual(exported.readingColors, { [SM[1]]: "#FF7E8E" }, "maps keyed by reading key stay bare");
		const back = await applyDocument(m, exported);
		assert.equal(back.readingKey, SM[0]);
		assert.deepEqual(back.rotationKeys, [SM[1], SM[2]]);
	});
});

describe("a saved key HWiNFO no longer lists while another reading shows in its place", () => {
	/** The old card's temperature; Shared Memory lists the first two sample readings. */
	const GONE = "e0001000:0:1000000";
	function shownStatus(rows: readonly { from: string; to: string }[]): OkStatus {
		const readings = [sample(SM[0], 1, LABELS[0], SensorType.Temperature, "°C", 71.4), sample(SM[1], 2, LABELS[1], SensorType.Temperature, "°C", 76.2)];
		const snapshot: SensorSnapshot = { pollTime: 1, valueRevision: 1, version: 2, revision: 0, sensors: [{ index: 0, id: 0x31, instance: 0, name: "Sample sensors" }], readings, byKey: new Map(readings.map((r) => [r.key, r])) };
		return { state: "ok", source: "shared-memory", snapshot: applyStandIns(snapshot, rows.map((row) => ({ ...row, unit: "°C", sensorType: SensorType.Temperature }))) };
	}
	const status = shownStatus([{ from: GONE, to: SM[1] }]);
	const seed = { readingKey: GONE, rotationKeys: [GONE, SM[0]], ...OVERVIEW, readingColors: { [GONE]: "#FF7E8E" } };
	let m: Mounted;

	it("the panel names it by the reading shown, as the face draws it, and the saved key stays", async () => {
		m = await openPanel("dial", seed, status);
		const search = m.el("picker-search");
		assert.equal(search.value, `${LABELS[1]}  ·  Sample sensors`);
		assert.ok(!search.classList.contains("missing"));
		assert.deepEqual(header(m), { reading: LABELS[1], state: "Live · Shared Memory" });
		assert.deepEqual(chipNames(m), [LABELS[1], LABELS[0]]);
		assert.ok(chips(m).every((chip) => !chip.classList.contains("missing")));
		assert.deepEqual(colorRows(m).map((r) => [r.key, r.name, r.well.value]), [[GONE, LABELS[1], "#FF7E8E"], [SM[0], LABELS[0], colorRow(m, SM[0]).well.value]], "its color stays filed under the saved key");
		assert.ok(!composeDialSvg(dialState(m.store), status, () => []).includes("Sensor missing"));
		assert.equal(m.writes.length, 0, "opening wrote nothing");
		assert.deepEqual(plain(m.store), seed);
	});

	it("the config document marks the key as replaced, never names it as the reading shown, and Apply hands the same key back", async () => {
		const exported = await copiedDocument(m);
		assert.equal(exported.readingKey, `${GONE}  replaced by ${LABELS[1]}`);
		assert.deepEqual(exported.rotationKeys, [`${GONE}  replaced by ${LABELS[1]}`, `${SM[0]}  ${LABELS[0]}`]);
		const back = await applyDocument(m, exported);
		assert.equal(back.readingKey, GONE);
		assert.deepEqual(back.rotationKeys, [GONE, SM[0]]);
	});

	it("the reading shown keeps its own row and name: a key saved under it is not marked", async () => {
		const own = await openPanel("dial", { readingKey: SM[1], ...OVERVIEW }, status);
		assert.equal((await copiedDocument(own)).readingKey, `${SM[1]}  ${LABELS[1]}`);
	});

	it("its row in the rotation list ticks for the missing member: a tick writes nothing, an untick takes that member out", async () => {
		const p = await openPanel("dial", seed, status);
		p.el("pickerr-search").fire("focus");
		const ticked = (): unknown[] => pickerRows(p, "pickerr-list").map((r) => [r.dataset.key, tickOf(r).checked]);
		assert.deepEqual(ticked(), [[SM[0], true], [SM[1], true]]);
		clickTick(p, SM[1], true);
		assert.equal(p.writes.length, 0);
		clickTick(p, SM[1], false);
		assert.deepEqual(plain(p.store.rotationKeys), [SM[0]]);
		assert.deepEqual(ticked(), [[SM[0], true], [SM[1], false]]);
	});

	it("without the pair the same key is missing, and a pair the tree no longer carries stops resolving", async () => {
		const bare = await openPanel("dial", seed, shownStatus([]));
		assert.equal(bare.el("picker-search").placeholder, `Sensor missing. ${PICK_ANOTHER}`);
		assert.deepEqual(chips(bare).map((chip) => chip.classList.contains("missing")), [true, false]);
		assert.equal((await copiedDocument(bare)).readingKey, GONE, "an unnamed key is the sign that it is missing");
		// The same panel, after the pair was removed: the next tree has none.
		m.feed(buildSensorTree(shownStatus([])));
		await m.flush();
		assert.deepEqual(chips(m).map((chip) => chip.classList.contains("missing")), [true, false]);
	});
});

describe("the picker lists every reading however long the tree", () => {
	// The bench tree that exposed the old 150-row budget held 549 readings,
	// and System plus the CPU alone filled the budget: the GPU readings a
	// dial rotated through were never drawn, so the list could neither show
	// their ticks nor untick them.
	const CPU = Array.from({ length: 400 }, (_, i) => sample(`cpu:0:${i}`, i, `Core ${i} Clock`, SensorType.Clock, "MHz", 4800));
	const [HOT, RAIL] = ["gpu:0:0", "gpu:0:1"];
	const GPU = [sample(HOT, 400, "GPU Hot Spot Temperature", SensorType.Temperature, "°C", 60, 1), sample(RAIL, 401, "GPU 12VHPWR Voltage", SensorType.Voltage, "V", 12, 1), sample("gpu:0:2", 402, "GPU Core Load", SensorType.Usage, "%", 20, 1)];
	const readings = [...CPU, ...GPU];
	const status: OkStatus = { state: "ok", source: "shared-memory", snapshot: { pollTime: 1, valueRevision: 1, version: 2, revision: 0, sensors: [{ index: 0, id: 1, instance: 0, name: "CPU [#0]" }, { index: 1, id: 2, instance: 0, name: "dGPU [#0]" }], readings, byKey: new Map(readings.map((r) => [r.key, r])) } };
	const ticked = (m: Mounted, list: string): string[] => pickerRows(m, list).filter((r) => tickOf(r).checked).map((r) => r.dataset.key!);

	it("the dial's rotation list draws every row, ticks the members deep in the tree, and unticks and reticks them in place", async () => {
		const m = await openPanel("dial", { readingKey: HOT, rotationKeys: [HOT, RAIL] }, status);
		m.el("picker-search").fire("focus");
		assert.equal(pickerRows(m).length, readings.length, "no row budget");
		assert.equal(m.el("picker-list").querySelector(".hw-more:not([hidden])") === null, true, "nothing is held back behind a refine note");
		assert.deepEqual(pickerRows(m).filter((r) => r.classList.contains("selected")).map((r) => r.dataset.key), [HOT]);
		m.el("pickerr-search").fire("focus");
		assert.equal(pickerRows(m, "pickerr-list").length, readings.length, "no row budget in the rotation list either");
		assert.deepEqual(ticked(m, "pickerr-list"), [HOT, RAIL]);
		clickTick(m, RAIL, false);
		assert.deepEqual(m.lastWrite("rotationKeys"), [HOT]);
		assert.deepEqual(ticked(m, "pickerr-list"), [HOT], "the unticked row stays listed to be ticked again");
		clickTick(m, RAIL, true);
		assert.deepEqual(m.lastWrite("rotationKeys"), [HOT, RAIL]);
	});

	it("the detail collector draws every row and a deep listed reading unticks without leaving the list", async () => {
		const m = await openPanel("reading", { readingKey: "cpu:0:0", pressBehavior: "open-details", detailMode: "custom", detailKeys: [RAIL] }, status);
		m.el("pickerd-search").fire("focus");
		assert.equal(pickerRows(m, "pickerd-list").length, readings.length, "no row budget");
		assert.deepEqual(ticked(m, "pickerd-list"), ["cpu:0:0", RAIL], "the opener's own row and the listed one");
		clickTick(m, RAIL, false, "pickerd-list");
		assert.deepEqual(m.lastWrite("detailKeys"), []);
		assert.deepEqual(ticked(m, "pickerd-list"), ["cpu:0:0"], "the collector repaints and the unticked row is still there");
		clickTick(m, RAIL, true, "pickerd-list");
		assert.deepEqual(m.lastWrite("detailKeys"), [RAIL]);
	});
});

describe("a color saved under the dormant endpoint while the rows are keyed by the live provider", () => {
	const status = linkedStatus();
	const colors = { [SM[1]]: "#FF7E8E", dormant: "#ABCDEF", future: { keep: "unknown" } };
	const seed = { readingKey: G[0], rotationKeys: [...G], ...OVERVIEW, readingColors: colors };
	let m: Mounted;

	it("the well shows the inherited color, names the key it came from, and Auto is enabled: the face paints it", async () => {
		m = await openPanel("dial", seed, status);
		const row = colorRow(m, G[1]);
		assert.equal(row.name, LABELS[1]);
		assert.equal(row.well.value, "#FF7E8E");
		assert.ok(row.well.title.includes(SM[1]), `the title names the alias the color is saved under: ${row.well.title}`);
		assert.equal(row.auto.disabled, false);
		assert.equal(m.el("reading-color-preset").value, "custom");
		assert.equal(paint(m.store, status)[1], "#FF7E8E", "the runtime inherits the color through the link");
	});

	it("Auto clears the color under every key of that reading and leaves unrelated entries alone", () => {
		colorRow(m, G[1]).auto.fire("click");
		assert.deepEqual(m.lastWrite("readingColors"), { dormant: "#ABCDEF", future: { keep: "unknown" } });
		// An automatic well shows the color the dial draws for the row: the
		// resolved theme's value color (Void's white here), not a fixed white
		// (round 3, R39).
		assert.equal(colorRow(m, G[1]).well.value.toLowerCase(), "#ffffff");
		assert.equal(colorRow(m, G[1]).auto.disabled, true);
		assert.equal(m.el("reading-color-preset").value, "automatic");
		assert.notEqual(paint(m.store, status)[1], "#FF7E8E", "the face no longer paints it");
	});

	it("Uniform then Automatic does not resurrect the hidden color", async () => {
		m.echo("readingColors", { ...colors });
		await m.flush();
		assert.equal(colorRow(m, G[1]).well.value, "#FF7E8E");
		choosePreset(m, "uniform");
		const uniform = m.lastWrite("readingColors") as Record<string, unknown>;
		assert.deepEqual(uniform, { dormant: "#ABCDEF", future: { keep: "unknown" }, [G[0]]: "#4CC2FF", [G[1]]: "#4CC2FF", [G[2]]: "#4CC2FF" }, "the row keys are written and the alias entry is gone");
		assert.equal(paint(m.store, status)[1], "#4CC2FF");
		choosePreset(m, "automatic");
		assert.deepEqual(m.lastWrite("readingColors"), { dormant: "#ABCDEF", future: { keep: "unknown" } });
		assert.equal(m.el("reading-color-preset").value, "automatic");
		assert.ok(colorRows(m).every((r) => r.well.value.toLowerCase() === "#ffffff"));
		assert.notEqual(paint(m.store, status)[1], "#FF7E8E", "Automatic cleared what the face rendered");
	});

	it("automatic wells show the resolved theme's value color, and follow a shared theme change", async () => {
		const themes = loadThemes();
		const writesBefore = m.writes.length;
		m.feed({ event: "themes", ...themes, effectiveDeckTheme: "paper" });
		await m.flush();
		assert.ok(colorRows(m).every((r) => r.well.value === themes.themes.paper!.value.toLowerCase()), JSON.stringify(colorRows(m).map((r) => r.well.value)));
		assert.equal(m.writes.length, writesBefore, "display only: nothing is written");
	});
});

describe("both endpoints colored differently", () => {
	const status = linkedStatus();
	let m: Mounted;

	it("the row key wins over its alias, on the saved keys and on the live keys alike, mirroring the runtime", async () => {
		m = await openPanel("dial", { readingKey: SM[0], rotationKeys: [...SM], ...OVERVIEW, readingColors: { [SM[1]]: "#111111", [G[1]]: "#222222" } }, status);
		const saved = colorRow(m, SM[1]);
		assert.equal(saved.well.value, "#111111");
		assert.ok(!saved.well.title.includes(G[1]), "an exact color is not attributed to an alias");
		assert.equal(paint(m.store, status)[1], "#111111", "curated set: the set key's color");
		m.echo("rotationKeys", [...G]);
		m.echo("readingKey", G[0]);
		await m.flush();
		assert.equal(colorRow(m, G[1]).well.value, "#222222");
		assert.equal(paint(m.store, status)[1], "#222222", "live keys: the live key's color");
	});

	it("a well change leaves exactly one explicit entry for the reading", async () => {
		const row = colorRow(m, G[1]);
		row.well.value = "#333333";
		row.well.fire("change");
		assert.deepEqual(m.lastWrite("readingColors"), { [G[1]]: "#333333" });
		assert.equal(paint(m.store, status)[1], "#333333");
		m.echo("rotationKeys", [...SM]);
		m.echo("readingKey", SM[0]);
		await m.flush();
		const back = colorRow(m, SM[1]);
		assert.equal(back.well.value, "#333333", "the saved-key row inherits it");
		assert.ok(back.well.title.includes(G[1]));
		assert.equal(paint(m.store, status)[1], "#333333");
		back.auto.fire("click");
		assert.deepEqual(m.lastWrite("readingColors"), {});
	});
});

describe("without a usable link the editor falls back to exact keys, like the runtime", () => {
	it("conflicting pairs are dropped on both sides: the saved key is not present and the preview says so", async () => {
		const conflicting = [LINKS[0], { sharedMemory: SM[0], gadget: G[1], unit: "°C", sensorType: SensorType.Temperature }, LINKS[2]];
		const status = linkedStatus(conflicting);
		assert.equal(buildPreview(status, { readingKey: SM[0] }, false).missing, true);
		const m = await openPanel("dial", { readingKey: SM[0], rotationKeys: [SM[0], SM[2]], ...OVERVIEW }, status);
		const search = m.el("picker-search");
		assert.equal(search.placeholder, `${SOURCE_OFF}. ${PICK_ANOTHER}`);
		assert.ok(search.classList.contains("missing"));
		assert.equal(header(m).state, SOURCE_OFF);
		assert.deepEqual(chips(m).map((c) => c.classList.contains("missing")), [true, false], "the surviving pair still resolves");
		assert.deepEqual(chipNames(m), ["a temperature saved here", LABELS[2]], "its kind, never its number");
		assert.equal(rotationReadings(m.store.rotationKeys as string[], SM[0], status.snapshot).length, 1);
	});

	it("an unavailable counterpart (neither endpoint published) leaves the saved key exact and missing", async () => {
		const status = linkedStatus([{ sharedMemory: SM[0], gadget: "g:Sample sensors:Absent", unit: "°C", sensorType: SensorType.Temperature }]);
		const m = await openPanel("dial", { readingKey: SM[0], ...OVERVIEW }, status);
		assert.equal(m.el("picker-search").placeholder, `${SOURCE_OFF}. ${PICK_ANOTHER}`);
		assert.equal(header(m).state, SOURCE_OFF);
		assert.deepEqual(colorRows(m).map((r) => r.key), [SM[0]], "no tree group resolves, so the pick alone is listed");
	});

	it("a pair whose unit no longer matches is not an alias", async () => {
		const status = linkedStatus([{ sharedMemory: SM[0], gadget: G[0], unit: "RPM", sensorType: SensorType.Fan }]);
		const m = await openPanel("dial", { readingKey: SM[0], ...OVERVIEW }, status);
		assert.equal(m.el("picker-search").placeholder, `${SOURCE_OFF}. ${PICK_ANOTHER}`);
		assert.equal(buildPreview(status, { readingKey: SM[0] }, false).missing, true);
	});
});

describe("a legacy Gadget key the provider republishes", () => {
	const live = "g2:WyJHUFUiLCJIb3QgU3BvdDpNYXgiXQ";
	const legacy = "g:GPU:Hot Spot:Max";
	const reading: Reading = { ...sample(live, 1, "Hot Spot:Max", SensorType.Temperature, "°C", 70), linkedKeys: [live, legacy] };
	const byKey = new Map<string, Reading>([
		[live, reading],
		[legacy, { ...reading, key: legacy, aliasOf: live }]
	]);
	const status: OkStatus = { state: "ok", source: "gadget", snapshot: { pollTime: 1, version: 2, revision: 0, sensors: [{ index: 0, id: 1, instance: 0, name: "GPU" }], readings: [reading], byKey } };

	it("resolves in the picker, the preview and the document, and the g: spelling is never annotated", async () => {
		const m = await openPanel("dial", { readingKey: legacy, ...OVERVIEW }, status);
		assert.equal(m.el("picker-search").value, "Hot Spot:Max  ·  GPU");
		assert.deepEqual(header(m), { reading: "Hot Spot:Max", state: "Live · Gadget registry" });
		const exported = await copiedDocument(m);
		assert.equal(exported.readingKey, legacy);
		assert.equal((await applyDocument(m, exported)).readingKey, legacy);
	});
});

describe("the reading panel's detail editor under a link", () => {
	const status = linkedStatus();

	it("the live filter count skips the live twin of a dormant primary, like the view does", async () => {
		const m = await openPanel("reading", { readingKey: SM[0], pressBehavior: "open-details", detailMode: "filter", detailFilter: "*" }, status);
		const group = resolveDetailGroup(status.snapshot, { readingKey: SM[0], detailMode: "filter", detailFilter: "*" });
		assert.deepEqual(group?.keys, [G[1], G[2]]);
		assert.equal(m.el("detail-filter-count").textContent, "Matches 2 readings right now.");
	});

	it("custom list chips resolve, the primary's live twin is refused, and an alias already listed is one member", async () => {
		const m = await openPanel("reading", { readingKey: SM[0], pressBehavior: "open-details", detailMode: "custom", detailKeys: [SM[1]] }, status);
		assert.deepEqual(chipNames(m, "detail-list"), [LABELS[1]]);
		assert.ok(chips(m, "detail-list").every((c) => !c.classList.contains("missing")));
		m.el("pickerd-search").fire("focus");
		const rows = pickerRows(m, "pickerd-list");
		const state = (key: string): { on: boolean; disabled: boolean } => {
			const tick = tickOf(rows.find((r) => r.dataset.key === key)!);
			return { on: tick.checked, disabled: tick.disabled };
		};
		assert.deepEqual(state(G[0]), { on: true, disabled: true }, "the opener's own reading, through its alias");
		assert.deepEqual(state(G[1]), { on: true, disabled: false }, "listed under its Shared Memory key");
		assert.deepEqual(state(G[2]), { on: false, disabled: false });
		const before = m.writes.length;
		clickTick(m, G[0], true, "pickerd-list");
		clickTick(m, G[1], true, "pickerd-list");
		assert.equal(m.writes.length, before, "neither the primary's twin nor a listed alias writes");
		const addAll = m.el("pickerd-list").querySelector(".hw-group-add");
		assert.ok(addAll !== null);
		m.el("pickerd-list").fire("mousedown", { target: addAll });
		assert.deepEqual(m.lastWrite("detailKeys"), [SM[1], G[2]], "+ all adds only what the view would list");
		assert.deepEqual(resolveDetailGroup(status.snapshot, { readingKey: SM[0], detailMode: "custom", detailKeys: m.store.detailKeys })?.keys, [SM[1], G[2]]);
		assert.equal(chips(m, "detail-list").length, 2, "one chip per tile the deck builds");
		clickTick(m, G[1], false, "pickerd-list");
		assert.deepEqual(m.lastWrite("detailKeys"), [G[2]], "unticking the live row removes the listed alias");
	});

	it("a listed alias of the primary parks as the Back tile chip and never occupies a visible cell", async () => {
		const m = await openPanel("reading", { readingKey: SM[0], pressBehavior: "open-details", detailMode: "custom", detailKeys: [G[0], SM[1]] }, status);
		const all = chips(m, "detail-list");
		assert.equal(all.length, 2);
		assert.equal(all[0]!.querySelector(".hw-set-name")!.textContent, `${LABELS[0]} (Back tile)`);
		assert.equal(all[0]!.dataset.tile, undefined, "parked outside the tiles");
		assert.ok(m.el("detail-list").querySelectorAll(".hw-set-note").some((n) => n.textContent.startsWith("1 reading across 1 tile")));
		assert.equal(m.writes.length, 0, "opening the panel wrote nothing");
	});
});

// --------------------------------------------- the config document
const g2 = (tuple: unknown[]): string => `g2:${Buffer.from(JSON.stringify(tuple)).toString("base64url")}`;
const HEX = "f0000301:0:8000005";
const HEX_DUP = "f0000301:0:8000005~1";
const G2_COLON = g2(["GPU", "Hot Spot:Max"]);
const G2_CRLF = g2(["GPU", "Line\r\nBreak"]);
const G2_NAMED = g2(["named", "GPU", "Reading 3"]);
/** Every key the identity table needs, published by one source named GPU. */
const IDENTITY_ROWS: [string, string][] = [
	[HEX, "GPU Temperature"],
	[HEX_DUP, "GPU Temperature"],
	["g:GPU:Temperature", "Temperature"],
	["g:GPU:Temperature ", "Temperature "],
	["g:GPU:Temperature ", "Temperature "],
	["g:GPU:Temperature　", "Temperature　"],
	["g:GPU:Temperature\t", "Temperature\t"],
	["g:GPU: Temperature", " Temperature"],
	["g:Test Source:Two  Spaces", "Two  Spaces"],
	["g: GPU:Temperature", "Temperature"],
	["g:GPU :Temperature", "Temperature"],
	["g:GPU:Temperature~1", "Temperature"],
	["g:GPU:Reading 3 ", "Reading 3 "],
	[G2_COLON, "Hot Spot:Max"],
	[G2_CRLF, "Line\r\nBreak"],
	[G2_NAMED, "Reading 3"]
];
function identityStatus(): OkStatus {
	const readings = IDENTITY_ROWS.map(([key, label], i) => sample(key, i + 1, label, SensorType.Temperature, "°C", 40 + i));
	return { state: "ok", source: "gadget", snapshot: { pollTime: 1, version: 2, revision: 0, sensors: [{ index: 0, id: 1, instance: 0, name: "GPU" }], readings, byKey: new Map(readings.map((r) => [r.key, r])) } };
}

describe("the config document round-trips every reading identity byte for byte", () => {
	const status = identityStatus();
	const seed = {
		readingKey: "g:GPU:Temperature ",
		secondaryReadingKey: "g:GPU:Temperature ",
		quadReadingKey3: "g:GPU:Temperature　",
		quadReadingKey4: "g:GPU:Temperature\t",
		detailKeys: ["g:GPU:Reading 3 ", HEX_DUP, G2_COLON, "g:GPU:Temperature "],
		rotationKeys: [HEX, G2_NAMED],
		rotationGroups: [{ name: "a", keys: [G2_CRLF, "g:GPU:Temperature "] }, "junk"],
		rotationNames: { "g:GPU:Temperature ": "Custom name" },
		readingColors: { [HEX]: "#ff0000" },
		futureBlob: { nested: { deep: [1, "two", { three: 3 }] }, keep: "yes" }
	};
	let m: Mounted;

	it("Copy annotates hex and g2: keys only and Apply hands the same document back", async () => {
		m = await openPanel("reading", seed, status);
		const exported = await copiedDocument(m);
		assert.equal(exported.readingKey, "g:GPU:Temperature ", "a g: key is written whole, trailing space included, and never named");
		assert.equal(exported.secondaryReadingKey, "g:GPU:Temperature ");
		assert.equal(exported.quadReadingKey3, "g:GPU:Temperature　");
		assert.equal(exported.quadReadingKey4, "g:GPU:Temperature\t");
		assert.deepEqual(exported.detailKeys, ["g:GPU:Reading 3 ", `${HEX_DUP}  GPU Temperature`, `${G2_COLON}  Hot Spot:Max`, "g:GPU:Temperature "]);
		assert.deepEqual(exported.rotationKeys, [`${HEX}  GPU Temperature`, `${G2_NAMED}  Reading 3`]);
		assert.deepEqual(exported.rotationGroups, [{ name: "a", keys: [`${G2_CRLF}  Line\r\nBreak`, "g:GPU:Temperature "] }, "junk"]);
		assert.deepEqual(exported.rotationNames, seed.rotationNames, "maps keyed by reading key are not annotated");
		assert.deepEqual(exported.readingColors, seed.readingColors);
		assert.deepEqual(exported.futureBlob, seed.futureBlob);
		assert.equal(m.clipboard.text, m.el("config-key").value);
		assert.deepEqual(await applyDocument(m, exported), seed);
	});

	it("Apply strips hand indents and names but keeps a g: key whole to its last character", async () => {
		const applied = await applyDocument(m, {
			readingKey: "  g:GPU:Temperature ",
			secondaryReadingKey: `  ${HEX}   GPU Temperature  `,
			quadReadingKey3: `${HEX_DUP}\tGPU Temperature`,
			quadReadingKey4: `${G2_COLON}  Hot Spot:Max`,
			detailKeys: [`\t${G2_NAMED}   Reading 3`, "g:GPU:Reading 3 ", `${HEX} g:looks like a gadget key`],
			rotationKeys: ["g:GPU:Temperature ", "g:GPU:Temperature　", "g:GPU:Temperature\t"],
			rotationGroups: [{ name: "a", keys: [" g:GPU:Temperature~1"] }],
			rotationNames: seed.rotationNames,
			futureBlob: seed.futureBlob
		});
		assert.equal(applied.readingKey, "g:GPU:Temperature ");
		assert.equal(applied.secondaryReadingKey, HEX);
		assert.equal(applied.quadReadingKey3, HEX_DUP);
		assert.equal(applied.quadReadingKey4, G2_COLON);
		assert.deepEqual(applied.detailKeys, [G2_NAMED, "g:GPU:Reading 3 ", HEX]);
		assert.deepEqual(applied.rotationKeys, ["g:GPU:Temperature ", "g:GPU:Temperature　", "g:GPU:Temperature\t"]);
		assert.deepEqual(applied.rotationGroups, [{ name: "a", keys: ["g:GPU:Temperature~1"] }]);
		assert.deepEqual(applied.rotationNames, seed.rotationNames);
		assert.deepEqual(applied.futureBlob, seed.futureBlob);
	});

	it("the custom list adopts a whitespace-edged Gadget key whole: chips resolve, the opener's own spelling parks, and the first edit writes every key back unchanged", () => {
		const all = chips(m, "detail-list");
		// The opener's own key (trailing space and all) parks first as the
		// Back tile chip; the other three fill the tiles in list order.
		assert.deepEqual(
			all.map((c) => c.dataset.key),
			["g:GPU:Temperature ", "g:GPU:Reading 3 ", HEX_DUP, G2_COLON]
		);
		assert.ok(all.every((c) => !c.classList.contains("missing")), "every listed key is in the tree");
		assert.deepEqual(chipNames(m, "detail-list"), ["Temperature  (Back tile)", "Reading 3 ", "GPU Temperature", "Hot Spot:Max"]);
		assert.equal(m.writes.length, 0, "adoption wrote nothing");
		// Chip removal is delegated to the list, like every other chip control.
		const remove = all[2]!.querySelector(".hw-set-remove");
		assert.ok(remove !== null);
		m.el("detail-list").fire("click", { target: remove });
		assert.deepEqual(m.lastWrite("detailKeys"), ["g:GPU:Reading 3 ", G2_COLON, "g:GPU:Temperature "]);
	});
});

// ----------------------------- the extracted helpers, case by case
function extractFunction(name: string): string {
	// Functions sit one tab deep inside the IIFE; the first "\n\t}" after
	// the signature is the function's own closing brace.
	const m = new RegExp(`\\n\\tfunction ${name}\\([^)]*\\) \\{[\\s\\S]*?\\n\\t\\}\\n`).exec(PI_SOURCE);
	assert.ok(m !== null, `${name} is defined one tab deep in pi-common.js`);
	return m[0];
}
function extractConst(name: string): string {
	const m = new RegExp(`\\n\\tconst ${name} = \\[[^\\]]*\\];`).exec(PI_SOURCE);
	assert.ok(m !== null, `${name} is defined in pi-common.js`);
	return m[0];
}
/** A key HWiNFO no longer lists, which the first identity row shows in
 * place of: the tree resolves it to that row, and it is marked replaced. */
const REPLACED = "e0001000:0:1000000";
const treeLabels = new Map([...IDENTITY_ROWS, [REPLACED, "GPU Temperature"]]);
const helpers = vm.runInNewContext(`${[extractConst("KEY_SCALAR_FIELDS"), extractConst("KEY_LIST_FIELDS"), extractFunction("bareKey"), extractFunction("namedKey"), extractFunction("mapReadingKeys")].join("\n")}\n({ bareKey, namedKey, mapReadingKeys });`, {
	readingLabelOf: (key: string) => treeLabels.get(key) ?? null,
	treeStandIns: new Map([[REPLACED, HEX]])
}) as {
	bareKey: (v: unknown) => unknown;
	namedKey: (v: unknown) => unknown;
	mapReadingKeys: (doc: unknown, fn: (v: unknown) => unknown) => Record<string, unknown>;
};
const { bareKey, namedKey, mapReadingKeys } = helpers;

/** Visible whitespace for failure messages. */
const show = (v: unknown): string => (typeof v !== "string" ? JSON.stringify(v) : `"${v.replace(/[^\x21-\x7e]/g, (c) => (c === " " ? "␣" : `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`))}"`);

/** One field through fillWell then Apply, exactly as pi-common.js wires them. */
function roundTrip(key: string): { exported: unknown; applied: unknown } {
	const exportedDoc = mapReadingKeys({ readingKey: key }, namedKey);
	const appliedDoc = mapReadingKeys(JSON.parse(JSON.stringify(exportedDoc, null, "\t")), bareKey);
	return { exported: exportedDoc.readingKey, applied: appliedDoc.readingKey };
}

const IDENTITY_CASES: { id: string; what: string; key: string; annotated?: string }[] = [
	{ id: "C01", what: "hex key in the tree", key: HEX, annotated: `${HEX}  GPU Temperature` },
	{ id: "C02", what: "hex key with a ~1 suffix", key: HEX_DUP, annotated: `${HEX_DUP}  GPU Temperature` },
	{ id: "C03", what: "hex key not in the tree stays bare", key: "e0002000:0:5000000", annotated: "e0002000:0:5000000" },
	{ id: "C04", what: "g: plain", key: "g:GPU:Temperature", annotated: "g:GPU:Temperature" },
	{ id: "C05", what: "g: internal double space", key: "g:Test Source:Two  Spaces" },
	{ id: "C06", what: "g: label with a leading space", key: "g:GPU: Temperature" },
	{ id: "C07", what: "g: sensor with a leading space", key: "g: GPU:Temperature" },
	{ id: "C08", what: "g: sensor with a trailing space", key: "g:GPU :Temperature" },
	{ id: "C09", what: "g: legacy ~1 suffix (a 1.6.0 stored key)", key: "g:GPU:Temperature~1" },
	{ id: "C10", what: "g: label with a trailing space", key: "g:GPU:Temperature " },
	{ id: "C11", what: "g: label with a trailing NBSP U+00A0", key: "g:GPU:Temperature " },
	{ id: "C12", what: "g: label with a trailing U+3000", key: "g:GPU:Temperature　" },
	{ id: "C13", what: "g: label with a trailing TAB", key: "g:GPU:Temperature\t" },
	{ id: "C14", what: "g: label 'Reading 3 ' (trailing space, not the reserved spelling)", key: "g:GPU:Reading 3 " },
	{ id: "C15", what: "g2: colon in the label", key: G2_COLON, annotated: `${G2_COLON}  Hot Spot:Max` },
	{ id: "C16", what: "g2: CRLF in the label (raw CRLF in the document)", key: G2_CRLF, annotated: `${G2_CRLF}  Line\r\nBreak` },
	{ id: "C17", what: "g2: named tuple for the reserved 'Reading 3'", key: G2_NAMED, annotated: `${G2_NAMED}  Reading 3` },
	{ id: "C18", what: "hex key another reading shows in place of is marked, not named as that reading", key: REPLACED, annotated: `${REPLACED}  replaced by GPU Temperature` }
];

describe("bareKey, namedKey and mapReadingKeys as shipped", () => {
	for (const c of IDENTITY_CASES) {
		it(`${c.id} ${c.what} survives export and apply`, () => {
			const { exported, applied } = roundTrip(c.key);
			if (c.annotated !== undefined) assert.equal(exported, c.annotated, "export annotation shape");
			assert.equal(applied, c.key, `identity changed through export and apply: ${show(c.key)} -> ${show(applied)}`);
		});
	}

	it("every key-bearing field is mapped and every other field rides along", () => {
		const doc = {
			readingKey: HEX,
			secondaryReadingKey: HEX_DUP,
			quadReadingKey3: HEX,
			quadReadingKey4: "e0002000:0:5000000",
			detailKeys: [HEX, 42],
			rotationKeys: [HEX_DUP],
			rotationGroups: [{ name: "a", keys: [HEX] }, "junk"],
			rotationNames: { [HEX]: "Custom name" },
			readingColors: { [HEX]: "#ff0000" },
			futureField: { keys: [HEX] }
		};
		const exported = plain(mapReadingKeys(doc, namedKey));
		assert.equal(exported.readingKey, `${HEX}  GPU Temperature`);
		assert.equal(exported.secondaryReadingKey, `${HEX_DUP}  GPU Temperature`);
		assert.equal(exported.quadReadingKey4, "e0002000:0:5000000");
		assert.deepEqual(exported.detailKeys, [`${HEX}  GPU Temperature`, 42]);
		assert.deepEqual(exported.rotationGroups, [{ name: "a", keys: [`${HEX}  GPU Temperature`] }, "junk"]);
		assert.deepEqual(exported.rotationNames, doc.rotationNames);
		assert.deepEqual(exported.readingColors, doc.readingColors);
		assert.deepEqual(exported.futureField, doc.futureField);
		assert.deepEqual(plain(mapReadingKeys(JSON.parse(JSON.stringify(exported)), bareKey)), doc);
	});

	it("a trailing-space Gadget key is kept in every listed field, so its names and colors stay attached", () => {
		const key = "g:GPU:Temperature ";
		const doc = { readingKey: key, secondaryReadingKey: key, quadReadingKey3: key, quadReadingKey4: key, detailKeys: [key], rotationKeys: [key], rotationGroups: [{ name: "a", keys: [key] }], rotationNames: { [key]: "Custom name" }, readingColors: { [key]: "#ff0000" } };
		assert.deepEqual(plain(mapReadingKeys(JSON.parse(JSON.stringify(mapReadingKeys(doc, namedKey))), bareKey)), doc);
	});

	it("annotated hex and g2: keys strip back through two spaces, a TAB, extra spaces, an indent or a name that mentions g:", () => {
		for (const [text, key] of [
			[`${HEX}  GPU Temperature`, HEX],
			[`${HEX}\tGPU Temperature`, HEX],
			[`  ${HEX}   GPU Temperature  `, HEX],
			[`${HEX_DUP}  GPU Temperature`, HEX_DUP],
			[`${HEX} g:looks like a gadget key`, HEX],
			[`${G2_COLON}  Hot Spot:Max`, G2_COLON],
			[`${G2_COLON}\tHot Spot:Max`, G2_COLON],
			[`   ${G2_COLON}   Hot Spot:Max  `, G2_COLON]
		]) {
			assert.equal(bareKey(text), key, show(text));
		}
		assert.equal(namedKey(G2_COLON), `${G2_COLON}  Hot Spot:Max`);
		assert.equal(namedKey("g:GPU:Temperature "), "g:GPU:Temperature ", "a g: key is never named");
	});

	it("a hand indent before a g: key is not identity, but everything after g: is", () => {
		assert.equal(bareKey("  g:GPU:Temperature"), "g:GPU:Temperature");
		assert.equal(bareKey("\tg:GPU:Temperature "), "g:GPU:Temperature ");
		assert.equal(bareKey("g:GPU:Temperature "), "g:GPU:Temperature ");
		assert.equal(bareKey(""), "");
		assert.equal(bareKey("   "), "");
		assert.equal(bareKey(42), 42, "non-strings pass through");
	});

	it("list adoption (value.map(bareKey)) keeps stored Gadget keys byte for byte", () => {
		const stored = ["g:GPU:Temperature ", "g:GPU:Temperature ", HEX];
		assert.deepEqual(stored.map((k) => bareKey(k)), stored);
	});
});

// The pointer-start notes run alone over a stand-in document, so a guard
// that throws on an event the panel suites never send, or a note one pointer
// lends another, fails here (external review AX79, AX83).
describe("the shell's pointer-start notes", () => {
	type PointerNote = { target: unknown; detail?: number; pointerId?: number };
	const mountNotes = () => {
		const source = PI_PRELUDE.find((part) => part.name === "pi-shell.js")!.source;
		const start = source.indexOf("	// A pointer press confirms only if it began on the button");
		const end = source.indexOf("	// --- disclosure:", start);
		assert.ok(start > 0 && end > start, "the block's comment markers moved");
		/** closest("button") is the element itself for a button, else the button it sits in. */
		class Element {
			dataset: Record<string, string> = {};
			constructor(
				private readonly isButton = false,
				private readonly parent: Element | null = null
			) {}
			closest(): Element | null {
				return this.isButton ? this : this.parent;
			}
		}
		const listeners = new Map<string, ((event: PointerNote) => void)[]>();
		const document = {
			addEventListener: (type: string, listener: (event: PointerNote) => void) => listeners.set(type, [...(listeners.get(type) ?? []), listener])
		};
		const panel = {
			swallowed: 0,
			document,
			background: new Element(),
			/** A button, and the element inside it (its label text) that a press can land on. */
			button: () => {
				const button = new Element(true);
				return { button, inside: new Element(false, button) };
			},
			// As on a real document, an event no listener takes does nothing.
			fire: (type: string, event: PointerNote) => {
				for (const listener of listeners.get(type) ?? []) listener(event);
			}
		};
		vm.runInNewContext(source.slice(start, end), { document, Element, swallow: () => panel.swallowed++ });
		return panel;
	};

	it("a background press, a document-targeted event and an unknown pointer never throw", () => {
		const p = mountNotes();
		const { button, inside } = p.button();
		assert.doesNotThrow(() => p.fire("pointerdown", { target: p.document, pointerId: 1 }));
		assert.doesNotThrow(() => p.fire("pointerdown", { target: p.background, pointerId: 2 }));
		assert.doesNotThrow(() => p.fire("focusout", { target: button }));
		assert.doesNotThrow(() => p.fire("click", { target: inside, detail: 0, pointerId: -1 }));
		p.fire("pointerdown", { target: inside, pointerId: 3 });
		assert.doesNotThrow(() => p.fire("click", { target: p.document, detail: 1, pointerId: 3 }));
		assert.doesNotThrow(() => p.fire("click", { target: inside, detail: 1, pointerId: 9 }));
		assert.equal(p.swallowed, 0);
	});

	// Chromium gives a keyboard or screen reader click pointerId -1, which no
	// note has; a click with detail 0 is not judged whatever id it carries.
	it("a click-only activation is not judged by a pointer's note", () => {
		for (const pointerId of [-1, 1]) {
			const p = mountNotes();
			const { button, inside } = p.button();
			p.fire("pointerdown", { target: inside, pointerId: 1 });
			button.dataset.armed = "true";
			p.fire("click", { target: inside, detail: 0, pointerId });
			assert.equal(p.swallowed, 0, `pointerId ${pointerId}`);
		}
	});

	it("each pointer keeps its own start: a touch on the armed button lends a held mouse nothing", () => {
		for (const cancelled of [false, true]) {
			const p = mountNotes();
			const { button, inside } = p.button();
			p.fire("pointerdown", { target: inside, pointerId: 1 });
			button.dataset.armed = "true";
			p.fire("pointerdown", { target: button, pointerId: 2 });
			if (cancelled) p.fire("pointercancel", { target: button, pointerId: 2 });
			p.fire("click", { target: inside, detail: 1, pointerId: 1 });
			assert.equal(p.swallowed, 1, "the mouse began before the arm");
			if (cancelled) continue;
			p.fire("click", { target: button, detail: 1, pointerId: 2 });
			assert.equal(p.swallowed, 1, "the touch began on the armed button");
		}
	});

	it("a click reads only its own pointer's note, in either order", () => {
		const p = mountNotes();
		const { button, inside } = p.button();
		p.fire("pointerdown", { target: inside, pointerId: 1 });
		button.dataset.armed = "true";
		p.fire("pointerdown", { target: inside, pointerId: 2 });
		p.fire("click", { target: inside, detail: 1, pointerId: 2 });
		assert.equal(p.swallowed, 0, "the touch's click, first, began armed");
		p.fire("click", { target: inside, detail: 1, pointerId: 1 });
		assert.equal(p.swallowed, 1, "the mouse's click, second, began unarmed");
	});

	// A second mouse button pressed while the first is held sends no
	// pointerup for the first: its click comes with no lift in between.
	it("a click with no lift before it (a second mouse button held) is judged by its press", () => {
		const p = mountNotes();
		const { button, inside } = p.button();
		p.fire("pointerdown", { target: inside, pointerId: 1 });
		button.dataset.armed = "true";
		p.fire("click", { target: inside, detail: 1, pointerId: 1 });
		assert.equal(p.swallowed, 1);
	});

	it("a note judges one click only", () => {
		const p = mountNotes();
		const { button, inside } = p.button();
		p.fire("pointerdown", { target: inside, pointerId: 1 });
		button.dataset.armed = "true";
		p.fire("click", { target: inside, detail: 1, pointerId: 1 });
		p.fire("click", { target: inside, detail: 1, pointerId: 1 });
		assert.equal(p.swallowed, 1);
	});

	it("a press begun off every button leaves no note from an earlier press", () => {
		const p = mountNotes();
		const { button, inside } = p.button();
		p.fire("pointerdown", { target: inside, pointerId: 1 });
		p.fire("pointerdown", { target: p.background, pointerId: 1 });
		button.dataset.armed = "true";
		p.fire("click", { target: inside, detail: 1, pointerId: 1 });
		assert.equal(p.swallowed, 0);
	});

	it("focus leaving the pressed button drops its arm; focus leaving another element does not", () => {
		const p = mountNotes();
		const pressed = p.button();
		const other = p.button();
		pressed.button.dataset.armed = "true";
		p.fire("pointerdown", { target: pressed.inside, pointerId: 1 });
		p.fire("focusout", { target: other.button });
		p.fire("click", { target: pressed.inside, detail: 1, pointerId: 1 });
		assert.equal(p.swallowed, 0, "another element's focus left");
		p.fire("pointerdown", { target: pressed.inside, pointerId: 1 });
		p.fire("focusout", { target: pressed.button });
		p.fire("click", { target: pressed.inside, detail: 1, pointerId: 1 });
		assert.equal(p.swallowed, 1, "the pressed button's focus left");
	});
});

// An untouched Config well follows every later document on its own; the
// older tests read it after Copy, which refills it (external review AX81).
describe("Config wells follow the panel's documents", () => {
	it("an untouched shared Config well follows later documents without another Copy", async () => {
		const m = mountPanel("dial", {}, { theme: "void", future: { keep: 1 } });
		await m.flush();
		m.el("config-deck-copy").fire("click");
		await m.flush();
		assert.equal(JSON.parse(m.el("config-deck").value).theme, "void");
		m.echoGlobal("theme", "paper");
		await m.flush();
		assert.deepEqual(JSON.parse(m.el("config-deck").value), { theme: "paper", future: { keep: 1 } });
		assert.equal(m.writes.length, 0);
	});

	it("dirty key and shared Config wells keep their exact drafts through later documents", async () => {
		const m = mountPanel("dial", { theme: "void" }, { theme: "void" });
		await m.flush();
		for (const scope of ["key", "deck"]) {
			m.el(`config-${scope}`).value = '{ "draft" : true }';
			m.el(`config-${scope}`).fire("input");
		}
		m.echo("theme", "paper");
		m.echoGlobal("theme", "paper");
		await m.flush();
		for (const scope of ["key", "deck"]) assert.equal(m.el(`config-${scope}`).value, '{ "draft" : true }');
		assert.equal(m.writes.length, 0);
	});

	// An auto-cycling dial changes its document every few seconds: a well
	// someone has clicked into holds still (a refill throws the caret to the
	// end), catches up when focus leaves, and Replace on it writes the
	// current document, never the one shown when it was focused.
	it("a focused untouched well holds still, catches up on blur, and Replace writes the current document", async () => {
		const m = mountPanel("dial", { theme: "void" });
		await m.flush();
		const well = m.el("config-key");
		m.echo("theme", "ember");
		await m.flush();
		assert.equal(JSON.parse(well.value).theme, "ember", "an unfocused well follows");
		well.focus();
		m.echo("theme", "paper");
		await m.flush();
		assert.equal(JSON.parse(well.value).theme, "ember", "a focused well holds still");
		well.blur();
		well.fire("blur");
		await m.flush();
		assert.equal(JSON.parse(well.value).theme, "paper", "it catches up when focus leaves");
		well.focus();
		m.echo("theme", "forest");
		await m.flush();
		const before = m.applied.length;
		m.el("config-key-apply").fire("click");
		await m.flush();
		assert.equal(m.applied.length, before + 1);
		assert.equal((m.applied.at(-1) as Record<string, unknown>).theme, "forest", "Replace refreshed the untouched well first");
	});
});

// Option ids are numbered once per key: a tree delivered again renumbers
// nothing (external review AX80).
describe("picker option ids", () => {
	it("picker ids stay distinct and stable when the same sensor tree arrives again", async () => {
		const status = linkedStatus();
		const m = await openPanel("dial", { readingKey: SM[0] }, status);
		m.el("picker-search").fire("focus");
		const before = pickerRows(m).map((row) => ({ key: row.dataset.key, id: row.id }));
		assert.ok(before.length >= 3);
		m.feed(buildSensorTree(status));
		await m.flush();
		const after = pickerRows(m).map((row) => ({ key: row.dataset.key, id: row.id }));
		assert.equal(new Set(after.map((row) => row.id)).size, after.length);
		assert.deepEqual(after, before);
		assert.equal(m.writes.length, 0);
	});
});

// A panel that hears nothing from the plugin says so (external review AX82).
// The shell renders again 3.2 s after connecting (pi-shell.js, the
// setTimeout(scheduleRender, 3200) in the connect handler), so this test
// waits that long in real time.
describe("the no-answer status", () => {
	const PAST_THE_NO_ANSWER_RENDER_MS = 3300;
	it("a connected panel without a plugin reply explains the failure after the wait", async () => {
		const m = mountPanel("reading", {});
		await m.flush();
		assert.equal(m.el("reading-status").children.length, 0);
		await new Promise((resolve) => setTimeout(resolve, PAST_THE_NO_ANSWER_RENDER_MS));
		await m.flush();
		assert.match(m.el("reading-status").children.map((child) => child.textContent).join(" "), /plugin is not answering this panel/);
		assert.equal(m.writes.length, 0);
	});
});

// The Page layout editor (detailGaps) and the detail-page scope
// (detailScope), through the production panel: opening the panel, opening
// the editor, every page step, the plugin's preview answers and folding the
// editor away save nothing; each cell press and each scope button saves its
// one field, in one frame, with every other field (the detail triplet
// above all) carried byte for byte.
describe("the Page layout editor and the detail-page scope save one field per press, and nothing else", () => {
	const standard = DETAIL_PROFILES.find((p) => p.key === "standard")!;
	const OPENER_CELL = { column: 4, row: 2 };
	const sentOf = (m: Mounted, event: string): Record<string, unknown>[] => m.sent.map((msg) => msg.payload as Record<string, unknown>).filter((p) => p.event === event);
	async function openEditorPanel(seed: Record<string, unknown>, status: OkStatus = linkedStatus()): Promise<Mounted> {
		const m = mountPanel("reading", seed, {}, { placement: true });
		await m.flush();
		m.feed(buildSensorTree(status));
		m.feed(buildPreview(status, m.store as { readingKey?: string }, false));
		m.feed(detailSupportPayloadOf(standard, "Stream Deck", OPENER_CELL));
		await m.flush();
		return m;
	}
	/** Answers the panel's last preview question the way the plugin does. */
	async function answer(m: Mounted, status: OkStatus = linkedStatus()): Promise<void> {
		const asked = sentOf(m, "getDetailPreview").at(-1);
		assert.ok(asked !== undefined, "the panel asked for a preview");
		m.feed(detailPreviewPayloadOf(status.snapshot, plain(asked.draft), standard, OPENER_CELL, asked.page, ""));
		await m.flush();
	}
	const fold = (m: Mounted): FakeElement => m.el("layout-grid").parent!;
	async function setOpen(m: Mounted, open: boolean): Promise<void> {
		fold(m).open = open;
		fold(m).fire("toggle");
		await m.flush();
	}
	const cellAt = (m: Mounted, column: number, row: number): FakeElement | undefined => m.el("layout-grid").querySelectorAll("button").find((b) => b.dataset.column === String(column) && b.dataset.row === String(row));
	async function pressCell(m: Mounted, column: number, row: number): Promise<void> {
		const button = cellAt(m, column, row);
		assert.ok(button !== undefined, `a cell button at ${column},${row}`);
		m.el("layout-grid").fire("click", { target: button });
		await m.flush();
	}
	const withoutField = (doc: Record<string, unknown>, field: string): Record<string, unknown> => Object.fromEntries(Object.entries(plain(doc)).filter(([k]) => k !== field));
	const base = { readingKey: G[0], pressBehavior: "open-details" };

	it("opening the panel and the editor, every page step, each preview and folding it away save nothing", async () => {
		const seed = { ...base, detailGaps: { standard: [[], [{ column: 2, row: 0 }]] } };
		const m = await openEditorPanel(seed);
		assert.equal(m.el("detail-layout").hidden, false, "a supported deck shows the editor");
		assert.equal(sentOf(m, "getDetailPreview").length, 0, "folded, it asks nothing");
		await setOpen(m, true);
		assert.equal(sentOf(m, "getDetailPreview").length, 1);
		assert.equal(sentOf(m, "getDetailPreview")[0]?.page, 0);
		await answer(m);
		assert.equal(m.el("layout-grid").querySelectorAll("button").length, standard.layout.readings.length, "one button per reading cell");
		assert.equal(m.el("layout-grid").querySelectorAll("span[data-kind=nav]").length, 4, "the navigation cells are drawn, never toggles");
		assert.equal(cellAt(m, 2, 0)?.dataset.kind, "reading");
		assert.equal(cellAt(m, 4, 2)?.dataset.kind, "back", "the opener's own cell is the mirror Back");
		assert.equal(cellAt(m, 4, 2)?.getAttribute("aria-disabled"), "true");
		assert.equal(m.el("layout-page").textContent, "Page 1 of 2", "a stored second page counts");
		m.el("layout-next").fire("click");
		await m.flush();
		assert.equal(sentOf(m, "getDetailPreview").at(-1)?.page, 1);
		await answer(m);
		assert.equal(m.el("layout-page").textContent, "Page 2 of 2");
		assert.equal(cellAt(m, 2, 0)?.dataset.kind, "gap");
		assert.equal(cellAt(m, 2, 0)?.getAttribute("aria-pressed"), "true");
		m.el("layout-prev").fire("click");
		await m.flush();
		await answer(m);
		assert.equal(m.el("layout-page").textContent, "Page 1 of 2");
		await setOpen(m, false);
		assert.equal(m.writes.length, 0, "nothing was saved");
		assert.deepEqual(plain(m.store), seed);
	});

	it("a cell press saves detailGaps alone, in one frame, keeping other decks and fields; the deck reads it", async () => {
		const seed = { ...base, detailMode: "custom", detailKeys: [G[1], G[2]], detailGaps: { xl: [[{ column: 1, row: 0 }]], later: "kept" } };
		const m = await openEditorPanel(seed);
		await setOpen(m, true);
		await answer(m);
		await pressCell(m, 3, 0);
		assert.equal(m.writes.length, 1, "one press, one save");
		assert.equal(m.writes[0]?.name, "detailGaps");
		assert.deepEqual(m.writes[0]?.value, { xl: [[{ column: 1, row: 0 }]], later: "kept", standard: [[{ column: 3, row: 0 }]] });
		assert.deepEqual(withoutField(m.store, "detailGaps"), withoutField(seed, "detailGaps"), "every other field as stored");
		// The deck walks the saved layout: slot 1 (3,0) is kept empty.
		const nav = new DetailNavigator({ switchProfile: async () => {} });
		assert.equal(await nav.enter({ deviceId: "gaps", deviceType: 0, settings: plain(m.store), snapshot: linkedStatus().snapshot, openerCell: OPENER_CELL }), "entered");
		nav.setSlotCells("gaps", layoutSlotIndexByCell(standard.layout.readings));
		nav.setMirrorSlotIndex("gaps", 10);
		const page = nav.pageFor(nav.stateFor("gaps")!);
		nav.shutdown();
		assert.deepEqual(page.reserved, [1, 10]);
		assert.deepEqual(page.chunks.slice(0, 3), [[G[1]], [], [G[2]]]);
		// The panel re-asked after its own save; the answer shows the space.
		await answer(m);
		assert.equal(cellAt(m, 3, 0)?.dataset.kind, "gap");
		await pressCell(m, 3, 0);
		assert.equal(m.writes.length, 2);
		assert.deepEqual(m.writes[1]?.value, { xl: [[{ column: 1, row: 0 }]], later: "kept" }, "letting the reading back in drops the empty page");
	});

	it("the last free cell on a page cannot be emptied", async () => {
		const others = standard.layout.readings.filter((c) => !(c.column === OPENER_CELL.column && c.row === OPENER_CELL.row) && !(c.column === 2 && c.row === 0));
		const m = await openEditorPanel({ ...base, detailGaps: { standard: [others.map((c) => ({ column: c.column, row: c.row }))] } });
		await setOpen(m, true);
		await answer(m);
		assert.equal(cellAt(m, 2, 0)?.getAttribute("aria-disabled"), "true", "the one cell left for readings");
		assert.equal(cellAt(m, 2, 0)?.title, "The last cell left for readings on this page cannot be emptied", "it says why a press does nothing");
		assert.equal(cellAt(m, 3, 0)?.getAttribute("aria-disabled"), "false", "a kept-empty cell can always be let back in");
		m.el("layout-grid").fire("click", { target: cellAt(m, 2, 0)! });
		await m.flush();
		assert.equal(m.writes.length, 0);
	});

	it("a 1.7.0 plan whose two hidden spellings trail keeps its triplet byte for byte through gap edits", async () => {
		const seed = { pressBehavior: "open-details", detailMode: "custom", readingKey: SM[0], detailKeys: [G[1], G[2], SM[0], G[0]], detailTiles: [{ size: 3, labels: ["GPU", "PUMP", "CPU"] }] };
		const m = await openEditorPanel(seed);
		await setOpen(m, true);
		await answer(m);
		await pressCell(m, 2, 0);
		await answer(m);
		await pressCell(m, 2, 0);
		assert.deepEqual(m.writes.map((w) => w.name), ["detailGaps", "detailGaps"], "only the gap field was saved");
		assert.equal(JSON.stringify(m.store.detailKeys), JSON.stringify(seed.detailKeys));
		assert.equal(JSON.stringify(m.store.detailTiles), JSON.stringify(seed.detailTiles));
		assert.equal(m.store.detailTilesVersion, undefined, "the 1.7.0 rule stands");
	});

	it("the scope offer appears on a detail page; each button saves detailScope alone; asking writes nothing", async () => {
		const seed = { readingKey: G[1], detailScope: { sources: ["Old sensor"], future: 1 } };
		const m = await openEditorPanel(seed);
		assert.equal(sentOf(m, "getDetailScope").length, 1, "the panel asks once at load");
		m.feed({ event: "detailScope", context: "", onDetailPage: false, opener: null, sources: [{ id: "Old sensor", name: null }] });
		await m.flush();
		assert.equal(m.el("detail-scope").hidden, false, "a limited key lists its sensors anywhere");
		assert.equal(m.el("scope-add").hidden, true, "off a detail page there is nothing to add");
		assert.match(m.el("scope-list").querySelectorAll("span")[0]?.textContent ?? "", /not in HWiNFO now/);
		m.feed({ event: "detailScope", context: "", onDetailPage: true, opener: { id: "Sample sensors", name: "Sample sensors" }, sources: [{ id: "Old sensor", name: null }] });
		await m.flush();
		assert.equal(m.el("scope-add").hidden, false);
		assert.equal(m.el("scope-add").textContent, "Also show on Sample sensors detail pages");
		assert.equal(m.writes.length, 0, "answers and renders save nothing");
		m.el("scope-add").fire("click");
		await m.flush();
		assert.equal(m.writes.length, 1);
		assert.equal(m.writes[0]?.name, "detailScope");
		assert.deepEqual(m.writes[0]?.value, { sources: ["Old sensor", "Sample sensors"], future: 1 });
		assert.deepEqual(withoutField(m.store, "detailScope"), withoutField(seed, "detailScope"));
		m.feed({ event: "detailScope", context: "", onDetailPage: true, opener: { id: "Sample sensors", name: "Sample sensors" }, sources: [{ id: "Old sensor", name: null }, { id: "Sample sensors", name: "Sample sensors" }] });
		await m.flush();
		assert.equal(m.el("scope-add").hidden, false, "listed: the button keeps its place");
		assert.equal(m.el("scope-add").getAttribute("aria-disabled"), "true", "listed: no second offer");
		assert.equal(m.el("scope-add").textContent, "Shows on Sample sensors detail pages");
		m.el("scope-add").fire("click");
		await m.flush();
		assert.equal(m.writes.length, 1, "a press on the listed offer saves nothing");
		const remove = m.el("scope-list").querySelectorAll("button").find((b) => b.dataset.source === "Old sensor");
		assert.ok(remove !== undefined);
		m.el("scope-list").fire("click", { target: remove });
		await m.flush();
		assert.equal(m.writes.length, 2);
		assert.deepEqual(m.writes[1]?.value, { sources: ["Sample sensors"], future: 1 });
	});

	it("an unscoped key on a detail page is offered the opener's sensor; a Back tile never is", async () => {
		const m = await openEditorPanel({ readingKey: G[1] });
		m.feed({ event: "detailScope", context: "", onDetailPage: true, opener: { id: "f0000501:0", name: "CPU [#0]" }, sources: [] });
		await m.flush();
		assert.equal(m.el("scope-add").textContent, "Show only on CPU [#0] detail pages");
		m.el("scope-add").fire("click");
		await m.flush();
		assert.deepEqual(
			m.writes.map((w) => [w.name, w.value]),
			[["detailScope", { sources: ["f0000501:0"] }]]
		);
		const back = await openEditorPanel({ detailRole: "back" });
		back.feed({ event: "detailScope", context: "", onDetailPage: true, opener: { id: "f0000501:0", name: "CPU [#0]" }, sources: [] });
		await back.flush();
		assert.equal(back.el("detail-scope").hidden, true);
		const off = await openEditorPanel({ readingKey: G[1] });
		off.feed({ event: "detailScope", context: "", onDetailPage: false, opener: null, sources: [] });
		await off.flush();
		assert.equal(off.el("detail-scope").hidden, true, "an ordinary key off the detail page sees nothing new");
		assert.equal(back.writes.length + off.writes.length, 0);
	});

	/** The fake document's focused element, through the element's own document. */
	const focusedOf = (el: FakeElement): unknown => (el as unknown as { doc: { activeElement: unknown } }).doc.activeElement;

	it("a list that gets shorter while a later page shows brings the page down and asks for it", async () => {
		// Fifteen listed readings on the standard deck: two pages.
		const many = Array.from({ length: 15 }, (_, i) => `f0000501:0:${(0x2000 + i).toString(16)}`);
		const m = await openEditorPanel({ ...base, detailMode: "custom", detailKeys: many });
		await setOpen(m, true);
		await answer(m);
		m.el("layout-next").fire("click");
		await m.flush();
		await answer(m);
		assert.equal(m.el("layout-page").textContent, "Page 2 of 2");
		m.echo("detailKeys", many.slice(0, 5));
		await m.flush();
		await answer(m); // the answer for page 2 says there is one page now
		assert.equal(m.el("layout-page").textContent, "Page 1 of 1");
		assert.equal(sentOf(m, "getDetailPreview").at(-1)?.page, 0, "the page now shown is asked for at once");
		await answer(m);
		const buttons = m.el("layout-grid").querySelectorAll("button");
		assert.ok(buttons.some((b) => b.getAttribute("aria-disabled") === "false"), "the grid takes presses again");
		assert.equal(cellAt(m, 2, 0)?.dataset.kind, "reading");
		assert.equal(m.writes.length, 0);
	});

	it("taking the only empty cell off a page past the list end brings the editor back to the last page", async () => {
		const m = await openEditorPanel({ ...base, detailGaps: { standard: [[], [], [{ column: 2, row: 0 }]] } });
		await setOpen(m, true);
		await answer(m);
		for (let i = 0; i < 2; i++) {
			m.el("layout-next").fire("click");
			await m.flush();
			await answer(m);
		}
		assert.equal(m.el("layout-page").textContent, "Page 3 of 3");
		await pressCell(m, 2, 0);
		assert.deepEqual(m.writes.at(-1)?.value, {}, "the press took the stored page away");
		await answer(m);
		const page = sentOf(m, "getDetailPreview").at(-1)?.page;
		assert.ok(typeof page === "number" && page < 2, "the page shown came down and was asked for");
		await answer(m);
		assert.ok(m.el("layout-grid").querySelectorAll("button").some((b) => b.getAttribute("aria-disabled") === "false"));
	});

	it("stored empty cells the deck ignores on a full page read as kept empty, and a press lets a reading in", async () => {
		// Every reading cell but the opener's own is stored as empty; with
		// the second Back on that cell, the page has no cell for readings.
		const others = standard.layout.readings.filter((c) => !(c.column === OPENER_CELL.column && c.row === OPENER_CELL.row)).map((c) => ({ column: c.column, row: c.row }));
		const m = await openEditorPanel({ ...base, detailGaps: { standard: [others] } });
		await setOpen(m, true);
		await answer(m);
		const cell = cellAt(m, 2, 0)!;
		assert.equal(cell.dataset.kind, "gap");
		assert.equal(cell.dataset.ignored, "true");
		assert.equal(cell.getAttribute("aria-pressed"), "true", "it reads as kept empty, as stored");
		assert.match(cell.title, /ignored/);
		const shown = m.el("layout-note").querySelectorAll("[data-note]").filter((n) => n.dataset.shown === "true");
		assert.deepEqual(shown.map((n) => n.dataset.note), ["ignored"], "the fold says why");
		await pressCell(m, 2, 0);
		assert.equal(m.writes.length, 1);
		const saved = (m.writes[0]?.value as { standard: { column: number; row: number }[][] }).standard[0]!;
		assert.ok(!saved.some((c) => c.column === 2 && c.row === 0), "the press took the cell out of the stored page, the way it reads");
		assert.equal(saved.length, others.length - 1);
	});

	it("a press that would leave a page no cell for readings saves nothing, even on a stale grid", async () => {
		// Two cells left for readings: (2,0) and (3,0). Two quick presses,
		// the second before the plugin redrew the page.
		const others = standard.layout.readings.filter((c) => !(c.column === OPENER_CELL.column && c.row === OPENER_CELL.row) && !(c.column === 2 && c.row === 0) && !(c.column === 3 && c.row === 0)).map((c) => ({ column: c.column, row: c.row }));
		const m = await openEditorPanel({ ...base, detailGaps: { standard: [others] } });
		await setOpen(m, true);
		await answer(m);
		await pressCell(m, 2, 0);
		assert.equal(m.writes.length, 1);
		await pressCell(m, 3, 0);
		assert.equal(m.writes.length, 1, "the second press would have voided the page's layout");
	});

	it("the label counts every page the list fills; Next stops at page 16 and the fold says so", async () => {
		const readings = Array.from({ length: 300 }, (_, i) => sample(`f0000501:0:${(0x1000 + i).toString(16)}`, i, `R${i}`, SensorType.Temperature, "°C", 40 + (i % 10)));
		const snapshot: SensorSnapshot = { pollTime: 1, valueRevision: 1, version: 2, revision: 0, sensors: [{ index: 0, id: 0xf0000501, instance: 0, name: "CPU" }], readings, byKey: new Map(readings.map((r) => [r.key, r])) };
		const status = { state: "ok", source: "shared-memory", snapshot } as OkStatus;
		const m = await openEditorPanel({ readingKey: readings[0]!.key, pressBehavior: "open-details" }, status);
		await setOpen(m, true);
		await answer(m, status);
		assert.equal(m.el("layout-page").textContent, "Page 1 of 30");
		for (let i = 0; i < 20; i++) {
			m.el("layout-next").fire("click");
			await m.flush();
		}
		await answer(m, status);
		assert.equal(m.el("layout-page").textContent, "Page 16 of 30");
		assert.equal(sentOf(m, "getDetailPreview").at(-1)?.page, 15);
		assert.equal(m.el("layout-next").getAttribute("aria-disabled"), "true");
		const shown = m.el("layout-note").querySelectorAll("[data-note]").filter((n) => n.dataset.shown === "true");
		assert.deepEqual(shown.map((n) => n.dataset.note), ["limit"]);
		assert.equal(m.writes.length, 0);
	});

	it("a cell press, a preview answer and a page step keep focus on the same button", async () => {
		const m = await openEditorPanel({ ...base });
		await setOpen(m, true);
		await answer(m);
		const cell = cellAt(m, 2, 0)!;
		cell.focus();
		await pressCell(m, 2, 0);
		await answer(m);
		assert.equal(cellAt(m, 2, 0), cell, "the same button, updated in place");
		assert.equal(cell.dataset.kind, "gap");
		assert.equal(cell.parent, m.el("layout-grid"), "still in the grid");
		assert.equal(focusedOf(cell), cell, "focus stayed on the cell");
		m.el("layout-next").fire("click");
		await m.flush();
		await answer(m);
		assert.equal(cellAt(m, 2, 0), cell, "a page step reuses the buttons too");
	});

	it("a scope Remove hands focus to the next sensor's Remove, never to the page", async () => {
		const m = await openEditorPanel({ readingKey: G[1], detailScope: { sources: ["A", "B"] } });
		const both = { event: "detailScope", context: "", onDetailPage: false, opener: null, sources: [{ id: "A", name: "A", state: "present" }, { id: "B", name: "B", state: "present" }] };
		m.feed(both);
		await m.flush();
		const removeA = m.el("scope-list").querySelectorAll("button").find((b) => b.dataset.source === "A")!;
		removeA.focus();
		m.el("scope-list").fire("click", { target: removeA });
		await m.flush();
		assert.deepEqual(m.writes.at(-1)?.value, { sources: ["B"] });
		m.feed({ ...both, sources: [{ id: "B", name: "B", state: "present" }] });
		await m.flush();
		const removeB = m.el("scope-list").querySelectorAll("button").find((b) => b.dataset.source === "B")!;
		assert.equal(focusedOf(removeB), removeB);
	});

	it("the scope box holds its place on live data: shown on a detail page before the sensor is known, and it stays", async () => {
		const m = await openEditorPanel({ readingKey: G[1] });
		m.feed({ event: "detailScope", context: "", onDetailPage: true, opener: null, sources: [] });
		await m.flush();
		assert.equal(m.el("detail-scope").hidden, false, "on a detail page the box shows before HWiNFO names the sensor");
		assert.equal(m.el("scope-add").hidden, false);
		assert.equal(m.el("scope-add").getAttribute("aria-disabled"), "true", "nothing to add yet");
		m.el("scope-add").fire("click");
		await m.flush();
		m.feed({ event: "detailScope", context: "", onDetailPage: true, opener: { id: "f0000501:0", name: "CPU [#0]" }, sources: [] });
		await m.flush();
		assert.equal(m.el("scope-add").getAttribute("aria-disabled"), "false");
		assert.equal(m.el("scope-add").textContent, "Show only on CPU [#0] detail pages");
		m.feed({ event: "detailScope", context: "", onDetailPage: true, opener: null, sources: [] });
		await m.flush();
		assert.equal(m.el("detail-scope").hidden, false, "HWiNFO stopping does not take the box away");
		assert.equal(m.el("scope-add").hidden, false);
		assert.equal(m.writes.length, 0);
	});

	it("a scope entry saved under the other data source says so, never that the sensor is gone", async () => {
		const m = await openEditorPanel({ readingKey: G[1], detailScope: { sources: ["e000:1", "GPU", "abcd:9", "f000:0"] } });
		m.feed({
			event: "detailScope",
			context: "",
			onDetailPage: false,
			opener: null,
			sources: [
				{ id: "e000:1", name: null, state: "other-source", savedWith: "shared-memory" },
				{ id: "GPU", name: "GPU", state: "other-source", savedWith: "gadget" },
				{ id: "abcd:9", name: null, state: "absent" },
				{ id: "f000:0", name: null, state: "no-data" }
			]
		});
		await m.flush();
		const texts = m.el("scope-list").querySelectorAll("span").map((n) => n.textContent);
		assert.deepEqual(texts, [
			"Sensor e000:1, saved with Shared Memory; the plugin reads the Gadget registry now",
			"GPU, saved with the Gadget registry; the plugin reads Shared Memory now",
			"Sensor abcd:9, not in HWiNFO now",
			"Sensor f000:0, waiting for HWiNFO data"
		]);
	});
});
