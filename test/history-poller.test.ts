/**
 * The poller feeds the history store at the designed plug points: once per
 * tick, after the staleness decision, at the tick's single monotonic time.
 * Each test drives its own poller instance with a canned provider and a
 * hand-moved monotonic clock; ticks are called directly, no timers.
 */
import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it, mock } from "node:test";

import type { HistoryStore } from "../src/history/store";
import { GadgetRegistryProvider } from "../src/hwinfo/gadget-registry";
import { SharedMemoryProvider } from "../src/hwinfo/provider";
import { HwinfoError, SensorType, type Reading, type SensorSnapshot } from "../src/hwinfo/types";
import { BUSY_RETRIES, BUSY_RETRY_MS, poller } from "../src/poller";
import { renderDialTwoRow } from "../src/ui/dial-renderer";
import { KEY_TREND_WIDTH_PX, renderReadingKey } from "../src/ui/key-renderer";
import { loadThemes, resolvePalette } from "../src/ui/themes";

const KEY = "a1:0:7";

type Provider = { source: "shared-memory" | "gadget"; read(): SensorSnapshot | null; close(): void };
type Subject = Pick<typeof poller, "getStatus" | "isHolding" | "setIntervalMs" | "setSourceMode" | "setReadingLinks" | "noteWake" | "subscribeSeries" | "getSeries"> & {
	readonly history: HistoryStore;
	openProvider(): Provider;
	tick(polling?: boolean): void;
	stop(): void;
	on(event: "tick", listener: () => void): void;
};

function reading(value: number, over: Partial<Reading> = {}): Reading {
	return { key: KEY, type: SensorType.Temperature, sensorIndex: 0, id: 7, label: "CPU", unit: "°C", value, valueMin: value, valueMax: value, valueAvg: value, ...over };
}

function snapshot(pollTime: number, readings: Reading[], over: Partial<SensorSnapshot> = {}): SensorSnapshot {
	return { pollTime, version: 1, revision: 1, sensors: [{ index: 0, id: 0xa1, instance: 0, name: "CPU" }], readings, byKey: new Map(readings.map((r) => [r.key, r])), ...over };
}

let mono = 0;
let clock: ReturnType<typeof mock.method> | null = null;
beforeEach(() => {
	mono = 100_000;
	clock = mock.method(performance, "now", () => mono);
});
afterEach(() => {
	clock?.mock.restore();
	clock = null;
});

/** A fresh poller whose provider serves `next()` and whose history
 * watches KEY over one minute. */
function fixture(next: () => SensorSnapshot | null, source: Provider["source"] = "shared-memory"): Subject {
	const subject = new (poller.constructor as unknown as { new (): Subject })();
	subject.openProvider = () => ({ source, read: next, close() {} });
	subject.history.setInterest("probe", [{ savedKey: KEY, window: "1m" }]);
	return subject;
}

/** Ticks once at `at` (monotonic ms). */
function tickAt(subject: Subject, at: number): void {
	mono = at;
	subject.tick();
}

function viewOf(subject: Subject, now = mono) {
	const view = subject.history.view(KEY, "1m", 60, now);
	assert.ok(view);
	return view;
}

