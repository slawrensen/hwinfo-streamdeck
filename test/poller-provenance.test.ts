// Held observations keep their actual source and their evidence age.
//
// Opening a provider is not receiving a measurement: a source switch (the
// automatic upgrade, an explicit mode change, a stale reopen probe, a page
// return) whose first reads are skipped must keep publishing the held
// observation under the source it came from, with `sampleAgeMs` measured
// from its last real evidence, and the stale cue must fire on that clock.
//
// Drives fresh HwinfoPoller instances (poller.constructor) with canned
// providers, exactly like poller-series.test.ts. Time is pinned through
// performance.now (src/clock.ts reads it on every use). SharedMemoryProvider
// and GadgetRegistryProvider `open` are replaced so nothing here touches the
// live HWiNFO mapping or the registry. The env is set before the dynamic
// import because the poller reads it at module load.
process.env.HWINFO_STALE_AFTER_MS = "15000";
process.env.HWINFO_REOPEN_PROBE_MS = "5000";
process.env.HWINFO_UPGRADE_PROBE_MS = "15000";

import assert from "node:assert/strict";
import { after, afterEach, beforeEach, describe, it, mock } from "node:test";

import { KeyAlerts, type KeyAlertStatus } from "../src/alerts/key-alerts";
import { AlertStore } from "../src/alerts/store";
import { tickSignature } from "../src/detail/tick-signature";
import { ENTRY, ENTRY_CLASSIC_SIZE, HEADER, HEADER_SIZE, MAGIC_ACTIVE, SENSOR, SENSOR_CLASSIC_SIZE } from "../src/hwinfo/layout";
import { SnapshotParser } from "../src/hwinfo/reader";
import { HwinfoError, SensorType, type SensorSnapshot } from "../src/hwinfo/types";
import type { PollerStatus } from "../src/poller";
import { SessionStatsStore } from "../src/stats";
import { statusDialText, statusScreen, statusSentence } from "../src/ui/state-screens";

const { poller } = await import("../src/poller");
const { SharedMemoryProvider } = await import("../src/hwinfo/provider");
const { GadgetRegistryProvider } = await import("../src/hwinfo/gadget-registry");

const STALE = 15_000;

type Source = "shared-memory" | "gadget";
type Provider = { source: Source; read(): SensorSnapshot | null; close(): void };
type Subject = {
	openProvider(): Provider;
	tick(): void;
	provider: Provider | null;
	lastAdvanceAt: number;
	lastUpgradeProbeAt: number;
	lastReopenProbeAt: number;
	retain(): void;
	release(): void;
	setSourceMode(mode: "auto" | "shared-memory" | "gadget"): void;
	setReadingLinks(raw: unknown): void;
	subscribeSeries(key: string): void;
	getSeries(key: string): readonly number[] | undefined;
	getStatus(): PollerStatus;
	isHolding(): boolean;
	diagnostics(): { state: string; source?: string; reason?: string; sampleAgeMs: number | null };
};
const isolated = (): Subject => new (poller.constructor as unknown as { new (): Subject })();

let now = 0;
const realNow = performance.now;
performance.now = () => now;
after(() => { performance.now = realNow; });

// Shared Memory stamps are UTC epoch seconds, and a stamp with no earlier
// stamp to compare against is aged by the wall clock. Pinned to the moment
// the fixture stamp was written unless a case moves it.
const STAMPED_AT = 1_700_000_100_000;
let wall = STAMPED_AT;
const realDateNow = Date.now;
Date.now = () => wall;
after(() => { Date.now = realDateNow; });
beforeEach(() => { wall = STAMPED_AT; });

// The upgrade probe's only path. Absent unless a case says otherwise, so a
// Gadget phase never silently upgrades on a leftover seam from an earlier case.
const noSharedMemory = (): Provider => { throw new HwinfoError("not-running", "canned: shared memory absent"); };
let smOpen: () => Provider = noSharedMemory;
const realSmOpen = SharedMemoryProvider.open;
(SharedMemoryProvider as unknown as { open: () => unknown }).open = () => smOpen();
after(() => { (SharedMemoryProvider as unknown as { open: unknown }).open = realSmOpen; });
beforeEach(() => { smOpen = noSharedMemory; });

function snap(key: string, value: number, pollTime: number, extra: Partial<SensorSnapshot> = {}): SensorSnapshot {
	const reading = { key, type: SensorType.Temperature, sensorIndex: 0, id: 1, label: "Temperature", unit: "°C", value, valueMin: value, valueMax: value, valueAvg: value };
	return { pollTime, valueRevision: 1, version: 1, revision: 0, sensors: [{ index: 0, id: 1, instance: 0, name: "GPU" }], readings: [reading], byKey: new Map([[key, reading]]), ...extra };
}
const gadgetSnap = snap("g:GPU:Temperature", 50, 1_700_000_000, { freshnessRevision: 1 });
const smSnap = snap("f0001234:0:1000001", 51, 1_700_000_100);
const provider = (source: Source, read: () => SensorSnapshot | null): Provider => ({ source, read, close() {} });

function expectHeld(subject: Subject, state: string, source: Source, snapshot: SensorSnapshot, sampleAgeMs: number | null, staleForMs?: number): void {
	const status = subject.getStatus();
	assert.equal(status.state, state);
	if (status.state === "unavailable") return;
	assert.equal(status.source, source, "the published source is the provenance of the published snapshot");
	assert.equal(status.snapshot, snapshot, "the same observation object is still the one on the keys");
	assert.equal(subject.diagnostics().sampleAgeMs, sampleAgeMs);
	if (staleForMs !== undefined && status.state === "stale") assert.equal(status.staleForMs, staleForMs);
}

function expectGadgetCues(status: PollerStatus): void {
	assert.deepEqual(statusScreen(status)?.lines, ["Age unknown", "check Gadget"]);
	assert.equal(statusDialText(status)?.title, "Age unknown");
	assert.match(statusSentence(status), /Gadget/);
	assert.equal(tickSignature(status), "stale:gadget");
}

/** Real parser input, so its stamp/value revision contract participates in
 * the poller test. Only the byte transport and clocks are synthetic. */
