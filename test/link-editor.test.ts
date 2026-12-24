// The settings panel's Reading links editor, plugin side, and the request
// service in front of it (steer 7D): opening, searching and refreshing
// build a workspace and write nothing; the other provider is read only on
// an explicit scan, at most once per 5 s, never while a Data source mode is
// forced and never into the poller; a Gadget value is never called live;
// an explicit Link, Unlink or relink commits through the compare-and-swap
// writer with one write that changes only its row.
import assert from "node:assert/strict";
import { describe, it } from "node:test";

import type { JsonObject, JsonValue } from "@elgato/utils";

import { CalcEditor } from "../src/editors/calc-editor";
import { EditorService } from "../src/editors/editor-service";
import { LINK_PEEK_INTERVAL_MS, LinkEditor, linkEditOf, type LinkWorkspace } from "../src/editors/link-editor";
import { StandInEditor, standInEditOf, type StandInWorkspace } from "../src/editors/stand-in-editor";
import { globalFieldSignature, GlobalSettingsWriter } from "../src/global-writer";
import { ReadingCatalog } from "../src/hwinfo/link-pairing";
import type { SnapshotSource } from "../src/hwinfo/provider";
import { applyReadingLinks, parseReadingLinks } from "../src/hwinfo/reading-links";
import { applyStandIns, parseStandIns } from "../src/hwinfo/stand-ins";
import { HwinfoError, SensorType, type Reading, type SensorSnapshot } from "../src/hwinfo/types";
import type { PollerStatus, SourceMode } from "../src/poller";

const SM_CPU = "f0001234:0:1000001";
const SM_GPU = "f0001234:0:1000002";
const G_CPU = "g:CPU Test:CPU Package";
const G_GPU = "g:GPU Test:GPU Temperature";
const G_FAN = "g:Board:Pump";

type Row = { key: string; label: string; unit: string; type: SensorType; sensor: string; value: number };

function snapshotOf(rows: readonly Row[], extra: Partial<SensorSnapshot> = {}): SensorSnapshot {
	const sensors: { index: number; id: number; instance: number; name: string }[] = [];
	const readings: Reading[] = rows.map((row, i) => {
		let sensorIndex = sensors.findIndex((s) => s.name === row.sensor);
		if (sensorIndex < 0) {
			sensorIndex = sensors.length;
			sensors.push({ index: sensorIndex, id: 0xf0001234 + sensorIndex, instance: 0, name: row.sensor });
		}
		return { key: row.key, type: row.type, sensorIndex, id: i, label: row.label, unit: row.unit, value: row.value, valueMin: row.value, valueMax: row.value, valueAvg: row.value };
	});
	return { pollTime: 5, valueRevision: 5, freshnessRevision: 5, version: 1, revision: 1, sensors, readings, byKey: new Map(readings.map((r) => [r.key, r])), ...extra };
}

const SM_SNAPSHOT = snapshotOf([
	{ key: SM_CPU, label: "CPU Package", unit: "°C", type: SensorType.Temperature, sensor: "CPU [#0]: Test", value: 61 },
	{ key: SM_GPU, label: "GPU Temperature", unit: "°C", type: SensorType.Temperature, sensor: "GPU [#0]: Test", value: 55 }
]);
const GADGET_SNAPSHOT = snapshotOf([
	{ key: G_CPU, label: "CPU Package", unit: "°C", type: SensorType.Temperature, sensor: "CPU [#0]: Test", value: 62 },
	{ key: G_GPU, label: "GPU Temperature", unit: "°C", type: SensorType.Temperature, sensor: "GPU [#0]: Test", value: 54 },
	{ key: G_FAN, label: "Pump", unit: "RPM", type: SensorType.Fan, sensor: "Board", value: 1800 }
]);

