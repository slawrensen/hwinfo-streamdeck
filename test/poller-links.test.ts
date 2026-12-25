// Pairing edits (readingLinks) take effect at the settings commit, and only
// a change in meaning is a change.
//
// The poller holds the provider's own observation and derives the published
// snapshot from it, so removing, replacing or restoring a pair republishes at
// once (no wait for a new read, no dependence on the poll cadence) through
// the same tick event a read emits, without inventing a sample: sessions
// and rings dedupe on producer evidence, and a ring or session ends only
// for a saved key that now stands for a different measurement.
import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it, mock } from "node:test";

import { HwinfoError, SensorType, type Reading, type SensorSnapshot } from "../src/hwinfo/types";
import { poller, type PollerStatus } from "../src/poller";
import { SessionStatsStore } from "../src/stats";

type Provider = { source: "shared-memory" | "gadget"; read(): SensorSnapshot | null; close(): void };
type Subject = Pick<typeof poller, "setReadingLinks" | "setReadingStandIns" | "setCalculatedReadings" | "getLinkedObservation" | "getRawObservation" | "getStatus" | "onTick" | "subscribeSeries" | "getSeries" | "history" | "setSourceMode"> & {
	openProvider(): Provider;
	tick(): void;
	lastAdvanceAt: number;
	lastReopenProbeAt: number;
	bindingRevision: number;
};
const isolated = (): Subject => new (poller.constructor as unknown as { new (): Subject })();

const SM = "f0001234:0:1000001";
const SM2 = "f0001234:0:1000002";
const G = "g:Test Source:Test Temp";
const G2 = "g:Test Source:Other Temp";
const A = { sharedMemory: SM, gadget: G, unit: "°C", sensorType: 1 };
const B = { sharedMemory: SM, gadget: G2, unit: "°C", sensorType: 1 };
const C = { sharedMemory: SM2, gadget: G2, unit: "°C", sensorType: 1 };
const REPAIRED = { sharedMemory: SM2, gadget: G, unit: "°C", sensorType: 1 };

function snap(pollTime: number, value: number, second = 70): SensorSnapshot {
	const r1: Reading = { key: SM, type: SensorType.Temperature, sensorIndex: 0, id: 1, label: "Test Temp", unit: "°C", value, valueMin: value, valueMax: value, valueAvg: value };
	const r2: Reading = { ...r1, key: SM2, id: 2, label: "Other Temp", value: second };
	return { pollTime, valueRevision: pollTime, freshnessRevision: pollTime, version: 1, revision: 1, sensors: [{ index: 0, id: 0xf0001234, instance: 0, name: "Test Source" }], readings: [r1, r2], byKey: new Map([[SM, r1], [SM2, r2]]) };
}

function view(s: Subject): { state: string; alias: number | undefined; alias2: number | undefined; revision: number | undefined; linked: readonly string[] | undefined } {
	const st = s.getStatus();
	const snapshot = st.state === "unavailable" ? undefined : st.snapshot;
	return { state: st.state, alias: snapshot?.byKey.get(G)?.value, alias2: snapshot?.byKey.get(G2)?.value, revision: snapshot?.bindingRevision, linked: snapshot?.byKey.get(SM)?.linkedKeys };
}

/** An ok status carrying link A, one successful read behind it, with counters. */
function withLinkA(): { s: Subject; reads: { fn: () => SensorSnapshot | null; count: number }; ticks: () => number } {
	const s = isolated();
	s.setReadingLinks([A]);
	const reads = { fn: (): SensorSnapshot | null => snap(100, 40), count: 0 };
	s.openProvider = () => ({ source: "shared-memory", read: () => { reads.count++; return reads.fn(); }, close() {} });
	let emitted = 0;
	s.onTick(() => { emitted++; });
	s.tick();
	assert.deepEqual(view(s), { state: "ok", alias: 40, alias2: undefined, revision: 1, linked: [SM, G] }, "precondition: link A is live");
	return { s, reads, ticks: () => emitted };
}