function sharedMemoryFixture(): { bytes: Buffer; entry: number; open(): Provider } {
	const entry = HEADER_SIZE + SENSOR_CLASSIC_SIZE;
	const bytes = Buffer.alloc(entry + ENTRY_CLASSIC_SIZE);
	bytes.writeUInt32LE(MAGIC_ACTIVE, HEADER.magic);
	bytes.writeUInt32LE(1, HEADER.version);
	bytes.writeUInt32LE(2, HEADER.revision);
	bytes.writeBigInt64LE(BigInt(STAMPED_AT / 1000), HEADER.pollTime);
	bytes.writeUInt32LE(HEADER_SIZE, HEADER.sensorSectionOffset);
	bytes.writeUInt32LE(SENSOR_CLASSIC_SIZE, HEADER.sensorElementSize);
	bytes.writeUInt32LE(1, HEADER.sensorElementCount);
	bytes.writeUInt32LE(entry, HEADER.entrySectionOffset);
	bytes.writeUInt32LE(ENTRY_CLASSIC_SIZE, HEADER.entryElementSize);
	bytes.writeUInt32LE(1, HEADER.entryElementCount);
	bytes.writeUInt32LE(0xf0001234, HEADER_SIZE + SENSOR.id);
	bytes.write("GPU", HEADER_SIZE + SENSOR.labelOrig, "latin1");
	bytes.writeUInt32LE(SensorType.Temperature, entry + ENTRY.type);
	bytes.writeUInt32LE(0x1000001, entry + ENTRY.id);
	bytes.write("Temperature", entry + ENTRY.labelOrig, "latin1");
	bytes.write("°C", entry + ENTRY.unit, "latin1");
	for (const offset of [ENTRY.value, ENTRY.valueMin, ENTRY.valueMax, ENTRY.valueAvg]) bytes.writeDoubleLE(50, entry + offset);
	return { bytes, entry, open() {
		const parser = new SnapshotParser();
		return provider("shared-memory", () => parser.parse(bytes));
	} };
}

describe("withheld Shared Memory identities end consumer continuity", () => {
	for (const boundary of ["duplicate tuple", "missing owner"] as const) {
		it(`${boundary}: the real parser clears linked history and retained sessions before unique recovery`, () => {
			const subject = isolated();
			const fixture = sharedMemoryFixture();
			const bytes = Buffer.alloc(fixture.entry + 3 * ENTRY_CLASSIC_SIZE);
			fixture.bytes.copy(bytes);
			bytes.writeUInt32LE(3, HEADER.entryElementCount);
			for (const row of [1, 2]) {
				fixture.bytes.copy(bytes, fixture.entry + row * ENTRY_CLASSIC_SIZE, fixture.entry);
				bytes.writeUInt32LE(0x1000001 + row, fixture.entry + row * ENTRY_CLASSIC_SIZE + ENTRY.id);
			}
			const value = (row: number, number: number): void => {
				for (const offset of [ENTRY.value, ENTRY.valueMin, ENTRY.valueMax, ENTRY.valueAvg]) bytes.writeDoubleLE(number, fixture.entry + row * ENTRY_CLASSIC_SIZE + offset);
			};
			const saved = "f0001234:0:1000001";
			const alias = "g:GPU:Temperature";
			const healthy = "f0001234:0:1000002";
			const links = Object.freeze([Object.freeze({ sharedMemory: saved, gadget: alias, unit: "°C", sensorType: 1 })]);
			const savedLinks = JSON.stringify(links);
			const parser = new SnapshotParser();
			subject.openProvider = () => provider("shared-memory", () => parser.parse(bytes));
			subject.lastReopenProbeAt = Number.POSITIVE_INFINITY;
			subject.setReadingLinks(links);
			for (const key of [saved, alias, healthy]) subject.subscribeSeries(key);
			const current = (): SensorSnapshot => {
				const status = subject.getStatus();
				assert.equal(status.state, "ok");
				return status.snapshot;
			};
			const stats = new SessionStatsStore();
			const observe = (): void => {
				const snapshot = current();
				for (const key of [saved, alias, healthy]) {
					const reading = snapshot.byKey.get(key);
					assert.ok(reading);
					stats.observe(reading, snapshot, "shared-memory");
				}
			};
			now = 100_000;
			subject.tick();
			observe();
			value(0, 51);value(1, 60);
			now += 500;
			subject.tick();
			observe();
			assert.deepEqual(subject.getSeries(saved), [50, 51]);
			assert.deepEqual(subject.getSeries(alias), [50, 51]);
			const healthyStats = { ...stats.get(healthy) };
			const evidence = current().freshnessRevision;
			if (boundary === "duplicate tuple") bytes.writeUInt32LE(0x1000001, fixture.entry + 2 * ENTRY_CLASSIC_SIZE + ENTRY.id);
			else bytes.writeUInt32LE(7, fixture.entry + ENTRY.sensorIndex);
			value(0, 80);value(2, 900);
			now += 500;
			subject.tick();
			const withheld = current();
			assert.equal(withheld.byKey.has(saved), false);
			assert.equal(withheld.byKey.has(alias), false, "an explicit link cannot republish an ambiguous or ownerless endpoint");
			assert.equal(withheld.freshnessRevision, boundary === "duplicate tuple" ? evidence : (evidence ?? 0) + 1, "only the still-unique third row may supply evidence");
			assert.deepEqual(subject.getSeries(saved), []);
			assert.deepEqual(subject.getSeries(alias), []);
			assert.deepEqual(subject.getSeries(healthy), [50, 60]);
			stats.validateRetained(withheld, "shared-memory", new Set());
			assert.equal(stats.get(saved), undefined);
			assert.equal(stats.get(alias), undefined);
			assert.deepEqual(stats.get(healthy), healthyStats);
			const withheldEvidence = withheld.freshnessRevision;
			if (boundary === "duplicate tuple") bytes.writeUInt32LE(0x1000003, fixture.entry + 2 * ENTRY_CLASSIC_SIZE + ENTRY.id);
			else bytes.writeUInt32LE(0, fixture.entry + ENTRY.sensorIndex);
			now += 500;
			subject.tick();
			assert.equal(current().byKey.get(saved)?.value, 80);
			assert.equal(current().byKey.get(alias)?.value, 80);
			assert.equal(current().freshnessRevision, withheldEvidence, "unique recovery establishes a new baseline");
			assert.deepEqual(subject.getSeries(saved), []);
			assert.deepEqual(subject.getSeries(alias), []);
			observe();
			assert.deepEqual(stats.get(saved), { min: 80, max: 80, sum: 80, count: 1 });
			assert.deepEqual(stats.get(alias), { min: 80, max: 80, sum: 80, count: 1 });
			assert.deepEqual(stats.get(healthy), healthyStats);
			value(0, 81);
			now += 500;
			subject.tick();
			assert.deepEqual(subject.getSeries(saved), [81]);
			assert.deepEqual(subject.getSeries(alias), [81]);
			assert.deepEqual(subject.getSeries(healthy), [50, 60]);
			assert.equal(JSON.stringify(links), savedLinks, "saved pairing data is never migrated or rewritten");
		});
	}
});