/** The editor over a canned poller view and a fake app store. */
function rig(options: { source?: SnapshotSource | null; mode?: SourceMode; globals?: JsonObject; peek?: (p: SnapshotSource) => SensorSnapshot; sharedMemory?: () => SensorSnapshot } = {}) {
	const source = options.source === undefined ? "shared-memory" : options.source;
	const catalog = new ReadingCatalog();
	let now = 10_000;
	const doc: { value: JsonObject } = { value: structuredClone(options.globals ?? {}) };
	const writes: JsonObject[] = [];
	const peeks: SnapshotSource[] = [];
	const raw = (): { snapshot: SensorSnapshot; source: SnapshotSource } | null => (source === null ? null : { snapshot: source === "gadget" ? GADGET_SNAPSHOT : (options.sharedMemory?.() ?? SM_SNAPSHOT), source });
	const status = (): PollerStatus => {
		const r = raw();
		if (r === null) return { state: "unavailable", reason: "not-running", message: "HWiNFO is not running" };
		return { state: "ok", snapshot: applyStandIns(applyReadingLinks(r.snapshot, parseReadingLinks(doc.value.readingLinks), 1), parseStandIns(doc.value.readingStandIns)), source: r.source };
	};
	const initial = raw();
	if (initial !== null) catalog.observe(initial.snapshot, initial.source, now);
	const editor = new LinkEditor({
		status,
		raw,
		mode: () => options.mode ?? "auto",
		catalog,
		now: () => now,
		globals: () => doc.value,
		peek: (p) => {
			peeks.push(p);
			if (options.peek !== undefined) return options.peek(p);
			return p === "gadget" ? GADGET_SNAPSHOT : SM_SNAPSHOT;
		},
		dataUnits: () => "decimal"
	});
	const writer = new GlobalSettingsWriter({
		read: async () => structuredClone(doc.value),
		write: async (next) => {
			writes.push(structuredClone(next));
			doc.value = structuredClone(next);
		}
	});
	const sent: JsonObject[] = [];
	const calc = new CalcEditor({ status, linked: () => null, globals: () => doc.value, dataUnits: () => "decimal", mintId: () => "calc:AAAAAAAAAAAAAAAAAAAAAA" });
	const standIns = new StandInEditor({ status, catalog, globals: () => doc.value });
	const service = new EditorService({ links: editor, standIns, calc, writer, send: (p) => sent.push(structuredClone(p)) });
	return { editor, catalog, writes, peeks, sent, service, doc, advance: (ms: number) => (now += ms) };
}

const workspaceOf = (message: JsonObject | undefined): LinkWorkspace => (message?.workspace as unknown as LinkWorkspace);
const settle = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));

describe("link-editor: opening and searching write nothing and read no other provider", () => {
	it("a workspace request without a scan never peeks and never writes", () => {
		const r = rig({ globals: { readingLinks: [{ sharedMemory: SM_CPU, gadget: G_CPU, unit: "°C", sensorType: 1 }], theme: "void" } });
		for (let i = 0; i < 5; i++) r.service.handle({ event: "getLinks", requestId: `r${i}`, focusKey: SM_CPU });
		assert.equal(r.peeks.length, 0);
		assert.equal(r.writes.length, 0);
		assert.equal(r.sent.length, 5);
		assert.ok(r.sent.every((m, i) => m.event === "links" && m.requestId === `r${i}`));
	});

	it("an explicit scan peeks the other provider once per 5 s, into the catalog only", () => {
		const r = rig();
		const first = r.editor.workspace({ focusKey: SM_CPU, scan: true });
		assert.deepEqual(r.peeks, ["gadget"]);
		assert.equal(first.scan?.throttled, false);
		assert.match(first.scan?.text ?? "", /Read Gadget registry once: 3 readings/);
		assert.equal(r.catalog.lastSeen("gadget")?.via, "peek");
		const again = r.editor.workspace({ focusKey: SM_CPU, scan: true });
		assert.equal(again.scan?.throttled, true);
		assert.deepEqual(r.peeks, ["gadget"], "throttled");
		r.advance(LINK_PEEK_INTERVAL_MS);
		r.editor.workspace({ scan: true });
		assert.deepEqual(r.peeks, ["gadget", "gadget"]);
		assert.equal(r.writes.length, 0);
	});

	it("never peeks the provider in use, and never while a Data source mode is forced", () => {
		const r = rig({ source: "gadget" });
		r.editor.workspace({ scan: true, provider: "gadget" });
		assert.deepEqual(r.peeks, ["shared-memory"], "the provider in use is read every tick already");
		const forced = rig({ mode: "shared-memory" });
		const ws = forced.editor.workspace({ scan: true });
		assert.deepEqual(forced.peeks, []);
		assert.match(ws.scan?.text ?? "", /Data source setting/);
		assert.ok(ws.prerequisites.some((p) => p.id === "forced-source" && p.action === "source"));
	});

	it("a failed peek is a named prerequisite, never an error state", () => {
		const r = rig({ source: "gadget", peek: () => { throw new HwinfoError("disabled", "dead"); } });
		const ws = r.editor.workspace({ scan: true });
		assert.match(ws.scan?.text ?? "", /free version turns it off after 12 hours/);
		assert.ok(ws.prerequisites.some((p) => p.id === "shared-memory-unreadable"));
		const empty = rig({ peek: () => { throw new HwinfoError("gadget-empty", "empty"); } });
		const ews = empty.editor.workspace({ scan: true });
		assert.ok(ews.prerequisites.some((p) => p.id === "gadget-unreadable" && /Report value in Gadget/.test(p.text)));
	});

	it("before any read of the other provider, the panel is told what is unknown and offered a scan", () => {
		const ws = rig().editor.workspace({});
		assert.ok(ws.prerequisites.some((p) => p.id === "not-read" && p.action === "scan"));
	});
});