describe("poller feeds history after the staleness decision", () => {
	it("each fresh ok tick adds one sample at the tick's own monotonic time", () => {
		let pollTime = 10;
		let value = 40;
		const subject = fixture(() => snapshot(++pollTime, [reading(++value)]));
		for (const at of [100_000, 101_000, 102_000]) tickAt(subject, at);
		const view = viewOf(subject, 102_500);
		assert.deepEqual([...view.cols.x], [57, 58, 59]);
		assert.deepEqual([...view.cols.last], [41, 42, 43]);
		assert.equal(view.segments.length, 1);
	});

	it("a frozen producer adds nothing and its run ends at the last sample when it goes stale", () => {
		let pollTime = 10;
		let frozen = false;
		const subject = fixture(() => snapshot(frozen ? pollTime : ++pollTime, [reading(40)]));
		tickAt(subject, 100_000);
		tickAt(subject, 101_000);
		frozen = true;
		const revision = subject.history.revision;
		for (let at = 102_000; at <= 116_000; at += 1000) tickAt(subject, at);
		assert.equal(subject.getStatus().state, "ok");
		assert.equal(subject.history.revision, revision, "held ticks are not samples");
		tickAt(subject, 117_000);
		assert.equal(subject.getStatus().state, "stale");
		const view = viewOf(subject, 117_000);
		assert.equal(view.cols.n, 2);
		assert.equal(view.segments[0]?.endReason, "stale");
		assert.equal(view.segments[0]?.x1, (101_000 - (117_000 - 60_000)) / 1000, "the run ends at 101 s, not at the 117 s detection");
	});

	it("a stamp already older than the stale window at first sight publishes stale and records nothing", () => {
		const subject = fixture(() => snapshot(Math.floor(Date.now() / 1000) - 3600, [reading(40)]));
		tickAt(subject, 100_000);
		assert.equal(subject.getStatus().state, "stale");
		assert.equal(viewOf(subject).cols.n, 0);
	});

	it("a skipped read ends the run", () => {
		let pollTime = 10;
		let skip = false;
		const subject = fixture(() => (skip ? null : snapshot(++pollTime, [reading(40)])));
		tickAt(subject, 100_000);
		skip = true;
		tickAt(subject, 101_000);
		skip = false;
		tickAt(subject, 102_000);
		assert.deepEqual(viewOf(subject).segments.map((s) => s.endReason ?? null), ["skipped", null]);
	});

	it("a polling read still busy after every retry ends the run", () => {
		let pollTime = 10;
		let skip = false;
		const subject = fixture(() => (skip ? null : snapshot(++pollTime, [reading(40)])));
		tickAt(subject, 100_000);
		skip = true;
		for (let i = 0; i <= BUSY_RETRIES; i++) {
			mono = 101_000 + i * BUSY_RETRY_MS;
			subject.tick(true);
		}
		skip = false;
		tickAt(subject, 102_000);
		assert.deepEqual(viewOf(subject).segments.map((s) => s.endReason ?? null), ["skipped", null]);
	});

	it("a busy read that clears on a retry keeps the run, and publishes one tick at the retry's own time", async () => {
		let pollTime = 10;
		let busy = 0;
		const subject = fixture(() => (busy-- > 0 ? null : snapshot(pollTime += 2, [reading(40)])));
		const ticks: number[] = [];
		subject.on("tick", () => ticks.push(mono));
		tickAt(subject, 100_000);
		busy = 1;
		mono = 101_000;
		subject.tick(true);
		assert.deepEqual(ticks, [100_000], "the busy read publishes nothing yet");
		mono = 101_025;
		await new Promise((resolve) => setTimeout(resolve, BUSY_RETRY_MS * 3));
		assert.deepEqual(ticks, [100_000, 101_025], "the retry publishes the tick");
		const view = viewOf(subject, 101_025);
		assert.deepEqual(view.segments.map((s) => s.endReason ?? null), [null], "no cut");
		assert.equal(view.cols.n, 2);
	});

	it("a retry never outlives the poller, and a regular tick replaces a pending one", async () => {
		let reads = 0;
		const subject = fixture(() => {
			reads++;
			return null;
		});
		mono = 100_000;
		subject.tick(true);
		mono = 100_001;
		subject.tick(true);
		assert.equal(reads, 2);
		subject.stop();
		await new Promise((resolve) => setTimeout(resolve, BUSY_RETRY_MS * 3));
		assert.equal(reads, 2, "stop cleared the retry");
	});

	it("a direct tick is judged at once: a page return's caller reads the status right after it", () => {
		let reads = 0;
		const subject = fixture(() => {
			reads++;
			return null;
		});
		const ticks: number[] = [];
		subject.on("tick", () => ticks.push(mono));
		tickAt(subject, 100_000);
		assert.equal(reads, 1);
		assert.equal(ticks.length, 1, "no retry is pending");
	});

	it("a Gadget source never retries: only the shared memory mutex can be busy", () => {
		let reads = 0;
		const subject = fixture(() => {
			reads++;
			return null;
		}, "gadget");
		subject.setSourceMode("gadget");
		const ticks: number[] = [];
		subject.on("tick", () => ticks.push(mono));
		mono = 100_000;
		subject.tick(true);
		assert.equal(reads, 1);
		assert.equal(ticks.length, 1);
	});

	it("a thrown read ends the run even while the status rides on held values", () => {
		let pollTime = 10;
		let busy = false;
		const subject = fixture(() => {
			if (busy) throw new HwinfoError("busy", "synthetic contention");
			return snapshot(++pollTime, [reading(40)]);
		});
		tickAt(subject, 100_000);
		busy = true;
		tickAt(subject, 101_000);
		assert.equal(subject.getStatus().state, "ok", "the transient hold keeps the face");
		busy = false;
		tickAt(subject, 102_000);
		assert.deepEqual(viewOf(subject).segments.map((s) => s.endReason ?? null), ["unavailable", null]);
	});

	it("a tick gap (machine sleep) ends the run; the wake event after it keeps the post-wake run", () => {
		let pollTime = 10;
		const subject = fixture(() => snapshot(++pollTime, [reading(40 + pollTime)]));
		tickAt(subject, 100_000);
		// The overdue tick on resume, then the app's wake event.
		tickAt(subject, 100_000 + 3_600_000);
		const after = subject.history.view(KEY, "1m", 60, 100_000 + 30_000);
		assert.equal(after?.segments[0]?.endReason, "sleep");
		tickAt(subject, 100_000 + 3_601_000);
		subject.noteWake();
		tickAt(subject, 100_000 + 3_602_000);
		const view = viewOf(subject, mono + 500);
		assert.deepEqual(view.segments.map((s) => [s.open, s.endReason ?? null]), [[true, null]], "no pen-up inside the post-wake run");
		assert.equal(view.cols.n, 3, "the first post-wake sample stays in that run");
	});

	it("the wake event ends the run when no tick gap did", () => {
		let pollTime = 10;
		const subject = fixture(() => snapshot(++pollTime, [reading(40 + pollTime)]));
		tickAt(subject, 100_000);
		tickAt(subject, 101_000);
		mono = 101_500;
		subject.noteWake();
		tickAt(subject, 102_000);
		const view = viewOf(subject);
		assert.deepEqual(view.segments.map((s) => s.endReason ?? null), ["sleep", null]);
		assert.equal(view.segments[0]?.x1, (101_000 - (102_000 - 60_000)) / 1000, "the run ends at its last sample");
	});

	it("a page flip (stop, restart at once) keeps the run; a stop longer than the tick gap ends it as stopped", () => {
		let pollTime = 10;
		const subject = fixture(() => snapshot(++pollTime, [reading(40)]));
		tickAt(subject, 100_000);
		mono = 100_200;
		subject.stop();
		tickAt(subject, 100_205);
		assert.equal(viewOf(subject).segments.length, 1);
		mono = 101_000;
		subject.stop();
		tickAt(subject, 120_000);
		assert.deepEqual(viewOf(subject).segments.map((s) => s.endReason ?? null), ["stopped", null]);
	});

	it("an interval change keeps history and moves the tick-gap threshold; the legacy ring still empties", () => {
		let pollTime = 10;
		const subject = fixture(() => snapshot(++pollTime, [reading(40 + pollTime)]));
		subject.subscribeSeries(KEY);
		tickAt(subject, 100_000);
		subject.setIntervalMs(5000);
		assert.deepEqual(subject.getSeries(KEY), [], "1.7.1 contract: the index-spaced ring cannot span a cadence change");
		tickAt(subject, 110_000);
		const view = viewOf(subject);
		assert.equal(view.segments.length, 1, "10 s is inside 3 x 5 s");
		assert.equal(view.cols.n, 2, "the cadence change emptied nothing");
	});

	it("moving Read every from 5 s to 1 s late in a cycle keeps the run (the timer restarts without ticking)", () => {
		let pollTime = 10;
		const subject = fixture(() => snapshot(++pollTime, [reading(40 + pollTime)]));
		subject.setIntervalMs(5000);
		for (let at = 100_000; at <= 130_000; at += 5000) tickAt(subject, at);
		mono = 134_900;
		subject.setIntervalMs(1000);
		tickAt(subject, 135_900);
		tickAt(subject, 136_900);
		const view = viewOf(subject, 137_000);
		assert.deepEqual(view.segments.map((s) => s.endReason ?? null), [null], "5.9 s after the last 5 s tick is still the same run");
		assert.equal(view.cols.n, 9);
	});

	it("a stamp-only sample keeps the stamp's age beside it; a value change between reads is live", () => {
		const wall = 1_800_000_000_000;
		const now = mock.method(Date, "now", () => wall);
		try {
			let revision = 1;
			let value = 40;
			const stamp = wall / 1000 - 12;
			const subject = fixture(() => snapshot(stamp, [reading(value)], { valueRevision: revision }));
			tickAt(subject, 100_000);
			assert.equal(subject.getStatus().state, "ok", "12 s is inside the stale window");
			assert.equal(subject.history.evidenceAgeOf(KEY), 12_000, "first seen 12 s after HWiNFO wrote it");
			assert.deepEqual([...viewOf(subject, 100_500).cols.x], [59], "placed at the tick, not 12 s back");
			revision++;
			value++;
			tickAt(subject, 101_000);
			assert.equal(subject.history.evidenceAgeOf(KEY), 0, "a value seen changing between two reads is evidence of now");
		} finally {
			now.mock.restore();
		}
	});

	/** Ten one-second ticks while the wall clock moves by `jumps` (tick index
	 * to extra milliseconds); HWiNFO stamps each write from the wall clock,
	 * and one write lands just before a jump, so that read carries a
	 * pre-jump stamp. Every window is retained. */
	function wallClockRun(jumps: ReadonlyMap<number, number>): Subject {
		let wall = 1_800_000_000_000;
		const now = mock.method(Date, "now", () => wall);
		try {
			let value = 40;
			let lagged = false;
			let stamp = Math.floor(wall / 1000);
			const subject = fixture(() => snapshot(lagged ? stamp + 1 : (stamp = Math.floor(wall / 1000)), [reading((value += 1 + (value % 3)))]));
			subject.history.setInterest("all-windows", [{ savedKey: KEY, window: ["1m", "5m", "15m"] }]);
			for (let i = 0; i < 10; i++) {
				const jump = jumps.get(i) ?? 0;
				wall += 1000 + jump;
				lagged = jump !== 0;
				tickAt(subject, 100_000 + i * 1000);
			}
			return subject;
		} finally {
			now.mock.restore();
		}
	}
	const HOUR_JUMPS: ReadonlyMap<number, number> = new Map([[3, 3_600_000], [7, -3_600_000]]);

	it("a wall clock jump of an hour either way moves no point", () => {
		const steady = viewOf(wallClockRun(new Map()), 110_000);
		const jumped = viewOf(wallClockRun(HOUR_JUMPS), 110_000);
		assert.equal(jumped.segments.length, 1);
		assert.deepEqual([...jumped.cols.x], [...steady.cols.x]);
		assert.deepEqual([...jumped.cols.last], [...steady.cols.last]);
	});

	it("and the key and two-row dial faces drawn from it are the same bytes in every window", () => {
		const steady = wallClockRun(new Map());
		const jumped = wallClockRun(HOUR_JUMPS);
		const palette = resolvePalette(loadThemes(), "void", null, "normal");
		for (const window of ["1m", "5m", "15m"] as const) {
			const key = (s: Subject) => renderReadingKey({ label: "CPU", valueText: "50", unitText: "°C", statBadge: "", palette, timeline: s.history.view(KEY, window, KEY_TREND_WIDTH_PX, 110_000) });
			const dial = (s: Subject) => renderDialTwoRow({ rows: [{ label: "CPU", valueText: "50", unitText: "°C", selected: true, valueColor: "#FFFFFF", timeline: (w) => s.history.view(KEY, window, w, 110_000) }], footerText: "", palette });
			assert.match(key(jumped), /<path d="M[^"]*" fill="none" stroke=/, `${window}: the key draws its window`);
			assert.equal(key(jumped), key(steady), `${window}: key face`);
			assert.match(dial(jumped), /<path d="M[^"]*" fill="none" stroke=/, `${window}: the dial row draws its window`);
			assert.equal(dial(jumped), dial(steady), `${window}: dial face`);
		}
	});

	it("a pairing change ends a re-bound run at once and adds no sample", () => {
		const alias = "g:CPU:Temp";
		let pollTime = 10;
		const subject = new (poller.constructor as unknown as { new (): Subject })();
		subject.openProvider = () => ({ source: "shared-memory", read: () => snapshot(++pollTime, [reading(40)]), close() {} });
		subject.history.setInterest("probe", [{ savedKey: alias, window: "1m" }]);
		subject.setReadingLinks([{ sharedMemory: KEY, gadget: alias, unit: "°C", sensorType: SensorType.Temperature }]);
		tickAt(subject, 100_000);
		tickAt(subject, 101_000);
		const revision = subject.history.revision;
		subject.setReadingLinks([]);
		assert.equal(subject.history.revision, revision + 1, "one close, no sample");
		const view = subject.history.view(alias, "1m", 60, 102_000);
		assert.equal(view?.cols.n, 2);
		assert.equal(view?.segments[0]?.endReason, "missing");
	});

	it("a cold Gadget source (no change seen yet) records nothing", () => {
		const subject = fixture(() => snapshot(0, [reading(40)], { freshnessRevision: 0 }), "gadget");
		subject.setSourceMode("gadget");
		tickAt(subject, 100_000);
		tickAt(subject, 101_000);
		assert.equal(subject.getStatus().state, "stale");
		assert.equal(viewOf(subject).cols.n, 0);
	});

	it("a Gadget scan that moved any row records every row, an unchanged one included", () => {
		const other = { ...reading(1), key: "g:CPU:Load", id: 8 };
		let revision = 1;
		let load = 1;
		// Two changes inside one second share a Gadget stamp: only the scan
		// revision says the unchanged row was read again.
		const subject = fixture(() => snapshot(1000, [reading(40), { ...other, value: load }], { freshnessRevision: revision }), "gadget");
		subject.setSourceMode("gadget");
		tickAt(subject, 100_000);
		revision++;
		load++;
		tickAt(subject, 101_000);
		tickAt(subject, 102_000);
		assert.deepEqual([...viewOf(subject).cols.last], [40, 40], "two scans with changes, one without");
	});

	it("a poisoned-session reopen over identical bytes adds no sample", () => {
		let invalid = false;
		let opened = 0;
		const subject = new (poller.constructor as unknown as { new (): Subject })();
		subject.history.setInterest("probe", [{ savedKey: KEY, window: "1m" }]);
		subject.openProvider = () => {
			const generation = ++opened;
			return { source: "shared-memory", close() {}, read: () => {
				if (generation === 1 && invalid) throw new HwinfoError("invalid", "synthetic layout reopen");
				return snapshot(700, [reading(40)], { valueRevision: 1, freshnessRevision: 0 });
			} };
		};
		tickAt(subject, 100_000);
		const revision = subject.history.revision;
		invalid = true;
		tickAt(subject, 101_000);
		assert.equal(opened, 2);
		assert.equal(subject.history.revision, revision);
		assert.equal(viewOf(subject).cols.n, 1);
	});
});