describe("Shared Memory parser evidence reaches the poller with its real age", () => {
	for (const rebuild of [false, true]) {
		it(`a delayed timestamp-only ${rebuild ? "rebuild" : "fast-path read"} is stale, while a later finite value change is fresh`, () => {
			const subject = isolated();
			const fixture = sharedMemoryFixture();
			subject.openProvider = fixture.open;
			subject.lastReopenProbeAt = Number.POSITIVE_INFINITY;
			now = 100_000;
			subject.tick();
			assert.equal(subject.getStatus().state, "ok");
			assert.equal(subject.diagnostics().sampleAgeMs, 0);
			const session = subject.provider;
			// The producer polled at +2s, then froze. The same open parser
			// next observes that stamp at +20s, without any numeric change.
			fixture.bytes.writeBigInt64LE(BigInt(STAMPED_AT / 1000 + 2), HEADER.pollTime);
			if (rebuild) fixture.bytes.writeUInt32LE(3, HEADER.revision);
			now += 20_000;
			wall += 20_000;
			subject.tick();
			assert.equal(subject.provider, session, "the same parser observed both frames");
			assert.equal(subject.getStatus().state, "stale", "an 18-second-old stamp must not acquire observation-time freshness");
			assert.equal(subject.diagnostics().sampleAgeMs, 18_000);
			now += 1_000;
			wall += 1_000;
			subject.tick();
			assert.equal(subject.diagnostics().sampleAgeMs, 19_000, "identical bytes do not extend the evidence window");
			// Numeric evidence still works when the producer stamp is frozen.
			fixture.bytes.writeDoubleLE(51, fixture.entry + ENTRY.value);
			now += 1_000;
			wall += 1_000;
			subject.tick();
			assert.equal(subject.getStatus().state, "ok");
			assert.equal(subject.diagnostics().sampleAgeMs, 0);
		});
	}

	it("unchanged values with a current producer stamp remain live", () => {
		const subject = isolated();
		const fixture = sharedMemoryFixture();
		subject.openProvider = fixture.open;
		now = 100_000;
		subject.tick();
		for (let i = 1; i <= 4; i++) {
			now += 10_000;
			wall += 10_000;
			fixture.bytes.writeBigInt64LE(BigInt(wall / 1000), HEADER.pollTime);
			subject.tick();
			assert.equal(subject.getStatus().state, "ok");
			assert.equal(subject.diagnostics().sampleAgeMs, 0);
		}
	});

	it("a wall-clock jump cannot retract earned evidence or hide a finite value change", () => {
		const subject = isolated();
		const fixture = sharedMemoryFixture();
		subject.openProvider = fixture.open;
		now = 100_000;
		subject.tick();
		now += 1_000;
		wall += 3_600_000;
		fixture.bytes.writeBigInt64LE(BigInt(STAMPED_AT / 1000 + 1), HEADER.pollTime);
		subject.tick();
		assert.equal(subject.lastAdvanceAt, 100_000, "an old stamp cannot refresh or retract already earned evidence");
		assert.equal(subject.diagnostics().sampleAgeMs, 1_000);
		fixture.bytes.writeDoubleLE(51, fixture.entry + ENTRY.value);
		now += 1_000;
		subject.tick();
		assert.equal(subject.getStatus().state, "ok");
		assert.equal(subject.diagnostics().sampleAgeMs, 0, "a finite same-unit change still supplies current evidence despite clock skew");
	});

	it("a new parser after stop ages its first stamp even if values changed during the absence", () => {
		const subject = isolated();
		const fixture = sharedMemoryFixture();
		subject.openProvider = fixture.open;
		subject.lastReopenProbeAt = Number.POSITIVE_INFINITY;
		now = 100_000;
		subject.retain();
		const previous = subject.provider;
		subject.release();
		fixture.bytes.writeBigInt64LE(BigInt(STAMPED_AT / 1000 + 2), HEADER.pollTime);
		fixture.bytes.writeDoubleLE(63, fixture.entry + ENTRY.value);
		now += 20_000;
		wall += 20_000;
		subject.retain();
		try {
			assert.notEqual(subject.provider, previous);
			assert.equal(subject.getStatus().state, "stale");
			assert.equal(subject.diagnostics().sampleAgeMs, 18_000);
		} finally {
			subject.release();
		}
	});
});