describe("link-editor: what the panel shows", () => {
	it("both readings' source, sensor, unit, availability and value; Gadget is never live", () => {
		const r = rig({ globals: { readingLinks: [{ sharedMemory: SM_CPU, gadget: G_CPU, unit: "°C", sensorType: 1 }] } });
		r.editor.workspace({ scan: true });
		const ws = r.editor.workspace({ focusKey: SM_CPU });
		const row = ws.rows[0];
		assert.equal(row?.health, "active-shared-memory");
		assert.equal(row?.sm?.availability, "live");
		assert.equal(row?.sm?.sensor, "CPU [#0]: Test");
		assert.equal(row?.sm?.display, "61.0 °C", "formatted by the faces' own measurement authority");
		assert.equal(row?.gd?.availability, "read-once");
		assert.match(row?.gd?.availabilityText ?? "", /age unknown/);
		assert.equal(row?.readiness, "ready", "the Gadget endpoint was seen in the same unit: fallback ready");
		assert.deepEqual(ws.counts, { stored: 1, active: 1, waiting: 0, ignored: 0 });
		const gadgetSide = rig({ source: "gadget" }).editor.workspace({ focusKey: G_CPU });
		assert.equal(gadgetSide.focus?.endpoint?.availability, "age-unknown", "a published Gadget value is never a heartbeat");
	});

	it("the focus lists suggestions first, with the reason, and blocked rows with the refusal in words", () => {
		const r = rig();
		r.editor.workspace({ scan: true });
		const focus = r.editor.workspace({ focusKey: SM_CPU }).focus;
		assert.equal(focus?.endpoint?.label, "CPU Package");
		assert.deepEqual(focus?.candidates.map((c) => [c.key, c.suggestion, c.blocked]), [
			[G_CPU, "same-name", null],
			[G_GPU, null, null],
			[G_FAN, null, "unit-mismatch"]
		]);
		assert.match(focus?.candidates[2]?.blockedText ?? "", /units differ \(°C and RPM\)/);
	});

	it("the 2 s refresh sends the candidate list only when it changed; otherwise just the chosen one", () => {
		const r = rig({ globals: { readingLinks: [] } });
		r.editor.workspace({ scan: true });
		const first = r.editor.workspace({ focusKey: SM_CPU });
		assert.equal(first.focus?.candidatesUnchanged, false);
		assert.equal(first.focus?.candidates.length, 3);
		const held = first.focus?.candidatesSignature;
		const again = r.editor.workspace({ focusKey: SM_CPU, candidatesSignature: held, chosen: G_GPU });
		assert.equal(again.focus?.candidatesUnchanged, true);
		assert.equal(again.focus?.candidatesSignature, held);
		assert.deepEqual(again.focus?.candidates.map((c) => c.key), [G_GPU], "only the chosen one, with its live value");
		assert.deepEqual(r.editor.workspace({ focusKey: SM_CPU, candidatesSignature: held }).focus?.candidates, [], "nothing chosen: no candidate at all");
		r.doc.value = { readingLinks: [{ sharedMemory: SM_GPU, gadget: G_GPU, unit: "°C", sensorType: 1 }] };
		const changed = r.editor.workspace({ focusKey: SM_CPU, candidatesSignature: held, chosen: G_GPU });
		assert.equal(changed.focus?.candidatesUnchanged, false, "a stored link changed what is blocked: the whole list goes");
		assert.equal(changed.focus?.candidates.find((c) => c.key === G_GPU)?.blocked, "conflict");
		assert.notEqual(changed.focus?.candidatesSignature, held);
		assert.equal(r.editor.workspace({ focusKey: SM_GPU, candidatesSignature: held }).focus?.candidatesUnchanged, false, "another focus never matches");
	});

	it("a refresh of a 600-reading pool is a small message", () => {
		const pool = Array.from({ length: 600 }, (_u, i): Row => ({ key: `g:Sensor ${i % 40}:Reading ${i}`, label: `Reading ${i}`, unit: "°C", type: SensorType.Temperature, sensor: `Sensor ${i % 40}`, value: 40 + (i % 7) }));
		const r = rig({ peek: () => snapshotOf(pool) });
		r.editor.workspace({ scan: true });
		const full = r.editor.workspace({ focusKey: SM_CPU });
		const refresh = r.editor.workspace({ focusKey: SM_CPU, candidatesSignature: full.focus?.candidatesSignature, chosen: pool[7]?.key });
		const size = (ws: LinkWorkspace): number => JSON.stringify(ws).length;
		assert.ok(size(full) > 100_000, `the first answer carries the list (${size(full)} bytes)`);
		assert.ok(size(refresh) < 5_000, `the refresh does not (${size(refresh)} bytes)`);
	});

	it("rows the plugin ignores are shown as stored, and a calculated focus is explained", () => {
		const r = rig({ globals: { readingLinks: ["junk", { sharedMemory: SM_CPU, gadget: G_CPU, unit: "°C", sensorType: 1 }, { sharedMemory: SM_CPU, gadget: G_GPU, unit: "°C", sensorType: 1 }] } });
		const ws = r.editor.workspace({ focusKey: "calc:AAAAAAAAAAAAAAAAAAAAAA" });
		assert.deepEqual(ws.rows.map((row) => row.health), ["malformed", "conflict", "conflict"]);
		assert.match(ws.rows[0]?.healthText ?? "", /Kept as stored/);
		assert.equal(ws.counts.ignored, 3);
		assert.match(ws.focus?.notLinkable ?? "", /follows its inputs/);
	});

	it("withheld Gadget readings are a prerequisite", () => {
		const r = rig({ source: "gadget" });
		const withheld = rig({ source: "shared-memory", peek: () => ({ ...GADGET_SNAPSHOT, blockedReadingCount: 2 }) });
		withheld.editor.workspace({ scan: true });
		assert.ok(withheld.editor.workspace({}).prerequisites.some((p) => p.id === "withheld" && /2 Gadget readings are withheld/.test(p.text)));
		assert.ok(!r.editor.workspace({}).prerequisites.some((p) => p.id === "withheld"));
	});
});

