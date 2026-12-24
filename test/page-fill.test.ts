/**
 * Fill: one press in the panel puts this PC's readings on the empty Sensor
 * Reading keys of a page, and one press takes them back. The plan and the
 * undo record over keys made up here (src/page-fill.ts), the document it
 * writes against the panel's own pick (ui/pi-model.js), then the whole turn
 * through the real action: the writes, the answer, and the face a pointed
 * reading shows in the panel against the one the deck gets once it is picked.
 */
import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it, mock } from "node:test";

import streamDeck from "@elgato/streamdeck";

import { applyStandIns } from "../src/hwinfo/stand-ins";
import { SensorType, type Reading, type SensorSnapshot } from "../src/hwinfo/types";
import { PageFill, type PageKey } from "../src/page-fill";
import { poller, type PollerStatus } from "../src/poller";
import { withReading } from "../src/saved-as";
import { sortedJson } from "../src/sorted-json";
import { deviceCapabilities } from "../src/devices";
import { applyGlobalThemeSettings } from "../src/ui/theme-store";
import { loadPanelModels } from "./panel-models";

const { SensorReadingAction } = await import("../src/actions/sensor-reading");

type Doc = Record<string, unknown>;

const [CPU, GPU, FAN, RAM] = ["f0000501:0:1000000", "e0002000:0:1000000", "f7006687:0:3000000", "f0000301:0:8000005"];
const LABELS: Record<string, [string, string, SensorType]> = {
	[CPU as string]: ["CPU (Tctl/Tdie)", "°C", SensorType.Temperature],
	[GPU as string]: ["GPU Temperature", "°C", SensorType.Temperature],
	[FAN as string]: ["CPU", "RPM", SensorType.Fan],
	[RAM as string]: ["Physical Memory Load", "%", SensorType.Other]
};
const readings = Object.entries(LABELS).map(([key, [label, unit, type]], i): Reading => ({ key, type, sensorIndex: 0, id: i, label, unit, value: 40 + i, valueMin: 30, valueMax: 90, valueAvg: 50 }));
const snapshot: SensorSnapshot = { pollTime: 1, version: 1, revision: 1, sensors: [{ index: 0, id: 1, instance: 0, name: "Example" }], readings, byKey: new Map(readings.map((r) => [r.key, r])) };
const LIVE: PollerStatus = { state: "ok", snapshot, source: "shared-memory" };
const saved = (key: string): Doc => ({ [key]: { label: LABELS[key]?.[0], unit: LABELS[key]?.[1] } });

/** A deck of keys in memory: [context, column, row, settings, over]. */
type Cell = readonly [context: string, column: number, row: number, settings?: Doc, over?: Partial<PageKey>];
function deck(...cells: readonly Cell[]) {
	const settings = new Map(cells.map(([context, , , doc]) => [context, doc ?? {}]));
	const screen = { keys: cells, now: 0, writes: [] as [string, Doc][] };
	const fill = new PageFill({
		keys: () => screen.keys.map(([context, column, row, , over]) => ({ context, deviceId: "deck", at: { column, row }, onDetailPage: false, settings: settings.get(context) ?? {}, ...over })),
		write: (context, doc) => {
			settings.set(context, doc);
			screen.writes.push([context, doc]);
		},
		now: () => screen.now
	});
	let op = 0;
	const ask = (context: string, scope: "key" | "page", keys: readonly (string | undefined)[], status = LIVE, opId = `op-${++op}`) => fill.answer(context, { event: "fillKeys", opId, scope, readings: keys }, status);
	return { fill, screen, settings, ask, undo: (context: string) => fill.answer(context, { event: "undoFill", opId: `op-${++op}` }, LIVE), held: () => Object.fromEntries([...settings].map(([context, doc]) => [context, doc.readingKey])) };
}