describe("provenance: a provider swap whose first reads are skipped", () => {
	for (const transition of ["explicit switch", "automatic upgrade"] as const) {
		it(`${transition} ages an accepted Shared Memory observation independently of recent Gadget evidence`, () => {
			const subject = isolated();
			now = 100_000;
			if (transition === "explicit switch") subject.setSourceMode("gadget");
			subject.lastUpgradeProbeAt = now;
			subject.lastReopenProbeAt = Number.POSITIVE_INFINITY;
			subject.openProvider = () => provider("gadget", () => gadgetSnap);
			subject.tick();
			expectHeld(subject, "ok", "gadget", gadgetSnap, 0);
			now += 1_000;
			wall += 1_000;
			let current = snap("f0001234:0:1000001", 40, (wall - 60_000) / 1000, { freshnessRevision: 0 });
			const open = (): Provider => provider("shared-memory", () => current);
			if (transition === "explicit switch") {
				subject.openProvider = open;
				subject.setSourceMode("shared-memory");
			} else {
				smOpen = open;
				subject.lastUpgradeProbeAt = now - 15_000;
			}
			subject.tick();
			expectHeld(subject, "stale", "shared-memory", current, 60_000, 60_000);
			// A current producer stamp recovers normally after the source swap.
			now += 1_000;
			wall += 1_000;
			current = snap("f0001234:0:1000001", 41, wall / 1000, { freshnessRevision: 0 });
			subject.tick();
			expectHeld(subject, "ok", "shared-memory", current, 0);
		});
	}

	it("an accepted cold Gadget observation starts its own unknown age and transient hold", () => {
		const subject = isolated();
		now = 100_000;
		subject.openProvider = () => provider("shared-memory", () => smSnap);
		subject.tick();
		expectHeld(subject, "ok", "shared-memory", smSnap, 0);
		// The old observation is already older than the hold window when a
		// new Gadget observation is accepted without any producer evidence.
		now += STALE + 1_000;
		const cold = snap("g:GPU:Temperature", 50, 0, { freshnessRevision: 0 });
		let read: () => SensorSnapshot | null = () => cold;
		subject.openProvider = () => provider("gadget", () => read());
		subject.setSourceMode("gadget");
		subject.tick();
		expectHeld(subject, "stale", "gadget", cold, null);
		assert.equal(subject.lastAdvanceAt, 0, "unknown-age Gadget must not inherit evidence from Shared Memory");
		read = () => { throw new HwinfoError("busy", "synthetic scan collision"); };
		now += 1_000;
		subject.tick();
		expectHeld(subject, "stale", "gadget", cold, null);
		now += STALE;
		subject.tick();
		assert.equal(subject.getStatus().state, "unavailable", "the hold is bounded by the accepted Gadget read");
	});

	it("automatic upgrade to shared memory keeps the Gadget observation, its source and its age", () => {
		const subject = isolated();
		now = 100_000;
		subject.openProvider = () => provider("gadget", () => gadgetSnap);
		subject.lastUpgradeProbeAt = now;
		subject.tick();
		expectHeld(subject, "ok", "gadget", gadgetSnap, 0);
		now += 10_000;
		subject.tick();
		expectHeld(subject, "ok", "gadget", gadgetSnap, 10_000);
		// Shared memory becomes openable, but every read hits a busy mutex.
		let smRead: () => SensorSnapshot | null = () => null;
		smOpen = () => provider("shared-memory", () => smRead());
		subject.openProvider = () => provider("shared-memory", () => smRead());
		subject.lastUpgradeProbeAt = now - 15_000;
		now += 1_000;
		subject.tick();
		assert.equal(subject.provider?.source, "shared-memory", "the upgrade happened");
		expectHeld(subject, "ok", "gadget", gadgetSnap, 11_000);
		assert.equal(subject.lastAdvanceAt, 100_000, "the open minted no evidence");
		now = 100_000 + STALE - 100;
		subject.tick();
		expectHeld(subject, "ok", "gadget", gadgetSnap, STALE - 100);
		now = 100_000 + STALE + 100;
		subject.tick();
		expectHeld(subject, "stale", "gadget", gadgetSnap, STALE + 100, STALE + 100);
		expectGadgetCues(subject.getStatus());
		now += 11_000;
		subject.tick();
		expectHeld(subject, "stale", "gadget", gadgetSnap, STALE + 11_100, STALE + 11_100);
		expectGadgetCues(subject.getStatus());
		// The first accepted shared-memory read is the switch.
		smRead = () => smSnap;
		now += 1_000;
		subject.tick();
		expectHeld(subject, "ok", "shared-memory", smSnap, 0);
		assert.equal(tickSignature(subject.getStatus()).startsWith("ok:shared-memory:"), true);
	});

	it("an explicit source switch keeps the held observation until the new source is read", () => {
		const subject = isolated();
		now = 100_000;
		subject.openProvider = () => provider("shared-memory", () => smSnap);
		subject.tick();
		expectHeld(subject, "ok", "shared-memory", smSnap, 0);
		let gadgetRead: () => SensorSnapshot | null = () => null;
		subject.openProvider = () => provider("gadget", () => gadgetRead());
		now += 6_000;
		subject.setSourceMode("gadget");
		subject.tick();
		assert.equal(subject.provider?.source, "gadget");
		expectHeld(subject, "ok", "shared-memory", smSnap, 6_000);
		now = 100_000 + STALE + 100;
		subject.tick();
		expectHeld(subject, "stale", "shared-memory", smSnap, STALE + 100, STALE + 100);
		assert.deepEqual(statusScreen(subject.getStatus())?.lines, ["Not updating", "check sharing"]);
		assert.equal(tickSignature(subject.getStatus()), "stale:shared-memory");
		now += 6_000;
		subject.tick();
		expectHeld(subject, "stale", "shared-memory", smSnap, STALE + 6_100, STALE + 6_100);
		gadgetRead = () => gadgetSnap;
		now += 1_000;
		subject.tick();
		expectHeld(subject, "ok", "gadget", gadgetSnap, 0);
	});

	it("a stale reopen that lands on the other provider keeps the held snapshot's source on every skipped tick", () => {
		const subject = isolated();
		now = 100_000;
		subject.openProvider = () => provider("shared-memory", () => smSnap);
		subject.tick();
		let gadgetRead: () => SensorSnapshot | null = () => null;
		subject.openProvider = () => provider("gadget", () => gadgetRead());
		now += STALE + 1_000;
		subject.tick(); // the swap tick: probe lands on Gadget, its first read is skipped
		assert.equal(subject.provider?.source, "gadget");
		expectHeld(subject, "stale", "shared-memory", smSnap, STALE + 1_000, STALE + 1_000);
		now += 1_000;
		subject.tick(); // the next skipped tick used to relabel the same snapshot as Gadget
		expectHeld(subject, "stale", "shared-memory", smSnap, STALE + 2_000, STALE + 2_000);
		assert.deepEqual(statusScreen(subject.getStatus())?.lines, ["Not updating", "check sharing"]);
		const cold = snap("g:GPU:Temperature", 50, 0, { freshnessRevision: 0 });
		gadgetRead = () => cold;
		now += 1_000;
		subject.tick(); // an accepted Gadget read with no value evidence yet is Gadget's own unknown-age state
		const status = subject.getStatus();
		assert.equal(status.state, "stale");
		if (status.state !== "stale") return;
		assert.equal(status.source, "gadget");
		assert.equal(status.snapshot, cold);
		expectGadgetCues(status);
		gadgetRead = () => gadgetSnap;
		now += 1_000;
		subject.tick();
		expectHeld(subject, "ok", "gadget", gadgetSnap, 0);
	});

	it("a page return after the last release keeps the old observation's age", () => {
		const subject = isolated();
		now = 100_000;
		let smRead: () => SensorSnapshot | null = () => smSnap;
		subject.openProvider = () => provider("shared-memory", () => smRead());
		subject.retain();
		expectHeld(subject, "ok", "shared-memory", smSnap, 0);
		subject.release();
		smRead = () => null;
		now += STALE + 1_000;
		subject.retain(); // the first read after the reopen is skipped
		try {
			expectHeld(subject, "stale", "shared-memory", smSnap, STALE + 1_000, STALE + 1_000);
		} finally {
			subject.release();
		}
	});

	it("a frozen producer stays stale across a page return whose first read is accepted", () => {
		const subject = isolated();
		now = 100_000;
		subject.openProvider = () => provider("shared-memory", () => smSnap);
		subject.lastReopenProbeAt = Number.POSITIVE_INFINITY;
		subject.retain();
		expectHeld(subject, "ok", "shared-memory", smSnap, 0);
		now += STALE + 1_000;
		subject.tick();
		expectHeld(subject, "stale", "shared-memory", smSnap, STALE + 1_000, STALE + 1_000);
		subject.release();
		now += 2_000;
		subject.retain(); // same stamp, read accepted: reopening is not evidence
		try {
			expectHeld(subject, "stale", "shared-memory", smSnap, STALE + 3_000, STALE + 3_000);
			// The producer advances: live on that read.
			const advanced = snap("f0001234:0:1000001", 52, 1_700_000_130);
			subject.openProvider = () => provider("shared-memory", () => advanced);
			subject.provider = provider("shared-memory", () => advanced);
			now += 1_000;
			subject.tick();
			expectHeld(subject, "ok", "shared-memory", advanced, 0);
		} finally {
			subject.release();
		}
	});

	it("a producer that polled once more and then stopped during the absence is not live on the return", () => {
		const subject = isolated();
		now = 100_000;
		let current = smSnap;
		subject.openProvider = () => provider("shared-memory", () => current);
		subject.lastReopenProbeAt = Number.POSITIVE_INFINITY;
		subject.retain();
		expectHeld(subject, "ok", "shared-memory", smSnap, 0);
		subject.release();
		// One more poll two seconds after the plugin's last read, then nothing.
		current = snap("f0001234:0:1000001", 63, 1_700_000_102);
		now += 60_000;
		wall = STAMPED_AT + 60_000;
		subject.retain();
		try {
			expectHeld(subject, "stale", "shared-memory", current, 58_000, 58_000);
		} finally {
			subject.release();
		}
	});

	it("the evidence clock never runs backwards when the wall clock steps", () => {
		const subject = isolated();
		now = 100_000;
		let current = smSnap;
		subject.openProvider = () => provider("shared-memory", () => current);
		subject.tick();
		expectHeld(subject, "ok", "shared-memory", smSnap, 0);
		// The wall clock jumps an hour ahead; the producer keeps polling.
		wall = STAMPED_AT + 3_600_000;
		current = snap("f0001234:0:1000001", 52, 1_700_000_101);
		now += 1_000;
		subject.tick();
		expectHeld(subject, "ok", "shared-memory", current, 1_000);
		assert.equal(subject.lastAdvanceAt, 100_000, "an advance already earned is never pushed back");
	});

	it("a frozen producer stays stale across a Source change that lands on the same source", () => {
		const subject = isolated();
		now = 100_000;
		subject.openProvider = () => provider("shared-memory", () => smSnap);
		subject.lastReopenProbeAt = Number.POSITIVE_INFINITY;
		subject.retain();
		try {
			now += STALE + 1_000;
			subject.tick();
			assert.equal(subject.getStatus().state, "stale");
			subject.setSourceMode("shared-memory"); // Auto was already on shared memory
			expectHeld(subject, "stale", "shared-memory", smSnap, STALE + 1_000, STALE + 1_000);
		} finally {
			subject.release();
		}
	});

	it("a stamp that was already old when first seen is published with its real age", () => {
		const subject = isolated();
		now = 100_000;
		wall = STAMPED_AT + 60_000; // HWiNFO stopped polling a minute before the plugin looked
		subject.openProvider = () => provider("shared-memory", () => smSnap);
		subject.lastReopenProbeAt = Number.POSITIVE_INFINITY;
		subject.tick();
		expectHeld(subject, "stale", "shared-memory", smSnap, 60_000, 60_000);
		// A healthy producer's stamp is a second or two old: live at once.
		const healthy = isolated();
		wall = STAMPED_AT + 1_900;
		healthy.openProvider = () => provider("shared-memory", () => smSnap);
		healthy.tick();
		expectHeld(healthy, "ok", "shared-memory", smSnap, 1_900);
		// A stamp from the future (a clock stepped back) cannot be aged.
		const skewed = isolated();
		wall = STAMPED_AT - 30_000;
		skewed.openProvider = () => provider("shared-memory", () => smSnap);
		skewed.tick();
		expectHeld(skewed, "ok", "shared-memory", smSnap, 0);
	});

	it("a steady Gadget source is not reopened while it rests at Age unknown", () => {
		const subject = isolated();
		now = 100_000;
		let opened = 0;
		subject.openProvider = () => { opened++; return provider("gadget", () => gadgetSnap); };
		subject.tick();
		for (let i = 0; i < 60; i++) {
			now += 1_000;
			subject.tick();
		}
		assert.equal(subject.getStatus().state, "stale");
		assert.equal(opened, 1, "steady values are the resting state, not a reason to reopen the key");
	});

	it("a session that has never observed anything neither goes stale nor churns reopen probes", () => {
		const subject = isolated();
		now = 100_000;
		let opened = 0;
		let smRead: () => SensorSnapshot | null = () => null;
		subject.openProvider = () => { opened++; return provider("shared-memory", () => smRead()); };
		for (let i = 0; i < 5; i++) {
			subject.tick();
			now += 5_000;
		}
		assert.equal(subject.getStatus().state, "unavailable", "nothing has been polled yet");
		assert.equal(subject.diagnostics().sampleAgeMs, null);
		assert.equal(opened, 1, "the open session is kept and its read simply retried");
		smRead = () => smSnap;
		subject.tick();
		expectHeld(subject, "ok", "shared-memory", smSnap, 0);
	});
});