describe("pairing edits republish the held observation at the commit", () => {
	it("removing the only pair stops the alias at once, with one tick and no read", () => {
		const { s, reads, ticks } = withLinkA();
		const before = { reads: reads.count, ticks: ticks() };
		s.setReadingLinks([]);
		assert.deepEqual(view(s), { state: "ok", alias: undefined, alias2: undefined, revision: 2, linked: undefined });
		assert.equal(reads.count, before.reads, "no read was performed");
		assert.equal(ticks(), before.ticks + 1, "consumers were told once");
	});

	it("replacing, restoring, malformed and conflicting edits each derive from the raw observation", () => {
		const { s } = withLinkA();
		s.setReadingLinks([B]);
		assert.deepEqual(view(s), { state: "ok", alias: undefined, alias2: 40, revision: 2, linked: [SM, G2] });
		s.setReadingLinks("junk");
		assert.deepEqual(view(s), { state: "ok", alias: undefined, alias2: undefined, revision: 3, linked: undefined });
		s.setReadingLinks([A]);
		assert.deepEqual(view(s), { state: "ok", alias: 40, alias2: undefined, revision: 4, linked: [SM, G] });
		s.setReadingLinks([A, { ...A, gadget: G2 }]);
		assert.deepEqual(view(s), { state: "ok", alias: undefined, alias2: undefined, revision: 5, linked: undefined }, "conflicting pairs are all refused");
	});

	it("a stale status is re-derived too and keeps its state", () => {
		const { s } = withLinkA();
		s.lastAdvanceAt = -60_000;
		s.lastReopenProbeAt = Number.POSITIVE_INFINITY;
		s.tick();
		assert.equal(s.getStatus().state, "stale");
		s.setReadingLinks([]);
		const status = s.getStatus();
		assert.equal(status.state, "stale");
		assert.equal(view(s).alias, undefined);
		assert.equal(view(s).revision, 2);
	});

	it("skipped reads and held transient failures after the edit keep the new pairing", () => {
		const { s, reads } = withLinkA();
		reads.fn = () => null;
		s.setReadingLinks([]);
		for (let i = 0; i < 3; i++) {
			s.tick();
			assert.deepEqual(view(s), { state: "ok", alias: undefined, alias2: undefined, revision: 2, linked: undefined });
		}
		reads.fn = () => { throw new HwinfoError("busy", "synthetic"); };
		s.tick();
		assert.equal(view(s).state, "ok", "a transient failure inside the freshness window rides on the held status");
		assert.equal(view(s).alias, undefined);
	});

	it("the next real read carries the same pairing and revision", () => {
		const { s, reads } = withLinkA();
		s.setReadingLinks([]);
		reads.fn = () => snap(101, 41);
		s.tick();
		assert.deepEqual(view(s), { state: "ok", alias: undefined, alias2: undefined, revision: 2, linked: undefined });
	});
});

describe("the first delivery of an absent or empty document is not a change", () => {
	for (const raw of [undefined, null, [], "junk", [{ bad: true }]]) {
		it(`launch with ${JSON.stringify(raw) ?? "undefined"} emits nothing and leaves the revision at 0`, () => {
			const s = isolated();
			s.openProvider = () => ({ source: "shared-memory", read: () => snap(100, 40), close() {} });
			s.subscribeSeries(SM);
			s.tick();
			let emitted = 0;
			s.onTick(() => { emitted++; });
			s.setReadingLinks(raw);
			assert.equal(s.bindingRevision, 0);
			assert.equal(emitted, 0);
			assert.deepEqual([...(s.getSeries(SM) ?? [])], [40]);
		});
	}
});

