// The poller's series map doubles as the subscription registry: its keys
// say which readings collect sparkline history (see subscribeSeries). A
// poll-interval change must reset the RINGS (index-spaced samples cannot
// honestly span a cadence change) without dropping the KEYS, or every
// visible sparkline dies until its action replays. Drives the real
// poller singleton with a canned provider; ticks are called directly,
// no timers.
import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it, mock } from "node:test";

import { SensorType, type SensorSnapshot } from "../src/hwinfo/types";
import { BUSY_RETRIES, BUSY_RETRY_MS, poller } from "../src/poller";
import { compose } from "../src/actions/sensor-reading";
import { rotationReadings, overviewWindow } from "../src/rotation";
import { resolveDetailGroup } from "../src/detail/detail-group";
import { HwinfoError } from "../src/hwinfo/types";

type Seam = {
	openProvider(): { source: "shared-memory" | "gadget"; read(): SensorSnapshot | null; close(): void };
	tick(): void;
};

function snapshotAt(pollTime: number, value: number): SensorSnapshot {
	const reading = { key: "cpu:0:0", type: SensorType.Temperature, sensorIndex: 0, id: 0, label: "CPU", unit: "°C", value, valueMin: value, valueMax: value, valueAvg: value };
	return { pollTime, version: 1, revision: 1, sensors: [{ index: 0, id: 0, instance: 0, name: "CPU" }], readings: [reading], byKey: new Map([[reading.key, reading]]) };
}

describe("setIntervalMs keeps series subscriptions", () => {
	it("collection resumes after an interval change with no resubscribe", () => {
		const seam = poller as unknown as Seam;
		let pollTime = 0;
		let value = 10;
		seam.openProvider = () => ({ source: "shared-memory", read: () => snapshotAt(++pollTime, ++value), close: () => {} });
		poller.subscribeSeries("cpu:0:0");
		seam.tick();
		seam.tick();
		assert.deepEqual([...(poller.getSeries("cpu:0:0") ?? [])], [11, 12]);
		poller.setIntervalMs(2000);
		// Asserted WITHOUT a ?? fallback: an emptied ring and a dropped
		// subscription both read as "no samples" through one, and the
		// dropped subscription is exactly the defect.
		assert.deepEqual(poller.getSeries("cpu:0:0"), [], "the ring empties in place and the key stays subscribed");
		seam.tick();
		seam.tick();
		assert.deepEqual([...(poller.getSeries("cpu:0:0") ?? [])], [13, 14], "collection must resume without a resubscribe");
	});
});