describe("the transient hold is bounded by the held observation, never by process uptime", () => {
	it("a cold Gadget key held at Age unknown rides out a momentary failure long after launch", () => {
		const subject = isolated();
		now = 3_600_000; // an hour of uptime: no evidence clock has ever started
		const cold = snap("g:GPU:Temperature", 50, 0, { freshnessRevision: 0 });
		let read: () => SensorSnapshot | null = () => cold;
		subject.openProvider = () => provider("gadget", () => read());
		subject.setSourceMode("gadget");
		subject.tick();
		assert.equal(subject.getStatus().state, "stale", "Age unknown");
		assert.equal(subject.lastAdvanceAt, 0);
		read = () => { throw new HwinfoError("busy", "synthetic scan collision"); };
		now += 1_000;
		subject.tick();
		const held = subject.getStatus();
		assert.equal(held.state, "stale", "the value stays on the key through a one-tick collision");
		if (held.state === "stale") assert.equal(held.snapshot, cold);
		assert.equal(subject.isHolding(), true, "the settings panel is told the values are held, not read");
		now += STALE + 1_000;
		subject.tick();
		assert.equal(subject.getStatus().state, "unavailable", "a failure that outlives the window still surfaces");
		assert.equal(subject.isHolding(), false, "an unavailable source is not a hold");
	});

	it("the hold ends the moment a read lands again", () => {
		const subject = isolated();
		now = 200_000;
		const cold = snap("g:GPU:Temperature", 50, 0, { freshnessRevision: 0 });
		let read: () => SensorSnapshot | null = () => cold;
		subject.openProvider = () => provider("gadget", () => read());
		subject.setSourceMode("gadget");
		subject.tick();
		assert.equal(subject.isHolding(), false);
		read = () => { throw new HwinfoError("busy", "synthetic scan collision"); };
		now += 1_000;
		subject.tick();
		assert.equal(subject.isHolding(), true);
		read = () => cold;
		now += 1_000;
		subject.tick();
		assert.equal(subject.isHolding(), false, "a landed read is no longer a hold");
	});
});