describe("re-applying or reordering the same pairs changes nothing", () => {
	it("document order is not meaning", () => {
		const s = isolated();
		s.setReadingLinks([A, C]);
		s.openProvider = () => ({ source: "shared-memory", read: () => snap(100, 40), close() {} });
		s.subscribeSeries(SM);
		let emitted = 0;
		s.onTick(() => { emitted++; });
		s.tick();
		const revision = s.bindingRevision;
		const ring = [...(s.getSeries(SM) ?? [])];
		assert.deepEqual(ring, [40]);
		s.setReadingLinks([C, A]);
		assert.equal(s.bindingRevision, revision, "a reorder is not a change");
		assert.equal(emitted, 1, "nothing was republished");
		assert.deepEqual([...(s.getSeries(SM) ?? [])], ring, "history is untouched");
		s.setReadingLinks([{ ...A, unit: "°C", sensorType: 1, extra: true } as unknown as typeof A, C]);
		assert.equal(s.bindingRevision, revision, "unknown fields and identical re-applies are no-ops");
		for (const change of [[A], [A, C, { sharedMemory: "f0001234:0:1000003", gadget: "g:Test Source:Third", unit: "°C", sensorType: 1 }], [B, C], [{ ...A, unit: "°F" }, C], [{ ...A, sensorType: 5 }, C]]) {
			const before = s.bindingRevision;
			s.setReadingLinks(change);
			assert.equal(s.bindingRevision, before + 1, `a real change bumps the revision: ${JSON.stringify(change)}`);
		}
	});
});

describe("a pairing edit is not evidence", () => {
	it("launch: the globals reply that merely delivers saved links resets no session and no ring", () => {
		const s = isolated();
		s.subscribeSeries(SM);
		let value = 40;
		let pollTime = 100;
		s.openProvider = () => ({ source: "shared-memory", read: () => snap(pollTime, value), close() {} });
		const store = new SessionStatsStore();
		// willAppear: retain runs the first tick before any globals arrive.
		s.tick();
		let status = s.getStatus() as Extract<PollerStatus, { state: "ok" }>;
		assert.equal(store.observe(status.snapshot.byKey.get(SM) as Reading, status.snapshot, status.source), undefined);
		assert.deepEqual([...(s.getSeries(SM) ?? [])], [40]);
		// didReceiveGlobalSettings hands the saved pairs to the poller.
		s.setReadingLinks([A]);
		status = s.getStatus() as Extract<PollerStatus, { state: "ok" }>;
		assert.equal(store.observe(status.snapshot.byKey.get(SM) as Reading, status.snapshot, status.source), undefined, "the same measurement gained an alias; that is not a pairing change for its session");
		assert.equal(store.get(SM)?.count, 1, "the re-emit added no sample");
		assert.deepEqual([...(s.getSeries(SM) ?? [])], [40], "the ring kept its history");
		value = 41;
		pollTime = 101;
		s.tick();
		status = s.getStatus() as Extract<PollerStatus, { state: "ok" }>;
		assert.equal(store.observe(status.snapshot.byKey.get(SM) as Reading, status.snapshot, status.source), undefined);
		assert.equal(store.get(SM)?.count, 2);
		assert.deepEqual([...(s.getSeries(SM) ?? [])], [40, 41]);
	});

	it("a saved key that comes to stand for another measurement ends its session and its ring", () => {
		const s = isolated();
		s.setReadingLinks([A]);
		s.subscribeSeries(G);
		let pollTime = 100;
		s.openProvider = () => ({ source: "shared-memory", read: () => snap(pollTime, 40 + (pollTime - 100)), close() {} });
		const store = new SessionStatsStore();
		s.tick();
		pollTime = 101;
		s.tick();
		let status = s.getStatus() as Extract<PollerStatus, { state: "ok" }>;
		store.observe(status.snapshot.byKey.get(G) as Reading, status.snapshot, status.source);
		assert.deepEqual([...(s.getSeries(G) ?? [])], [40, 41]);
		assert.equal(store.get(G)?.count, 1);
		// The Gadget key is re-paired to the other shared-memory reading. The
		// consumer told about it must never see the old measurement's samples
		// under the key's new meaning.
		let ringAtEmit: number[] | undefined;
		s.onTick(() => { ringAtEmit ??= [...(s.getSeries(G) ?? [])]; });
		s.setReadingLinks([REPAIRED]);
		assert.deepEqual(ringAtEmit, [], "the ring ended its segment before the re-emit");
		status = s.getStatus() as Extract<PollerStatus, { state: "ok" }>;
		assert.equal(status.snapshot.byKey.get(G)?.value, 70, "G now resolves to the other measurement at once");
		assert.equal(store.observe(status.snapshot.byKey.get(G) as Reading, status.snapshot, status.source), "binding");
		assert.deepEqual(store.get(G), { min: 70, max: 70, sum: 70, count: 1 }, "the session restarted from the new measurement");
		pollTime = 102;
		s.tick();
		assert.deepEqual([...(s.getSeries(G) ?? [])], [70], "the ring ended its old segment and holds only the new measurement");
	});
});

