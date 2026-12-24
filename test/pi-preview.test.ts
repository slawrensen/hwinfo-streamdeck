/**
 * The settings panel's preview payload (src/pi-protocol.ts buildPreview)
 * and the shared key-layout rule. Three boundaries are pinned:
 *
 *  1. fixture semantics decided independently here (thresholds parse the
 *     way the runtime reads them, a stale or unavailable source is never
 *     "missing", Custom without a color draws theme text, an unknown theme
 *     draws the spec default, a dial's thresholds only apply in their unit);
 *  2. the face the panel shows is exactly the string the action sent to the
 *     device: buildPreview carries it verbatim and never renders one;
 *  3. drawnKeyLayout is the gate compose() branches on, so the panel's
 *     layout summary and the key face cannot disagree.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { compose } from "../src/actions/sensor-reading";
import { drawnOnScreen, drawnReadingKeys } from "../src/drawn-readings";
import { globalFieldSignature } from "../src/global-writer";
import { applyStandIns } from "../src/hwinfo/stand-ins";
import { SensorType, type Reading, type SensorSnapshot } from "../src/hwinfo/types";
import { buildPreview, buildSensorTree, buildThemesPayload } from "../src/pi-protocol";
import type { PollerStatus } from "../src/poller";
import { drawnKeyLayout } from "../src/ui/key-layout";
import { applyGlobalThemeSettings } from "../src/ui/theme-store";
import { loadThemes } from "../src/ui/themes";

function reading(key: string, value: number, unit: string, label: string, type = SensorType.Temperature): Reading {
	return { key, type, sensorIndex: 0, id: 0, label, unit, value, valueMin: value - 5, valueMax: value + 5, valueAvg: value };
}

const readings = [reading("cpu:0:0", 67.4, "°C", "CPU Tctl"), reading("fan:0:0", 0, "RPM", "Pump", SensorType.Fan), reading("off:0:0", -0.025, "V", "Offset", SensorType.Voltage)];
const snapshot: SensorSnapshot = { pollTime: 1, version: 1, revision: 1, sensors: [{ index: 0, id: 0, instance: 0, name: "CPU [#0]" }], readings, byKey: new Map(readings.map((r) => [r.key, r])) };
const ok: PollerStatus = { state: "ok", snapshot, source: "shared-memory" };
const stale: PollerStatus = { state: "stale", snapshot, source: "shared-memory", staleForMs: 42_000 };
const down: PollerStatus = { state: "unavailable", reason: "not-running", message: "gone" };

applyGlobalThemeSettings({ theme: "void", typeAccents: "on" });

describe("preview identity and face", () => {
	it("carries the context, the kind and the device face verbatim", () => {
		const face = "<svg xmlns='http://www.w3.org/2000/svg'><text>67.4</text></svg>";
		const p = buildPreview(ok, { readingKey: "cpu:0:0" }, true, { context: "ctx-A", kind: "key", face });
		assert.equal(p.context, "ctx-A");
		assert.equal(p.kind, "key");
		assert.equal(p.face, face);
	});
	it("omits a face it was not handed and an empty one", () => {
		assert.equal(buildPreview(ok, { readingKey: "cpu:0:0" }, true, {}).face, undefined);
		assert.equal(buildPreview(ok, { readingKey: "cpu:0:0" }, true, { face: "" }).face, undefined);
	});
	it("clears the panel's picture for a face past the size bound instead of leaving an older frame", () => {
		assert.equal(buildPreview(ok, { readingKey: "cpu:0:0" }, true, { face: "x".repeat(64 * 1024) }).face?.length, 64 * 1024);
		assert.equal(buildPreview(ok, { readingKey: "cpu:0:0" }, true, { face: "x".repeat(64 * 1024 + 1) }).face, "");
	});
	it("names the primary reading, its source and its display unit", () => {
		const p = buildPreview(ok, { readingKey: "cpu:0:0", fahrenheit: true }, true, { kind: "key" });
		assert.deepEqual(p.reading, { label: "CPU Tctl", source: "CPU [#0]", unit: "°F" });
	});
});

describe("data state truthfulness", () => {
	it("an unavailable source is not a missing reading", () => {
		const p = buildPreview(down, { readingKey: "cpu:0:0" }, true, { kind: "key" });
		assert.equal(p.state, "unavailable");
		assert.equal(p.missing, false);
		assert.equal(p.display, undefined);
	});
	it("a stale source stays stale, with its reading resolved", () => {
		const p = buildPreview(stale, { readingKey: "cpu:0:0" }, true, { kind: "key" });
		assert.equal(p.state, "stale");
		assert.equal(p.missing, false);
		// 1.7 words the hint by evidence: how long no new measurement arrived.
		assert.match(p.hint, /No new Shared Memory measurement evidence for 42s/);
	});
	it("a stale Shared Memory source carries its evidence age in whole seconds; nothing else does", () => {
		// Rounded like the hint's own count, so the two never change on
		// different ticks (one preview per second of age, not two).
		const at = (ms: number) => buildPreview({ ...stale, staleForMs: ms }, { readingKey: "cpu:0:0" }, true, { kind: "key" });
		assert.equal(at(42_900).staleForMs, 43_000);
		assert.equal(at(42_400).staleForMs, 42_000);
		for (const ms of [42_400, 42_499, 42_500, 42_900, 43_499]) {
			assert.match(at(ms).hint, new RegExp(`for ${(at(ms).staleForMs ?? 0) / 1000}s`), `hint and age agree at ${ms} ms`);
		}
		assert.equal(buildPreview(ok, { readingKey: "cpu:0:0" }, true, { kind: "key" }).staleForMs, undefined);
		assert.equal(buildPreview(down, { readingKey: "cpu:0:0" }, true, { kind: "key" }).staleForMs, undefined);
		// Gadget has no producer clock: its staleness is "age unknown", never a number.
		assert.equal(buildPreview({ ...stale, source: "gadget" }, { readingKey: "cpu:0:0" }, true, { kind: "key" }).staleForMs, undefined);
	});
	it("a held source says it is held; an unavailable one never carries the flag", () => {
		assert.equal(buildPreview(ok, { readingKey: "cpu:0:0" }, true, { kind: "key", holding: true }).holding, true);
		assert.equal(buildPreview(ok, { readingKey: "cpu:0:0" }, true, { kind: "key", holding: false }).holding, undefined);
		assert.equal(buildPreview(ok, { readingKey: "cpu:0:0" }, true, { kind: "key" }).holding, undefined);
		assert.equal(buildPreview(down, { readingKey: "cpu:0:0" }, true, { kind: "key", holding: true }).holding, undefined);
	});
	it("a reading absent from a healthy snapshot is missing", () => {
		assert.equal(buildPreview(ok, { readingKey: "gone:0:0" }, true, { kind: "key" }).missing, true);
	});
	it("valid zero and negative values stay values", () => {
		// Formatted by the runtime's own auto-decimals rule; a number, never a placeholder.
		assert.equal(Number(buildPreview(ok, { readingKey: "fan:0:0" }, true, { kind: "key" }).display?.value), 0);
		assert.match(buildPreview(ok, { readingKey: "off:0:0" }, true, { kind: "key" }).display?.value ?? "", /^-/);
	});
});

describe("effective presentation", () => {
	it("an own theme is own, an empty one follows the shared default", () => {
		assert.deepEqual(buildPreview(ok, { readingKey: "cpu:0:0", theme: "ember" }, true, { kind: "key" }).effective?.theme, { id: "ember", drawn: "ember", own: true, unknown: false });
		assert.deepEqual(buildPreview(ok, { readingKey: "cpu:0:0", theme: "" }, true, { kind: "key" }).effective?.theme, { id: "void", drawn: "void", own: false, unknown: false });
	});
	it("an unknown stored theme is kept as the id and reported as drawing the spec default", () => {
		const theme = buildPreview(ok, { readingKey: "cpu:0:0", theme: "neon" }, true, { kind: "key" }).effective?.theme;
		assert.deepEqual(theme, { id: "neon", drawn: loadThemes().defaultTheme, own: true, unknown: true });
	});
	it("a stored theme named like a JavaScript member is unknown and draws the spec default", () => {
		// external review AX22: config.themes["constructor"] is Object's.
		for (const id of ["constructor", "__proto__", "toString", "hasOwnProperty"]) {
			const got: unknown = buildPreview(ok, { readingKey: "cpu:0:0", theme: id }, true, { kind: "key" }).effective?.theme;
			assert.deepEqual(got, { id, drawn: loadThemes().defaultTheme, own: true, unknown: true }, id);
		}
	});
	it("the local Text setting wins; Custom without a valid color draws theme text", () => {
		applyGlobalThemeSettings({ theme: "void", typeAccents: "on", textMode: "dim" });
		assert.deepEqual(buildPreview(ok, { readingKey: "cpu:0:0" }, true, { kind: "key" }).effective?.text, { mode: "dim", applied: "dim", own: false, color: null, dimSecondary: false });
		assert.deepEqual(buildPreview(ok, { readingKey: "cpu:0:0", textMode: "custom", textColor: "red" }, true, { kind: "key" }).effective?.text, { mode: "custom", applied: "theme", own: true, color: null, dimSecondary: false });
		assert.deepEqual(buildPreview(ok, { readingKey: "cpu:0:0", textMode: "custom", textColor: "#8A2B2B", textDimSecondary: true }, true, { kind: "key" }).effective?.text, { mode: "custom", applied: "custom", own: true, color: "#8A2B2B", dimSecondary: true });
		applyGlobalThemeSettings({ theme: "void", typeAccents: "on", textMode: "theme" });
	});
	it("type accents report off on the theme that suppresses them", () => {
		assert.equal(buildPreview(ok, { readingKey: "cpu:0:0" }, true, { kind: "key" }).effective?.typeAccents, true);
		assert.equal(buildPreview(ok, { readingKey: "cpu:0:0", theme: "paper" }, true, { kind: "key" }).effective?.typeAccents, !loadThemes().typeAccentsDisabledOn.includes("paper"));
	});
	it("thresholds parse like the runtime (decimal comma, junk ignored) and compare at or beyond", () => {
		const a = buildPreview(ok, { readingKey: "cpu:0:0", warnValue: "60,5", critValue: "hot" }, true, { kind: "key" }).effective?.alert;
		assert.deepEqual(a, { level: "warn", warn: 60.5, crit: null, below: false, unit: "°C", applies: true, scopeUnit: null });
		const f = buildPreview(ok, { readingKey: "cpu:0:0", fahrenheit: true, critValue: "153" }, true, { kind: "key" }).effective?.alert;
		assert.equal(f?.level, "crit");
		assert.equal(f?.unit, "°F");
	});
	it("a dial's thresholds only apply in the unit they were set against", () => {
		const scoped = buildPreview(ok, { readingKey: "cpu:0:0", critValue: "50", alertUnit: "RPM" }, false, { kind: "dial" }).effective?.alert;
		assert.equal(scoped?.applies, false);
		assert.equal(scoped?.level, "normal");
		assert.equal(scoped?.scopeUnit, "RPM");
		assert.equal(buildPreview(ok, { readingKey: "cpu:0:0", critValue: "50", alertUnit: "°C" }, false, { kind: "dial" }).effective?.alert.level, "crit");
	});
	it("a junk unit anchor keeps a dial's thresholds off, exactly as the device reads it", () => {
		const anchors: unknown[] = [5, null, ["°C"]];
		for (const anchor of anchors) {
			const junk = { readingKey: "cpu:0:0", critValue: "50", alertUnit: anchor } as never;
			const alert: NonNullable<ReturnType<typeof buildPreview>["effective"]>["alert"] | undefined = buildPreview(ok, junk, false, { kind: "dial" }).effective?.alert;
			assert.equal(alert?.applies, false, JSON.stringify(anchor));
			assert.equal(alert?.level, "normal");
			assert.equal(alert?.scopeUnit, null);
		}
	});
	it("reports the key's drawn layout and press role, and the dial's resolved controls", () => {
		const key = buildPreview(ok, { readingKey: "cpu:0:0", keyLayout: "quad", detailRole: "back", pressBehavior: "open-details" } as never, true, { kind: "key" }).effective;
		assert.deepEqual(key?.layout, { chosen: "quad", drawn: "single" });
		assert.deepEqual(key?.press, { behavior: "open-details", role: "back", detailMode: "source", density: 1 });
		const dial = buildPreview(ok, { readingKey: "cpu:0:0", controlPreset: "elite" } as never, false, { kind: "dial" }).effective;
		assert.equal(dial?.controls?.preset, "elite");
		assert.equal(dial?.controls?.pressedRotate, "stepGroup");
		assert.equal(dial?.controls?.switchesGroups, true);
	});
});

describe("drawnKeyLayout is compose()'s gate", () => {
	const cases: Array<[string, Record<string, unknown>, string]> = [
		["quad with one pick", { readingKey: "cpu:0:0", keyLayout: "quad" }, "single"],
		["quad with two picks", { readingKey: "cpu:0:0", quadReadingKey4: "fan:0:0", keyLayout: "quad" }, "quad"],
		["triple ignores slot 4", { readingKey: "cpu:0:0", quadReadingKey4: "fan:0:0", keyLayout: "triple" }, "single"],
		["triple with slot 3", { readingKey: "cpu:0:0", quadReadingKey3: "fan:0:0", keyLayout: "triple" }, "triple"],
		["dual needs slot 2", { readingKey: "cpu:0:0", quadReadingKey3: "fan:0:0", keyLayout: "dual" }, "single"],
		["dual", { readingKey: "cpu:0:0", secondaryReadingKey: "fan:0:0", keyLayout: "dual" }, "dual"],
		["future marker", { readingKey: "cpu:0:0", secondaryReadingKey: "fan:0:0", keyLayout: "hex" }, "single"],
		["non-string slot", { readingKey: "cpu:0:0", secondaryReadingKey: 7, keyLayout: "dual" }, "single"]
	];
	for (const [name, settings, expected] of cases) {
		it(`${name} draws ${expected}`, () => {
			assert.equal(drawnKeyLayout(settings), expected);
			if (expected === "single") {
				// A degraded layout renders byte-identical to the plain single key.
				assert.equal(compose(settings as never, ok), compose({ readingKey: "cpu:0:0" }, ok));
			} else {
				assert.notEqual(compose(settings as never, ok), compose({ readingKey: "cpu:0:0" }, ok));
			}
		});
	}
});

describe("themes payload order", () => {
	// The Stream Deck app sorts object keys when it relays a plugin's message
	// to the panel (hardware, 2026-09-26), so the chips' order cannot come
	// from the themes object: the payload carries it as a list.
	it("names every theme once, in themes.json's order", () => {
		const payload = buildThemesPayload() as { themes: Record<string, unknown>; themeOrder: string[] };
		assert.deepEqual(payload.themeOrder, Object.keys(loadThemes().themes));
		assert.deepEqual([...payload.themeOrder].sort(), Object.keys(payload.themes).sort());
		assert.deepEqual(payload.themeOrder, ["void", "graphite", "ultraviolet", "midnight", "forest", "ember", "paper"]);
	});
});

// What a guide in the panel needs to name a reading HWiNFO no longer lists
// and to offer another in its place (optional preview fields, a tree field):
// nothing here changes for an action whose readings are all listed.
describe("readings this action draws that HWiNFO does not list", () => {
	const GONE = ["e0001000:0:1000000", "e0001000:0:1000001", "e0001000:0:1000002"] as const;
	const NEW = "e0002000:0:1000000";
	const stripGroup = (keys: readonly string[]): unknown => ({ v: 1, id: "0".repeat(32), rev: 1, joined: true, config: { encoders: 4, panes: [{ style: "compare", series: keys.map((key) => ({ key })) }] } });

	it("a healthy action carries none of the fields, and an unavailable source accuses nothing", () => {
		const healthy = buildPreview(ok, { readingKey: "cpu:0:0" }, true, { kind: "key" });
		const dark = buildPreview(down, { readingKey: GONE[0] }, true, { kind: "key" });
		for (const p of [healthy, dark]) for (const field of ["missingKeys", "uses", "standIn", "standInBasis"]) assert.equal(Object.hasOwn(p, field), false, field);
	});

	it("a key lists the readings its layout draws, by their place, and not a stored one the layout hides", () => {
		const quad = { readingKey: "cpu:0:0", secondaryReadingKey: GONE[0], quadReadingKey3: "fan:0:0", quadReadingKey4: GONE[1], keyLayout: "quad" };
		const p = buildPreview(ok, quad, true, { kind: "key" });
		assert.deepEqual(p.missingKeys, [{ key: GONE[0], slot: "2" }, { key: GONE[1], slot: "4" }]);
		assert.equal(p.missing, false, "the older flag still speaks for the first reading alone");
		assert.equal(p.standInBasis, globalFieldSignature(undefined), "the basis a press on it sends: no list stored");
		const stored = [{ from: GONE[2], to: "cpu:0:0", unit: "°C", sensorType: 1 }];
		assert.equal(buildPreview(ok, quad, true, { kind: "key", standIns: stored }).standInBasis, globalFieldSignature(stored), "and the stored list's, as the plugin last knows it");
		const single = { ...quad, keyLayout: "single" };
		assert.equal(buildPreview(ok, single, true, { kind: "key" }).missingKeys, undefined);
		assert.deepEqual(buildPreview(stale, { readingKey: GONE[2] }, true, { kind: "key" }).missingKeys, [{ key: GONE[2], slot: "1" }], "a held list still says what it lacks");
	});

	it("a dial lists its own reading and its rotation, each key once; joined to a strip it lists the strip's readings instead", () => {
		const dial = { readingKey: GONE[0], rotationKeys: [GONE[0], "cpu:0:0", GONE[1]], rotationGroups: [{ name: "a", keys: [GONE[1], "cpu:0:0"] }, { name: "b", keys: [GONE[2]] }] };
		assert.deepEqual(buildPreview(ok, dial, false, { kind: "dial" }).missingKeys, [{ key: GONE[0], slot: "1" }, { key: GONE[1], slot: "rotation" }, { key: GONE[2], slot: "rotation" }]);
		const joined = { ...dial, stripGroup: stripGroup(["cpu:0:0", GONE[2]]) };
		const p = buildPreview(ok, joined, false, { kind: "dial", stripKeys: ["cpu:0:0", GONE[2]] });
		assert.deepEqual(p.missingKeys, [{ key: GONE[2], slot: "strip" }]);
		assert.deepEqual(drawnReadingKeys("dial", joined, ["cpu:0:0"]), [{ key: "cpu:0:0", slot: "strip" }]);
	});

	it("carries eight at most", () => {
		const many = Array.from({ length: 12 }, (_unused, i) => `e0001000:0:10000${(16 + i).toString(16)}`);
		const p = buildPreview(ok, { readingKey: "cpu:0:0", rotationKeys: many }, false, { kind: "dial" });
		assert.deepEqual(p.missingKeys?.map((m) => m.key), many.slice(0, 8));
		assert.equal(p.missingCount, 12, "and how many there are, once that is more");
		assert.equal(buildPreview(ok, { readingKey: "cpu:0:0", rotationKeys: many.slice(0, 8) }, false, { kind: "dial" }).missingCount, undefined);
	});

	it("counts the keys and dials on screen that draw the first of them", () => {
		drawnOnScreen("key", () => [drawnReadingKeys("key", { readingKey: GONE[0] }), drawnReadingKeys("key", { readingKey: "cpu:0:0", secondaryReadingKey: GONE[0], keyLayout: "dual" }), drawnReadingKeys("key", { readingKey: GONE[1] })]);
		drawnOnScreen("dial", () => [drawnReadingKeys("dial", { readingKey: "cpu:0:0", rotationKeys: [GONE[0]] }), drawnReadingKeys("dial", { readingKey: GONE[0] }, ["cpu:0:0"])]);
		try {
			const dual = { readingKey: GONE[0], secondaryReadingKey: GONE[1], keyLayout: "dual" };
			const p = buildPreview(ok, dual, true, { kind: "key" });
			assert.deepEqual(p.uses, { keys: 2, dials: 1 });
			assert.equal(p.lacking, 4, "three keys and a dial draw a reading that is not listed, whichever it is");
		} finally {
			drawnOnScreen("key", () => []);
			drawnOnScreen("dial", () => []);
		}
	});

	it("names every pair in force for this action, however many", () => {
		const many = Array.from({ length: 12 }, (_unused, i) => `e0001000:0:10000${(16 + i).toString(16)}`);
		const listed = new Map([...snapshot.byKey, [NEW, reading(NEW, 44, "°C", "GPU Temperature")]]);
		const shown: PollerStatus = { state: "ok", source: "shared-memory", snapshot: applyStandIns({ ...snapshot, byKey: listed }, many.map((from) => ({ from, to: NEW, unit: "°C", sensorType: 1 }))) };
		const p = buildPreview(shown, { readingKey: "cpu:0:0", rotationKeys: many }, false, { kind: "dial" });
		assert.deepEqual(p.standIn?.map((pair) => pair.from), many, "the row a press just made is always among them");
		assert.equal(p.lacking, 0);
	});

	it("names the pairs in force for this action, and the tree names every pair apart from a row's keys", () => {
		const shown: PollerStatus = { state: "ok", snapshot: applyStandIns({ ...snapshot, readings: [...readings, reading(NEW, 44, "°C", "GPU Temperature")], byKey: new Map([...snapshot.byKey, [NEW, reading(NEW, 44, "°C", "GPU Temperature")]]) }, [{ from: GONE[0], to: NEW, unit: "°C", sensorType: 1 }, { from: GONE[1], to: NEW, unit: "°C", sensorType: 1 }]), source: "shared-memory" };
		const dual = { readingKey: GONE[0], secondaryReadingKey: GONE[2], keyLayout: "dual" };
		const p = buildPreview(shown, dual, true, { kind: "key" });
		assert.deepEqual(p.standIn, [{ from: GONE[0], to: NEW }]);
		assert.deepEqual(p.missingKeys, [{ key: GONE[2], slot: "2" }]);
		assert.equal(p.missing, false);
		assert.equal(p.reading?.label, "GPU Temperature");
		const tree = buildSensorTree(shown);
		assert.deepEqual(tree.standIns, [{ from: GONE[0], to: NEW }, { from: GONE[1], to: NEW }]);
		assert.deepEqual(tree.groups.flatMap((g) => g.readings).find((r) => r.key === NEW)?.keys, [NEW], "the row of the reading shown does not answer to the missing keys");
		assert.equal(Object.hasOwn(buildSensorTree(ok), "standIns"), false);
	});
});