describe("freshness evidence survives lifecycle changes", () => {
	type FreshnessSeam = Seam & { provider: ReturnType<Seam["openProvider"]> | null; lastAdvanceAt: number; lastReopenProbeAt: number; probeReopen(): void };
	type Subject = Pick<typeof poller, "setSourceMode" | "getStatus" | "diagnostics"> & FreshnessSeam;
	const isolated = (): Subject => new (poller.constructor as unknown as { new(): Subject })();

	it("cold Gadget diagnostics do not invent a sample age", () => {
		const subject = isolated();
		subject.setSourceMode("gadget");
		subject.openProvider = () => ({ source: "gadget", close() {}, read: () => ({ ...snapshotAt(0, 0), freshnessRevision: 0 }) });
		subject.tick();
		assert.equal(subject.getStatus().state, "stale");
		assert.equal(subject.diagnostics().sampleAgeMs, null, "provider-open time is not sample time");
	});

	it("topology revisions cannot keep a frozen producer fresh", () => {
		const subject = isolated();
		let revision = 1;
		subject.openProvider = () => ({ source: "shared-memory", close() {}, read: () => ({ ...snapshotAt(700, 40), valueRevision: revision++, freshnessRevision: 0 }) });
		subject.tick();
		subject.lastAdvanceAt = -60_000;
		subject.lastReopenProbeAt = Number.POSITIVE_INFINITY;
		subject.tick();
		assert.equal(subject.lastAdvanceAt, -60_000);
		assert.equal(subject.getStatus().state, "stale");
	});

	it("an invalid-session reopen does not refresh identical producer bytes", () => {
		const subject = isolated();
		let invalid = false;
		let opened = 0;
		subject.openProvider = () => {
			const generation = ++opened;
			return { source: "shared-memory", close() {}, read: () => {
				if (generation === 1 && invalid) throw new HwinfoError("invalid", "synthetic layout reopen");
				return { ...snapshotAt(700, 40), valueRevision: 1, freshnessRevision: 0 };
			} };
		};
		subject.tick();
		subject.lastAdvanceAt = -60_000;
		subject.lastReopenProbeAt = Number.POSITIVE_INFINITY;
		invalid = true;
		subject.tick();
		assert.equal(opened, 2);
		assert.equal(subject.lastAdvanceAt, -60_000);
		assert.equal(subject.getStatus().state, "stale");
	});

	it("repeated successful opens followed by busy reads cannot extend held freshness", () => {
		const subject = isolated();
		let busy = false;
		subject.openProvider = () => ({ source: "shared-memory", close() {}, read: () => {
			if (busy) throw new HwinfoError("busy", "synthetic read failure");
			return snapshotAt(700, 40);
		} });
		subject.tick();
		subject.lastAdvanceAt = -60_000;
		busy = true;
		for (let i = 0; i < 3; i++) {
			subject.tick();
			assert.equal(subject.lastAdvanceAt, -60_000);
			assert.equal(subject.getStatus().state, "unavailable");
		}
	});

	it("a stale reopen cannot label old shared-memory values as Gadget", () => {
		const subject = isolated();
		let source: "shared-memory" | "gadget" = "shared-memory";
		subject.openProvider = () => {
			const openedSource = source;
			return { source: openedSource, close() {}, read: () => snapshotAt(openedSource === "gadget" ? 0 : 700, openedSource === "gadget" ? 80 : 40) };
		};
		subject.tick();
		subject.lastAdvanceAt = -60_000;
		subject.lastReopenProbeAt = -60_000;
		source = "gadget";
		subject.tick();
		const status = subject.getStatus();
		assert.notEqual(status.state, "unavailable");
		if (status.state === "unavailable") return;
		assert.equal(status.source, "shared-memory", "held snapshot keeps its actual provenance until the new provider is read");
		assert.equal(status.snapshot.readings[0]?.value, 40);
	});
});

describe("integrity: subsecond sampling", () => {
	for (const interval of [250, 500, 1000]) {
		it(`${interval}ms captures revisions inside a second and steady producer stamps`, () => {
			const seam = poller as unknown as Seam & { dropProvider(): void };
			seam.dropProvider();
			const key = `cadence:${interval}:0`;
			let time = 1000;
			let revision = 1;
			let value = 40;
			seam.openProvider = () => ({ source: "shared-memory", close: () => {}, read: () => {
				const base = snapshotAt(Math.floor(time / 1000), value);
				const reading = { ...base.readings[0]!, key };
				return { ...base, valueRevision: revision, readings: [reading], byKey: new Map([[key, reading]]) };
			} });
			poller.setIntervalMs(interval);
			poller.subscribeSeries(key);
			seam.tick();
			for (let i = 0; i < 4; i++) { time += interval; revision++; value++; seam.tick(); }
			assert.deepEqual([...(poller.getSeries(key) ?? [])], [40, 41, 42, 43, 44]);
			seam.tick();
			assert.equal(poller.getSeries(key)?.length, 5, "a duplicate observation is not another sample");
			time += 1000;
			seam.tick();
			assert.deepEqual(poller.getSeries(key), [40, 41, 42, 43, 44, 44], "a new producer stamp with a steady value is a sample");
		});
	}
});