describe("link-editor: an explicit press commits one row-scoped write", () => {
	it("Link: one write, the row appended, every other field and unknown row kept, applied in the reply", async () => {
		const globals = { theme: "void", pollIntervalMs: "250", futureField: { keep: [1] }, readingLinks: [{ future: "row" }] };
		const r = rig({ globals });
		r.editor.workspace({ scan: true });
		const basis = workspaceOf(((): JsonObject => { r.service.handle({ event: "getLinks", requestId: "a" }); return r.sent.at(-1) as JsonObject; })()).signature;
		r.service.handle({ event: "applyLink", requestId: "b", op: "link", sharedMemory: SM_CPU, gadget: G_CPU, baseSignature: basis, focusKey: SM_CPU });
		await settle();
		await settle();
		assert.equal(r.writes.length, 1);
		assert.deepEqual(r.writes[0], { ...globals, readingLinks: [{ future: "row" }, { sharedMemory: SM_CPU, gadget: G_CPU, unit: "°C", sensorType: 1 }] });
		const reply = r.sent.at(-1) as JsonObject;
		assert.equal(reply.event, "linkApplied");
		assert.equal(reply.ok, true);
		assert.deepEqual(reply.previous, [{ future: "row" }]);
		assert.deepEqual(reply.next, [{ future: "row" }, { sharedMemory: SM_CPU, gadget: G_CPU, unit: "°C", sensorType: 1 }]);
		assert.equal(reply.signature, globalFieldSignature(reply.next));
		assert.equal(workspaceOf(reply).signature, reply.signature, "the fresh workspace is the new basis");
		assert.equal(workspaceOf(reply).focus?.linkedRow, 1);
	});

	it("two panels pressing Link from the same basis: one write, one stale refusal with a fresh workspace", async () => {
		const r = rig({ globals: { readingLinks: [] } });
		r.editor.workspace({ scan: true });
		const basis = globalFieldSignature([]);
		r.service.handle({ event: "applyLink", requestId: "p1", op: "link", sharedMemory: SM_CPU, gadget: G_CPU, baseSignature: basis });
		r.service.handle({ event: "applyLink", requestId: "p2", op: "link", sharedMemory: SM_GPU, gadget: G_GPU, baseSignature: basis });
		for (let i = 0; i < 6; i++) await settle();
		assert.equal(r.writes.length, 1);
		const second = r.sent.find((m) => m.requestId === "p2") as JsonObject;
		assert.equal(second.ok, false);
		assert.equal(second.reason, "stale-basis");
		assert.match(String(second.reasonText), /changed in another panel/);
		assert.equal(workspaceOf(second).rows.length, 1, "the refusal carries the list as it is now");
	});

	it("a refused Link writes nothing and names the units", async () => {
		const r = rig({ globals: {} });
		r.editor.workspace({ scan: true });
		r.service.handle({ event: "applyLink", requestId: "x", op: "link", sharedMemory: SM_CPU, gadget: G_FAN, baseSignature: globalFieldSignature(undefined) });
		await settle();
		await settle();
		assert.equal(r.writes.length, 0);
		const reply = r.sent.at(-1) as JsonObject;
		assert.equal(reply.reason, "unit-mismatch");
		assert.match(String(reply.reasonText), /°C and RPM/);
	});

	it("a linked focus offers Replace link: its other counterparts are open and one relink is one write", async () => {
		const wrong = { sharedMemory: SM_CPU, gadget: G_GPU, unit: "°C", sensorType: 1, note: "mine" };
		const r = rig({ globals: { theme: "void", readingLinks: [wrong] } });
		r.editor.workspace({ scan: true });
		const ws = r.editor.workspace({ focusKey: SM_CPU });
		assert.equal(ws.focus?.linkedRow, 0);
		assert.deepEqual(ws.focus?.candidates.map((c) => [c.key, c.blocked]), [
			[G_CPU, null],
			[G_GPU, "duplicate"],
			[G_FAN, "unit-mismatch"]
		], "the focus's own row blocks nothing but its own pair");
		r.service.handle({ event: "applyLink", requestId: "rl", op: "relink", sharedMemory: SM_CPU, gadget: G_CPU, previous: { sharedMemory: SM_CPU, gadget: G_GPU }, baseSignature: ws.signature, focusKey: SM_CPU });
		await settle();
		await settle();
		assert.deepEqual(r.writes, [{ theme: "void", readingLinks: [{ ...wrong, gadget: G_CPU }] }], "replaced in place, the row's own fields kept");
		assert.equal((r.sent.at(-1) as JsonObject).ok, true);
	});

	it("Unlink removes only its row; a malformed message is refused without reaching the writer", async () => {
		const keep = { sharedMemory: SM_GPU, gadget: G_GPU, unit: "°C", sensorType: 1, note: "mine" };
		const r = rig({ globals: { readingLinks: [{ sharedMemory: SM_CPU, gadget: G_CPU, unit: "°C", sensorType: 1 }, keep] } });
		r.service.handle({ event: "applyLink", requestId: "u", op: "unlink", sharedMemory: SM_CPU, gadget: G_CPU, baseSignature: globalFieldSignature(r.doc.value.readingLinks) });
		await settle();
		await settle();
		assert.deepEqual(r.writes.map((w) => w.readingLinks), [[keep]]);
		r.service.handle({ event: "applyLink", requestId: "m", op: "link", sharedMemory: SM_CPU });
		await settle();
		assert.equal(r.writes.length, 1);
		assert.equal((r.sent.at(-1) as JsonObject).reason, "malformed");
	});

	it("reads a link edit out of a panel message strictly", () => {
		const base: Record<string, JsonValue> = { sharedMemory: SM_CPU, gadget: G_CPU };
		assert.deepEqual(linkEditOf({ ...base, op: "link" }), { op: "link", sharedMemory: SM_CPU, gadget: G_CPU });
		assert.deepEqual(linkEditOf({ ...base, op: "relink", previous: { sharedMemory: SM_CPU, gadget: G_GPU } }), { op: "relink", sharedMemory: SM_CPU, gadget: G_CPU, previous: { sharedMemory: SM_CPU, gadget: G_GPU } });
		assert.equal(linkEditOf({ ...base, op: "relink" }), undefined);
		assert.equal(linkEditOf({ ...base, op: "replace" }), undefined);
		assert.equal(linkEditOf({ op: "link", sharedMemory: 4, gadget: G_CPU }), undefined);
	});
});

