// A reading shown in place of one HWiNFO no longer lists (the shared
// readingStandIns list, src/hwinfo/stand-ins.ts): the row rules, the one-way
// one-hop decision, what a key saved under either reading then resolves to,
// and the row-scoped edit an explicit press commits.
//
// Expected values are the design's: a repeated `from` voids its rows, `to`
// may repeat, the reading shown is never touched, each missing reading gets
// its own entry that names only itself and the reading shown, and the old
// reading's recorded run is never drawn on the new line.
import assert from "node:assert/strict";
import { describe, it, mock } from "node:test";

import { composeDialSvg, type TimelineSource } from "../src/actions/sensor-dial";
import { compose } from "../src/actions/sensor-reading";
import { parseAlertConfig, readingRuleOf } from "../src/alerts/rules";
import { resolveDetailGroup } from "../src/detail/detail-group";
import { HistoryStore } from "../src/history/store";
import { applyReadingLinks } from "../src/hwinfo/reading-links";
import { applyStandIns, parseStandIns, planStandInEdit, resolveStandIn, runKeysOf, STAND_INS_MAX, standInRows, standInsSignature, type ReadingStandIn, type StandInFacts } from "../src/hwinfo/stand-ins";
import { SensorType, type Reading, type SensorSnapshot } from "../src/hwinfo/types";
import { poller, type PollerStatus } from "../src/poller";
import { groupReadings, overviewWindow, rotationReadings, stepGroup, stepReading, stepSensorSource, withSelection } from "../src/rotation";
import { SessionStatsStore } from "../src/stats";
import { paneSeriesInputs } from "../src/strip/frame";
import { stripConfigOf } from "../src/strip/settings";
import { readingFormatEntryOf } from "../src/ui/reading-format";

/** The old card's GPU Temperature, GPU Hot Spot and fan, the new card's GPU
 * Temperature and fan, and a Gadget row of the new temperature. */
const OLD_TEMP = "e0001000:0:1000000";
const OLD_HOT = "e0001000:0:1000002";
const OLD_FAN = "e0001000:0:3000000";
const NEW_TEMP = "e0002000:0:1000000";
const NEW_FAN = "e0002000:0:3000000";
const THIRD = "e0003000:0:1000000";
const G_NEW = "g:GPU new card:GPU Temperature";

function rd(key: string, label: string, value: number, type = SensorType.Temperature, unit = "°C"): Reading {
	return { key, type, sensorIndex: 0, id: 1, label, unit, value, valueMin: value, valueMax: value, valueAvg: value };
}
function snap(...readings: Reading[]): SensorSnapshot {
	return { pollTime: 1, version: 1, revision: 1, sensors: [{ index: 0, id: 0xe0002000, instance: 0, name: "GPU [#0]: new card" }], readings, byKey: new Map(readings.map((r) => [r.key, r])) };
}
const row = (from: string, to: string, unit = "°C", sensorType: number = SensorType.Temperature): ReadingStandIn => ({ from, to, unit, sensorType });
const verdicts = (raw: unknown): string => standInRows(raw).map((r) => r.verdict).join(",");