// A Trend window is kept under the SAVED key. When a pairing edit makes that
// key stand for another reading, the frames drawn before the next read name
// the new reading, so they may not draw the old one's line, low or high.
// "Test Temp" reads 40 then 41 and "Other Temp" reads 70 at every read, so
// nothing that names Other Temp may show a 40 or a 41.
describe("the first frames after a pairing edit draw only the reading the saved key now stands for", () => {
	// A hand-moved monotonic clock, so each read has its own second.
	let mono = 0;
	let clock: ReturnType<typeof mock.method> | null = null;
	beforeEach(() => {
		mono = 500_000;
		clock = mock.method(performance, "now", () => mono);
	});
	afterEach(() => {
		clock?.mock.restore();
		clock = null;
	});

	/** What a face draws for `key` right now: the reading it names, and that
	 * key's 1 minute history as the faces ask for it (with the reading's
	 * confirmed aliases). */
	function face(s: Subject, key: string): { names: string | undefined; value: number | undefined; line: number[]; low: number | undefined; high: number | undefined; hidden: string[] } {
		const status = s.getStatus();
		const reading = status.state === "unavailable" ? undefined : status.snapshot.byKey.get(key);
		const history = s.history.view(key, "1m", 60, mono + 500, reading?.linkedKeys);
		return { names: reading?.label, value: reading?.value, line: [...(history?.cols.last ?? [])], low: history?.extent?.min, high: history?.extent?.max, hidden: (history?.hidden ?? []).map((h) => h.reason) };
	}

	/** The saved key has read Test Temp at 40, then 41, two seconds apart. */
	function paired(savedKey: string, links: unknown[]): { s: Subject; read(value: number): void; reads(): number } {
		const s = isolated();
		s.setReadingLinks(links);
		let pollTime = 100;
		let value = 40;
		let reads = 0;
		s.openProvider = () => ({ source: "shared-memory", read: () => (reads++, snap(pollTime, value)), close() {} });
		s.history.setInterest("face", [{ savedKey, window: "1m" }]);
		const read = (next: number): void => {
			mono += 2000;
			value = next;
			pollTime++;
			s.tick();
		};
		s.tick();
		read(41);
		return { s, read, reads: () => reads };
	}

	it("re-paired in one commit: Other Temp at 70 with no line, low or high of Test Temp", () => {
		const { s, read, reads } = paired(G, [A]);
		assert.deepEqual(face(s, G), { names: "Test Temp", value: 41, line: [40, 41], low: 40, high: 41, hidden: [] });
		const before = reads();
		s.setReadingLinks([REPAIRED]);
		assert.equal(reads(), before, "the commit read nothing");
		assert.deepEqual(face(s, G), { names: "Other Temp", value: 70, line: [], low: undefined, high: undefined, hidden: ["binding"] });
		read(41);
		assert.deepEqual(face(s, G), { names: "Other Temp", value: 70, line: [70], low: 70, high: 70, hidden: ["binding"] }, "and the next read starts its own line");
	});

	it("unlinked, two reads, then linked to Other Temp (what the links panel does): the same", () => {
		const { s, read, reads } = paired(G, [A]);
		s.setReadingLinks([]);
		assert.equal(face(s, G).names, undefined, "unpaired, the key names no reading");
		read(41);
		read(41);
		const before = reads();
		s.setReadingLinks([REPAIRED]);
		assert.equal(reads(), before, "the commit read nothing");
		assert.deepEqual(face(s, G), { names: "Other Temp", value: 70, line: [], low: undefined, high: undefined, hidden: ["binding"] });
	});

	it("counterexample: a pair added for the same measurement keeps its line, low and high", () => {
		const { s, reads } = paired(SM, []);
		const before = reads();
		s.setReadingLinks([A]);
		assert.equal(reads(), before);
		assert.deepEqual(face(s, SM), { names: "Test Temp", value: 41, line: [40, 41], low: 40, high: 41, hidden: [] });
		assert.deepEqual(face(s, G), { names: "Test Temp", value: 41, line: [], low: undefined, high: undefined, hidden: [] }, "the alias has no history of its own: nothing was kept under it");
	});

	it("a confirmed pair's source switch keeps its line: Shared Memory to a cold Gadget, then a pairing edit elsewhere", () => {
		const { s } = paired(SM, [A]);
		// Auto fell back to Gadget, where the pair's other end carries the
		// measurement. Its first read is cold (no change seen yet).
		const g: Reading = { key: G, type: SensorType.Temperature, sensorIndex: 0, id: 0, label: "Test Temp", unit: "°C", value: 41, valueMin: 41, valueMax: 41, valueAvg: 41 };
		const cold: SensorSnapshot = { pollTime: 0, freshnessRevision: 0, version: 1, revision: 1, sensors: [{ index: 0, id: 0, instance: 0, name: "Test Source" }], readings: [g], byKey: new Map([[G, g]]) };
		s.openProvider = () => ({ source: "gadget", read: () => cold, close() {} });
		s.setSourceMode("gadget");
		s.tick();
		assert.equal(s.getStatus().state, "stale", "precondition: a cold Gadget read");
		assert.deepEqual(face(s, SM), { names: "Test Temp", value: 41, line: [40, 41], low: 40, high: 41, hidden: [] });
		// Another pair is confirmed: every held reading is republished.
		s.setReadingLinks([A, C]);
		assert.deepEqual(face(s, SM), { names: "Test Temp", value: 41, line: [40, 41], low: 40, high: 41, hidden: [] }, "the saved key still stands for the same measurement, through its pair");
	});

	// A pair changed while nothing is published republishes nothing, so the
	// first read after it is the first to say what the key now stands for.
	// When that read is judged not updating (Gadget has seen no change yet)
	// it still names Other Temp, and a strip draws its line in that state.
	describe("the pair is changed while HWiNFO is closed, and the first read after is Gadget's with no change seen yet", () => {
		/** A Gadget key holding Test Temp and Other Temp at 70. */
		function gadgetRows(testTemp: number, cold: boolean, scan: number): SensorSnapshot {
			const row = (key: string, label: string, value: number): Reading => ({ key, type: SensorType.Temperature, sensorIndex: 0, id: 0, label, unit: "°C", value, valueMin: value, valueMax: value, valueAvg: value });
			const rows = [row(G, "Test Temp", testTemp), row(G2, "Other Temp", 70)];
			return { pollTime: cold ? 0 : 1_700_000_000 + scan, freshnessRevision: cold ? 0 : scan, version: 1, revision: 1, sensors: [{ index: 0, id: 0, instance: 0, name: "Test Source" }], readings: rows, byKey: new Map(rows.map((r) => [r.key, r])) };
		}

		/** HWiNFO stays closed until the held values give way. */
		function closedUntilUnavailable(s: Subject): void {
			s.openProvider = () => {
				throw new HwinfoError("not-running", "canned: HWiNFO is closed");
			};
			(s as unknown as { dropProvider(): void }).dropProvider();
			for (let second = 0; second < 17; second++) {
				mono += 1000;
				s.tick();
			}
			assert.equal(s.getStatus().state, "unavailable", "precondition: nothing is published");
		}

		it("a Shared Memory key read from Gadget through its pair: Other Temp at 70 with no line, low or high of Test Temp", () => {
			const s = isolated();
			s.setSourceMode("gadget");
			s.setReadingLinks([A]);
			s.history.setInterest("face", [{ savedKey: SM, window: "1m" }]);
			let scan = 0;
			s.openProvider = () => ({ source: "gadget", close() {}, read: () => (scan++, gadgetRows(scan === 1 ? 40 : 41, false, scan)) });
			s.tick();
			mono += 2000;
			s.tick();
			assert.deepEqual(face(s, SM), { names: "Test Temp", value: 41, line: [40, 41], low: 40, high: 41, hidden: [] });
			closedUntilUnavailable(s);
			s.setReadingLinks([B]);
			s.openProvider = () => ({ source: "gadget", close() {}, read: () => gadgetRows(41, true, 0) });
			mono += 1000;
			s.tick();
			assert.equal(s.getStatus().state, "stale", "precondition: a cold Gadget read");
			assert.deepEqual(face(s, SM), { names: "Other Temp", value: 70, line: [], low: undefined, high: undefined, hidden: ["binding"] });
		});

		it("a Gadget key that read Test Temp from Shared Memory through a pair since corrected, and the deck moves to Gadget: the same", () => {
			const { s } = paired(G2, [B]);
			assert.deepEqual(face(s, G2), { names: "Test Temp", value: 41, line: [40, 41], low: 40, high: 41, hidden: [] });
			closedUntilUnavailable(s);
			s.setReadingLinks([C]);
			s.openProvider = () => ({ source: "gadget", close() {}, read: () => gadgetRows(41, true, 0) });
			s.setSourceMode("gadget");
			mono += 1000;
			s.tick();
			assert.equal(s.getStatus().state, "stale", "precondition: a cold Gadget read");
			assert.deepEqual(face(s, G2), { names: "Other Temp", value: 70, line: [], low: undefined, high: undefined, hidden: ["binding"] });
		});
	});
});

