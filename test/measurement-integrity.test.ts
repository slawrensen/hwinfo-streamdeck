import assert from "node:assert/strict";
import { describe, it, mock } from "node:test";
import { compose, SensorReadingAction, type ReadingSettings } from "../src/actions/sensor-reading";
import { composeDialSvg, SensorDialAction, type InstanceState } from "../src/actions/sensor-dial";
import { composeChunkFace, type DetailFaceContext } from "../src/detail/detail-faces";
import type { DeviceDetailState } from "../src/detail/navigation";
import { PressEngine } from "../src/detail/press-engine";
import { IDLE_GESTURE } from "../src/gestures";
import { gadgetReadingKey } from "../src/hwinfo/gadget-identity";
import { applyReadingLinks, parseReadingLinks } from "../src/hwinfo/reading-links";
import { applyStandIns } from "../src/hwinfo/stand-ins";
import { SensorType, type Reading, type SensorSnapshot } from "../src/hwinfo/types";
import { poller, type PollerStatus } from "../src/poller";
import { SessionStatsStore } from "../src/stats";
import { convertUnit, readingStatBadge, statValue } from "../src/ui/format";
import { applyGlobalThemeSettings as applyDeckSettings, effectiveTextFor } from "../src/ui/theme-store";
import { alertValueColor, loadThemes } from "../src/ui/themes";
import { contrast } from "./wcag";

import { setFaceFont } from "../src/ui/face-font";

// These tests hold the Segoe UI calibration and its goldens (the Text font
// option); the Tahoma default has its own suite in test/face-font.test.ts.
setFaceFont("segoe-ui");
// Every deck write here keeps Segoe UI, so a settings object without
// textFont (which means Tahoma) cannot switch the font under these goldens.
const applyGlobalThemeSettings = (settings: Parameters<typeof applyDeckSettings>[0]): void => applyDeckSettings({ textFont: "segoe-ui", ...settings });

describe("dial press replay through the production action", () => {
	type Down = Parameters<SensorDialAction["onDialDown"]>[0];
	type Up = Parameters<SensorDialAction["onDialUp"]>[0];
	type Received = Parameters<SensorDialAction["onDidReceiveSettings"]>[0];
	type ActionBoundary = {
		instances: Map<string, InstanceState>;
		hidden: Map<string, { at: number; state: InstanceState }>;
		traceGesture(): void;
		renderAll(): void;
		pushTriggerDescriptions(): void;
		pushPanelPreview(): void;
		onDialDown(event: Down): Promise<void>;
		onDialUp(event: Up): Promise<void>;
		onDidReceiveSettings(event: Received): void;
		onWillAppear(event: Parameters<SensorDialAction["onWillAppear"]>[0]): void;
		onDialRotate(event: Parameters<SensorDialAction["onDialRotate"]>[0]): Promise<void>;
		executeCommand(action: unknown, state: InstanceState, command: string, ticks: number): Promise<void>;
	};
	function fixture() {
		const state: InstanceState = { settings: { readingKey: "fixture:0:1" }, stats: new SessionStatsStore(), statMode: "current", lastFeedback: "", nextCycleAt: null, cyclePaused: false, pinned: false, gesture: IDLE_GESTURE, overlay: null, overlayTimer: null, deviceId: "fixture", pendingAlertUnitStamp: false };
		// Call the real handlers and reset command; replace only the SDK render
		// sink, tracing, acquisition and clock boundaries. No native source is
		// opened, and host scheduling cannot turn a short press into a hold.
		const action = Object.create(SensorDialAction.prototype) as ActionBoundary;
		action.instances = new Map([["ctx", state]]);
		action.hidden = new Map();
		action.traceGesture = () => {};
		action.renderAll = () => {};
		action.pushTriggerDescriptions = () => {};
		action.pushPanelPreview = () => {};
		const getStatus = mock.method(poller, "getStatus", (): PollerStatus => ({ state: "unavailable", reason: "not-running", message: "fixture" }));
		let eventAt = 1000;
		const now = mock.method(performance, "now", () => eventAt);
		const down = { action: { id: "ctx" } } as unknown as Down;
		const up = { action: { id: "ctx" } } as unknown as Up;
		return {
			state,
			down: (afterMs = 0) => { eventAt += afterMs; return action.onDialDown(down); },
			up: (afterMs = 0) => { eventAt += afterMs; return action.onDialUp(up); },
			receive: (settings: InstanceState["settings"]) => action.onDidReceiveSettings({ action: { id: "ctx", isDial: () => true, setSettings: async () => {} }, payload: { settings } } as unknown as Received),
			appear: (settings: InstanceState["settings"]) => action.onWillAppear({ action: { id: "ctx", device: { id: "fixture", name: "Fixture" }, isDial: () => false }, payload: { settings } } as unknown as Parameters<SensorDialAction["onWillAppear"]>[0]),
			action,
			rotate: (pressed: boolean, afterMs = 0) => {
				eventAt += afterMs;
				return action.onDialRotate({ action: { id: "ctx" }, payload: { ticks: 1, pressed } } as unknown as Parameters<SensorDialAction["onDialRotate"]>[0]);
			},
			close: () => { if (state.overlayTimer !== null) clearTimeout(state.overlayTimer); getStatus.mock.restore(); now.mock.restore(); }
		};
	}
	it("a replayed legacy down does not erase samples collected since the first down", async () => {
		const f = fixture();
		try {
			f.state.stats.sample("fixture:0:1", 40);
			await f.down();
			assert.equal(f.state.stats.get("fixture:0:1"), undefined, "the initial down still resets immediately");
			f.state.stats.sample("fixture:0:1", 50);
			f.state.stats.sample("fixture:0:1", 60);
			const pressStart = f.state.gesture.downAt;
			await f.down(200);
			assert.deepEqual(f.state.stats.get("fixture:0:1"), { min: 50, max: 60, sum: 110, count: 2 }, "a duplicate down must not reset again");
			assert.equal(f.state.gesture.downAt, pressStart);
			await f.up(100);
			assert.equal(f.state.stats.get("fixture:0:1")?.count, 2, "release does not reset a legacy press");
			await f.down();
			assert.equal(f.state.stats.get("fixture:0:1"), undefined, "a new press after release still resets");
		} finally { f.close(); }
	});
	it("a held press whose settings change to another command or reach does nothing on release; an unchanged echo keeps it", async () => {
		// external review AX26: an Elite press (Pause/resume on release) held
		// while the panel switched to Custom with a reset of every dial used to
		// reset every dial on release.
		for (const change of ["new command", "echo"] as const) {
			const f = fixture();
			try {
				f.state.settings = { ...f.state.settings, controlPreset: "elite" };
				f.state.stats.sample("fixture:0:1", 50);
				await f.down();
				f.receive(change === "echo" ? { ...f.state.settings } : { ...f.state.settings, controlPreset: "custom", gestureShortPress: "resetStats", resetScope: "all" });
				await f.up(100);
				if (change === "echo") {
					assert.equal(f.state.cyclePaused, true, "an unchanged echo keeps the press: Pause/resume runs");
					continue;
				}
				assert.equal(f.state.stats.get("fixture:0:1")?.count, 1, "the held press did not become a reset");
				assert.equal(f.state.cyclePaused, false, "nor did it run its old command");
				await f.down(100);
				await f.up(100);
				assert.equal(f.state.stats.get("fixture:0:1"), undefined, "a fresh press runs the new command");
			} finally { f.close(); }
		}
	});
	it("a turn of a dial whose saved reading another shows in place of goes on to the next reading and never saves the one it shows", async () => {
		const [GONE, SHOWN, NEXT] = ["e0001000:0:1000000", "e0002000:0:1000000", "e0003000:0:1000000"] as const;
		const rd = (key: string, sensorIndex: number): Reading => ({ key, type: SensorType.Temperature, sensorIndex, id: 0, label: "Drive Temperature", unit: "°C", value: 40, valueMin: 40, valueMax: 40, valueAvg: 40 });
		const readings = [rd("e0000500:0:1000000", 0), rd(SHOWN, 1), rd(NEXT, 2)];
		const listing: SensorSnapshot = { pollTime: 1, version: 1, revision: 1, sensors: readings.map((_, index) => ({ index, id: index, instance: 0, name: `Drive ${index}` })), readings, byKey: new Map(readings.map((r) => [r.key, r])) };
		const status: PollerStatus = { state: "ok", source: "shared-memory", snapshot: applyStandIns(listing, [{ from: GONE, to: SHOWN, unit: "°C", sensorType: SensorType.Temperature }]) };
		const turns: [string, InstanceState["settings"], boolean][] = [
			["the set lists the one shown first", { rotationKeys: [SHOWN, GONE, NEXT] }, false],
			["the set lists the one shown alone", { rotationKeys: [SHOWN, NEXT] }, false],
			["a jump to the next sensor, with no set", { controlPreset: "elite" }, true],
			["a jump to the next group", { controlPreset: "elite", rotationGroups: [{ name: "", keys: [GONE] }, { name: "", keys: [SHOWN, NEXT] }] }, true]
		];
		for (const [name, settings, pressed] of turns) {
			const f = fixture();
			const live = mock.method(poller, "getStatus", () => status);
			try {
				f.state.settings = { readingKey: GONE, ...settings };
				const saved: unknown[] = [];
				await f.action.onDialRotate({ action: { id: "ctx", setSettings: async (doc: { readingKey?: unknown }) => void saved.push(doc.readingKey) }, payload: { ticks: 1, pressed } } as unknown as Parameters<SensorDialAction["onDialRotate"]>[0]);
				assert.deepEqual(saved, [NEXT], name);
			} finally {
				live.mock.restore();
				f.close();
			}
		}
	});
	it("a consumed legacy press cannot fire again after switching to Elite before release", async () => {
		const f = fixture();
		try {
			await f.down();
			f.state.stats.sample("fixture:0:1", 50);
			f.state.settings = { ...f.state.settings, controlPreset: "elite" };
			await f.down(100);
			await f.up(100);
			assert.equal(f.state.cyclePaused, false);
			assert.equal(f.state.stats.get("fixture:0:1")?.count, 1);
			await f.down(100);
			await f.down(100);
			await f.up(100);
			assert.equal(f.state.cyclePaused, true, "a new Elite press, including a duplicate down, toggles once on release");
		} finally { f.close(); }
	});
	// A replayed appear consumes a held press through its release, a
	// repeated down included, the way a settings change does (external
	// review AX68); the next press after the release is new.
	it("a replayed appear consumes a held press, repeated downs included", async () => {
		for (const change of ["new command", "unchanged"] as const) {
			for (const repeats of [0, 1, 2]) {
				const f = fixture();
				const retain = mock.method(poller, "retain", () => {});
				const commands: string[] = [];
				f.action.executeCommand = async (_action, state, command) => void commands.push(`${command}/${String(state.settings.resetScope ?? "current")}`);
				try {
					const settings = { ...f.state.settings, controlPreset: "custom", gestureShortPress: "pauseResume", gestureLongPress: "pauseResume" };
					f.state.settings = settings;
					await f.down();
					f.appear(change === "unchanged" ? { ...settings } : { ...settings, gestureShortPress: "resetStats", gestureLongPress: "resetStats", resetScope: "all" });
					for (let i = 0; i < repeats; i++) await f.down(10);
					await f.up(100);
					assert.deepEqual(commands, [], `${change}, ${repeats} repeated down(s): the held press runs nothing`);
					await f.down(100);
					await f.up(100);
					assert.deepEqual(commands, [change === "unchanged" ? "pauseResume/current" : "resetStats/all"], "a fresh press runs once, under the current settings");
				} finally {
					retain.mock.restore();
					f.close();
				}
			}
		}
	});
	// A press kept through a replayed appear may have lost its release in
	// the replay: a turn the app reports as not pressed ends it, so plain
	// turns stay plain and the next press is new (review of d15).
	it("a press kept through a replayed appear ends at the first turn the app reports as not pressed", async () => {
		const f = fixture();
		const retain = mock.method(poller, "retain", () => {});
		const commands: string[] = [];
		f.action.executeCommand = async (_action, _state, command, ticks) => void commands.push(ticks === 0 ? command : `${command}(${ticks})`);
		try {
			const settings = { ...f.state.settings, controlPreset: "elite" };
			f.state.settings = settings;
			await f.down();
			f.appear({ ...settings });
			for (let i = 0; i < 3; i++) await f.rotate(false, 50);
			await f.down(100);
			await f.up(2000);
			await f.rotate(false, 50);
			assert.deepEqual(commands, ["step(1)", "step(1)", "step(1)", "resetStats", "step(1)"]);
			commands.length = 0;
			await f.down(100);
			f.appear({ ...settings });
			await f.rotate(true, 50); // still held: a pressed turn stays pressed
			await f.up(100);
			assert.deepEqual(commands, ["stepGroup(1)"], "a held press kept through the replay, turned while held, runs nothing on release");
		} finally {
			retain.mock.restore();
			f.close();
		}
	});
	// Only a press kept through a replay ends at an unpressed turn. A press
	// the dial saw go down stays pressed through one (the tracked down backs
	// up the app's flag), also once a replayed press has ended.
	it("an unpressed turn inside a press the dial saw go down is a pressed turn", async () => {
		for (const before of ["no replay", "a replayed press ended by a turn", "a replayed press ended by its release"] as const) {
			const f = fixture();
			const retain = mock.method(poller, "retain", () => {});
			const commands: string[] = [];
			f.action.executeCommand = async (_action, _state, command, ticks) => void commands.push(ticks === 0 ? command : `${command}(${ticks})`);
			try {
				const settings = { ...f.state.settings, controlPreset: "elite" };
				f.state.settings = settings;
				if (before !== "no replay") {
					await f.down();
					f.appear({ ...settings });
					if (before === "a replayed press ended by a turn") await f.rotate(false, 50);
					else await f.up(100);
				}
				commands.length = 0;
				await f.down(100);
				await f.rotate(false, 50);
				await f.up(100);
				assert.deepEqual(commands, ["stepGroup(1)"], before);
			} finally {
				retain.mock.restore();
				f.close();
			}
		}
	});
	it("a repeated Elite down retains the original long-press boundary", async () => {
		const f = fixture();
		try {
			f.state.settings = { ...f.state.settings, controlPreset: "elite" };
			f.state.stats.sample("fixture:0:1", 40);
			await f.down();
			await f.down(400);
			assert.equal(f.state.gesture.downAt, 1000);
			await f.up(100);
			assert.equal(f.state.stats.get("fixture:0:1"), undefined, "500 ms from the first down resets statistics");
			assert.equal(f.state.cyclePaused, false, "the repeated down cannot turn the hold into a short press");
		} finally { f.close(); }
	});
});