describe("the stored rows", () => {
	it("a well-formed row is valid, whatever else it carries", () => {
		assert.deepEqual(parseStandIns([{ ...row(OLD_TEMP, NEW_TEMP), note: "from a later version" }]), [row(OLD_TEMP, NEW_TEMP)]);
	});

	it("a repeated from voids those rows and no other; to may repeat", () => {
		assert.equal(verdicts([row(OLD_TEMP, NEW_TEMP), row(OLD_TEMP, THIRD), row(OLD_HOT, NEW_TEMP)]), "conflict,conflict,valid");
		assert.equal(verdicts([row(OLD_TEMP, NEW_TEMP), row(OLD_HOT, NEW_TEMP)]), "valid,valid", "two missing readings may show one reading");
	});

	it("a row that names one reading twice, a Gadget key, a calculated reading or a bad unit or type is malformed", () => {
		const bad: unknown[] = [
			row(OLD_TEMP, OLD_TEMP),
			row(OLD_TEMP, G_NEW),
			row(G_NEW, NEW_TEMP),
			row("calc:AAAAAAAAAAAAAAAAAAAAAA", NEW_TEMP),
			row(OLD_TEMP, "calc:AAAAAAAAAAAAAAAAAAAAAA"),
			{ from: OLD_TEMP, to: NEW_TEMP, unit: "x".repeat(33), sensorType: 1 },
			{ from: OLD_TEMP, to: NEW_TEMP, unit: "°C", sensorType: 9 },
			{ from: OLD_TEMP, to: NEW_TEMP, unit: "°C" },
			null,
			"e0001000:0:1000000",
			[row(OLD_TEMP, NEW_TEMP)]
		];
		for (const item of bad) assert.equal(verdicts([item]), "malformed", JSON.stringify(item));
		// A malformed row never voids a good one that shares its from.
		assert.equal(verdicts([{ from: OLD_TEMP, to: NEW_TEMP }, row(OLD_TEMP, NEW_TEMP)]), "malformed,valid");
	});

	it("more than 128 rows turns the list off; 128 is the most it holds", () => {
		const many = (n: number): ReadingStandIn[] => Array.from({ length: n }, (_unused, i) => row(`e0001000:0:${(0x1000000 + i).toString(16)}`, NEW_TEMP));
		assert.equal(STAND_INS_MAX, 128);
		assert.equal(parseStandIns(many(128)).length, 128);
		assert.equal(parseStandIns(many(129)).length, 0);
		assert.ok(standInRows(many(129)).every((r) => r.verdict === "cap"));
	});

	it("a value that is not a list has no rows", () => {
		for (const raw of [undefined, null, {}, "x", 4]) assert.deepEqual(standInRows(raw), []);
	});

	it("the signature is the meaning: stored order does not change it, a changed row does", () => {
		const a = row(OLD_TEMP, NEW_TEMP);
		const b = row(OLD_HOT, NEW_TEMP);
		assert.equal(standInsSignature([a, b]), standInsSignature([b, a]));
		assert.notEqual(standInsSignature([a]), standInsSignature([row(OLD_TEMP, THIRD)]));
		assert.notEqual(standInsSignature([a]), standInsSignature([]));
	});
});