describe("fill the empty keys of a page", () => {
	it("goes by row, then column, and writes the reading and its label into each key, nothing else", () => {
		const d = deck(["d", 0, 1], ["b", 1, 0, { theme: "forest", future: { keep: 1 } }], ["a", 0, 0], ["c", 4, 0, { keyLayout: "single", label: "", warnValue: "" }]);
		assert.deepEqual(d.ask("d", "page", [CPU, GPU, FAN]), { event: "fillResult", context: "d", opId: "op-1", op: "fill", ok: true, written: 3, left: 1, changed: 0, settings: null });
		assert.deepEqual(d.screen.writes, [
			["a", { readingKey: CPU, savedAs: saved(CPU as string) }],
			["b", { theme: "forest", future: { keep: 1 }, readingKey: GPU, savedAs: saved(GPU as string) }],
			["c", { keyLayout: "single", label: "", warnValue: "", readingKey: FAN, savedAs: saved(FAN as string) }]
		]);
	});

	const TAKEN: readonly (readonly [string, Doc, Partial<PageKey>?])[] = [
		["a key with a reading", { readingKey: RAM }],
		["a key whose second slot holds one", { secondaryReadingKey: RAM }],
		["a key whose third slot holds one", { quadReadingKey3: RAM }],
		["a key whose fourth slot holds one", { quadReadingKey4: RAM }],
		["a labelled key", { label: "Water" }],
		["a key with another slot's label", { quadLabel3: "SSD" }],
		["a key with Warn at", { warnValue: "80" }],
		["a key with Critical at", { critValue: "90" }],
		["a key laid out for more readings", { keyLayout: "quad" }],
		["a Back tile", { detailRole: "back" }],
		["a key kept to some detail pages", { detailScope: { sources: ["f0000501:0"] } }],
		["a key in a Multi Action", {}, { at: undefined }],
		["a key on an open detail page", {}, { onDetailPage: true }],
		["a key of another deck", {}, { deviceId: "other" }]
	];
	for (const [name, settings, over] of TAKEN) {
		it(`leaves ${name} alone, and the button never counted it`, () => {
			const d = deck(["mine", 3, 0], ["x", 0, 0, settings, over], ["free", 1, 0]);
			assert.equal(d.fill.page("mine", snapshot)?.empty, 2);
			assert.equal(d.ask("mine", "page", [CPU, GPU, FAN])?.written, 2);
			assert.deepEqual(d.settings.get("x"), settings);
			assert.deepEqual(d.screen.writes.map(([context]) => context), ["free", "mine"]);
		});
	}

	it("one key takes one press for itself alone, whatever else it holds but a first reading", () => {
		const d = deck(["mine", 0, 0, { label: "Water", keyLayout: "dual", secondaryReadingKey: RAM, savedAs: { ...saved(RAM as string), gone: { label: "Old", unit: "V" } } }], ["next", 1, 0]);
		assert.equal(d.ask("mine", "key", [CPU])?.written, 1);
		assert.deepEqual(d.settings.get("mine"), { label: "Water", keyLayout: "dual", secondaryReadingKey: RAM, readingKey: CPU, savedAs: { ...saved(RAM as string), ...saved(CPU as string) } });
		assert.equal(d.ask("mine", "key", [GPU])?.written, 0, "it holds one now");
		assert.deepEqual(d.held(), { mine: CPU, next: undefined });
	});

	it("writes nothing once HWiNFO stopped, for a reading it does not list, for a key off screen, or for a list past the cap", () => {
		const d = deck(["mine", 0, 0], ["b", 1, 0]);
		const stopped: PollerStatus[] = [{ state: "stale", snapshot, source: "shared-memory", staleForMs: 20_000 }, { state: "unavailable", reason: "not-running", message: "" }];
		for (const status of stopped) assert.equal(d.ask("mine", "page", [CPU, GPU], status)?.ok, false, status.state);
		assert.equal(d.ask("mine", "page", [CPU, "f0000501:0:1000099"])?.ok, false);
		assert.equal(d.ask("gone", "page", [CPU, GPU])?.ok, false);
		assert.equal(d.ask("mine", "page", Array.from({ length: 33 }, () => CPU))?.ok, false);
		assert.equal(d.ask("mine", "page", [])?.ok, false);
		assert.equal(d.ask("mine", "neither" as "page", [CPU])?.written, 0);
		assert.deepEqual(d.screen.writes, []);
		assert.equal(d.fill.offer("mine"), undefined);
	});

	it("a request delivered twice is written once and answered the same", () => {
		const d = deck(["mine", 0, 0], ["b", 1, 0]);
		const first = d.ask("mine", "page", [CPU, GPU], LIVE, "same");
		assert.equal(d.ask("mine", "page", [CPU, GPU], LIVE, "same"), first);
		assert.equal(d.screen.writes.length, 2);
	});

	it("tells an empty key's panel what the page shows, by the reading a linked key stands for, and other keys' panels nothing", () => {
		const linked: SensorSnapshot = { ...snapshot, byKey: new Map([...snapshot.byKey, ["g:Board:CPU", { ...(readings[2] as Reading), key: "g:Board:CPU", aliasOf: FAN }]]) };
		const d = deck(["mine", 0, 0], ["b", 1, 0, { readingKey: CPU, secondaryReadingKey: GPU, keyLayout: "dual" }], ["c", 2, 0, { readingKey: "g:Board:CPU", secondaryReadingKey: RAM }], ["d", 3, 0, { readingKey: CPU }]);
		assert.deepEqual(d.fill.page("mine", linked), { empty: 1, shown: [CPU, GPU, FAN] }, "a second reading the layout does not draw is not shown");
		assert.equal(d.fill.page("b", linked), undefined);
	});
});