const link = { sharedMemory: "f0001234:0:1000001", gadget: "g:GPU:Temperature", unit: "°C", sensorType: 1 };
const reading: Reading = { key: link.sharedMemory, sensorIndex: 0, id: 1, label: "Temperature", type: 1, unit: "°C", value: 40, valueMin: 30, valueMax: 60, valueAvg: 42 };
const snapshot = (r: Reading = reading, pollTime = 1): SensorSnapshot => ({ pollTime, valueRevision: pollTime, version: 1, revision: 0, sensors: [{ index: 0, id: 1, instance: 0, name: "GPU" }], readings: [r], byKey: new Map([[r.key, r]]) });

describe("readability through production action composition", () => {
	for (const [theme, palette] of Object.entries(loadThemes().themes)) {
		for (const dialView of ["single", "overview", "tworow"]) {
			it(`${theme} ${dialView}: built-in dim and alert values meet 4.5 on their actual surfaces`, () => {
				for (const level of ["normal", "warn", "crit"] as const) {
					const state: InstanceState = {
						settings: { readingKey: reading.key, dialView, theme, textMode: "dim", warnValue: level === "normal" ? "50" : "30", critValue: level === "crit" ? "35" : "60", alertUnit: "°C" },
						stats: new SessionStatsStore(), statMode: "current", lastFeedback: "", nextCycleAt: null, cyclePaused: false, pinned: false, gesture: IDLE_GESTURE, overlay: null, overlayTimer: null, deviceId: "test", pendingAlertUnitStamp: false
					};
					const svg = composeDialSvg(state, { state: "ok", source: "shared-memory", snapshot: snapshot() });
					const value = svg.match(/<text[^>]*y="([0-9.]+)"[^>]*font-weight="700" fill="(#[A-Fa-f0-9]{6})">40(?:\.0)?(?:<tspan|<\/text>)/);
					assert.ok(value, "the actual composed numeric text exists");
					// The surface a line of text sits on: Ember's alert fills the
					// face or the row, the selected two-row row has its band.
					const field = theme === "ember" && level !== "normal" ? loadThemes().alerts[level].bg : undefined;
					const under = (y: number): string => {
						const onRow = y === Number(value[1]);
						if (field !== undefined && (dialView === "single" || onRow)) return field;
						return dialView === "tworow" && onRow ? palette.track : palette.bg;
					};
					assert.ok(contrast(value[2]!, under(Number(value[1]))) >= 4.5, `${theme} ${dialView} ${level}: ${value[2]}`);
					for (const element of svg.matchAll(/<text\b[^>]*y="([0-9.]+)"[^>]*\bfill="(#[A-Fa-f0-9]{6})"[^>]*>([^<]*)(?:<tspan\b[^>]*\bfill="(#[A-Fa-f0-9]{6})"[^>]*>([^<]*))?/g)) {
						const on = under(Number(element[1]));
						for (const [color, run] of [[element[2], element[3]], [element[4], element[5]]]) {
							if (color === undefined || run === undefined || !/[0-9°]/.test(run)) continue;
							assert.ok(contrast(color, on) >= 4.5, `${theme} ${dialView} ${level} numeric/unit run: ${run}`);
						}
					}
					assert.doesNotMatch(svg, /data-severity/, `${theme} ${dialView} ${level}: a dial alert is a color, never a drawn mark`);
				}
			});
		}
	}
});