describe("integrity: explicit source links", () => {
	it("saved keys keep their measurement in both provider directions, layouts and lists", () => {
		const seam = poller as unknown as Seam & { dropProvider(): void; setReadingLinks?(raw: unknown): void };
		const links = [0, 1, 2, 3].map((i) => ({ sharedMemory: `f0001234:0:${100 + i}`, gadget: `g:Test Source:Reading ${i}`, unit: "°C", sensorType: 1 }));
		seam.setReadingLinks?.(links);
		for (const source of ["shared-memory", "gadget", "shared-memory"] as const) {
			seam.dropProvider();
			const readings = links.map((link, i) => ({ ...snapshotAt(20, 40 + i * 10).readings[0]!, key: source === "gadget" ? link.gadget : link.sharedMemory, id: i, label: `Reading ${i}` }));
			const snapshot = { ...snapshotAt(20, 40), freshnessRevision: 1, readings, byKey: new Map(readings.map((r) => [r.key, r])) };
			seam.openProvider = () => ({ source, close: () => {}, read: () => snapshot });
			seam.tick();
			const status = poller.getStatus();
			assert.equal(status.state, "ok");
			if (status.state !== "ok") throw new Error("expected available source");
			for (const endpoint of ["sharedMemory", "gadget"] as const) {
				const keys = links.map((link) => link[endpoint]);
				assert.deepEqual(keys.map((key): number | undefined => status.snapshot.byKey.get(key)?.value), [40, 50, 60, 70], `${source} serving ${endpoint} selections`);
				for (const keyLayout of [undefined, "dual", "triple", "quad"] as const) {
					const face = compose({ readingKey: keys[0], secondaryReadingKey: keys[1], quadReadingKey3: keys[2], quadReadingKey4: keys[3], keyLayout, label: "My CPU", quadLabels: true }, status);
					assert.doesNotMatch(face, /Sensor missing/);
					assert.match(face, />40(?:\.0)?</);
				}
				const rotation = rotationReadings(keys, keys[1], status.snapshot);
				assert.deepEqual(rotation.map((r) => r.value), [40, 50, 60, 70]);
				assert.equal(overviewWindow(rotation, keys[1], 3).selectedIndex, 1);
				const custom = resolveDetailGroup(status.snapshot, { readingKey: keys[0], detailMode: "custom", detailKeys: keys.slice(1), detailTitle: "Mine" });
				assert.deepEqual(custom?.keys, keys.slice(1));
				assert.deepEqual(custom?.keys.map((key): number | undefined => status.snapshot.byKey.get(key)?.value), [50, 60, 70]);
				assert.equal(resolveDetailGroup(status.snapshot, { readingKey: keys[0] })?.keys.length, 3, "source list excludes the linked opener");
			}
		}
		seam.setReadingLinks?.([]);
	});
});