describe("undo a fill", () => {
	it("takes back the reading and its label, keeps every other field, and says how many keys changed since", () => {
		const d = deck(["a", 0, 0], ["b", 1, 0], ["c", 2, 0], ["e", 3, 0]);
		d.ask("a", "page", [CPU, GPU, FAN, RAM]);
		assert.deepEqual(d.fill.offer("b"), { count: 4, left: 0 }, "the other filled keys' panels offer it too");
		d.settings.set("a", { ...d.settings.get("a"), statMode: "max" }); // a press on the deck
		d.settings.set("b", withReading(d.settings.get("b") as Doc, RAM as string, { label: "Physical Memory Load", unit: "%" }));
		d.screen.keys = d.screen.keys.filter(([context]) => context !== "c"); // off the page
		assert.deepEqual(d.fill.offer("e"), { count: 2, left: 0 });
		d.screen.writes.length = 0;
		assert.deepEqual(d.undo("e"), { event: "fillResult", context: "e", opId: "op-2", op: "undo", ok: true, written: 2, left: 0, changed: 2, settings: {} });
		assert.deepEqual(d.screen.writes, [["a", { statMode: "max" }], ["e", {}]]);
		assert.equal(d.held().b, RAM);
		assert.equal(d.fill.offer("e"), undefined);
		assert.equal(d.undo("e")?.ok, false, "once");
	});

	it("a second press that finds nothing to fill keeps the undo; one that fills replaces it", () => {
		const d = deck(["a", 0, 0], ["b", 1, 0]);
		d.ask("a", "page", [CPU, GPU]);
		assert.equal(d.ask("a", "page", [CPU, GPU])?.written, 0);
		assert.deepEqual(d.fill.offer("a"), { count: 2, left: 0 });
		d.settings.set("b", {});
		d.ask("b", "key", [FAN]);
		assert.deepEqual(d.fill.offer("b"), { count: 1, left: 0 });
		assert.equal(d.fill.offer("a"), undefined);
		d.undo("b");
		assert.deepEqual(d.held(), { a: CPU, b: undefined });
	});

	it("ends after ten minutes, and when its deck goes", () => {
		const d = deck(["a", 0, 0], ["b", 1, 0]);
		d.ask("a", "page", [CPU, GPU]);
		d.screen.now = 600_000;
		assert.deepEqual(d.fill.offer("a"), { count: 2, left: 0 });
		d.screen.now = 600_001;
		assert.equal(d.fill.offer("a"), undefined);
		assert.equal(d.undo("a")?.ok, false);
		const other = deck(["a", 0, 0], ["b", 1, 0]);
		other.ask("a", "page", [CPU, GPU]);
		other.fill.deviceGone("elsewhere");
		assert.deepEqual(other.fill.offer("a"), { count: 2, left: 0 });
		other.fill.deviceGone("deck");
		assert.equal(other.undo("a")?.ok, false);
		assert.equal(other.screen.writes.length, 2);
	});

	it("is not offered by a key that was neither filled nor pressed", () => {
		const d = deck(["a", 0, 0], ["b", 1, 0], ["mine", 2, 0, { label: "Water" }], ["else", 3, 0, { label: "Room" }]);
		d.ask("mine", "page", [CPU, GPU, FAN]);
		assert.deepEqual([d.fill.offer("mine"), d.fill.offer("else")], [{ count: 2, left: 0 }, undefined]);
	});
});