describe("what a saved key resolves to", () => {
	const now = snap(rd(NEW_TEMP, "GPU Temperature", 44), rd(NEW_FAN, "GPU Fan", 1200, SensorType.Fan, "RPM"));

	it("with no row in force the very same snapshot comes back", () => {
		assert.equal(applyStandIns(now, []), now);
		// The reading it would replace is listed: the row rests.
		const back = snap(rd(OLD_TEMP, "GPU Temperature", 39.8), rd(NEW_TEMP, "GPU Temperature", 44));
		assert.equal(applyStandIns(back, [row(OLD_TEMP, NEW_TEMP)]), back);
		// The reading to show is not listed: the row waits.
		assert.equal(applyStandIns(now, [row(OLD_TEMP, THIRD)]), now);
		// Control: a row in force does derive a new view.
		assert.notEqual(applyStandIns(now, [row(OLD_TEMP, NEW_TEMP)]), now);
	});

	it("the missing key gets the reading shown, under its own key, and the reading shown is not touched", () => {
		const view = applyStandIns(now, [row(OLD_TEMP, NEW_TEMP)]);
		const entry = view.byKey.get(OLD_TEMP);
		assert.deepEqual(entry, { ...rd(NEW_TEMP, "GPU Temperature", 44), key: OLD_TEMP, aliasOf: NEW_TEMP, linkedKeys: [NEW_TEMP, OLD_TEMP], standIn: [NEW_TEMP] });
		assert.equal(view.byKey.get(NEW_TEMP), now.byKey.get(NEW_TEMP), "a key saved under the reading shown reads the provider's own entry");
		assert.equal(view.byKey.get(NEW_TEMP)?.linkedKeys, undefined);
		assert.equal(view.readings, now.readings, "the list of readings HWiNFO publishes does not grow");
		assert.equal(now.byKey.has(OLD_TEMP), false, "the view it was derived from is not modified");
	});

	it("one way: the reading shown gone and the missing one back leaves a key saved under the reading shown missing", () => {
		const swapped = snap(rd(OLD_TEMP, "GPU Temperature", 39.8));
		const view = applyStandIns(swapped, [row(OLD_TEMP, NEW_TEMP)]);
		assert.equal(view.byKey.has(NEW_TEMP), false);
		assert.equal(view.byKey.get(OLD_TEMP)?.value, 39.8);
		assert.equal(view.byKey.get(OLD_TEMP)?.standIn, undefined);
	});

	it("one hop: A to B and B to C leaves A missing while only C is listed", () => {
		const onlyC = snap(rd(THIRD, "GPU Temperature", 51));
		const view = applyStandIns(onlyC, [row(OLD_TEMP, NEW_TEMP), row(NEW_TEMP, THIRD)]);
		assert.equal(view.byKey.get(NEW_TEMP)?.value, 51, "B shows C");
		assert.equal(view.byKey.has(OLD_TEMP), false, "A does not follow B to C");
		// Whatever order the rows are stored in.
		assert.equal(applyStandIns(onlyC, [row(NEW_TEMP, THIRD), row(OLD_TEMP, NEW_TEMP)]).byKey.has(OLD_TEMP), false);
	});

	it("the missing reading back shows its own value again, with the row still stored", () => {
		const both = snap(rd(OLD_TEMP, "GPU Temperature", 39.8), rd(NEW_TEMP, "GPU Temperature", 44));
		assert.equal(applyStandIns(both, [row(OLD_TEMP, NEW_TEMP)]).byKey.get(OLD_TEMP)?.value, 39.8);
		assert.deepEqual(resolveStandIn(both, row(OLD_TEMP, NEW_TEMP)), { state: "resting" });
	});

	it("a reading shown that now reports another unit or type is not shown", () => {
		assert.equal(applyStandIns(now, [row(OLD_TEMP, NEW_TEMP, "%")]).byKey.has(OLD_TEMP), false);
		assert.equal(applyStandIns(now, [row(OLD_TEMP, NEW_TEMP, "°C", SensorType.Other)]).byKey.has(OLD_TEMP), false);
		assert.deepEqual(resolveStandIn(now, row(OLD_TEMP, NEW_TEMP, "%")), { state: "changed" });
		assert.deepEqual(resolveStandIn(now, row(OLD_TEMP, THIRD)), { state: "waiting" });
	});

	it("HWiNFO switched between °C and °F after the press: the replacement still shows, in the unit HWiNFO reports now", () => {
		const switched = snap(rd(NEW_TEMP, "GPU Temperature", 131, SensorType.Temperature, "°F"));
		const entry = applyStandIns(switched, [row(OLD_TEMP, NEW_TEMP, "°C")]).byKey.get(OLD_TEMP);
		assert.deepEqual([entry?.value, entry?.unit], [131, "°F"]);
		// And back: a press made while HWiNFO reported °F.
		assert.equal(applyStandIns(now, [row(OLD_TEMP, NEW_TEMP, "°F")]).byKey.get(OLD_TEMP)?.value, 44);
	});

	it("two missing readings on one reading each name only themselves: limits and formats stay apart", () => {
		const view = applyStandIns(now, [row(OLD_TEMP, NEW_TEMP), row(OLD_HOT, NEW_TEMP)]);
		const temp = view.byKey.get(OLD_TEMP) as Reading;
		const hot = view.byKey.get(OLD_HOT) as Reading;
		assert.deepEqual(temp.linkedKeys, [NEW_TEMP, OLD_TEMP]);
		assert.deepEqual(hot.linkedKeys, [NEW_TEMP, OLD_HOT]);
		// A key that shows the old temperature and keeps limits and a format
		// for the old hot spot only: neither applies to the temperature.
		const doc = { readingKey: OLD_TEMP, alertRules: { [OLD_HOT]: { warn: "95", crit: "100", unit: "°C" } }, readingFormats: { [OLD_HOT]: { decimals: "2" } } };
		assert.equal(readingRuleOf(parseAlertConfig(doc), temp), undefined);
		assert.equal(readingRuleOf(parseAlertConfig(doc), hot)?.key, OLD_HOT);
		assert.equal(readingFormatEntryOf(doc.readingFormats, temp), null);
		assert.equal(readingFormatEntryOf(doc.readingFormats, hot)?.key, OLD_HOT);
		// Control: one alias list for the whole group, as Reading links
		// build it, hands the temperature the hot spot's limits.
		const grouped: Reading = { ...temp, linkedKeys: [NEW_TEMP, OLD_TEMP, OLD_HOT] };
		assert.equal(readingRuleOf(parseAlertConfig(doc), grouped)?.key, OLD_HOT);
	});

	it("the reading shown brings its own link partners, and a linked Gadget reading is held to its unit only", () => {
		const link = [{ sharedMemory: NEW_TEMP, gadget: G_NEW, unit: "°C", sensorType: SensorType.Temperature }];
		// Shared Memory is the source: the Gadget key is the alias.
		const sm = applyStandIns(applyReadingLinks(now, link, 1), [row(OLD_TEMP, NEW_TEMP)]);
		assert.deepEqual(sm.byKey.get(OLD_TEMP)?.linkedKeys, [NEW_TEMP, OLD_TEMP, G_NEW]);
		assert.deepEqual(sm.byKey.get(OLD_TEMP)?.standIn, [NEW_TEMP, G_NEW]);
		assert.equal(sm.byKey.get(OLD_TEMP)?.aliasOf, NEW_TEMP);
		// Gadget is the source: the reading shown resolves through its link,
		// and Gadget's type is a guess from the unit (here: Other).
		const gadget = applyStandIns(applyReadingLinks(snap(rd(G_NEW, "GPU Temperature", 45, SensorType.Other)), link, 1), [row(OLD_TEMP, NEW_TEMP)]);
		assert.equal(gadget.byKey.get(OLD_TEMP)?.value, 45);
		assert.equal(gadget.byKey.get(OLD_TEMP)?.aliasOf, G_NEW);
		assert.deepEqual(gadget.byKey.get(OLD_TEMP)?.standIn, [NEW_TEMP, G_NEW]);
	});
});