// A reading shown in place of one HWiNFO no longer lists: the same service,
// the same writer, a field of its own (readingStandIns).
describe("stand-in editor: Set and Remove commit one row-scoped write of readingStandIns", () => {
	/** The old card's temperature (not listed) and a fan of another kind. */
	const GONE = "e0001000:0:1000000";
	const SM_FAN = "f0001234:0:3000001";
	const ROW = { from: GONE, to: SM_GPU, unit: "°C", sensorType: 1 };
	const basisOf = (value: unknown): string => globalFieldSignature(value);
	const listOf = (message: JsonObject | undefined): StandInWorkspace => (message?.standIns as unknown as StandInWorkspace);
	const answer = async (r: ReturnType<typeof rig>, payload: Record<string, JsonValue>): Promise<JsonObject> => {
		r.service.handle({ event: "editStandIn", requestId: "req", opId: "op-1", ...payload });
		for (let i = 0; i < 4; i++) await settle();
		return r.sent.at(-1) as JsonObject;
	};

	it("Set: one write that keeps every other field, answered as a link edit is, in force in the same answer", async () => {
		const globals = { theme: "void", readingLinks: [{ sharedMemory: SM_CPU, gadget: G_CPU, unit: "°C", sensorType: 1 }], futureField: { keep: [1] } };
		const r = rig({ globals });
		const reply = await answer(r, { op: "set", from: GONE, to: SM_GPU, baseSignature: basisOf(undefined) });
		assert.deepEqual(r.writes, [{ ...globals, readingStandIns: [ROW] }]);
		const { standIns, ...rest } = reply;
		assert.deepEqual(rest, { event: "standInEdited", requestId: "req", opId: "op-1", ok: true, reasonText: "", op: "set", field: "readingStandIns", previous: null, previousPresent: false, next: [ROW], signature: basisOf([ROW]) });
		assert.deepEqual(standIns, {
			signature: basisOf([ROW]),
			rows: [{ index: 0, from: GONE, to: SM_GPU, fromText: "Temperature, saved as e0001000:0:1000000", toText: "GPU Temperature (GPU [#0]: Test)", state: "in-force", stateText: "In use: it shows wherever the missing reading was saved.", removable: true }]
		});
	});

	it("a press from a basis that is no longer the stored list is refused in words and writes nothing", async () => {
		const r = rig({ globals: { readingStandIns: [ROW] } });
		const reply = await answer(r, { op: "set", from: "e0001000:0:1000002", to: SM_GPU, baseSignature: basisOf(undefined) });
		assert.equal(r.writes.length, 0);
		assert.deepEqual([reply.ok, reply.reason, reply.field, reply.signature], [false, "stale-basis", "readingStandIns", basisOf([ROW])]);
		assert.match(String(reply.reasonText), /changed in another panel/);
		assert.equal(Object.hasOwn(reply, "next"), false, "a refusal carries nothing to splice");
	});

	it("the commit checks again: a missing reading HWiNFO lists, a reading to show it does not list, another kind", async () => {
		const r = rig({ globals: {} });
		const basis = basisOf(undefined);
		const refused: [Record<string, JsonValue>, string, RegExp][] = [
			[{ op: "set", from: SM_CPU, to: SM_GPU, baseSignature: basis }, "listed", /lists that reading again/],
			[{ op: "set", from: GONE, to: "e0001000:0:1000009", baseSignature: basis }, "to-missing", /does not list the reading to show/],
			[{ op: "set", from: GONE, to: G_GPU, baseSignature: basis }, "malformed", /two different Shared Memory readings/],
			[{ op: "set", from: GONE, baseSignature: basis }, "malformed", /two different Shared Memory readings/],
			[{ op: "set", from: GONE, to: SM_GPU }, "malformed", /two different Shared Memory readings/],
			[{ op: "remove", from: GONE, to: SM_GPU, baseSignature: basis }, "not-stored", /no longer stored/]
		];
		for (const [payload, reason, words] of refused) {
			const reply = await answer(r, payload);
			assert.deepEqual([reply.event, reply.opId, reply.ok, reply.reason], ["standInEdited", "op-1", false, reason], JSON.stringify(payload));
			assert.match(String(reply.reasonText), words);
		}
		// This session saw the missing reading: a fan cannot show for it.
		const fan = snapshotOf([{ key: SM_FAN, label: "GPU Fan", unit: "RPM", type: SensorType.Fan, sensor: "GPU [#0]: Test", value: 1200 }]);
		const seen = rig({ globals: {}, sharedMemory: () => fan });
		seen.catalog.observe(snapshotOf([{ key: GONE, label: "GPU Temperature", unit: "°C", type: SensorType.Temperature, sensor: "GPU [#0]: Old card", value: 60 }]), "shared-memory", 9_000);
		const kind = await answer(seen, { op: "set", from: GONE, to: SM_FAN, baseSignature: basis });
		assert.deepEqual([kind.ok, kind.reason], [false, "kind"]);
		assert.match(String(kind.reasonText), /different kinds of reading/);
		assert.equal(r.writes.length + seen.writes.length, 0);
	});

	it("Shared Memory is not the live source: Set is refused, Remove still works", async () => {
		const r = rig({ source: "gadget", globals: { readingStandIns: [ROW], theme: "void" } });
		const set = await answer(r, { op: "set", from: "e0001000:0:1000002", to: SM_GPU, baseSignature: basisOf([ROW]) });
		assert.deepEqual([set.ok, set.reason], [false, "not-live"]);
		const removed = await answer(r, { op: "remove", from: GONE, to: SM_GPU, baseSignature: basisOf([ROW]) });
		assert.deepEqual(r.writes, [{ readingStandIns: [], theme: "void" }]);
		assert.deepEqual([removed.ok, removed.op, removed.previous, removed.previousPresent, removed.next], [true, "remove", [ROW], true, []]);
	});

	it("opening the list writes nothing, and names each end by what HWiNFO called it or by its kind and key", () => {
		const stored = [ROW, { from: SM_CPU, to: SM_GPU, unit: "°C", sensorType: 1 }, { from: "e0001000:0:1000002", to: "e0001000:0:1000009", unit: "°C", sensorType: 1 }, { from: "e0001000:0:1000003", to: SM_GPU, unit: "°F", sensorType: 1 }, "junk"];
		const r = rig({ globals: { readingStandIns: stored } });
		r.catalog.observe(snapshotOf([{ key: GONE, label: "GPU Temperature", unit: "°C", type: SensorType.Temperature, sensor: "GPU [#0]: Old card", value: 60 }]), "shared-memory", 9_000);
		r.service.handle({ event: "getLinks", requestId: "open" });
		const list = listOf(r.sent.at(-1));
		assert.equal(r.writes.length, 0);
		assert.equal(list.signature, basisOf(stored));
		assert.deepEqual(list.rows.map((row) => [row.state, row.fromText, row.removable]), [
			["in-force", "GPU Temperature (GPU [#0]: Old card)", true],
			["resting", "CPU Package (CPU [#0]: Test)", true],
			["waiting", "Temperature, saved as e0001000:0:1000002", true],
			["changed", "Temperature, saved as e0001000:0:1000003", true],
			["ignored", "not a reading key", false]
		]);
		assert.equal(list.rows[2]?.toText, "Temperature, saved as e0001000:0:1000009");
		// With no HWiNFO data nothing can be judged, and nothing is claimed.
		const dark = rig({ source: null, globals: { readingStandIns: [ROW] } });
		assert.deepEqual(dark.service.handle({ event: "getLinks", requestId: "dark" }) && listOf(dark.sent.at(-1)).rows.map((row) => row.state), ["unknown"]);
	});

	it("reads an edit out of a panel message strictly", () => {
		assert.deepEqual(standInEditOf({ op: "set", from: GONE, to: SM_GPU }), { op: "set", from: GONE, to: SM_GPU });
		assert.deepEqual(standInEditOf({ op: "remove", from: GONE, to: SM_GPU }), { op: "remove", from: GONE, to: SM_GPU });
		assert.deepEqual(standInEditOf({ op: "remove", from: GONE }), { op: "remove", from: GONE });
		for (const bad of [{ op: "set", from: GONE }, { op: "set", from: 4, to: SM_GPU }, { op: "replace", from: GONE, to: SM_GPU }, { op: "remove", to: SM_GPU }, { op: "remove", from: GONE, to: 4 }]) assert.equal(standInEditOf(bad), undefined, JSON.stringify(bad));
	});
});