describe("auto mode reports a refused Gadget scan instead of an absent HWiNFO", () => {
	afterEach(() => mock.restoreAll());

	function attempt(primary: HwinfoError, fallback: HwinfoError): PollerStatus {
		const subject = isolated();
		smOpen = () => { throw primary; };
		mock.method(GadgetRegistryProvider, "open", () => { throw fallback; });
		subject.tick();
		return subject.getStatus();
	}

	it("a Gadget value that is not text surfaces as its own reason", () => {
		const status = attempt(new HwinfoError("not-running", "HWSM_NOT_FOUND: mapping not found"), new HwinfoError("invalid", "HWSM_REGISTRY_WRONG_TYPE: RegQueryValueExW: the value is not REG_SZ"));
		assert.equal(status.state, "unavailable");
		if (status.state !== "unavailable") return;
		assert.equal(status.reason, "invalid");
		assert.match(status.message, /not REG_SZ/);
	});

	it("a specific shared-memory diagnosis still outranks the fallback", () => {
		const status = attempt(new HwinfoError("access-denied", "mapping denied"), new HwinfoError("invalid", "HWSM_REGISTRY_WRONG_TYPE: RegQueryValueExW: the value is not REG_SZ"));
		assert.equal(status.state, "unavailable");
		if (status.state !== "unavailable") return;
		assert.equal(status.reason, "access-denied");
	});

	it("an absent Gadget key leaves the shared-memory diagnosis in charge", () => {
		const status = attempt(new HwinfoError("not-running", "HWSM_NOT_FOUND: mapping not found"), new HwinfoError("not-running", "registry key absent"));
		assert.equal(status.state, "unavailable");
		if (status.state !== "unavailable") return;
		assert.match(status.message, /mapping not found/);
	});
});

describe("a single-source mode never opens the other provider", () => {
	// The Start HWiNFO guidance says a single-source mode never checks the
	// other provider (external review AX09); this holds the poller to it.
	afterEach(() => mock.restoreAll());

	function opens(mode: "auto" | "shared-memory" | "gadget"): { status: PollerStatus; sharedMemory: number; gadget: number } {
		const subject = isolated();
		subject.setSourceMode(mode);
		let sharedMemory = 0;
		smOpen = () => {
			sharedMemory++;
			throw new HwinfoError("not-running", "canned: shared memory absent");
		};
		const gadget = mock.method(GadgetRegistryProvider, "open", () => {
			throw new HwinfoError("not-running", "canned: gadget key absent");
		});
		for (let i = 0; i < 3; i++) {
			now += 20_000;
			subject.tick();
		}
		return { status: subject.getStatus(), sharedMemory, gadget: gadget.mock.callCount() };
	}

	it("Shared Memory only: a failed open never tries Gadget", () => {
		const r = opens("shared-memory");
		assert.equal(r.status.state, "unavailable");
		assert.ok(r.sharedMemory >= 1, "Shared Memory was tried");
		assert.equal(r.gadget, 0);
	});

	it("Gadget registry only: a failed open never tries Shared Memory", () => {
		const r = opens("gadget");
		assert.equal(r.status.state, "unavailable");
		assert.ok(r.gadget >= 1, "Gadget was tried");
		assert.equal(r.sharedMemory, 0);
	});

	it("Auto tries both before it reports HWiNFO unavailable", () => {
		const r = opens("auto");
		assert.equal(r.status.state, "unavailable");
		assert.ok(r.sharedMemory >= 1 && r.gadget >= 1, JSON.stringify(r));
	});
});