describe("the saved key takes the place of the reading shown among its sensor's readings", () => {
	// The new card's readings in HWiNFO's order; the old temperature is gone.
	const FIRST = "e0002000:0:7000000";
	const view = applyStandIns(snap(rd(FIRST, "GPU Core Load", 12, SensorType.Usage, "%"), rd(NEW_TEMP, "GPU Temperature", 44), rd(NEW_FAN, "GPU Fan", 1200, SensorType.Fan, "RPM")), [row(OLD_TEMP, NEW_TEMP)]);

	it("a dial with no rotation set steps to the neighbours of the reading shown, and a multi-row view marks its row", () => {
		const list = rotationReadings(undefined, OLD_TEMP, view);
		assert.deepEqual(list.map((r) => [r.key, r.value]), [[FIRST, 12], [OLD_TEMP, 44], [NEW_FAN, 1200]]);
		assert.equal(stepReading(list, OLD_TEMP, 1)?.key, NEW_FAN);
		assert.equal(stepReading(list, OLD_TEMP, -1)?.key, FIRST);
		assert.deepEqual(overviewWindow(list, OLD_TEMP, 3).selectedIndex, 1);
		// A dial saved under the reading shown itself sees the provider's rows.
		assert.deepEqual(rotationReadings(undefined, NEW_TEMP, view).map((r) => r.key), [FIRST, NEW_TEMP, NEW_FAN]);
	});

	it("a rotation set steps on from the missing reading, wherever it lists the one shown", () => {
		const under = (set: string[]): string[] => rotationReadings(set, OLD_TEMP, view).map((r) => r.key);
		for (const set of [[NEW_TEMP, OLD_TEMP, NEW_FAN], [OLD_TEMP, NEW_TEMP, NEW_FAN], [NEW_TEMP, NEW_FAN]]) {
			assert.deepEqual(under(set), [OLD_TEMP, NEW_FAN], set.join());
			assert.equal(stepReading(rotationReadings(set, OLD_TEMP, view), OLD_TEMP, 1)?.key, NEW_FAN, set.join());
			assert.equal(overviewWindow(rotationReadings(set, OLD_TEMP, view), OLD_TEMP, 3).selectedIndex, 0, set.join());
		}
		assert.deepEqual(under([NEW_FAN, FIRST]), [NEW_FAN, FIRST], "a set without either is as it was");
		// A dial that shows another reading steps onto the one shown, under the key the set lists first.
		assert.equal(stepReading(rotationReadings([NEW_TEMP, OLD_TEMP, NEW_FAN], NEW_FAN, view), NEW_FAN, 1)?.key, NEW_TEMP);
	});

	it("a group jump and a jump between sources leave the reading shown, never onto it", () => {
		const groups = [{ name: "one", keys: [OLD_TEMP], ordinal: 1 }, { name: "two", keys: [NEW_TEMP, NEW_FAN], ordinal: 2 }];
		assert.equal(stepGroup(groups, OLD_TEMP, 1, view)?.key, NEW_FAN);
		assert.deepEqual(groupReadings([groups[1] as (typeof groups)[number]], OLD_TEMP, view).map((r) => r.key), [OLD_TEMP, NEW_FAN], "a group that lists the one shown holds the dial");
		const two = applyStandIns(snap(...view.readings, { ...rd(THIRD, "Water", 30), sensorIndex: 1 }), [row(OLD_TEMP, NEW_TEMP)]);
		assert.equal(stepSensorSource(withSelection(two.readings, OLD_TEMP, two), OLD_TEMP, 1)?.key, THIRD);
	});

	it("a key's detail page leaves the reading shown off its tiles: it is on the Back tile already", () => {
		assert.deepEqual(resolveDetailGroup(view, { readingKey: OLD_TEMP })?.keys, [FIRST, NEW_FAN]);
		assert.deepEqual(resolveDetailGroup(view, { readingKey: OLD_TEMP, detailMode: "filter", detailFilter: "*GPU*" })?.keys, [FIRST, NEW_FAN]);
		// A key saved under the reading shown, and one under a third reading.
		assert.deepEqual(resolveDetailGroup(view, { readingKey: NEW_TEMP })?.keys, [FIRST, NEW_FAN]);
		assert.deepEqual(resolveDetailGroup(view, { readingKey: FIRST })?.keys, [NEW_TEMP, NEW_FAN]);
	});
});