// The source-link pairs are explicit assertions by the user. Conflicting
// assertions must all be refused instead of making encounter order win.
describe("refutation: links and history", () => {
	it("a parser revision reset after reopen never refreshes a frozen producer", () => {
		const seam = poller as unknown as Seam & { dropProvider(): void; probeReopen(): void; lastAdvanceAt: number; lastReopenProbeAt: number };
		seam.dropProvider();
		let revision = 9;
		let value = 40;
		seam.openProvider = () => ({ source: "shared-memory", close: () => {}, read: () => ({ ...snapshotAt(700, value), valueRevision: revision }) });
		seam.tick();
		const advance = seam.lastAdvanceAt = -60_000;
		for (let i = 0; i < 3; i++) {
			seam.lastReopenProbeAt = -60_000;
			seam.probeReopen();
			revision = 1;
			seam.tick();
			assert.equal(seam.lastAdvanceAt, advance, "decoding the same bytes in a new parser is not producer evidence");
			assert.equal(poller.getStatus().state, "stale");
		}
		value = 41;
		revision++;
		seam.tick();
		assert.equal(poller.getStatus().state, "ok", "a subsequent same-second value change resumes normally");
	});
	it("topology-only revisions do not invent points, a skipped read keeps the ring, and units and missing readings reset it", () => {
		const seam = poller as unknown as Seam & { dropProvider(): void };
		seam.dropProvider();
		const key = "cpu:0:0";
		let current: SensorSnapshot | null = { ...snapshotAt(500, 40), valueRevision: 1 };
		seam.openProvider = () => ({ source: "shared-memory", close: () => {}, read: () => current });
		poller.setIntervalMs(500);
		poller.subscribeSeries(key);
		seam.tick();
		current = { ...current, valueRevision: 2 };
		seam.tick();
		assert.deepEqual([...(poller.getSeries(key) ?? [])], [40]);
		// Through 1.8 this read emptied every Recent samples graph, and at
		// HWiNFO's 2 s they took 72 s to fill again; the plugin's own log
		// showed it 84 times in 23 days. One missed read says nothing about
		// the reading, so the samples stay. Nothing is added for the miss:
		// the next sample simply follows the last one.
		current = null;
		seam.tick();
		assert.deepEqual([...(poller.getSeries(key) ?? [])], [40], "a skipped read keeps the samples and adds none");
		current = { ...snapshotAt(501, 41), valueRevision: 3 };
		seam.tick();
		assert.deepEqual([...(poller.getSeries(key) ?? [])], [40, 41], "and the next sample continues the line");
		current = { ...snapshotAt(502, 80), valueRevision: 4 };
		const reading = { ...current.readings[0]!, unit: "°F" };
		current = { ...current, readings: [reading], byKey: new Map([[key, reading]]) };
		seam.tick();
		assert.deepEqual([...(poller.getSeries(key) ?? [])], [80], "never join native units across a unit rewrite");
		current = { ...current, readings: [], byKey: new Map() };
		seam.tick();
		assert.deepEqual(poller.getSeries(key), [], "a missing reading ends its segment");
	});
});