describe("Fill equals pick", () => {
	const { hwModel } = loadPanelModels<unknown, { savedAsWith(settings: Doc, key: string, reading: { label: string; unit: string } | null): unknown }>();
	/** The document the panel's store saves for a pick (ui/pi-common.js commit). */
	const picked = (settings: Doc, key: string, reading: { label: string; unit: string }): string => sortedJson({ ...settings, readingKey: key, savedAs: hwModel.savedAsWith({ ...settings, readingKey: key }, key, reading) });
	const reading = { label: "CPU (Tctl/Tdie)", unit: "°C" };
	const many = Object.fromEntries(Array.from({ length: 80 }, (_, i) => [`f0000501:0:${(0x2000000 + i).toString(16)}`, reading]));
	const STARTS: readonly Doc[] = [{}, { theme: "ember", future: [1] }, { savedAs: { [GPU as string]: reading } }, { secondaryReadingKey: GPU, savedAs: { [GPU as string]: { ...reading, note: "kept" }, [FAN as string]: reading } }, { savedAs: "junk" }, { savedAs: [1, 2] }, { savedAs: many, secondaryReadingKey: Object.keys(many)[3] }];
	for (const start of STARTS) {
		it(`from ${JSON.stringify(start).slice(0, 80)}`, () => {
			for (const key of [CPU as string, "g:Board:CPU", "calc:AAAAAAAAAAAAAAAAAAAAAA"]) assert.equal(sortedJson(withReading(start, key, reading)), picked(start, key, reading), key);
		});
	}
});