describe("history and sessions take the reading shown for a new measurement", () => {
	it("the old reading's run is not drawn on the new line", () => {
		let clock = 1_000;
		const store = new HistoryStore({ now: () => clock, log: () => undefined });
		store.setInterest("dial", [{ savedKey: OLD_TEMP, window: "1m" }]);
		const tick = (at: number, snapshot: SensorSnapshot): void => {
			clock = at;
			store.ingest({ kind: "ok", at, snapshot, source: "shared-memory", evidence: true, stampAdvanced: true, evidenceAgeMs: 0 });
		};
		for (let t = 2_000; t <= 20_000; t += 2_000) tick(t, snap(rd(OLD_TEMP, "GPU Temperature", 50)));
		// HWiNFO restarts with the new card, in the same plugin run.
		for (let t = 22_000; t <= 26_000; t += 2_000) tick(t, snap(rd(NEW_TEMP, "GPU Temperature", 70)));
		const shown = (): SensorSnapshot => applyStandIns(snap(rd(NEW_TEMP, "GPU Temperature", 70)), [row(OLD_TEMP, NEW_TEMP)]);
		store.realign(shown(), "shared-memory");
		for (let t = 28_000; t <= 40_000; t += 2_000) tick(t, shown());
		const entry = shown().byKey.get(OLD_TEMP) as Reading;
		const drawn = (keys: readonly string[] | undefined): { segments: number; values: number[]; hidden: number } => {
			const view = store.view(OLD_TEMP, "1m", 100, clock, keys);
			assert.ok(view !== undefined);
			return { segments: view.segments.length, values: [...new Set(Array.from(view.cols.last.subarray(0, view.cols.n)))], hidden: view.hidden.length };
		};
		assert.deepEqual(runKeysOf(entry), [NEW_TEMP]);
		assert.deepEqual(drawn(runKeysOf(entry)), { segments: 1, values: [70], hidden: 1 });
		// Control: the entry's whole key list, which names the old key too,
		// draws both devices as one line.
		assert.deepEqual(drawn(entry.linkedKeys), { segments: 2, values: [50, 70], hidden: 0 });
	});

	it("a key's Trend, a dial row's and a strip's line each ask for the runs of the reading shown, never the missing key's", () => {
		const status: PollerStatus = { state: "ok", snapshot: applyStandIns(snap(rd(NEW_TEMP, "GPU Temperature", 70), rd(THIRD, "Board Temperature", 31)), [row(OLD_TEMP, NEW_TEMP)]), source: "shared-memory" };
		const asked: (readonly string[] | undefined)[] = [];
		// A key with a Trend window.
		const view = mock.method(poller.history, "view", (_key: string, _window: string, _width: number, _now: number, keys?: readonly string[]) => void asked.push(keys));
		try {
			compose({ readingKey: OLD_TEMP, displayMode: "sparkline", historyWindow: "1m" }, status, false, 1_000);
		} finally {
			view.mock.restore();
		}
		// A two-row dial with a Trend window (one ask per visible row).
		const source: TimelineSource = (key, _window, _width, keys) => void (key === OLD_TEMP && asked.push(keys));
		composeDialSvg({ settings: { dialView: "tworow", readingKey: OLD_TEMP, rotationKeys: [OLD_TEMP, THIRD], dialHistoryWindow: "1m" }, stats: new SessionStatsStore(), statMode: "current", overlay: null, pinned: false, cyclePaused: false }, status, undefined, source);
		// A strip graph.
		paneSeriesInputs(stripConfigOf({ encoders: 4, panes: [{ style: "trend", series: [{ key: OLD_TEMP }] }] }), 4, 0, { status, now: 1_000_000, history: { view: (_key, _window, _width, _now, keys) => void asked.push(keys) } });
		assert.deepEqual(asked, [[NEW_TEMP], [NEW_TEMP], [NEW_TEMP]]);
	});

	it("a reading that stands alone, or one in a link, keeps the keys it had", () => {
		assert.equal(runKeysOf(rd(NEW_TEMP, "GPU Temperature", 44)), undefined);
		const linked: Reading = { ...rd(NEW_TEMP, "GPU Temperature", 44), linkedKeys: [NEW_TEMP, G_NEW] };
		assert.equal(runKeysOf(linked), linked.linkedKeys);
	});

	it("a session starts again when the saved key comes to show the other reading, and again when its own returns", () => {
		const stats = new SessionStatsStore();
		const old = snap(rd(OLD_TEMP, "GPU Temperature", 50));
		assert.equal(stats.observe(old.byKey.get(OLD_TEMP) as Reading, old, "shared-memory"), undefined);
		const shown = applyStandIns({ ...snap(rd(NEW_TEMP, "GPU Temperature", 70)), pollTime: 2 }, [row(OLD_TEMP, NEW_TEMP)]);
		assert.equal(stats.observe(shown.byKey.get(OLD_TEMP) as Reading, shown, "shared-memory"), "binding");
		assert.deepEqual(stats.get(OLD_TEMP), { min: 70, max: 70, sum: 70, count: 1 });
		const back = { ...snap(rd(OLD_TEMP, "GPU Temperature", 41), rd(NEW_TEMP, "GPU Temperature", 70)), pollTime: 3 };
		assert.equal(stats.observe(back.byKey.get(OLD_TEMP) as Reading, back, "shared-memory"), "binding");
		assert.deepEqual(stats.get(OLD_TEMP), { min: 41, max: 41, sum: 41, count: 1 });
	});
});