describe("an alert changes colors and nothing else: no severity mark, no text moved to make room for one", () => {
	/** A face with every #RRGGBB folded to one token: what is left is its
	 * geometry and text, so two faces that differ only in color compare equal. */
	const geometryOf = (svg: string): string => svg.replace(/#[0-9A-Fa-f]{6}/g, "#");
	const config = loadThemes();
	const THRESHOLDS = { normal: { warnValue: "50", critValue: "60" }, warn: { warnValue: "30", critValue: "60" }, crit: { warnValue: "30", critValue: "35" } } as const;
	// 27 characters: the two-row label line holds it whole, and the single
	// view cuts its short words at 17. The second reading stays under every threshold.
	const hot: Reading = { ...reading, label: "Memory Junction Temp Sensor" };
	const calm: Reading = { ...reading, key: "f0001234:0:1000002", id: 2, label: "GPU Hot Spot", value: 20 };
	const both: SensorSnapshot = { ...snapshot(hot), readings: [hot, calm], byKey: new Map([[hot.key, hot], [calm.key, calm]]) };
	const ok: PollerStatus = { state: "ok", source: "shared-memory", snapshot: both };

	for (const keyLayout of ["single", "dual", "triple", "quad"]) {
		for (const returnMark of [false, true]) {
			it(`${keyLayout} key${returnMark ? " as a Back tile" : ""}: warn and crit draw the calm face's geometry on the alert palette`, () => {
				const face = (level: keyof typeof THRESHOLDS): string => compose({ readingKey: hot.key, secondaryReadingKey: calm.key, keyLayout, theme: "void", displayMode: "none", ...THRESHOLDS[level] }, ok, returnMark);
				for (const level of ["warn", "crit"] as const) {
					const svg = face(level);
					assert.doesNotMatch(svg, /data-severity/);
					assert.ok(svg.includes(`<rect width="144" height="144" fill="${config.alerts[level].bg}"/>`), `${level}: the whole key takes the alert field`);
					assert.match(svg, />40(?:\.0)?(?:<tspan|<\/text>)/);
					assert.equal(geometryOf(svg), geometryOf(face("normal")), `${keyLayout} ${level}: something other than color differs from the calm face`);
				}
			});
		}
	}

	function dial(dialView: string, level: keyof typeof THRESHOLDS): string {
		const state: InstanceState = {
			settings: { readingKey: hot.key, rotationKeys: [hot.key, calm.key], dialView, theme: "void", alertUnit: "°C", ...THRESHOLDS[level] },
			stats: new SessionStatsStore(), statMode: "current", lastFeedback: "", nextCycleAt: null, cyclePaused: false, pinned: false, gesture: IDLE_GESTURE, overlay: null, overlayTimer: null, deviceId: "test", pendingAlertUnitStamp: false
		};
		return composeDialSvg(state, ok, () => [1, 2, 3, 2, 4]);
	}

	for (const level of ["warn", "crit"] as const) {
		it(`${level}: no dial view draws a severity group`, () => {
			for (const dialView of ["single", "overview", "tworow"]) {
				assert.doesNotMatch(dial(dialView, level), /data-severity/, dialView);
			}
		});

		it(`${level}: an alerting overview row's label starts at the same x as the calm row under it`, () => {
			const svg = dial("overview", level);
			const labelXs = [...svg.matchAll(/<text x="([0-9.]+)" y="[0-9.]+" text-anchor="start" [^>]*>[^<]*<\/text><rect /g)].map((m) => m[1]);
			assert.deepEqual(labelXs, ["12", "12"], "one label per row, both on the shared left edge");
			assert.match(svg, new RegExp(`fill="${alertValueColor(config, level, config.themes.void!.bg)}">40\\.0</text>`), "the alerting row still takes the alert value color");
			assert.equal(geometryOf(svg), geometryOf(dial("overview", "normal")), "the alerting row keeps the calm row's label fit, mask and columns");
		});

		it(`${level}: the single view's title is cut exactly like a calm dial's`, () => {
			const title = (svg: string): string | undefined => svg.match(/<text x="12" y="24"[^>]*>[^<]*<\/text>/)?.[0];
			const svg = dial("single", level);
			assert.ok(title(svg)?.endsWith(">Mem Junction Tem…</text>"), `17-character cut expected, got ${title(svg)}`);
			assert.equal(title(svg), title(dial("single", "normal")));
			// The thresholds move the bar's zones and the alert fills it; above
			// the bar the number takes the alert color, and every other byte is
			// the calm dial's, colors included.
			const aboveBar = (face: string): string => face.replace(/<rect x="[0-9.]+" y="84"[^>]*\/>/g, "");
			const number = alertValueColor(config, level, config.themes.void!.bg);
			assert.equal(aboveBar(svg).split(`fill="${number}">40.0<`).length, 2, "the number is the alert's");
			assert.equal(aboveBar(svg).replace(`fill="${number}">40.0<`, `fill="${config.themes.void!.value}">40.0<`), aboveBar(dial("single", "normal")));
		});

		it(`${level}: the two-row view keeps the alerting row's label whole on its own line at x=12, and its trend under it`, () => {
			const labelLine = (svg: string): string | undefined => svg.match(/<text [^>]*>Memory Junction[^<]*<\/text>/)?.[0];
			const svg = dial("tworow", level);
			assert.match(labelLine(svg) ?? "", /^<text x="12" y="17" [^>]*>Memory Junction Temp Sensor<\/text>$/);
			assert.equal(labelLine(svg), labelLine(dial("tworow", "normal")));
			// A label pushed onto the value line takes the sparkline's place, so
			// a narrower label line would cost an alerting row its trend.
			assert.equal(svg.match(/<polyline /g)?.length, 2, "both rows draw their sparkline");
			assert.equal(geometryOf(svg), geometryOf(dial("tworow", "normal")), "no second label line, mark or mask differs from the calm face");
		});
	}
});

describe("refutation: identity and explicit links", () => {
	it("reserved names, empty names and spaces produce injective keys", () => {
		const parts = ["", "GPU", "GPU:0", "GPU~1", "GPU %", "a:b", "a", "b:c", "a\nb", "é", "\"[]", " Two words ", "Reading 0", "Reading 1023"];
		const keys = parts.flatMap((source) => parts.map((label) => gadgetReadingKey(source, label)));
		assert.equal(new Set(keys).size, parts.length ** 2);
		assert.equal(gadgetReadingKey("Two words", "CPU Temp"), "g:Two words:CPU Temp");
	});
	it("literal fallback names cannot reuse either historical key format", () => {
		for (const sensor of ["Source", "Source:with delimiter"]) {
			for (let i = 0; i < 1024; i++) {
				const label = `Reading ${i}`;
				const key = gadgetReadingKey(sensor, label);
				assert.notEqual(key, `g:${sensor}:${label}`);
				assert.notEqual(key, `g2:${Buffer.from(JSON.stringify([sensor, label])).toString("base64url")}`);
				assert.deepEqual(JSON.parse(Buffer.from(key.slice(3), "base64url").toString()), ["named", sensor, label]);
			}
		}
	});
	it("fallback-like names outside the exact historical spellings retain their keys", () => {
		for (const label of ["Reading 00", "Reading 1024", "Reading 1\n", "Reading 1\r", "Reading 1\r\n", "Reading 1\u2028", "Reading 1\u2029"]) {
			const original = /[:~\r\n]/.test(label) ? `g2:${Buffer.from(JSON.stringify(["Source", label])).toString("base64url")}` : `g:Source:${label}`;
			assert.equal(gadgetReadingKey("Source", label), original);
		}
	});
	it("links are opt in and never inferred from identical names or numbers", () => {
		assert.equal(applyReadingLinks(snapshot(), [], 0).byKey.get(link.gadget), undefined);
		const original = snapshot();
		const linked = applyReadingLinks(original, [link], 1);
		assert.equal(linked.byKey.get(link.gadget)?.value, 40);
		assert.equal(original.byKey.get(link.gadget), undefined, "never mutate a provider's cached snapshot");
		assert.equal(linked.byKey.get(link.gadget)?.key, link.gadget, "personalization continues to use the saved key");
	});
	it("conflicting links have no order-dependent winner", () => {
		const conflict = { ...link, gadget: "g:GPU:Other" };
		assert.deepEqual(parseReadingLinks([link, conflict]), []);
		assert.deepEqual(parseReadingLinks([conflict, link]), []);
		assert.deepEqual(parseReadingLinks([link, link]), []);
	});
	it("malformed settings and legacy duplicate suffixes cannot create links", () => {
		for (const raw of [null, {}, "junk", [null, 4, { ...link, unit: [] }], [{ ...link, sensorType: 100 }], [{ ...link, gadget: "g:GPU:Temperature~1" }], Array.from({ length: 129 }, () => link)]) assert.deepEqual(parseReadingLinks(raw), []);
		assert.deepEqual(parseReadingLinks([{ bad: true }, link]), [link]);
	});
	it("unit/type changes and missing endpoints fail closed in either direction", () => {
		for (const key of [link.sharedMemory, link.gadget]) {
			const other = key === link.gadget ? link.sharedMemory : link.gadget;
			assert.equal(applyReadingLinks(snapshot({ ...reading, key, unit: "°F" }), [link], 1).byKey.get(other), undefined);
			// The type is HWiNFO's own only on shared memory. Gadget infers it
			// from the unit, which is compared above, so it is not held there.
			assert.equal(applyReadingLinks(snapshot({ ...reading, key, type: 5 }), [link], 1).byKey.has(other), key === link.gadget);
			assert.equal(applyReadingLinks({ ...snapshot(), readings: [], byKey: new Map() }, [link], 1).byKey.size, 0);
		}
	});
});

describe("dial appearance synchronizes history before its first frame", () => {
	type DialState = InstanceState;
	type Appearance = Parameters<SensorDialAction["onWillAppear"]>[0];
	type Lifecycle = {
		instances: Map<string, DialState>;
		hidden: Map<string, { at: number; state: DialState }>;
		traceLifecycle(): void;
		pushTriggerDescriptions(): void;
		renderAll(status: PollerStatus): void;
		onWillAppear(event: Appearance): void;
	};
	function firstFrame(status: PollerStatus, retained: "hidden" | "replayed" | "new", dialView: string): { svg: string; stats: ReturnType<SessionStatsStore["get"]>; overlay: string | undefined } {
		// Exercise the production action handler while replacing only the SDK
		// sink and shared poller's native acquisition boundary. A cold retain
		// makes the new snapshot available before the state is restored.
		applyGlobalThemeSettings({ theme: "void" });
		const settings = Object.freeze({ readingKey: reading.key, dialView, label: "My CPU", decimals: "1" as const });
		const previous: DialState = { settings, stats: new SessionStatsStore(), statMode: "min", lastFeedback: "old frame", nextCycleAt: null, cyclePaused: false, pinned: false, gesture: IDLE_GESTURE, overlay: null, overlayTimer: null, deviceId: "fixture", pendingAlertUnitStamp: false };
		previous.stats.observe({ ...reading, value: 45 }, snapshot({ ...reading, value: 45 }), "shared-memory");
		const action = Object.create(SensorDialAction.prototype) as Lifecycle;
		action.instances = new Map(retained === "replayed" ? [["ctx", previous]] : []);
		action.hidden = new Map(retained === "hidden" ? [["ctx", { at: performance.now(), state: previous }]] : []);
		action.traceLifecycle = () => {};
		action.pushTriggerDescriptions = () => {};
		let svg = "";
		let renderedStats: ReturnType<SessionStatsStore["get"]>;
		let overlay: string | undefined;
		action.renderAll = (current) => {
			const state = action.instances.get("ctx");
			assert.ok(state);
			renderedStats = state.stats.get(reading.key);
			overlay = state.overlay?.text;
			svg = composeDialSvg(state, current);
		};
		let latest: PollerStatus = retained === "replayed" ? status : { state: "unavailable", reason: "not-running", message: "idle fixture" };
		const retain = mock.method(poller, "retain", () => { latest = status; });
		const getStatus = mock.method(poller, "getStatus", () => latest);
		let settingsWrites = 0;
		try {
			action.onWillAppear({ action: { id: "ctx", device: { id: "fixture", name: "Fixture" }, isDial: () => true, coordinates: { column: 0, row: 0 }, setSettings: () => { settingsWrites++; } }, payload: { settings } } as unknown as Appearance);
			assert.equal(retain.mock.callCount(), retained === "replayed" ? 0 : 1);
			assert.equal(settingsWrites, 0, "history synchronization never rewrites action settings");
			assert.equal(action.instances.get("ctx")?.settings, settings);
			return { svg, stats: renderedStats, overlay };
		} finally {
			const timer = action.instances.get("ctx")?.overlayTimer;
			if (timer) clearTimeout(timer);
			retain.mock.restore();
			getStatus.mock.restore();
		}
	}
	for (const dialView of ["single", "overview", "tworow"]) {
		for (const retained of ["hidden", "replayed"] as const) {
			it(`${retained} ${dialView}: native-unit change resets MIN before the first frame`, () => {
				const current = { ...reading, value: 113, unit: "°F" };
				const result = firstFrame({ state: "ok", source: "shared-memory", snapshot: snapshot(current, 2) }, retained, dialView);
				assert.deepEqual(result.stats, { min: 113, max: 113, sum: 113, count: 1 });
				assert.match(result.svg, />113(?:\.0)?(?: °F)?</);
				assert.doesNotMatch(result.svg, />45(?:\.0)?(?: °F)?</);
				assert.equal(result.overlay, "stats reset: units changed");
			});
			it(`${retained} ${dialView}: the same observation preserves history without double counting`, () => {
				const current = { ...reading, value: 45 };
				const result = firstFrame({ state: "ok", source: "shared-memory", snapshot: snapshot(current) }, retained, dialView);
				assert.deepEqual(result.stats, { min: 45, max: 45, sum: 45, count: 1 });
				assert.equal(result.overlay, undefined);
			});
			it(`${retained} ${dialView}: a backend change resets local MIN before rendering`, () => {
				const current = { ...reading, value: 80, statistics: "unavailable" as const };
				const result = firstFrame({ state: "ok", source: "gadget", snapshot: { ...snapshot(current, 2), freshnessRevision: 1 } }, retained, dialView);
				assert.deepEqual(result.stats, { min: 80, max: 80, sum: 80, count: 1 });
				assert.equal(result.overlay, "stats reset: source changed");
			});
		}
		it(`${dialView}: a new appearance seeds its first observed local sample`, () => {
			const result = firstFrame({ state: "ok", source: "shared-memory", snapshot: snapshot() }, "new", dialView);
			assert.equal(result.stats?.count, 1);
			assert.equal(result.stats?.min, reading.value);
		});
	}
	for (const status of [
		{ state: "stale", source: "gadget", snapshot: snapshot(), staleForMs: 16_000 },
		{ state: "unavailable", reason: "not-running", message: "fixture feed absent" },
		{ state: "ok", source: "shared-memory", snapshot: snapshot({ ...reading, value: Number.NaN }) },
		{ state: "ok", source: "shared-memory", snapshot: { ...snapshot(), readings: [], byKey: new Map<string, Reading>() } }
	] satisfies PollerStatus[]) {
		it(`${status.state}: restored unavailable or missing history is cleared before rendering`, () => {
			const result = firstFrame(status, "hidden", "single");
			assert.equal(result.stats, undefined);
			assert.doesNotMatch(result.svg, />45(?:\.0)?(?: °C)?</);
		});
	}
});

describe("a data gap ends dial sessions and says so once on the first live frame", () => {
	type Tick = { instances: Map<string, InstanceState>; hidden: Map<string, { at: number; state: InstanceState }>; renderAll(): void; onPollerTick(status: PollerStatus): void };
	function dial(): { action: Tick; state: InstanceState } {
		const state: InstanceState = { settings: { readingKey: reading.key }, stats: new SessionStatsStore(), statMode: "current", lastFeedback: "", nextCycleAt: null, cyclePaused: false, pinned: false, gesture: IDLE_GESTURE, overlay: null, overlayTimer: null, deviceId: "fixture", pendingAlertUnitStamp: false };
		const action = Object.create(SensorDialAction.prototype) as Tick;
		action.instances = new Map([["ctx", state]]);
		action.hidden = new Map();
		// The production renderAll samples a visible dial once per tick
		// (MS02); only the SDK's send is replaced.
		const handle = { id: "ctx", isDial: () => true, setFeedback: () => Promise.resolve() };
		Object.defineProperty(action, "actions", { get: () => (action.instances.has("ctx") ? [handle] : []) });
		return { action, state };
	}
	const ok = (value: number, pollTime: number): PollerStatus => ({ state: "ok", source: "shared-memory", snapshot: snapshot({ ...reading, value }, pollTime) });
	for (const gap of [
		{ state: "stale", source: "shared-memory", snapshot: snapshot(), staleForMs: 16_000 },
		{ state: "unavailable", reason: "not-running", message: "fixture feed absent" }
	] satisfies PollerStatus[]) {
		it(`${gap.state}: the collapsed min/max is explained once, then normal sampling resumes`, () => {
			const { action, state } = dial();
			try {
				action.onPollerTick(ok(40, 1));
				action.onPollerTick(ok(60, 2));
				assert.deepEqual(state.stats.get(reading.key), { min: 40, max: 60, sum: 100, count: 2 });
				const overlayText = (): string | undefined => (state.overlay as { text: string } | null)?.text;
				action.onPollerTick(gap);
				assert.equal(state.stats.get(reading.key), undefined, "a frozen or absent producer ends the session");
				assert.equal(overlayText(), undefined, "the status face is showing; nothing to explain yet");
				action.onPollerTick(ok(50, 3));
				assert.equal(overlayText(), "stats reset: data gap");
				assert.deepEqual(state.stats.get(reading.key), { min: 50, max: 50, sum: 50, count: 1 });
				state.overlay = null;
				action.onPollerTick(ok(51, 4));
				assert.equal(state.overlay, null, "said once");
				assert.equal(state.stats.get(reading.key)?.count, 2);
			} finally {
				if (state.overlayTimer) clearTimeout(state.overlayTimer);
			}
		});
	}
	for (const route of ["hidden", "replayed"] as const) {
		it(`${route}: a dial that was ${route === "hidden" ? "off-screen" : "announced again"} across the gap still gets its one explanation`, () => {
			type Lifecycle = Tick & { traceLifecycle(): void; pushTriggerDescriptions(): void; onWillAppear(event: unknown): void; onWillDisappear(event: unknown): void };
			const { action, state } = dial();
			const lifecycle = action as unknown as Lifecycle;
			lifecycle.traceLifecycle = () => {};
			lifecycle.pushTriggerDescriptions = () => {};
			let latest: PollerStatus = ok(40, 1);
			const retain = mock.method(poller, "retain", () => {});
			const release = mock.method(poller, "release", () => {});
			const getStatus = mock.method(poller, "getStatus", () => latest);
			const event = { action: { id: "ctx", device: { id: "fixture", name: "Fixture" }, isDial: () => false, coordinates: { column: 0, row: 0 } }, payload: { settings: state.settings } };
			try {
				action.onPollerTick(ok(40, 1));
				action.onPollerTick(ok(60, 2));
				if (route === "hidden") lifecycle.onWillDisappear(event);
				latest = { state: "unavailable", reason: "not-running", message: "fixture feed absent" };
				action.onPollerTick(latest);
				latest = ok(50, 3);
				lifecycle.onWillAppear(event);
				const returned = action.instances.get("ctx");
				assert.ok(returned);
				assert.equal(returned.stats.get(reading.key)?.min, 50, "the session restarted");
				action.onPollerTick(latest);
				assert.equal((returned.overlay as { text: string } | null)?.text, "stats reset: data gap");
			} finally {
				for (const entry of action.instances.values()) if (entry.overlayTimer) clearTimeout(entry.overlayTimer);
				retain.mock.restore();
				release.mock.restore();
				getStatus.mock.restore();
			}
		});
	}
	it("a dial that appears while the source is still out owes the explanation too", () => {
		type Lifecycle = Tick & { traceLifecycle(): void; pushTriggerDescriptions(): void; onWillAppear(event: unknown): void; onWillDisappear(event: unknown): void };
		const { action, state } = dial();
		const lifecycle = action as unknown as Lifecycle;
		lifecycle.traceLifecycle = () => {};
		lifecycle.pushTriggerDescriptions = () => {};
		let latest: PollerStatus = ok(40, 1);
		const retain = mock.method(poller, "retain", () => {});
		const release = mock.method(poller, "release", () => {});
		const getStatus = mock.method(poller, "getStatus", () => latest);
		const event = { action: { id: "ctx", device: { id: "fixture", name: "Fixture" }, isDial: () => false, coordinates: { column: 0, row: 0 } }, payload: { settings: state.settings } };
		try {
			action.onPollerTick(ok(40, 1));
			lifecycle.onWillDisappear(event);
			// Nothing else keeps the poller ticking: the gap is first seen at the appear.
			latest = { state: "stale", source: "shared-memory", snapshot: snapshot(), staleForMs: 16_000 };
			lifecycle.onWillAppear(event);
			const returned = action.instances.get("ctx");
			assert.ok(returned);
			assert.equal(returned.stats.get(reading.key), undefined);
			action.onPollerTick(ok(50, 3));
			assert.equal((returned.overlay as { text: string } | null)?.text, "stats reset: data gap");
		} finally {
			for (const entry of action.instances.values()) if (entry.overlayTimer) clearTimeout(entry.overlayTimer);
			retain.mock.restore();
			release.mock.restore();
			getStatus.mock.restore();
		}
	});
	it("a dial with no session yet has nothing to explain", () => {
		const { action, state } = dial();
		try {
			action.onPollerTick({ state: "unavailable", reason: "not-running", message: "fixture" });
			action.onPollerTick(ok(50, 3));
			assert.equal(state.overlay, null);
		} finally {
			if (state.overlayTimer) clearTimeout(state.overlayTimer);
		}
	});
});

describe("dial selection validates retained history before rendering", () => {
	type DialState = InstanceState;
	type SettingsEvent = Parameters<SensorDialAction["onDidReceiveSettings"]>[0];
	type DialHandle = SettingsEvent["action"];
	type Selection = {
		instances: Map<string, DialState>;
		hidden: Map<string, { at: number; state: DialState }>;
		pushTriggerDescriptions(): void;
		sampleStats(state: DialState, snapshot: SensorSnapshot, source: string): void;
		renderAll(status: PollerStatus): void;
		adoptReading(action: DialHandle, state: DialState, key: string): Promise<void>;
		onDidReceiveSettings(event: SettingsEvent): void;
	};
	function fixture() {
		const second = { ...reading, key: "f0001234:0:1000002", id: 2, value: 70 };
		const complete = (current: Reading, pollTime = 3): SensorSnapshot => ({ ...snapshot(current, pollTime), readings: [current, second], byKey: new Map([[current.key, current], [second.key, second]]) });
		const state: DialState = { settings: { readingKey: reading.key, decimals: "1" }, stats: new SessionStatsStore(), statMode: "current", lastFeedback: "", nextCycleAt: null, cyclePaused: false, pinned: false, gesture: IDLE_GESTURE, overlay: null, overlayTimer: null, deviceId: "fixture", pendingAlertUnitStamp: false };
		const action = Object.create(SensorDialAction.prototype) as Selection;
		action.instances = new Map([["ctx", state]]);
		action.hidden = new Map();
		action.pushTriggerDescriptions = () => {};
		// A accumulates 45/65 C, then becomes an untracked stray while B is
		// selected. The production sampler deliberately preserves its history.
		action.sampleStats(state, complete({ ...reading, value: 45 }, 1), "shared-memory");
		action.sampleStats(state, complete({ ...reading, value: 65 }, 2), "shared-memory");
		state.settings = { ...state.settings, readingKey: second.key };
		action.sampleStats(state, complete({ ...reading, value: 65 }, 2), "shared-memory");
		let latest: PollerStatus = { state: "ok", source: "shared-memory", snapshot: complete({ ...reading, value: 65 }, 2) };
		let visible = true;
		let write: () => Promise<void> = () => Promise.resolve();
		let writes = 0;
		const frames: { svg: string; stats: ReturnType<SessionStatsStore["get"]>; overlay: string | undefined }[] = [];
		const handle = {
			id: "ctx", isDial: () => true,
			setSettings: () => { writes++; return write(); },
			setFeedback: (payload: { canvas: string }) => {
				const stats = state.stats.get(reading.key);
				frames.push({ svg: decodeURIComponent(payload.canvas.slice("data:image/svg+xml,".length)), stats: stats === undefined ? undefined : { ...stats }, overlay: state.overlay?.text });
				return Promise.resolve();
			}
		} as unknown as DialHandle;
		Object.defineProperty(action, "actions", { get: () => visible ? [handle] : [] });
		const getStatus = mock.method(poller, "getStatus", () => latest);
		return {
			action, state, handle, frames, complete,
			status: () => latest,
			setStatus: (status: PollerStatus) => { latest = status; },
			setWrite: (next: () => Promise<void>) => { write = next; },
			writes: () => writes,
			disappear: () => { visible = false; action.instances.delete("ctx"); },
			settings: (dialView = "single", fahrenheit = false) => action.onDidReceiveSettings({ action: handle, payload: { settings: { readingKey: reading.key, dialView, fahrenheit, decimals: "1" } } } as SettingsEvent),
			close: () => { if (state.overlayTimer) clearTimeout(state.overlayTimer); getStatus.mock.restore(); }
		};
	}

	for (const route of ["settings", "adopt"] as const) {
		for (const dialView of ["single", "overview", "tworow"]) {
			for (const domain of ["same", "unit", "source"] as const) {
				it(`${route} ${dialView} validates ${domain} domain before its first SDK frame`, async () => {
					const f = fixture();
					try {
						const current = { ...reading, value: domain === "unit" ? 113 : domain === "source" ? 80 : 65, unit: domain === "unit" ? "°F" : "°C" };
						f.setStatus({ state: "ok", source: domain === "source" ? "gadget" : "shared-memory", snapshot: f.complete(current, domain === "same" ? 2 : 3) });
						if (route === "settings") f.settings(dialView);
						else {
							f.state.settings = { ...f.state.settings, dialView };
							await f.action.adoptReading(f.handle, f.state, reading.key);
						}
						const first = f.frames[0];
						assert.ok(first, "production renderAll must emit the first SDK frame");
						assert.deepEqual(first.stats, domain === "same" ? { min: 45, max: 65, sum: 110, count: 2 } : { min: current.value, max: current.value, sum: current.value, count: 1 });
						assert.equal(first.overlay, domain === "same" ? undefined : `stats reset: ${domain === "unit" ? "units" : "source"} changed`);
						assert.match(first.svg, new RegExp(`>${current.value}(?:\\.0)?(?: °[CF])?<`));
						if (domain !== "same") assert.doesNotMatch(first.svg, /[▼▲]\s*45(?:\.0)?/);
						f.action.renderAll(f.status());
						assert.deepEqual(f.state.stats.get(reading.key), first.stats, "a repaint cannot count the same observation again");
						assert.equal(f.writes(), route === "settings" ? 0 : 1);
					} finally { f.close(); }
				});
			}
		}
	}

	for (const boundary of ["missing", "source", "unit", "type", "nonfinite", "binding"] as const) {
		it(`a retained unselected session ends at an observed ${boundary} boundary before reselection`, () => {
			const f = fixture();
			try {
				const changed = {
					...reading,
					value: boundary === "nonfinite" ? Number.NaN : 999,
					unit: boundary === "unit" ? "°F" : reading.unit,
					type: boundary === "type" ? 5 : reading.type
				};
				let intermediate = f.complete(changed, 3);
				if (boundary === "missing") {
					const readings = intermediate.readings.filter((entry) => entry.key !== reading.key);
					intermediate = { ...intermediate, readings, byKey: new Map(readings.map((entry) => [entry.key, entry])) };
				}
				if (boundary === "binding") {
					// The saved key now stands for a different measurement (a
					// re-paired link): the entry is an alias of another key.
					const repaired = { ...changed, aliasOf: "f0009999:0:1000009" };
					intermediate = { ...intermediate, readings: [repaired, ...intermediate.readings.slice(1)], byKey: new Map([[repaired.key, repaired], ...[...intermediate.byKey].filter(([key]) => key !== repaired.key)]) };
				}
				f.action.sampleStats(f.state, intermediate, boundary === "source" ? "gadget" : "shared-memory");
				assert.equal(f.state.stats.get(reading.key), undefined, "clear the retained history at the boundary, while B is selected");

				// A returns to its original source/unit/type while B remains
				// selected. Merely validating A must not start sampling it.
				const restored = f.complete({ ...reading, value: 50 }, 4);
				f.action.sampleStats(f.state, restored, "shared-memory");
				assert.equal(f.state.stats.get(reading.key), undefined, "off-selection values must not seed a replacement session");
				f.setStatus({ state: "ok", source: "shared-memory", snapshot: restored });
				f.settings();
				assert.deepEqual(f.frames[0]?.stats, { min: 50, max: 50, sum: 50, count: 1 });
				assert.doesNotMatch(f.frames[0]?.svg ?? "", /[▼▲]\s*(?:45|65)(?:\.0)?/);
			} finally { f.close(); }
		});
	}

	it("ordinary rotation preserves retained history without counting off-selection samples", () => {
		const f = fixture();
		try {
			f.action.sampleStats(f.state, f.complete({ ...reading, value: 999 }, 3), "shared-memory");
			assert.deepEqual(f.state.stats.get(reading.key), { min: 45, max: 65, sum: 110, count: 2 });
			const restored = f.complete({ ...reading, value: 50 }, 4);
			f.action.sampleStats(f.state, restored, "shared-memory");
			assert.deepEqual(f.state.stats.get(reading.key), { min: 45, max: 65, sum: 110, count: 2 });
			f.setStatus({ state: "ok", source: "shared-memory", snapshot: restored });
			f.settings();
			assert.deepEqual(f.frames[0]?.stats, { min: 45, max: 65, sum: 160, count: 3 });
		} finally { f.close(); }
	});

	it("display-only conversion preserves the physical session during reselection", () => {
		const f = fixture();
		try {
			f.settings("single", true);
			assert.deepEqual(f.frames[0]?.stats, { min: 45, max: 65, sum: 110, count: 2 });
			assert.match(f.frames[0]?.svg ?? "", /▼ 113\.0/);
			assert.equal(f.frames[0]?.overlay, undefined);
		} finally { f.close(); }
	});

	it("direct repaint clears stale history and validates newly displayed native units", () => {
		const f = fixture();
		try {
			f.state.settings = { ...f.state.settings, readingKey: reading.key };
			f.state.statMode = "min";
			f.setStatus({ state: "ok", source: "shared-memory", snapshot: f.complete({ ...reading, value: 113, unit: "°F" }) });
			f.action.renderAll(f.status());
			assert.equal(f.frames[0]?.stats?.min, 113);
			assert.match(f.frames[0]?.svg ?? "", />113\.0</);
			f.setStatus({ state: "stale", source: "shared-memory", snapshot: f.complete(reading), staleForMs: 20_000 });
			f.action.renderAll(f.status());
			assert.equal(f.state.stats.size, 0);
		} finally { f.close(); }
	});

	it("selection completion uses the latest source instead of an older snapshot captured before the host write", async () => {
		const f = fixture();
		try {
			let finish: (() => void) | undefined;
			f.setWrite(() => new Promise<void>((resolve) => { finish = resolve; }));
			const pending = f.action.adoptReading(f.handle, f.state, reading.key);
			assert.ok(finish);
			const current = { ...reading, value: 113, unit: "°F" };
			f.setStatus({ state: "ok", source: "shared-memory", snapshot: f.complete(current) });
			finish();
			await pending;
			assert.equal(f.frames[0]?.stats?.min, 113);
			assert.match(f.frames[0]?.svg ?? "", />113\.0</);
		} finally { f.close(); }
	});

	it("a pending selection does not render an action that disappeared", async () => {
		const f = fixture();
		try {
			let finish: (() => void) | undefined;
			f.setWrite(() => new Promise<void>((resolve) => { finish = resolve; }));
			const pending = f.action.adoptReading(f.handle, f.state, reading.key);
			assert.ok(finish);
			f.disappear();
			finish();
			await pending;
			assert.equal(f.frames.length, 0);
		} finally { f.close(); }
	});
});

describe("refutation: historical and local statistics", () => {
	it("explicitly unavailable history cannot be restored by placeholder numeric fields", () => {
		const gadget = { ...reading, statistics: "unavailable" as const };
		for (const mode of ["min", "max", "avg"] as const) {
			assert.ok(Number.isNaN(statValue(gadget, mode)));
			assert.equal(readingStatBadge(gadget, mode), "N/A");
		}
		assert.equal(statValue(gadget, "current"), 40);
	});
	it("native 45 C to 113 F resets history and reports the unit change", () => {
		const store = new SessionStatsStore();
		const celsius = { ...reading, value: 45 };
		assert.equal(store.observe(celsius, snapshot(celsius), "shared-memory"), undefined);
		const fahrenheit = { ...celsius, value: 113, unit: "°F" };
		assert.equal(store.observe(fahrenheit, snapshot(fahrenheit, 2), "shared-memory"), "unit");
		assert.deepEqual(store.get(reading.key), { min: 113, max: 113, sum: 113, count: 1 });
	});
	it("display conversion preserves the native-unit session; backend changes report a reset", () => {
		const store = new SessionStatsStore();
		const first = { ...reading, value: 45 };
		store.observe(first, snapshot(first), "shared-memory");
		const second = { ...reading, value: 65 };
		store.observe(second, snapshot(second, 2), "shared-memory");
		const stats = { ...store.get(reading.key)! };
		assert.equal(convertUnit(stats.min, first.unit, true).value, 113);
		assert.equal(store.observe(second, snapshot(second, 2), "shared-memory"), undefined);
		assert.deepEqual(store.get(reading.key), stats);
		assert.equal(store.observe(second, snapshot(second, 2), "gadget"), "source");
		assert.deepEqual(store.get(reading.key), { min: 65, max: 65, sum: 65, count: 1 });
	});
	it("unavailable Gadget history displays N/A with no fabricated number", () => {
		const gadget = { ...reading, key: link.gadget, valueMin: NaN, valueMax: NaN, valueAvg: NaN };
		for (const mode of ["min", "max", "avg"] as const) {
			assert.equal(readingStatBadge(gadget, mode), "N/A");
			assert.ok(Number.isNaN(statValue(gadget, mode)));
		}
		assert.equal(statValue(gadget, "current"), 40);
	});
	it("local statistics count evidence once, including subsecond changes and steady producer stamps", () => {
		const store = new SessionStatsStore();
		store.observe(reading, snapshot(), "shared-memory");
		store.observe(reading, snapshot(), "shared-memory");
		const next = { ...reading, value: 80 };
		store.observe(next, snapshot(next), "shared-memory");
		store.observe(next, snapshot(next, 2), "shared-memory");
		assert.deepEqual(store.get(reading.key), { min: 40, max: 80, sum: 200, count: 3 });
		store.reset([reading.key]);
		store.observe(next, snapshot(next, 2), "shared-memory");
		assert.equal(store.get(reading.key)?.count, 1, "reset seeds from the next observed sample");
	});
	it("provider, unit, invalid-value and binding changes end a local segment", () => {
		const store = new SessionStatsStore();
		store.observe(reading, snapshot(), "shared-memory");
		store.observe({ ...reading, value: 80 }, snapshot(), "gadget");
		assert.equal(store.get(reading.key)?.min, 80);
		store.observe({ ...reading, value: 90, unit: "°F" }, snapshot(), "gadget");
		assert.equal(store.get(reading.key)?.min, 90);
		store.observe({ ...reading, value: NaN }, snapshot(), "gadget");
		assert.equal(store.get(reading.key), undefined);
		store.observe(reading, snapshot(), "shared-memory");
		// Gaining an alias for the same measurement is not a pairing change.
		assert.equal(store.observe({ ...reading, value: 50, linkedKeys: [reading.key, link.gadget] }, { ...snapshot(), bindingRevision: 2 }, "shared-memory"), undefined);
		assert.equal(store.get(reading.key)?.min, 40);
		// The saved key standing for another measurement is.
		assert.equal(store.observe({ ...reading, value: 55, aliasOf: "f0009999:0:1000009" }, { ...snapshot(), bindingRevision: 3 }, "shared-memory"), "binding");
		assert.equal(store.get(reading.key)?.min, 55);
		assert.equal(store.observe({ ...reading, value: 70, type: 5, aliasOf: "f0009999:0:1000009" }, { ...snapshot(), bindingRevision: 3 }, "shared-memory"), "type");
		assert.equal(store.get(reading.key)?.min, 70);
	});
});

describe("measurement truth through production renderers", () => {
	// A member's name is an own, non-empty string under the key it shows as,
	// else under a confirmed alias, trimmed; the diagnostics count only such
	// names (external review MS07 kept each of these).
	it("a dial draws a member's name from its alias when its own entry is not a name", () => {
		const linked: Reading = { ...reading, linkedKeys: [link.sharedMemory, link.gadget] };
		const status = { state: "ok", source: "shared-memory", snapshot: snapshot(linked) } as const;
		const face = (rotationNames: unknown): string => composeDialSvg({ settings: { readingKey: linked.key, rotationNames }, stats: new SessionStatsStore(), statMode: "current", overlay: null, pinned: false, cyclePaused: false } as unknown as Parameters<typeof composeDialSvg>[0], status);
		assert.match(face({ [link.sharedMemory]: 5, [link.gadget]: "  Named  " }), />Named</);
		assert.match(face({ [link.sharedMemory]: "  Own  ", [link.gadget]: "Named" }), />Own</);
		assert.match(face({ [link.sharedMemory]: " ", [link.gadget]: 7 }), />Temperature</);
		assert.match(face(JSON.parse(`{"__proto__":"x","${link.sharedMemory}":"Kept"}`)), />Kept</);
		const action = Object.create(SensorDialAction.prototype) as { instances: Map<string, unknown>; hidden: Map<string, unknown>; diagnostics(): { visible: Array<{ rotationNames: number }> } };
		action.instances = new Map([["ctx", { settings: { readingKey: linked.key, rotationNames: { a: 5, b: "  Named  ", c: " ", d: "Two" } }, stats: new SessionStatsStore(), statMode: "current", cyclePaused: false, pinned: false, deviceId: "d" }]]);
		action.hidden = new Map();
		assert.equal(action.diagnostics().visible[0]?.rotationNames, 2);
	});

	it("a dial's AVG stays the session average when finite samples overflow the sum (external review AX64)", () => {
		const huge: Reading = { ...reading, unit: "W", value: 1e308, valueMin: 0, valueMax: 1e308, valueAvg: 1 };
		const status = { state: "ok", source: "shared-memory", snapshot: snapshot(huge) } as const;
		const stats = new SessionStatsStore();
		for (let i = 0; i < 3; i++) stats.sample(huge.key, 1e308);
		const valueText = (statMode: "avg" | "max"): string | undefined => composeDialSvg({ settings: { readingKey: huge.key }, stats, statMode, overlay: null, pinned: false, cyclePaused: false } as unknown as Parameters<typeof composeDialSvg>[0], status).match(/>([^<]+)</g)?.[1];
		assert.ok(valueText("max") !== undefined);
		assert.equal(valueText("avg"), valueText("max"), "every sample was 1e308, so AVG draws what MAX draws");
	});

	it("45 to 65 to 50 Gadget values stay unavailable under every historical key/detail layout", () => {
		const config = loadThemes();
		const ctx: DetailFaceContext = { config, deckThemeId: config.defaultTheme, typeAccents: false, measure: { decimals: "auto", fahrenheit: false, dataUnits: "decimal" }, text: effectiveTextFor({}) };
		for (const value of [45, 65, 50]) {
			const readings = Array.from({ length: 4 }, (_, i): Reading => ({ ...reading, key: `g:Source:Reading ${i}`, label: `Reading ${i}`, value, valueMin: value, valueMax: value, valueAvg: value, statistics: "unavailable" }));
			const keys = readings.map((r) => r.key);
			const sourceSnapshot = { ...snapshot(), readings, byKey: new Map(readings.map((r) => [r.key, r])) };
			const status = { state: "ok", source: "gadget", snapshot: sourceSnapshot } as const;
			const state: DeviceDetailState = { deviceId: "test", pageSize: 4, density: 1, tilePlan: [], primaryKey: keys[0]!, groupSettings: {}, presentation: {}, group: { mode: "source", primaryKey: keys[0]!, title: "Source", keys }, offset: 0, statModes: new Map(), surfaceCount: 1, pending: false, dispatchedAt: 0, openerCell: null, mirrorSlotIndex: null };
			for (const mode of ["min", "max", "avg"] as const) {
				for (const [index, keyLayout] of ["single", "dual", "triple", "quad"].entries()) {
					const settings: ReadingSettings = { readingKey: keys[0], secondaryReadingKey: keys[1], quadReadingKey3: keys[2], quadReadingKey4: keys[3], keyLayout, statMode: mode, displayMode: "none" };
					for (const svg of [compose(settings, status), composeChunkFace(state, keys.slice(0, index + 1), mode, status, ctx)]) {
						assert.match(svg, />N\/A</, `${keyLayout} ${mode}`);
						assert.doesNotMatch(svg, />(?:45|65|50)(?:\.0)?</, `${keyLayout} must not label current as history`);
					}
				}
			}
			assert.match(compose({ readingKey: keys[0], statMode: "current", displayMode: "none" }, status), new RegExp(`>${value}(?:\\.0)?<`));
		}
	});
	it("dial native-unit and backend resets are explained on all three views", () => {
		type DialState = InstanceState;
		type DialSeam = { sampleStats(state: DialState, snapshot: SensorSnapshot, source: string): void };
		// Exercise the production sampling and overlay methods without opening
		// a poller or registering live SDK listeners.
		const action = Object.create(SensorDialAction.prototype) as DialSeam;
		for (const dialView of ["single", "overview", "tworow"]) {
			const state: DialState = { settings: { readingKey: reading.key, dialView }, stats: new SessionStatsStore(), statMode: "min", lastFeedback: "", nextCycleAt: null, cyclePaused: false, pinned: false, gesture: IDLE_GESTURE, overlay: null, overlayTimer: null, deviceId: "test", pendingAlertUnitStamp: false };
			try {
				const celsius = { ...reading, value: 45 };
				action.sampleStats(state, snapshot(celsius), "shared-memory");
				const fahrenheit = { ...reading, value: 113, unit: "°F" };
				const next = snapshot(fahrenheit, 2);
				action.sampleStats(state, next, "shared-memory");
				const svg = composeDialSvg(state, { state: "ok", source: "shared-memory", snapshot: next });
				assert.match(svg, /stats reset: units changed/);
				assert.match(svg, />113(?:\.0)?(?: °F)?</);
				assert.doesNotMatch(svg, />45(?:\.0)?(?: °F)?</);
				action.sampleStats(state, next, "gadget");
				assert.match(composeDialSvg(state, { state: "ok", source: "gadget", snapshot: next }), /stats reset: source changed/);
			} finally {
				if (state.overlayTimer !== null) clearTimeout(state.overlayTimer);
			}
		}
	});
	// The two-row view draws each row's trend from the poller's series: each
	// tick subscribes exactly the rows on screen, and nothing for the other
	// views or for a selection the snapshot lacks (external review MS05).
	it("the two-row view subscribes the series of exactly the rows it shows", () => {
		const set = ["fixture:0:1", "fixture:0:2", "fixture:0:3"];
		const rows = set.map((key, i) => ({ ...reading, key, id: i + 1, label: `Row ${i + 1}` }));
		const shown: SensorSnapshot = { pollTime: 1, valueRevision: 1, version: 1, revision: 0, sensors: [{ index: 0, id: 1, instance: 0, name: "GPU" }], readings: rows, byKey: new Map(rows.map((r) => [r.key, r])) };
		const action = Object.create(SensorDialAction.prototype) as { syncRowSeries(state: InstanceState, snapshot: SensorSnapshot): void };
		const subscribed: string[] = [];
		const subscribe = mock.method(poller, "subscribeSeries", (key: string) => void subscribed.push(key));
		try {
			const cases: Array<[InstanceState["settings"], string[]]> = [
				[{ dialView: "tworow", readingKey: set[0], rotationKeys: set }, [set[0]!, set[1]!]],
				[{ dialView: "tworow", readingKey: set[2], rotationKeys: set }, [set[1]!, set[2]!]],
				[{ dialView: "tworow", readingKey: set[1], rotationKeys: ["gone:0:9"] }, [set[1]!]],
				[{ dialView: "tworow", readingKey: "gone:0:9", rotationKeys: set }, []],
				[{ dialView: "tworow", rotationKeys: set }, []],
				[{ dialView: "overview", readingKey: set[0], rotationKeys: set }, []],
				[{ readingKey: set[0], rotationKeys: set }, []]
			];
			for (const [settings, expected] of cases) {
				subscribed.length = 0;
				action.syncRowSeries({ settings } as InstanceState, shown);
				assert.deepEqual(subscribed, expected, JSON.stringify(settings));
			}
		} finally {
			subscribe.mock.restore();
		}
	});
});

describe("a held key keeps the document it was pressed under (external review AX27)", () => {
	type Handle = { id: string; device: { id: string; name: string }; isKey(): boolean };
	type KeyBoundary = {
		instances: Map<string, { settings: ReadingSettings; subscribedKey?: string; lastSvg: string }>;
		presses: PressEngine;
		renderAll(): void;
		pushPanelPreview(): void;
		openDetails(id: string): Promise<void>;
		cycleStat(id: string): Promise<void>;
		detailNavigator: { leave(deviceId: string): Promise<void>; stateFor(deviceId: string): undefined };
		snoozeTaps: Set<string>;
		onKeyDown(ev: { action: Handle; payload: { settings: ReadingSettings; isInMultiAction: boolean } }): Promise<void>;
		onKeyUp(ev: { action: Handle; payload: { settings: ReadingSettings; isInMultiAction: boolean } }): void;
		onDidReceiveSettings(ev: { action: Handle; payload: { settings: ReadingSettings } }): void;
		onWillAppear(ev: { action: Handle; payload: { settings: ReadingSettings } }): void;
	};
	const initial: ReadingSettings = { readingKey: "a:0:1", pressBehavior: "tap-cycle-hold-details" };
	const changes: Record<string, ReadingSettings> = {
		reading: { ...initial, readingKey: "b:0:1" },
		behavior: { ...initial, pressBehavior: "cycle-stat" },
		detail: { ...initial, detailMode: "custom", detailKeys: ["c:0:1"] } as ReadingSettings,
		echo: { ...initial },
		// The same document with its keys in another order (the app sorts).
		reordered: { pressBehavior: "tap-cycle-hold-details", readingKey: "a:0:1" }
	};
	function fixture() {
		const action = Object.create(SensorReadingAction.prototype) as KeyBoundary;
		action.instances = new Map([["ctx", { settings: initial, subscribedKey: initial.readingKey, lastSvg: "" }]]);
		action.renderAll = () => {};
		action.pushPanelPreview = () => {};
		const outcomes: Array<{ outcome: string; readingKey: unknown }> = [];
		const record = (outcome: string) => async (id: string): Promise<void> => void outcomes.push({ outcome, readingKey: action.instances.get(id)?.settings.readingKey });
		action.openDetails = record("hold");
		action.cycleStat = record("tap");
		// No detail session anywhere: an appear records none (detailScope).
		action.detailNavigator = { leave: async () => void outcomes.push({ outcome: "back", readingKey: action.instances.get("ctx")?.settings.readingKey }), stateFor: () => undefined };
		// The production dispatch, with the hold timer under the test's hand.
		const timers = new Map<number, () => void>();
		let next = 0;
		action.presses = new PressEngine((id, outcome) => void (outcome === "hold" ? action.openDetails(id) : action.cycleStat(id)), 500, {
			setTimer: (fn) => {
				timers.set(++next, fn);
				return next as unknown as ReturnType<typeof setTimeout>;
			},
			clearTimer: (h) => void timers.delete(h as unknown as number)
		});
		// The snooze bookkeeping the constructor makes; none of these
		// settings names a snooze.
		action.snoozeTaps = new Set();
		const handle: Handle = { id: "ctx", device: { id: "dev", name: "fixture" }, isKey: () => true };
		const press = { action: handle, payload: { settings: initial, isInMultiAction: false } };
		const hold = (): void => {
			for (const fn of [...timers.values()]) fn();
		};
		return { action, outcomes, handle, press, hold };
	}
	for (const route of ["settings", "replayed appear"] as const) {
		for (const [name, settings] of Object.entries(changes)) {
			for (const end of ["tap", "hold"] as const) {
				const keeps = route === "settings" && (name === "echo" || name === "reordered");
				it(`${route}, ${name}: a ${end} ${keeps ? "still resolves" : "is consumed"}`, async () => {
					const getStatus = mock.method(poller, "getStatus", (): PollerStatus => ({ state: "unavailable", reason: "not-running", message: "fixture" }));
					const subscribe = mock.method(poller, "subscribeSeries", () => {});
					try {
						const f = fixture();
						await f.action.onKeyDown(f.press);
						if (route === "settings") f.action.onDidReceiveSettings({ action: f.handle, payload: { settings } });
						else f.action.onWillAppear({ action: f.handle, payload: { settings } });
						if (end === "hold") f.hold();
						else f.action.onKeyUp(f.press);
						if (keeps) {
							assert.deepEqual(f.outcomes, [{ outcome: end, readingKey: "a:0:1" }]);
							return;
						}
						assert.equal(f.outcomes.length, 0, "nothing runs under the replacement settings");
						f.action.onKeyUp(f.press);
						await f.action.onKeyDown(f.press);
						f.action.onKeyUp(f.press);
						assert.equal(f.outcomes.length, 1, "the next press runs once, under the new settings");
						assert.equal(f.outcomes[0]?.readingKey, settings.readingKey);
					} finally {
						getStatus.mock.restore();
						subscribe.mock.restore();
					}
				});
			}
		}
	}
	// A repeated down (replayed events) belongs to the press already held,
	// consumed or not: it must not act under the replacement settings, nor
	// arm a second hold (external review AX67).
	const repeated: Record<string, ReadingSettings> = { reading: { ...initial, readingKey: "b:0:1" }, behavior: { ...initial, pressBehavior: "cycle-stat" }, back: { ...initial, detailRole: "back" } as ReadingSettings, echo: { ...initial } };
	for (const route of ["settings", "replayed appear"] as const) {
		for (const [name, settings] of Object.entries(repeated)) {
			for (const repeats of [1, 2]) {
				const keeps = route === "settings" && name === "echo";
				it(`${route}, ${name}, ${repeats} repeated down(s): ${keeps ? "the press still resolves once" : "nothing runs until a new press"}`, async () => {
					const getStatus = mock.method(poller, "getStatus", (): PollerStatus => ({ state: "unavailable", reason: "not-running", message: "fixture" }));
					const subscribe = mock.method(poller, "subscribeSeries", () => {});
					try {
						const f = fixture();
						await f.action.onKeyDown(f.press);
						if (route === "settings") f.action.onDidReceiveSettings({ action: f.handle, payload: { settings } });
						else f.action.onWillAppear({ action: f.handle, payload: { settings } });
						for (let i = 0; i < repeats; i++) await f.action.onKeyDown(f.press);
						f.action.onKeyUp(f.press);
						if (keeps) {
							assert.deepEqual(f.outcomes, [{ outcome: "tap", readingKey: "a:0:1" }]);
							return;
						}
						assert.deepEqual(f.outcomes, [], "nothing runs under the replacement settings");
						await f.action.onKeyDown(f.press);
						f.hold();
						f.action.onKeyUp(f.press);
						assert.equal(f.outcomes.length, 1, "the next press runs once, under the new settings");
					} finally {
						getStatus.mock.restore();
						subscribe.mock.restore();
					}
				});
			}
		}
	}
	it("a down repeated after the hold fired cannot fire a second hold", async () => {
		const getStatus = mock.method(poller, "getStatus", (): PollerStatus => ({ state: "unavailable", reason: "not-running", message: "fixture" }));
		try {
			const f = fixture();
			await f.action.onKeyDown(f.press);
			f.hold();
			await f.action.onKeyDown(f.press);
			f.hold();
			f.action.onKeyUp(f.press);
			assert.deepEqual(f.outcomes, [{ outcome: "hold", readingKey: "a:0:1" }]);
		} finally {
			getStatus.mock.restore();
		}
	});
});

describe("dial settings edge cases through the production action", () => {
	type Writes = Array<Record<string, unknown>>;
	type DialBoundary = {
		instances: Map<string, InstanceState>;
		hidden: Map<string, { at: number; state: InstanceState }>;
		renderAll(): void;
		pushPanelPreview(): void;
		pushTriggerDescriptions(): void;
		onDidReceiveSettings(ev: unknown): void;
		onWillAppear(ev: unknown): void;
		onWillDisappear(ev: unknown): void;
		traceLifecycle(): void;
		onPollerTick(status: PollerStatus): void;
		autoCycle(status: PollerStatus, now: number): void;
	};
	const temp: Reading = { ...reading, key: "a:0:1", id: 1, unit: "°C" };
	const fan: Reading = { ...reading, key: "a:0:2", id: 2, unit: "RPM", value: 900 };
	const live: PollerStatus = { state: "ok", source: "shared-memory", snapshot: { ...snapshot(temp), readings: [temp, fan], byKey: new Map([[temp.key, temp], [fan.key, fan]]) } };
	const away: PollerStatus = { state: "unavailable", reason: "not-running", message: "fixture" };
	function dial(settings: InstanceState["settings"]) {
		const state: InstanceState = { settings, stats: new SessionStatsStore(), statMode: "current", lastFeedback: "", nextCycleAt: null, cyclePaused: false, pinned: false, gesture: IDLE_GESTURE, overlay: null, overlayTimer: null, deviceId: "fixture", pendingAlertUnitStamp: false };
		const action = Object.create(SensorDialAction.prototype) as DialBoundary;
		action.instances = new Map([["d", state]]);
		action.hidden = new Map();
		action.renderAll = () => {};
		action.pushPanelPreview = () => {};
		action.pushTriggerDescriptions = () => {};
		action.traceLifecycle = () => {};
		const writes: Writes = [];
		const handle = { id: "d", device: { id: "fixture", name: "Fixture" }, coordinates: { column: 0, row: 0 }, isDial: () => true, setFeedback: () => Promise.resolve(), setSettings: async (s: Record<string, unknown>): Promise<void> => void writes.push({ ...s }) };
		Object.defineProperty(action, "actions", { get: () => (action.instances.has("d") ? [handle] : []) });
		const receive = (next: InstanceState["settings"]): void => action.onDidReceiveSettings({ action: handle, payload: { settings: next } });
		return { action, state, writes, receive, handle };
	}

	it("a threshold edit made while data is away stamps the unit of the reading it was typed for (AX28)", () => {
		let status: PollerStatus = away;
		const getStatus = mock.method(poller, "getStatus", () => status);
		try {
			const f = dial({ readingKey: temp.key, warnValue: "50", alertUnit: "°C" });
			f.receive({ ...f.state.settings, warnValue: "60" });
			assert.equal(f.state.settings.alertUnit, undefined, "the old anchor is cleared at once");
			f.receive({ ...f.state.settings, readingKey: fan.key });
			status = live;
			f.action.onPollerTick(live);
			assert.equal(f.state.settings.alertUnit, "°C", "the temperature threshold never becomes an RPM one");
			assert.equal(f.writes.at(-1)?.alertUnit, "°C");
			assert.equal(f.state.pendingAlertUnitStamp, false);
			// With no reading chosen yet, the first one chosen anchors it.
			status = away;
			const g = dial({ warnValue: "" });
			g.receive({ warnValue: "70" });
			g.receive({ ...g.state.settings, readingKey: fan.key });
			status = live;
			g.action.onPollerTick(live);
			assert.equal(g.state.settings.alertUnit, "RPM");
		} finally {
			getStatus.mock.restore();
		}
	});

	it("a threshold typed while the dial showed its reading missing is anchored by the next reading chosen (AX28)", () => {
		const getStatus = mock.method(poller, "getStatus", () => live);
		try {
			const f = dial({ readingKey: "gone:0:9", warnValue: "" });
			f.receive({ ...f.state.settings, warnValue: "2000" });
			f.receive({ ...f.state.settings, readingKey: fan.key });
			f.action.onPollerTick(live);
			assert.equal(f.state.settings.alertUnit, "RPM");
		} finally {
			getStatus.mock.restore();
		}
	});

	it("the anchor survives the dial leaving and returning before data does (AX28)", () => {
		let status: PollerStatus = away;
		const getStatus = mock.method(poller, "getStatus", () => status);
		const retain = mock.method(poller, "retain", () => {});
		const release = mock.method(poller, "release", () => {});
		try {
			const f = dial({ readingKey: temp.key, warnValue: "50", alertUnit: "°C" });
			f.receive({ ...f.state.settings, warnValue: "60" });
			f.receive({ ...f.state.settings, readingKey: fan.key });
			const stored = f.state.settings;
			f.action.onWillDisappear({ action: f.handle });
			f.action.onWillAppear({ action: f.handle, payload: { settings: stored } });
			status = live;
			f.action.onPollerTick(live);
			assert.equal(f.action.instances.get("d")?.settings.alertUnit, "°C");
		} finally {
			getStatus.mock.restore();
			retain.mock.restore();
			release.mock.restore();
		}
	});

	it("an auto-cycle move keeps the outgoing reading's sample for that tick (MS02)", () => {
		let mono = 10_000;
		const perfNow = mock.method(performance, "now", () => mono);
		const at = (value: number, pollTime: number): PollerStatus => {
			const t = { ...temp, value };
			return { state: "ok", source: "shared-memory", snapshot: { ...snapshot(t, pollTime), readings: [t, fan], byKey: new Map([[t.key, t], [fan.key, fan]]) } };
		};
		let status = at(40, 1);
		const getStatus = mock.method(poller, "getStatus", () => status);
		try {
			const f = dial({ readingKey: temp.key, autoCycleMs: "5000" }); // single view, no rotation set
			delete (f.action as { renderAll?: unknown }).renderAll; // the production render samples
			f.action.onPollerTick(status);
			mono += 6000;
			status = at(50, 2);
			f.action.onPollerTick(status);
			assert.deepEqual(f.writes.map((w) => w.readingKey), [fan.key], "the dial moved on this tick");
			assert.deepEqual(f.state.stats.get(temp.key), { min: 40, max: 50, sum: 90, count: 2 }, "the move tick's value still counts for the reading it left");
		} finally {
			perfNow.mock.restore();
			getStatus.mock.restore();
		}
	});

	it("a reading saved as __proto__ shows its own name on the dial (AX35)", () => {
		applyGlobalThemeSettings({ theme: "void" });
		const r: Reading = { ...reading, key: "__proto__", label: "HWiNFO label" };
		const status: PollerStatus = { state: "ok", source: "shared-memory", snapshot: { ...snapshot(r), readings: [r], byKey: new Map([[r.key, r]]) } };
		const settings = JSON.parse('{"readingKey":"__proto__","rotationNames":{"__proto__":"Named here"}}') as InstanceState["settings"];
		const state = { settings, stats: new SessionStatsStore(), statMode: "current", overlay: null, pinned: false, cyclePaused: false } as unknown as InstanceState;
		const svg = composeDialSvg(state, status);
		assert.ok(svg.includes("Named here") && !svg.includes("HWiNFO label"), svg.slice(0, 400));
	});

	it("auto cycle reads only a string or number; anything else is off and never throws (AX31)", () => {
		const cases: Array<[unknown, boolean]> = [[true, false], [[5000], false], [{ toString: 7, valueOf: 8 }, false], [false, false], ["off", false], ["", false], ["5000", true], [5000, true]];
		for (const [raw, moves] of cases) {
			const f = dial({ readingKey: temp.key, rotationKeys: [temp.key, fan.key], autoCycleMs: raw as string });
			assert.doesNotThrow(() => {
				for (const t of [100, 5100, 10100]) f.action.autoCycle(live, t);
			}, JSON.stringify(raw));
			assert.deepEqual(f.writes.map((w) => w.readingKey), moves ? [fan.key] : [], JSON.stringify(raw));
		}
	});

	it("a hidden dial's remembered state lasts 30 minutes of elapsed time, whatever the wall clock does", () => {
		let wall = 100_000_000;
		let mono = 10_000;
		const dateNow = mock.method(Date, "now", () => wall);
		const perfNow = mock.method(performance, "now", () => mono);
		const getStatus = mock.method(poller, "getStatus", () => away);
		const retain = mock.method(poller, "retain", () => {});
		const release = mock.method(poller, "release", () => {});
		try {
			const f = dial({ readingKey: temp.key });
			f.state.pinned = true;
			const back = (): boolean | undefined => {
				f.action.onWillAppear({ action: f.handle, payload: { settings: f.state.settings } });
				return f.action.instances.get("d")?.pinned;
			};
			f.action.onWillDisappear({ action: f.handle });
			wall += 31 * 60_000;
			mono += 2000;
			assert.equal(back(), true, "2 s away keeps the pin although the wall clock jumped 31 minutes");
			f.action.onWillDisappear({ action: f.handle });
			wall -= 2 * 3_600_000;
			mono += 40 * 60_000;
			assert.equal(back(), false, "40 minutes away forgets it although the wall clock went back");
		} finally {
			dateNow.mock.restore();
			perfNow.mock.restore();
			getStatus.mock.restore();
			retain.mock.restore();
			release.mock.restore();
		}
	});

	it("a wall-clock correction neither hurries nor stalls the interval (AX43)", () => {
		for (const jump of [-3_600_000, 0, 3_600_000]) {
			let wall = 100_000_000;
			let mono = 10_000;
			const dateNow = mock.method(Date, "now", () => wall);
			const perfNow = mock.method(performance, "now", () => mono);
			const getStatus = mock.method(poller, "getStatus", () => live);
			try {
				const f = dial({ readingKey: temp.key, rotationKeys: [temp.key, fan.key], autoCycleMs: "5000" });
				f.action.onPollerTick(live);
				wall += jump + 1000;
				mono += 1000;
				f.action.onPollerTick(live);
				assert.equal(f.writes.length, 0, `${jump}: nothing moves 1 s in`);
				wall += 5000;
				mono += 5000;
				f.action.onPollerTick(live);
				assert.deepEqual(f.writes.map((w) => w.readingKey), [fan.key], `${jump}: one move once 5 s have passed`);
			} finally {
				dateNow.mock.restore();
				perfNow.mock.restore();
				getStatus.mock.restore();
			}
		}
	});
});