// A reading shown in place of one HWiNFO no longer lists (readingStandIns,
// src/hwinfo/stand-ins.ts) is derived after the links and before the
// calculated readings, on every published snapshot, and an edit of the
// list is in force at the commit like a pairing edit.
describe("readings shown in place of missing ones", () => {
	const GONE = "f0009999:0:1000001";
	const ROW = { from: GONE, to: SM, unit: "°C", sensorType: 1 };
	const CALC = "calc:AAAAAAAAAAAAAAAAAAAAAA";
	const published = (s: Subject): SensorSnapshot => (s.getStatus() as Extract<PollerStatus, { state: "ok" }>).snapshot;

	function started(rows?: unknown): { s: Subject; reads: { fn: () => SensorSnapshot | null; count: number }; ticks: () => number } {
		const s = isolated();
		if (rows !== undefined) s.setReadingStandIns(rows);
		const reads = { fn: (): SensorSnapshot | null => snap(100, 40), count: 0 };
		s.openProvider = () => ({ source: "shared-memory", read: () => { reads.count++; return reads.fn(); }, close() {} });
		let emitted = 0;
		s.onTick(() => { emitted++; });
		s.tick();
		return { s, reads, ticks: () => emitted };
	}

	it("with no row, or none that applies, the published snapshot is the provider's own instance", () => {
		for (const rows of [undefined, [], "junk", [{ bad: true }], [ROW, { ...ROW, to: SM2 }]]) {
			const { s } = started(rows);
			assert.equal(published(s), s.getRawObservation()?.snapshot, JSON.stringify(rows));
		}
		// A valid row that waits or rests copies nothing: the provider's own
		// map is published, under the revision the stored list counts.
		for (const rows of [[{ ...ROW, to: "f0009999:0:1000002" }], [{ ...ROW, from: SM2 }]]) {
			const { s } = started(rows);
			assert.equal(published(s).byKey, s.getRawObservation()?.snapshot.byKey, JSON.stringify(rows));
		}
		// Control: a row that applies derives its own view.
		const { s } = started([ROW]);
		assert.notEqual(published(s), s.getRawObservation()?.snapshot);
		assert.equal(s.getRawObservation()?.snapshot.byKey.has(GONE), false, "the provider's snapshot is never touched");
	});

	it("a Set is in force at the commit, with one tick and no read, and a Remove ends it the same way", () => {
		const { s, reads, ticks } = started();
		const before = { reads: reads.count, ticks: ticks() };
		s.setReadingStandIns([ROW]);
		assert.equal(published(s).byKey.get(GONE)?.value, 40);
		assert.equal(published(s).bindingRevision, 1);
		assert.deepEqual([reads.count, ticks()], [before.reads, before.ticks + 1]);
		s.setReadingStandIns([]);
		assert.equal(published(s).byKey.has(GONE), false);
		assert.deepEqual([reads.count, ticks()], [before.reads, before.ticks + 2]);
	});

	it("a re-delivery of the same rows, in any order or with fields it does not read, changes nothing", () => {
		const other = { from: "f0009999:0:1000003", to: SM2, unit: "°C", sensorType: 1 };
		const { s, ticks } = started([ROW, other]);
		const before = { ticks: ticks(), revision: s.bindingRevision };
		s.setReadingStandIns([other, { ...ROW, note: "kept" }]);
		assert.deepEqual([ticks(), s.bindingRevision], [before.ticks, before.revision]);
		s.setReadingStandIns([{ ...ROW, to: SM2 }, other]);
		assert.deepEqual([ticks(), s.bindingRevision], [before.ticks + 1, before.revision + 1], "a changed row is a change");
	});

	it("the missing reading back shows its own value on the next read, and gone again the other one's", () => {
		const { s, reads } = started([ROW]);
		const back = (): SensorSnapshot => {
			const base = snap(101, 41);
			const own: Reading = { ...(base.byKey.get(SM) as Reading), key: GONE, id: 9, label: "Old Temp", value: 33 };
			return { ...base, readings: [...base.readings, own], byKey: new Map([...base.byKey, [GONE, own]]) };
		};
		reads.fn = back;
		s.tick();
		assert.equal(published(s).byKey.get(GONE)?.value, 33);
		assert.equal(published(s).byKey.get(GONE)?.standIn, undefined);
		reads.fn = () => snap(102, 42);
		s.tick();
		assert.equal(published(s).byKey.get(GONE)?.value, 42);
	});

	it("comes after the links: a row whose reading to show resolves through a link applies on Gadget too", () => {
		const s = isolated();
		s.setReadingLinks([A]);
		s.setReadingStandIns([ROW]);
		const gadget: Reading = { key: G, type: SensorType.Other, sensorIndex: 0, id: 1, label: "Test Temp", unit: "°C", value: 44, valueMin: 44, valueMax: 44, valueAvg: 44 };
		s.setSourceMode("gadget");
		s.openProvider = () => ({ source: "gadget", read: () => ({ pollTime: 5, valueRevision: 5, freshnessRevision: 5, version: 1, revision: 1, sensors: [{ index: 0, id: 1, instance: 0, name: "Test Source" }], readings: [gadget], byKey: new Map([[G, gadget]]) }), close() {} });
		s.tick();
		const entry = (s.getStatus() as { snapshot: SensorSnapshot }).snapshot.byKey.get(GONE);
		assert.equal(entry?.value, 44);
		assert.equal(entry?.aliasOf, G);
	});

	it("comes before the calculated readings: an input saved under the missing key takes the reading shown", () => {
		const { s } = started([ROW]);
		s.setCalculatedReadings([{ id: CALC, op: "avg", inputs: [GONE, SM2], unit: "°C", sensorType: 1 }]);
		assert.equal(published(s).byKey.get(CALC)?.value, 55);
		// The calculation editor evaluates a draft over the same view.
		assert.equal(s.getLinkedObservation()?.byKey.get(GONE)?.value, 40);
		assert.equal(s.getLinkedObservation()?.byKey.has(CALC), false);
	});

	it("the recent-samples line of a key saved under the missing reading starts again with the reading shown", () => {
		const { s, reads } = started();
		s.subscribeSeries(GONE);
		s.subscribeSeries(SM);
		reads.fn = () => snap(101, 41);
		s.tick();
		s.setReadingStandIns([ROW]);
		assert.deepEqual([...(s.getSeries(GONE) ?? [])], [], "the row itself is no sample");
		reads.fn = () => snap(102, 42);
		s.tick();
		assert.deepEqual([...(s.getSeries(GONE) ?? [])], [42]);
		assert.deepEqual([...(s.getSeries(SM) ?? [])], [41, 42], "the reading shown keeps its own line");
	});
});