describe("the row-scoped edit of a press", () => {
	const listed = snap(rd(NEW_TEMP, "GPU Temperature", 44), rd(NEW_FAN, "GPU Fan", 1200, SensorType.Fan, "RPM"), rd(THIRD, "Board Temperature", 31));
	const facts = (over: Partial<StandInFacts> = {}): StandInFacts => ({ view: listed, seen: () => undefined, ...over });
	const set = (raw: unknown, from: string, to: string, live = facts()): ReturnType<typeof planStandInEdit> => planStandInEdit(raw, { op: "set", from, to }, live);

	it("Set appends one row that carries the unit and type of the reading shown, and an absent list is an empty one", () => {
		assert.deepEqual(set(undefined, OLD_TEMP, NEW_TEMP), { ok: true, next: [row(OLD_TEMP, NEW_TEMP)] });
		assert.deepEqual(set([row(OLD_HOT, NEW_TEMP)], OLD_FAN, NEW_FAN), { ok: true, next: [row(OLD_HOT, NEW_TEMP), row(OLD_FAN, NEW_FAN, "RPM", SensorType.Fan)] });
	});

	it("Set on a missing reading that has a row replaces that row where it is, and keeps what the row and the others carry", () => {
		const stored = [{ keep: "me" }, { ...row(OLD_TEMP, NEW_TEMP), later: 1 }, "junk", row(OLD_HOT, NEW_TEMP)];
		assert.deepEqual(set(stored, OLD_TEMP, THIRD), { ok: true, next: [{ keep: "me" }, { ...row(OLD_TEMP, THIRD), later: 1 }, "junk", row(OLD_HOT, NEW_TEMP)] });
		// Rows the repeat rule voided: the press leaves one, the first.
		const twice = [row(OLD_TEMP, NEW_TEMP), row(OLD_HOT, NEW_TEMP), row(OLD_TEMP, NEW_FAN, "RPM", SensorType.Fan)];
		assert.deepEqual(set(twice, OLD_TEMP, THIRD), { ok: true, next: [row(OLD_TEMP, THIRD), row(OLD_HOT, NEW_TEMP)] });
	});

	it("Set is refused, with nothing to write, for a missing reading HWiNFO lists, a reading to show it does not list, and anything that is not two Shared Memory readings", () => {
		assert.deepEqual(set([], THIRD, NEW_TEMP), { ok: false, reason: "listed" });
		assert.deepEqual(set([], OLD_TEMP, OLD_HOT), { ok: false, reason: "to-missing" });
		assert.deepEqual(set([], OLD_TEMP, OLD_TEMP), { ok: false, reason: "malformed" });
		assert.deepEqual(set([], OLD_TEMP, G_NEW), { ok: false, reason: "malformed" });
		assert.deepEqual(set([], "calc:AAAAAAAAAAAAAAAAAAAAAA", NEW_TEMP), { ok: false, reason: "malformed" });
		assert.deepEqual(set({ not: "a list" }, OLD_TEMP, NEW_TEMP), { ok: false, reason: "unreadable-list" });
		// No live Shared Memory readings to check against.
		assert.deepEqual(set([], OLD_TEMP, NEW_TEMP, facts({ view: null })), { ok: false, reason: "not-live" });
		// The reading to show is itself shown in place of another, or is a
		// link's alias: only a reading Shared Memory lists can be shown.
		const chained = applyStandIns(listed, [row(OLD_HOT, NEW_TEMP)]);
		assert.deepEqual(set([row(OLD_HOT, NEW_TEMP)], OLD_TEMP, OLD_HOT, facts({ view: chained })), { ok: false, reason: "to-missing" });
		// A missing reading that already shows another is still missing.
		assert.equal(set([row(OLD_HOT, NEW_TEMP)], OLD_HOT, THIRD, facts({ view: chained })).ok, true);
	});

	it("Set is refused for a reading of another kind, also when no session since the card was changed saw the missing one", () => {
		assert.deepEqual(set([], OLD_TEMP, NEW_FAN), { ok: false, reason: "kind" });
		assert.deepEqual(set([], OLD_FAN, NEW_TEMP), { ok: false, reason: "kind" });
		assert.equal(set([], OLD_TEMP, NEW_TEMP).ok, true);
		// What it reported this session speaks before the number in its key.
		const sawFan = facts({ seen: () => ({ type: SensorType.Fan, unit: "RPM" }) });
		assert.deepEqual([set([], OLD_TEMP, NEW_FAN, sawFan).ok, set([], OLD_TEMP, NEW_TEMP, sawFan)], [true, { ok: false, reason: "kind" }]);
		// Other and None name no kind: there the unit this session saw has to be the same.
		const [OLD_USED, NEW_USED] = ["e0001000:0:8000000", "e0002000:0:8000000"] as const;
		const other = snap(rd(NEW_USED, "GPU Memory Used", 4096, SensorType.Other, "MB"));
		const sawOther = (unit: string): StandInFacts => ({ view: other, seen: () => ({ type: SensorType.Other, unit }) });
		assert.deepEqual(set([], OLD_USED, NEW_USED, sawOther("%")), { ok: false, reason: "kind" });
		assert.equal(set([], OLD_USED, NEW_USED, sawOther("MB")).ok, true);
		assert.equal(set([], OLD_USED, NEW_USED, facts({ view: other })).ok, true, "never seen: the panel's own list held it to the saved unit");
	});

	it("the list holds 128 rows: a 129th press is refused, a press on a stored missing reading is not", () => {
		const full = Array.from({ length: 128 }, (_unused, i) => row(`e0001000:0:${(0x1000100 + i).toString(16)}`, NEW_TEMP));
		assert.deepEqual(set(full, OLD_TEMP, NEW_TEMP), { ok: false, reason: "cap" });
		const replaced = set(full, full[5]?.from as string, THIRD);
		assert.ok(replaced.ok && replaced.next.length === 128);
	});

	it("Remove takes exactly the rows of that missing reading, and needs no live data", () => {
		const stored = [{ keep: "me" }, row(OLD_TEMP, NEW_TEMP), row(OLD_HOT, NEW_TEMP)];
		const dead = facts({ view: null });
		assert.deepEqual(planStandInEdit(stored, { op: "remove", from: OLD_TEMP }, dead), { ok: true, next: [{ keep: "me" }, row(OLD_HOT, NEW_TEMP)] });
		assert.deepEqual(planStandInEdit(stored, { op: "remove", from: THIRD }, dead), { ok: false, reason: "not-stored" });
		assert.deepEqual(planStandInEdit([], { op: "remove", from: OLD_TEMP }, dead), { ok: false, reason: "not-stored" });
		assert.deepEqual(planStandInEdit("x", { op: "remove", from: OLD_TEMP }, dead), { ok: false, reason: "unreadable-list" });
	});

	it("Remove on one of two rows a pasted list repeats a missing reading in brings no other reading in its place", () => {
		const stored = [row(OLD_TEMP, NEW_TEMP), row(OLD_HOT, NEW_TEMP), { ...row(OLD_TEMP, THIRD), note: "pasted" }];
		const linked = snap(rd(NEW_TEMP, "GPU Temperature", 44), rd(THIRD, "Water", 90));
		assert.equal(applyStandIns(linked, parseStandIns(stored)).byKey.has(OLD_TEMP), false, "the two void each other");
		const plan = planStandInEdit(stored, { op: "remove", from: OLD_TEMP }, facts({ view: linked }));
		assert.ok(plan.ok);
		assert.deepEqual(plan.next, [row(OLD_HOT, NEW_TEMP)]);
		assert.equal(applyStandIns(linked, parseStandIns(plan.next)).byKey.has(OLD_TEMP), false, "still missing, as the panel says");
	});
});