describe("through the action", () => {
	let status: PollerStatus = LIVE;
	const sent: Doc[] = [];
	const restores: (() => void)[] = [];
	beforeEach(() => {
		status = LIVE;
		sent.length = 0;
		for (const m of [
			mock.method(poller, "retain", () => {}),
			mock.method(poller, "release", () => {}),
			mock.method(poller, "getStatus", () => status),
			mock.method(poller, "subscribeSeries", () => {}),
			mock.method(streamDeck.ui, "sendToPropertyInspector", async (payload: Doc) => void sent.push(payload))
		]) restores.push(() => m.mock.restore());
	});
	afterEach(() => {
		for (const restore of restores.splice(0)) restore();
		applyGlobalThemeSettings({});
	});

	let decks = 0;
	/** A 4x2 deck of Sensor Reading keys through the real action. */
	function page(...docs: Doc[]) {
		const device = { id: `deck-${++decks}`, name: "fixture" };
		deviceCapabilities.ingest(device.id, { type: 0, columns: 5, rows: 3 });
		const action = new SensorReadingAction({ stateFor: () => undefined, recentlyLeft: () => false } as unknown as ConstructorParameters<typeof SensorReadingAction>[0]);
		const keys = docs.map((settings, i) => {
			const key = { id: `${device.id}-${i}`, device, coordinates: { column: i % 5, row: Math.floor(i / 5) }, isKey: () => true, isInMultiAction: () => false, images: [] as string[], saved: [] as Doc[], setImage: async (image: string) => void key.images.push(decodeURIComponent(image)), setSettings: async (doc: Doc) => void key.saved.push(doc), settings };
			return key;
		});
		Object.defineProperty(action, "actions", { get: () => keys });
		for (const key of keys) action.onWillAppear({ action: key, payload: { settings: key.settings, isInMultiAction: false } } as never);
		const tell = (i: number, payload: Doc): Doc[] => {
			sent.length = 0;
			void action.onSendToPlugin({ action: keys[i], payload } as never);
			return [...sent];
		};
		return { action, keys, tell, device };
	}

	it("one turn fills the page: every write is out and answered before anything waits", () => {
		const p = page({}, { label: "Water" }, {}, { theme: "ember" });
		const answer = p.tell(2, { event: "fillKeys", opId: "x", scope: "page", readings: [CPU, GPU] }).find((m) => m.event === "fillResult");
		assert.deepEqual(answer, { event: "fillResult", context: p.keys[2]?.id, opId: "x", op: "fill", ok: true, written: 2, left: 1, changed: 0, settings: { readingKey: GPU, savedAs: saved(GPU as string) } });
		assert.deepEqual(p.keys.map((key) => key.saved.map((doc) => doc.readingKey)), [[CPU], [], [GPU], []]);
		assert.match(p.keys[0]?.images.at(-1) ?? "", /CPU \(Tctl/, "the deck shows it at once");
	});

	it("a deck that is unplugged takes its undo along", () => {
		const p = page({}, {});
		p.tell(0, { event: "fillKeys", opId: "y", scope: "page", readings: [CPU, GPU] });
		p.action.deviceDisconnected(p.device.id);
		assert.equal(p.tell(0, { event: "undoFill", opId: "z" })[0]?.ok, false);
		assert.equal(p.keys[0]?.saved.length, 1);
	});

	const LOOKS: readonly (readonly [string, Doc, Doc])[] = [
		["a plain key", {}, {}],
		["an own theme, a layout bar and a limit it is past", { theme: "ember", displayMode: "bar", warnValue: "35" }, {}],
		["the shared Nebula", {}, { keyBackground: "nebula", theme: "midnight" }],
		["the shared Dusk under its own Glass", { keyBackground: "glass" }, { keyBackground: "dusk" }]
	];
	for (const [name, settings, globals] of LOOKS) {
		it(`the face tried is the face the deck gets once it is picked: ${name}`, () => {
			applyGlobalThemeSettings(globals);
			const p = page({}, { ...settings });
			const key = p.keys[1] as (typeof p.keys)[number];
			const before = key.images.length;
			const tried = p.tell(1, { event: "tryReading", opId: "t", key: CPU })[0] as Doc;
			assert.deepEqual({ ...tried, face: "" }, { event: "triedReading", context: key.id, opId: "t", key: CPU, face: "" });
			assert.equal(key.images.length, before, "trying sends the deck nothing");
			assert.deepEqual(key.saved, [], "and saves nothing");
			p.tell(1, { event: "fillKeys", opId: `f-${name}`, scope: "key", readings: [CPU] });
			assert.equal(tried.face, key.images.at(-1)?.replace("data:image/svg+xml,", ""));
			assert.doesNotMatch(String(tried.face), / data-art=/, "painted, not a marker");
		});
	}

	const OLD = "e0001000:0:1000000"; // the card that left: HWiNFO lists none of it
	const IN_PLACE: readonly (readonly [string, Doc, Doc])[] = [
		...LOOKS.map(([name, settings, globals]) => [name, { ...settings, readingKey: OLD }, globals] as const),
		["the missing reading's own limits and format", { readingKey: OLD, alertRules: { [OLD]: { warn: "35", unit: "°C" } }, readingFormats: { [OLD]: { decimals: "2" } } }, {}],
		["a second reading that is missing", { readingKey: CPU, secondaryReadingKey: OLD, keyLayout: "dual" }, { keyBackground: "nebula" }]
	];
	for (const [name, settings, globals] of IN_PLACE) {
		it(`the face tried in place of a missing reading is the one the deck gets after the press: ${name}`, () => {
			applyGlobalThemeSettings(globals);
			const p = page({ ...settings });
			const key = p.keys[0] as (typeof p.keys)[number];
			assert.match(key.images.at(-1) ?? "", /Sensor missing/);
			const before = key.images.length;
			const tried = p.tell(0, { event: "tryReading", opId: "t", key: GPU, from: OLD })[0] as Doc;
			assert.deepEqual([key.images.length, key.saved], [before, []], "trying sends the deck nothing and saves nothing");
			// The press: the pair is in force, the key's own settings are as they were.
			status = { ...LIVE, snapshot: applyStandIns(snapshot, [{ from: OLD, to: GPU as string, unit: "°C", sensorType: SensorType.Temperature }]) } as PollerStatus;
			p.action.onWillAppear({ action: key, payload: { settings: { ...settings }, isInMultiAction: false } } as never);
			assert.equal(key.images.length, before + 1);
			assert.doesNotMatch(key.images.at(-1) ?? "", /Sensor missing/);
			assert.equal(tried.face, key.images.at(-1)?.replace("data:image/svg+xml,", ""));
		});
	}

	it("nothing is tried once the data stops, or for a reading that is not listed", () => {
		const p = page({});
		assert.equal(p.tell(0, { event: "tryReading", opId: "t", key: "f0000501:0:1000099" })[0]?.face, "");
		status = { state: "stale", snapshot, source: "shared-memory", staleForMs: 20_000 };
		assert.equal(p.tell(0, { event: "tryReading", opId: "t", key: CPU })[0]?.face, "");
	});
});