// HWiNFO's own polling period is a setting, and its header says what it is
// (offset 44). A producer that stamps every scan on its published schedule
// is live between its scans, however far apart they are: the window that
// calls Shared Memory "Not updating" is the larger of 15 s and 2.5 of those
// scan periods. Every number below comes from that sentence and from the
// 5 s reopen check that already runs past 15 s, never from the code.
//
// The bytes are a real header 48 bytes long read by the real parser, so a
// period the reader refuses (0, a negative written as u32, more than an
// hour) reaches the poller exactly as HWiNFO would deliver it. The run
// ticks once a second, as the default Read every does.
describe("a producer slower than the 15 s window is live between its own scans", () => {
	const KEY = "f0001234:0:1000001";
	const SENSORS_AT = HEADER.pollingPeriod + 4;
	const ENTRY_AT = SENSORS_AT + SENSOR_CLASSIC_SIZE;

	/** `header`: the u32 at offset 44. Scans stamp the wall clock and move the value. */
	function producer(header: number, value: number): { stamp(wallMs: number, next: number): void; open(): Provider } {
		const bytes = Buffer.alloc(ENTRY_AT + ENTRY_CLASSIC_SIZE);
		bytes.writeUInt32LE(MAGIC_ACTIVE, HEADER.magic);
		bytes.writeUInt32LE(1, HEADER.version);
		bytes.writeUInt32LE(2, HEADER.revision);
		bytes.writeUInt32LE(SENSORS_AT, HEADER.sensorSectionOffset);
		bytes.writeUInt32LE(SENSOR_CLASSIC_SIZE, HEADER.sensorElementSize);
		bytes.writeUInt32LE(1, HEADER.sensorElementCount);
		bytes.writeUInt32LE(ENTRY_AT, HEADER.entrySectionOffset);
		bytes.writeUInt32LE(ENTRY_CLASSIC_SIZE, HEADER.entryElementSize);
		bytes.writeUInt32LE(1, HEADER.entryElementCount);
		bytes.writeUInt32LE(header >>> 0, HEADER.pollingPeriod);
		bytes.writeUInt32LE(0xf0001234, SENSORS_AT + SENSOR.id);
		bytes.write("GPU", SENSORS_AT + SENSOR.labelOrig, "latin1");
		bytes.writeUInt32LE(SensorType.Temperature, ENTRY_AT + ENTRY.type);
		bytes.writeUInt32LE(0x1000001, ENTRY_AT + ENTRY.id);
		bytes.write("Temperature", ENTRY_AT + ENTRY.labelOrig, "latin1");
		bytes.write("°C", ENTRY_AT + ENTRY.unit, "latin1");
		const stamp = (wallMs: number, next: number): void => {
			bytes.writeBigInt64LE(BigInt(Math.floor(wallMs / 1000)), HEADER.pollTime);
			for (const offset of [ENTRY.value, ENTRY.valueMin, ENTRY.valueMax, ENTRY.valueAvg]) bytes.writeDoubleLE(next, ENTRY_AT + offset);
		};
		stamp(wall, value);
		return { stamp, open() {
			// A session parses with its own parser, as a fresh open does.
			const parser = new SnapshotParser();
			return provider("shared-memory", () => parser.parse(bytes));
		} };
	}

	type Options = {
		/** The u32 in the header; the scan period itself unless a case lies. */
		header?: number;
		/** The reading's value at every scan; else it moves by one a scan. */
		value?: number;
		/** HWiNFO stamps nothing after this second, and its mapping stays. */
		stopAt?: number;
		/** HWiNFO is gone from this second: every open fails, and a session
		 * already open keeps serving its last bytes, as a held mapping does. */
		exitAt?: number;
		/** Opens in these seconds find HWiNFO's mutex taken. */
		busyOpens?: readonly [from: number, to: number];
		/** The last key leaves at this second and the first returns at once. */
		pageReturnAt?: number;
		/** No key is on screen between these seconds, and nothing reads. */
		away?: readonly [from: number, to: number];
		/** A pair of readings is confirmed in the panel at this second. */
		linkAt?: number;
		alert?: Record<string, string>;
	};
	type Run = { states: string; screens: string[]; opens: number; ring: number; levels: string;
		/** The seconds at which the status reads as new data to every face. */
		moves: number[] };

	/** One letter a second: o ok, s stale, u unavailable. */
	function run(periodMs: number, seconds: number, opts: Options = {}): Run {
		const subject = isolated();
		subject.setSourceMode("shared-memory");
		now = 1_000_000;
		const startWall = wall;
		const source = producer(opts.header ?? periodMs, opts.value ?? 50);
		let opens = 0;
		let second = 0;
		smOpen = () => {
			opens++;
			if (opts.exitAt !== undefined && second >= opts.exitAt) throw new HwinfoError("not-running", "canned: HWiNFO exited");
			if (opts.busyOpens !== undefined && second >= opts.busyOpens[0] && second <= opts.busyOpens[1]) throw new HwinfoError("busy", "canned: mutex taken at open");
			return source.open();
		};
		subject.subscribeSeries(KEY);
		const alerts = new KeyAlerts(new AlertStore());
		const status = (): KeyAlertStatus => subject.getStatus() as KeyAlertStatus;
		let states = "";
		let levels = "";
		const screens = new Set<string>();
		const moves: number[] = [];
		subject.retain();
		let signature = tickSignature(subject.getStatus());
		try {
			if (opts.alert !== undefined) alerts.appear("k", { readingKey: KEY, ...opts.alert }, status(), now);
			for (second = 1; second <= seconds; second++) {
				now += 1000;
				wall += 1000;
				const scanning = second <= (opts.stopAt ?? Infinity) && second < (opts.exitAt ?? Infinity);
				if (scanning && (second * 1000) % periodMs === 0) source.stamp(wall, opts.value ?? 50 + (second * 1000) / periodMs);
				if (second === opts.linkAt) subject.setReadingLinks([{ sharedMemory: KEY, gadget: "g:GPU:Temperature", unit: "°C", sensorType: SensorType.Temperature }]);
				if (second === opts.pageReturnAt) {
					subject.release();
					subject.retain();
				} else if (second === opts.away?.[0]) {
					subject.release();
				} else if (second === opts.away?.[1]) {
					subject.retain();
				} else if (opts.away === undefined || second < opts.away[0] || second > opts.away[1]) {
					subject.tick();
				}
				alerts.tick(status(), now);
				states += subject.getStatus().state[0];
				levels += alerts.view("k").face.level[0];
				if (tickSignature(subject.getStatus()) !== signature) moves.push(second);
				signature = tickSignature(subject.getStatus());
				screens.add(statusScreen(subject.getStatus())?.lines.join(" / ") ?? "(values)");
			}
			assert.equal(startWall + seconds * 1000, wall);
			return { states, screens: [...screens], opens, ring: subject.getSeries(KEY)?.length ?? -1, levels, moves };
		} finally {
			subject.release();
		}
	}
	/** The first second a state shows, or 0. */
	const firstAt = (states: string, state: "s" | "u"): number => states.indexOf(state) + 1;

	for (const [periodMs, scans] of [[20_000, 6], [30_000, 6], [60_000, 6]] as const) {
		it(`${periodMs / 1000} s scans: values on every tick, and one graph sample per scan`, () => {
			const out = run(periodMs, (scans - 1) * (periodMs / 1000));
			assert.equal(out.states.replaceAll("o", ""), "", `not live in ${out.states.replaceAll("o", "").length} of ${out.states.length} seconds`);
			assert.deepEqual(out.screens, ["(values)"]);
			assert.equal(out.ring, scans, "the stamp at the start and one per scan after it; a reopen check adds none");
		});
	}

	it("between two scans nothing is new to a face, though the reopen check reads the same scan in a new session every 5 s", () => {
		const slow = run(30_000, 120);
		assert.ok(slow.opens > 4, `the check ran: ${slow.opens} opens`);
		assert.deepEqual(slow.moves, [30, 60, 90, 120], "one move per scan");
		assert.deepEqual(run(2_000, 12).moves, [2, 4, 6, 8, 10, 12], "control: the usual 2 s scan");
		assert.deepEqual(run(30_000, 60, { value: 50 }).moves, [30, 60], "a scan that found the same values is still a scan");
		assert.deepEqual(run(30_000, 60, { linkAt: 20 }).moves, [20, 30, 60], "a pair confirmed between two scans shows at once, and once");
		assert.deepEqual(run(60_000, 100, { away: [50, 80] }).moves, [80], "a scan first seen 20 s late, on the page return, is new");
	});

	it("60 s scans: a reading held past Critical turns critical once its Alert after of 30 s has passed", () => {
		const slow = run(60_000, 300, { value: 95, alert: { critValue: "90", alertDwellMs: "30000" } });
		const usual = run(2_000, 60, { value: 95, alert: { critValue: "90", alertDwellMs: "30000" } });
		assert.equal(usual.levels.indexOf("c") + 1, 30, "control: at HWiNFO's usual 2 s the wait ends 30 s in");
		assert.equal(slow.levels.indexOf("c") + 1, 30, "the same reading waits the same 30 s whatever the scan period");
		assert.equal(slow.levels.slice(29).replaceAll("c", ""), "", "and stays critical between scans");
	});

	it("60 s scans: a page return between two scans shows values, not Not updating", () => {
		const out = run(60_000, 100, { pageReturnAt: 100 });
		assert.equal(out.states.at(-1), "o", "the stamp is 40 s old and the next scan is 20 s away");
	});

	it("the usual 2 s scan keeps every timing: Not updating 15 s after the last stamp", () => {
		const out = run(2_000, 60, { stopAt: 20 });
		assert.equal(firstAt(out.states, "s"), 36, "the last stamp came at 20 s");
		assert.deepEqual(out.screens, ["(values)", "Not updating / check sharing"]);
		assert.equal(out.ring, 0, "and the graph is cleared with it, as before");
	});

	it("a scan period up to 6 s is inside the 15 s window, which stays the limit", () => {
		assert.equal(firstAt(run(6_000, 60, { stopAt: 18 }).states, "s"), 34, "2.5 scans of 6 s are 15 s");
		assert.equal(firstAt(run(5_000, 60, { stopAt: 20 }).states, "s"), 36);
	});

	it("a 10 s scan is given 25 s: one late scan is not a stop", () => {
		assert.equal(firstAt(run(10_000, 80, { stopAt: 20 }).states, "s"), 46, "2.5 scans of 10 s after the stamp at 20 s");
	});

	it("60 s scans, HWiNFO stops stamping and its mapping stays: Not updating 150 s after the last stamp", () => {
		const out = run(60_000, 260, { stopAt: 60 });
		assert.equal(firstAt(out.states, "s"), 211, "2.5 scans of 60 s after the stamp at 60 s");
		assert.equal(out.states.slice(0, 210).replaceAll("o", ""), "");
	});

	for (const [exitAt, noticedAt, why] of [
		[62, 76, "the first check comes 15 s after the stamp at 60 s"],
		[70, 76, "the first check comes 15 s after the stamp at 60 s"],
		[100, 101, "the checks run every 5 s from 76 s"]
	] as const) {
		it(`60 s scans, HWiNFO exits at ${exitAt} s: Start HWiNFO at ${noticedAt} s, as soon as the usual scan would say`, () => {
			const out = run(60_000, 130, { exitAt });
			assert.equal(firstAt(out.states, "u"), noticedAt, why);
			assert.equal(out.states.slice(0, noticedAt - 1).replaceAll("o", ""), "", "values until then, never Not updating");
			assert.deepEqual(out.screens, ["(values)", "Start HWiNFO / check sharing"]);
		});
	}

	it("control: at the usual 2 s scan an exit is noticed on the same rule (15 s after the last stamp)", () => {
		const out = run(2_000, 60, { exitAt: 21 });
		assert.equal(firstAt(out.states, "u"), 36);
	});

	it("60 s scans: a mutex found taken by a reopen check is waited out, not shown as Source busy", () => {
		const out = run(60_000, 120, { busyOpens: [16, 18] });
		assert.equal(out.states.replaceAll("o", ""), "", out.states);
		assert.deepEqual(out.screens, ["(values)"]);
	});

	it("and a mutex that stays taken surfaces when the window closes, 150 s after the last stamp", () => {
		const out = run(60_000, 200, { busyOpens: [16, 200] });
		assert.equal(firstAt(out.states, "u"), 151);
		assert.deepEqual(out.screens, ["(values)", "Source busy / retrying"]);
	});

	describe("a period the header cannot mean does not stretch the window", () => {
		// One stamp at the start, then nothing: a HWiNFO that hangs with its
		// mapping open. The reader refuses 0, 99 ms and a negative; it accepts
		// an hour, and the poller counts no period longer than its own slowest
		// Read every (60 s), so the window never passes 150 s.
		for (const [header, name, staleAt] of [
			[0, "0", 16],
			[99, "99 ms", 16],
			[0xffffffff, "-1", 16],
			[3_600_000, "one hour", 151],
			[120_000, "two minutes", 151],
			[60_000, "one minute", 151]
		] as const) {
			it(`${name} in the header: Not updating at ${staleAt} s`, () => {
				const out = run(3_600_000, 170, { header, stopAt: 0 });
				assert.equal(firstAt(out.states, "s"), staleAt);
			});
		}
	});

	it("Gadget publishes no period and keeps 15 s: Age unknown 15 s after the last change seen", () => {
		const subject = isolated();
		subject.setSourceMode("gadget");
		now = 1_000_000;
		let revision = 1;
		subject.openProvider = () => provider("gadget", () => snap("g:GPU:Temperature", 50 + revision, 1_700_000_000 + revision, { freshnessRevision: revision }));
		subject.tick();
		let states = "";
		for (let second = 1; second <= 40; second++) {
			now += 1000;
			if (second <= 20) revision++;
			subject.tick();
			states += subject.getStatus().state[0];
		}
		assert.equal(firstAt(states, "s"), 36, "the last change came at 20 s");
		expectGadgetCues(subject.getStatus());
	});
});