// One read that finds HWiNFO's lock taken through every retry used to empty
// every Recent samples graph. The samples now stay across the miss, and they
// are cleared only when the next sample comes later than the limit a Trend
// window already uses for the same question (the history store's brief gap):
// the larger of 5 s and 2.5 of HWiNFO's scan period or of Read every,
// measured from the last sample before the miss. Expected rings below are
// that rule applied by hand. Nothing is ever added for the read that missed.
describe("a missed read keeps Recent samples; a long one starts them again", () => {
	type Provider = { source: "shared-memory" | "gadget"; read(): SensorSnapshot | null; close(): void };
	type Subject = Pick<typeof poller, "getStatus" | "getSeries" | "subscribeSeries" | "setIntervalMs" | "setSourceMode"> & { openProvider(): Provider; tick(polling?: boolean): void };
	const KEY = "cpu:0:0";

	let mono = 0;
	let clock: ReturnType<typeof mock.method> | null = null;
	beforeEach(() => {
		mono = 700_000;
		clock = mock.method(performance, "now", () => mono);
	});
	afterEach(() => {
		clock?.mock.restore();
		clock = null;
	});

	/** HWiNFO writes a new stamp and the next value (40, 41, 42 ...) every
	 * `scanMs`. `run` plays the timer's ticks up to `untilMs`, carrying on
	 * from the last call; `locked` says when HWiNFO's lock is taken, and a
	 * tick that finds it taken runs out its retries, as the timer does. */
	function rig(options: { scanMs?: number; period?: number; readEveryMs?: number; source?: Provider["source"] } = {}): { subject: Subject; ring(): number[]; run(untilMs: number, locked?: (atMs: number) => boolean, shape?: (snapshot: SensorSnapshot) => SensorSnapshot): void } {
		const scanMs = options.scanMs ?? 2000;
		const stepMs = options.readEveryMs ?? 1000;
		const source = options.source ?? "shared-memory";
		const subject = new (poller.constructor as unknown as { new (): Subject })();
		if (source === "gadget") subject.setSourceMode("gadget");
		if (stepMs !== 1000) subject.setIntervalMs(stepMs);
		let at = 0;
		let lockedAt: (atMs: number) => boolean = () => false;
		let shapeOf: (snapshot: SensorSnapshot) => SensorSnapshot = (snapshot) => snapshot;
		subject.openProvider = () => ({ source, close() {}, read: () => {
			if (lockedAt(at)) return null;
			const scans = Math.floor(at / scanMs);
			const base = snapshotAt(1000 + scans, 40 + scans);
			return shapeOf({ ...base, ...(options.period === undefined ? {} : { producerPeriodMs: options.period }), ...(source === "gadget" ? { freshnessRevision: 1 + scans } : {}) });
		} });
		subject.subscribeSeries(KEY);
		let started = false;
		return {
			subject,
			ring: () => [...(subject.getSeries(KEY) ?? [])],
			run(untilMs, locked = () => false, shape = (snapshot) => snapshot) {
				lockedAt = locked;
				shapeOf = shape;
				for (at = started ? at + stepMs : 0; at <= untilMs; at += stepMs) {
					started = true;
					// The timer's tick, and its retries while the lock is taken.
					for (let retry = 0; retry <= BUSY_RETRIES; retry++) {
						mono = 700_000 + at + retry * BUSY_RETRY_MS;
						subject.tick(true);
						if (!lockedAt(at) || source === "gadget") break;
					}
				}
				at -= stepMs;
			}
		};
	}

	it("one read lost to HWiNFO's lock, Read every 1 s: every sample stays and the write is picked up a second late", () => {
		const r = rig();
		r.run(7000, (at) => at === 4000);
		assert.deepEqual(r.ring(), [40, 41, 42, 43], "the write at 4 s is read at 5 s; nothing was emptied");
	});

	it("the same with Read every 2 s: the write at 4 s is never seen, and no sample is made up for it", () => {
		const r = rig({ readEveryMs: 2000 });
		r.run(8000, (at) => at === 4000);
		assert.deepEqual(r.ring(), [40, 41, 43, 44], "40 at 0 s, 41 at 2 s, the read at 4 s missed, 43 at 6 s: no 42 and nothing in its place");
	});

	it("the limit: the next sample 5 s after the last one continues the line, 6 s after starts it again", () => {
		const within = rig();
		within.run(8000, (at) => at >= 3000 && at <= 6000);
		assert.deepEqual(within.ring(), [40, 41, 43, 44], "samples at 0 s and 2 s, then 7 s: 5 s apart");
		const past = rig();
		past.run(9000, (at) => at >= 3000 && at <= 7000);
		assert.deepEqual(past.ring(), [44], "samples at 0 s and 2 s, then 8 s: 6 s apart, so the graph starts again");
	});

	it("the limit follows HWiNFO's own scan period: at 10 s scans a 20 s hole is one missed scan, not a break", () => {
		const slow = rig({ scanMs: 10_000, period: 10_000 });
		slow.run(30_000, (at) => at >= 11_000 && at <= 29_000);
		assert.deepEqual(slow.ring(), [40, 41, 43], "20 s from the sample at 10 s to the one at 30 s, inside 2.5 scans");
		const unknown = rig({ scanMs: 10_000 });
		unknown.run(30_000, (at) => at >= 11_000 && at <= 29_000);
		assert.deepEqual(unknown.ring(), [43], "with no period in the header 20 s is past the 5 s limit (and past the 15 s stale window): the graph starts again");
	});

	it("the limit follows Read every too: at 5 s one missed read leaves samples 10 s apart, and they stay", () => {
		const r = rig({ readEveryMs: 5000 });
		r.run(20_000, (at) => at === 10_000);
		assert.deepEqual(r.ring(), [40, 42, 47, 50], "reads at 0, 5, 15 and 20 s; 10 s is inside 2.5 reads of 5 s");
	});

	it("a miss is judged once, by the sample after it: later samples just follow", () => {
		// A HWiNFO that scans every 6 s and gives no period in its header:
		// its samples are always more than the 5 s limit apart.
		const r = rig({ scanMs: 6000 });
		r.run(24_000, (at) => at === 7000);
		assert.deepEqual(r.ring(), [42, 43, 44], "the read at 7 s missed between the samples at 6 s and 12 s, so the graph starts again at 12 s and then grows");
		const never = rig({ scanMs: 6000 });
		never.run(24_000);
		assert.deepEqual(never.ring(), [40, 41, 42, 43, 44], "counterexample: with no read missed, samples 6 s apart are one line");
	});

	it("a skipped Gadget scan keeps the samples the same way", () => {
		const r = rig({ source: "gadget" });
		r.run(7000, (at) => at === 4000);
		assert.deepEqual(r.ring(), [40, 41, 42, 43]);
	});

	describe("every other boundary still clears, a miss before it or not", () => {
		it("stale: reads missed until 15 s after the last stamp empty the graph on that tick", () => {
			const r = rig();
			r.run(16_000, (at) => at >= 3000);
			assert.deepEqual(r.ring(), [40, 41], "16 s in, the stamp at 2 s is 14 s old: still shown");
			r.run(17_000, (at) => at >= 3000);
			assert.equal(r.subject.getStatus().state, "stale");
			assert.deepEqual(r.ring(), []);
		});

		it("a unit rewrite right after a miss", () => {
			const r = rig();
			r.run(4000, (at) => at === 4000);
			r.run(6000, undefined, (snapshot) => {
				const reading = { ...snapshot.readings[0]!, unit: "°F" };
				return { ...snapshot, readings: [reading], byKey: new Map([[KEY, reading]]) };
			});
			assert.deepEqual(r.ring(), [42, 43], "40 and 41 were °C samples");
		});

		it("a type change right after a miss", () => {
			const r = rig();
			r.run(4000, (at) => at === 4000);
			r.run(6000, undefined, (snapshot) => {
				const reading = { ...snapshot.readings[0]!, type: SensorType.Other };
				return { ...snapshot, readings: [reading], byKey: new Map([[KEY, reading]]) };
			});
			assert.deepEqual(r.ring(), [42, 43]);
		});

		it("a reading that is gone after a miss", () => {
			const r = rig();
			r.run(4000, (at) => at === 4000);
			r.run(5000, undefined, (snapshot) => ({ ...snapshot, readings: [], byKey: new Map() }));
			assert.deepEqual(r.ring(), []);
		});

		it("a source change after a miss", () => {
			const r = rig();
			r.run(4000, (at) => at === 4000);
			r.subject.openProvider = () => ({ source: "gadget", close() {}, read: () => ({ ...snapshotAt(2000, 90), freshnessRevision: 1 }) });
			r.subject.setSourceMode("gadget");
			mono += 1000;
			r.subject.tick();
			assert.deepEqual(r.ring(), [90], "nothing read from Shared Memory stays under a Gadget reading");
		});

		it("a read that throws (a source reopening) still empties them at once", () => {
			const r = rig();
			r.run(4000);
			r.subject.openProvider = () => ({ source: "shared-memory", close() {}, read: () => { throw new HwinfoError("busy", "canned: mutex taken at open"); } });
			(r.subject as unknown as { dropProvider(): void }).dropProvider();
			mono += 1000;
			r.subject.tick();
			assert.equal(r.subject.getStatus().state, "ok", "the values are held");
			assert.deepEqual(r.ring(), []);
		});

		it("a Read every change", () => {
			const r = rig();
			r.run(4000, (at) => at === 4000);
			r.subject.setIntervalMs(2000);
			assert.deepEqual(r.ring(), []);
		});
	});
});