// A Gadget scan runs on the plugin's one thread and grows with the square of
// the ticked list (PERF.md 2026-09-20: about 5 ms at 39 readings, 40 ms at
// 200, 150 ms at 554, 380 ms at 1,000). The rule: on Gadget the next read
// starts no sooner than ten times what the last attempt took, failed ones
// included, so reading takes about a tenth of the thread at most. Every
// expected time below is that sentence applied to the timer's own ticks; a
// read here "takes" time by moving the pinned clock, as a blocked thread does.
describe("a slow Gadget scan rests before the next one", () => {
	afterEach(() => mock.restoreAll());

	/** Timer ticks every `everyMs` from 100 s for `forMs`, as setInterval
	 * delivers them: one that falls due while a read still blocks the
	 * thread runs as soon as it ends. */
	function timerTicks(subject: Subject, everyMs: number, forMs: number): number {
		let ticks = 0;
		for (let at = 100_000; at <= 100_000 + forMs; at += everyMs) {
			mono = Math.max(mono, at);
			subject.tick(true);
			ticks++;
		}
		return ticks;
	}

	/** A Gadget source that sees a change on every scan; `scanMs` is how
	 * long the next scan holds the thread. A scan `skipped` names (the
	 * first is 1) is withheld, as one that met a rewrite is: it holds the
	 * thread as long and says nothing. */
	function gadget(scanMs: () => number, skipped: (scan: number) => boolean = () => false): { subject: Subject; starts: number[]; busyMs(): number } {
		const starts: number[] = [];
		let busy = 0;
		let revision = 0;
		const subject = fixture(() => {
			const took = scanMs();
			starts.push(mono);
			mono += took;
			busy += took;
			if (skipped(starts.length)) return null;
			revision++;
			return snapshot(1_700_000_000 + revision, [reading(40 + revision)], { freshnessRevision: revision });
		}, "gadget");
		subject.setSourceMode("gadget");
		return { subject, starts, busyMs: () => busy };
	}
	const from100s = (starts: readonly number[]): number[] => starts.map((at) => at - 100_000);

	it("554 readings (a 153 ms scan), Read every 1 s: a read every second tick, and under a tenth of the thread", () => {
		const g = gadget(() => 153);
		timerTicks(g.subject, 1000, 10_000);
		assert.deepEqual(from100s(g.starts), [0, 2000, 4000, 6000, 8000, 10_000], "1,530 ms must pass after each start: the 1 s tick waits, the 2 s tick reads");
		assert.ok((g.busyMs() - 153) / 10_000 <= 0.1, `${g.busyMs() - 153} ms of scans in 10 s`);
	});

	it("554 readings (a 163 ms scan), Read every 250 ms: a read every seventh tick instead of every tick", () => {
		const g = gadget(() => 163);
		timerTicks(g.subject, 250, 10_000);
		assert.deepEqual(from100s(g.starts), [0, 1750, 3500, 5250, 7000, 8750], "1,630 ms must pass after each start");
		assert.ok(g.busyMs() / 10_250 <= 0.1, `${g.busyMs()} ms of scans in 10.25 s`);
	});

	for (const [rows, scanMs, everyMs] of [[39, 8, 1000], [200, 39, 1000], [39, 8, 250]] as const) {
		it(`counterexample: ${rows} readings (a ${scanMs} ms scan), Read every ${everyMs} ms: every tick still reads`, () => {
			const g = gadget(() => scanMs);
			const ticks = timerTicks(g.subject, everyMs, 10_000);
			assert.equal(g.starts.length, ticks);
		});
	}

	it("counterexample: the rest follows the last scan, so a list that gets short again reads on every tick again", () => {
		let scanMs = 153;
		const g = gadget(() => scanMs);
		timerTicks(g.subject, 1000, 4000);
		assert.deepEqual(from100s(g.starts), [0, 2000, 4000]);
		scanMs = 8;
		mono = 106_000;
		g.subject.tick(true);
		for (const at of [107_000, 108_000, 109_000]) {
			mono = at;
			g.subject.tick(true);
		}
		assert.deepEqual(from100s(g.starts).slice(3), [6000, 7000, 8000, 9000]);
	});

	it("a tick inside the rest still tells every consumer, with the values it has, and cuts no Trend line", () => {
		const g = gadget(() => 153);
		const seen: string[] = [];
		g.subject.on("tick", () => seen.push(g.subject.getStatus().state));
		const ticks = timerTicks(g.subject, 1000, 10_000);
		assert.deepEqual(seen, Array.from({ length: ticks }, () => "ok"), "alert waits and faces are stepped on every tick, as before");
		const view = viewOf(g.subject, 110_500);
		assert.deepEqual(view.segments.map((s) => [s.open, s.endReason ?? null]), [[true, null]], "one unbroken run");
		assert.equal(view.cols.n, 6, "one sample per scan, none for a tick that read nothing");
	});

	it("a scan slow enough to rest past the 5 s tick-gap limit (600 ms) still draws one unbroken Trend line", () => {
		const g = gadget(() => 600);
		timerTicks(g.subject, 1000, 30_000);
		assert.deepEqual(from100s(g.starts), [0, 6000, 12_000, 18_000, 24_000, 30_000]);
		const view = viewOf(g.subject, 131_000);
		assert.deepEqual(view.segments.map((s) => [s.open, s.endReason ?? null]), [[true, null]], "a rest is not a sleep: the run stays open across it");
		assert.equal(view.cols.n, 6);
	});

	// What a scan took is read off a clock that keeps running while the PC
	// sleeps or the thread is held up, so a scan caught that way did not cost
	// what the clock says. The rule: no rest is longer than 10 s. That is
	// under the 15 s after which Gadget values nobody rewrote are called not
	// updating, and above what a real list needs: the key holds 1,024
	// readings at most, and 1,000 scan in 380 ms, a rest of 3.8 s.
	it("the PC sleeps for 8 h inside one scan: the next tick reads, and values HWiNFO stopped writing are not updating 15 s later", () => {
		let scanMs = 153;
		let writing = true;
		let revision = 0;
		const starts: number[] = [];
		const subject = fixture(() => {
			starts.push(mono);
			mono += scanMs;
			if (writing) revision++;
			return snapshot(1_700_000_000 + revision, [reading(40 + revision)], { freshnessRevision: revision });
		}, "gadget");
		subject.setSourceMode("gadget");
		timerTicks(subject, 1000, 4000);
		// The lid closes while the scan at 6 s runs. It returns 8 h later
		// with what HWiNFO wrote before the sleep, and HWiNFO writes
		// nothing after it.
		scanMs = 8 * 3_600_000;
		mono = 106_000;
		subject.tick(true);
		assert.equal(subject.getStatus().state, "ok", "precondition: that scan saw a change");
		writing = false;
		scanMs = 153;
		const resumed = mono;
		const scansBefore = starts.length;
		const states: string[] = [];
		for (let second = 1; second <= 17; second++) {
			mono = resumed + second * 1000;
			subject.tick(true);
			states.push(subject.getStatus().state);
		}
		assert.equal((starts[scansBefore] ?? Number.NaN) - resumed, 1000, "the first tick after the resume reads: 80 h of rest was never owed");
		// Scans start 1, 3, 5 ... s after the resume (a 153 ms scan rests
		// 1.53 s). The one that starts at 15 s is the first to end more than
		// 15 s after the last change.
		assert.equal(states.indexOf("stale") + 1, 15, "ok through 14 s, not updating from the scan at 15 s");
	});

	it("a scan held up for 5 s: the next one starts 10 s after it began, not 50 s", () => {
		let scanMs = 153;
		const g = gadget(() => scanMs);
		mono = 100_000;
		g.subject.tick(true);
		scanMs = 5000;
		mono = 102_000;
		g.subject.tick(true);
		scanMs = 153;
		for (let at = 107_000; at <= 114_000; at += 1000) {
			mono = at;
			g.subject.tick(true);
		}
		assert.deepEqual(from100s(g.starts), [0, 2000, 12_000, 14_000], "held up from 2 s to 7 s; the rest ends at 12 s");
	});

	it("counterexample: the slowest list measured (1,000 readings, a 380 ms scan) keeps its whole 3.8 s rest", () => {
		const g = gadget(() => 380);
		timerTicks(g.subject, 1000, 12_000);
		assert.deepEqual(from100s(g.starts), [0, 4000, 8000, 12_000]);
	});

	// A skipped scan says nothing about any reading. What it cost is judged
	// by the samples on either side of it: up to the larger of 5 s and 2.5
	// scheduled reads apart, the Recent samples stay and the Trend line
	// carries on (a brief gap). A resting list is read on the first tick
	// after its rest, so its reads are scheduled up to Read every plus the
	// rest apart, and that is the interval the rule must count: with Read
	// every alone, a rest of 2 s or more put one skipped scan past 5 s.
	// HWiNFO's own key skipped 1 scan in 120 (PERF.md 2026-09-20). Each
	// scan below reads the next value up from 41.
	describe("a skipped scan on a resting list is judged by how far apart its reads are", () => {
		/** What both graphs hold after `forMs` of 1 s ticks from 100 s. */
		function graphs(scanMs: number, skipped: (scan: number) => boolean, forMs = 24_000): { starts: number[]; recent: number[]; trend: (string | boolean)[][] } {
			mono = 100_000;
			const g = gadget(() => scanMs, skipped);
			g.subject.subscribeSeries(KEY);
			timerTicks(g.subject, 1000, forMs);
			const view = viewOf(g.subject, 100_500 + forMs);
			return { starts: from100s(g.starts), recent: [...(g.subject.getSeries(KEY) ?? [])], trend: view.segments.map((s) => [s.endReason ?? "open", s.brief === true]) };
		}
		const CARRIES_ON = [["skipped", false], ["open", true]];
		const STARTS_AGAIN = [["skipped", false], ["open", false]];

		it("650 readings (a 234 ms scan, read every 3 s), one skipped scan: both graphs carry on", () => {
			const seen = graphs(234, (scan) => scan === 4);
			assert.deepEqual(seen.starts, [0, 3000, 6000, 9000, 12_000, 15_000, 18_000, 21_000, 24_000], "precondition: 2,340 ms of rest, so every third tick reads; the scan at 9 s is the skipped one");
			assert.deepEqual(seen.recent, [41, 42, 43, 44, 45, 46, 47, 48], "samples at 6 s and 12 s, inside 2.5 x (1 s + 2.34 s) = 8.35 s: none dropped, none made up");
			assert.deepEqual(seen.trend, CARRIES_ON);
		});

		it("1,000 readings (a 380 ms scan, read every 4 s), one skipped scan: both graphs carry on", () => {
			const seen = graphs(380, (scan) => scan === 4);
			assert.deepEqual(seen.starts, [0, 4000, 8000, 12_000, 16_000, 20_000, 24_000]);
			assert.deepEqual(seen.recent, [41, 42, 43, 44, 45, 46], "samples at 8 s and 16 s, inside 2.5 x (1 s + 3.8 s) = 12 s");
			assert.deepEqual(seen.trend, CARRIES_ON);
		});

		it("554 readings (a 153 ms scan, read every 2 s), the two scans a tick or untick in HWiNFO costs: both graphs carry on", () => {
			const seen = graphs(153, (scan) => scan === 4 || scan === 5);
			assert.deepEqual(seen.recent, [41, 42, 43, 44, 45, 46, 47, 48, 49, 50, 51], "samples at 4 s and 10 s, inside 2.5 x (1 s + 1.53 s) = 6.325 s");
			assert.deepEqual(seen.trend, CARRIES_ON);
		});

		it("counterexample: the limit still ends a line. 650 readings, two skipped scans: samples 9 s apart start both graphs again", () => {
			const seen = graphs(234, (scan) => scan === 4 || scan === 5);
			assert.deepEqual(seen.recent, [44, 45, 46, 47], "samples at 6 s and 15 s, past 8.35 s: the graph starts again at 15 s");
			assert.deepEqual(seen.trend, STARTS_AGAIN);
		});

		it("counterexample: a short list (39 readings, an 8 ms scan) keeps the 5 s limit it had", () => {
			const within = graphs(8, (scan) => scan >= 4 && scan <= 7, 10_000);
			assert.deepEqual(within.recent, [41, 42, 43, 44, 45, 46, 47], "samples at 2 s and 7 s: 5 s apart");
			assert.deepEqual(within.trend, CARRIES_ON);
			const past = graphs(8, (scan) => scan >= 4 && scan <= 8, 10_000);
			assert.deepEqual(past.recent, [44, 45, 46], "samples at 2 s and 8 s: 6 s apart, as before the rest existed");
			assert.deepEqual(past.trend, STARTS_AGAIN);
		});

		it("counterexample: the rest is Gadget's. After Data source moves to Shared Memory its limit is 5 s again", () => {
			mono = 100_000;
			const g = gadget(() => 380);
			g.subject.subscribeSeries(KEY);
			timerTicks(g.subject, 1000, 4000);
			assert.deepEqual(from100s(g.starts), [0, 4000], "precondition: a 3.8 s rest is in force");
			let pollTime = 10;
			let value = 60;
			let locked = false;
			g.subject.openProvider = () => ({ source: "shared-memory", close() {}, read: () => (locked ? null : snapshot(++pollTime, [reading(++value)])) });
			g.subject.setSourceMode("shared-memory");
			// Read at 5 s and 6 s, HWiNFO's lock taken from 7 s to 11 s,
			// read again at 12 s: samples 6 s apart.
			for (let at = 105_000; at <= 112_000; at += 1000) {
				locked = at >= 107_000 && at <= 111_000;
				tickAt(g.subject, at);
			}
			assert.deepEqual([...(g.subject.getSeries(KEY) ?? [])], [63], "past 5 s on Shared Memory, whatever Gadget rested before: the graph starts again");
			assert.deepEqual(viewOf(g.subject, 112_500).segments.map((s) => [s.endReason ?? "open", s.brief === true]), [["source", false], ...STARTS_AGAIN]);
		});
	});

	it("a failed scan counts: after one that threw 300 ms in, nothing is opened or read for 3 s", () => {
		let opens = 0;
		let reads = 0;
		let failing = false;
		let revision = 0;
		const subject = fixture(() => snapshot(0, []), "gadget");
		subject.openProvider = () => {
			opens++;
			return { source: "gadget", close() {}, read: () => {
				reads++;
				if (failing) {
					mono += 300;
					throw new HwinfoError("busy", "Gadget readings changed during the scan. Retrying automatically.");
				}
				mono += 10;
				revision++;
				return snapshot(1_700_000_000 + revision, [reading(40)], { freshnessRevision: revision });
			} };
		};
		subject.setSourceMode("gadget");
		mono = 100_000;
		subject.tick(true);
		assert.deepEqual([opens, reads, subject.getStatus().state], [1, 1, "ok"]);
		failing = true;
		mono = 101_000;
		subject.tick(true);
		assert.deepEqual([opens, reads], [1, 2], "the scan that fails");
		assert.equal(subject.isHolding(), true, "its values are held");
		for (const at of [102_000, 103_000]) {
			mono = at;
			subject.tick(true);
			assert.deepEqual([opens, reads], [1, 2], `${at - 101_000} ms after a 300 ms attempt began`);
			assert.equal(subject.getStatus().state, "ok");
		}
		mono = 104_000;
		subject.tick(true);
		assert.deepEqual([opens, reads], [2, 3], "3 s after it began the next attempt runs");
	});

	it("a failed open counts: after one that scanned for 300 ms and was refused, the next open waits 3 s", () => {
		let opens = 0;
		mock.method(GadgetRegistryProvider, "open", () => {
			opens++;
			mono += 300;
			throw new HwinfoError("busy", "Gadget readings changed during the scan. Retrying automatically.");
		});
		const subject = new (poller.constructor as unknown as { new (): Subject })();
		subject.setSourceMode("gadget");
		const opensAt: number[] = [];
		for (const at of [100_000, 101_000, 102_000, 103_000, 104_000]) {
			mono = Math.max(mono, at);
			subject.tick(true);
			opensAt.push(opens);
		}
		assert.deepEqual(opensAt, [1, 1, 1, 2, 2]);
		const status = subject.getStatus();
		assert.equal(status.state === "unavailable" ? status.reason : status.state, "busy", "and the face still says why");
	});

	it("a page return or a source change reads at once, inside a rest too", () => {
		const g = gadget(() => 153);
		mono = 100_000;
		g.subject.tick(true);
		mono = 100_500;
		g.subject.tick();
		assert.deepEqual(from100s(g.starts), [0, 500], "a direct tick has a caller reading the status right after it");
	});

	describe("Shared Memory is never rested", () => {
		it("a Shared Memory read that takes 500 ms is still followed by a read on the next tick", () => {
			const starts: number[] = [];
			let pollTime = 10;
			const subject = fixture(() => {
				starts.push(mono);
				mono += 500;
				return snapshot(++pollTime, [reading(40)]);
			});
			const ticks = timerTicks(subject, 1000, 5000);
			assert.equal(starts.length, ticks);
		});

		it("Data source moved to Shared Memory inside a Gadget rest: the next tick opens it", () => {
			const g = gadget(() => 153);
			mono = 100_000;
			g.subject.tick(true);
			let reads = 0;
			let pollTime = 10;
			g.subject.openProvider = () => ({ source: "shared-memory", close() {}, read: () => (reads++, snapshot(++pollTime, [reading(40)])) });
			g.subject.setSourceMode("shared-memory");
			mono = 101_000;
			g.subject.tick(true);
			assert.equal(reads, 1, "1 s after a 153 ms Gadget scan began");
		});

		it("Auto came back on Shared Memory after a slow Gadget scan failed: its next read is on the next tick", () => {
			mock.method(SharedMemoryProvider, "open", () => {
				throw new HwinfoError("not-running", "canned: no upgrade yet");
			});
			let reads = 0;
			let pollTime = 10;
			let layoutChanged = false;
			const subject = fixture(() => {
				mono += 153;
				if (layoutChanged) throw new HwinfoError("invalid", "canned: the key changed under the scan");
				return snapshot(1_700_000_001, [reading(40)], { freshnessRevision: 1 });
			}, "gadget");
			mono = 100_000;
			subject.tick(true);
			// The Gadget scan fails as unreadable and the reopen in the same
			// tick lands on Shared Memory, which is back.
			layoutChanged = true;
			subject.openProvider = () => ({ source: "shared-memory", close() {}, read: () => (reads++, snapshot(++pollTime, [reading(41)])) });
			mono = 102_000;
			subject.tick(true);
			assert.equal(reads, 1, "precondition: the same tick read Shared Memory");
			mono = 103_000;
			subject.tick(true);
			assert.equal(reads, 2, "847 ms after that scan ended, inside what would be its rest");
		});
	});
});
