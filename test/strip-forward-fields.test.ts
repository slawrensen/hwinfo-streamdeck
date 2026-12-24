/**
 * A strip copy written to a dial other than the one it was read from keeps the
 * fields a newer version stored with it. Before this, joining a dial that had
 * no copy, Make independent of copies, and choosing a pasted copy ("this
 * dial") rebuilt the copy from the parsed config alone, so a newer build's
 * fields (screens, for one) were lost or the dial's old ones landed instead;
 * and two copies at the same revision that differed only in such a field read
 * as one authority.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";

import { applyStripEdit, planEditWrites, planJoin, planLeave, planLooksReset, planReid, planResolve, withStripGroup, type EditBase, type MemberDoc } from "../src/strip/edits";
import { resolveAuthority, type StripMember } from "../src/strip/registry";
import { stripConfigOf, stripGroupOf, type StripGroupCopy } from "../src/strip/settings";
import { loadPanelModels } from "./panel-models";
import { stampRewrites } from "./strip-older-build-driver";

const ID = "0123456789abcdef0123456789abcdef";
const NEW_ID = "aaaaaaaaaaaaaaaabbbbbbbbbbbbbbbb";

/** A stored copy as a newer version might write it: unknown fields at the
 * group, config and pane level (screens and screenCycle were such fields
 * until this build knew them; test/strip-screens.test.ts holds those). */
function stored(rev: number, tag: string): Record<string, unknown> {
	return {
		v: 1,
		id: ID,
		rev,
		joined: true,
		future: { group: tag },
		config: {
			layout: "whole",
			encoders: 6,
			futureList: [{ name: `screen ${tag}`, style: "meters", series: [{ key: "f0:0:3" }] }],
			futureValue: tag,
			panes: [{ style: "trend", series: [{ key: "f0:0:1" }], paneFuture: tag }, { style: "trend", series: [] }]
		}
	};
}

const copyOf = (raw: Record<string, unknown>): StripGroupCopy => stripGroupOf(raw) as StripGroupCopy;
const baseOf = (raw: Record<string, unknown>): EditBase => {
	const copy = copyOf(raw);
	return { id: copy.id, rev: copy.rev, config: copy.config };
};
const groupOf = (settings: Record<string, unknown>): Record<string, unknown> => settings.stripGroup as Record<string, unknown>;
const configOf = (settings: Record<string, unknown>): Record<string, unknown> => groupOf(settings).config as Record<string, unknown>;

describe("strip copies keep a newer version's fields on every write path", () => {
	it("a dial with no copy joins and takes the authority's fields", () => {
		const authority = baseOf(stored(4, "A"));
		const fresh: MemberDoc = { context: "fresh", settings: { readingKey: "f0:0:9" } };
		const plan = planJoin(authority, [fresh]);
		const config = configOf(plan.writes[0]?.settings ?? {});
		assert.deepEqual(config.futureList, [{ name: "screen A", style: "meters", series: [{ key: "f0:0:3" }] }]);
		assert.equal(config.futureValue, "A");
		assert.equal((config.panes as Record<string, unknown>[])[0]?.paneFuture, "A");
		assert.equal(plan.writes[0]?.settings.readingKey, "f0:0:9", "the dial's own settings stay");
	});

	it("Make independent of copies keeps the fields under the new id", () => {
		const authority = baseOf(stored(4, "A"));
		const member: MemberDoc = { context: "m", settings: { stripGroup: stored(4, "A") } };
		const plan = planReid(authority, NEW_ID, [member]);
		const group = groupOf(plan.writes[0]?.settings ?? {});
		assert.equal(group.id, NEW_ID);
		assert.equal(group.rev, 1);
		assert.equal((group.config as Record<string, unknown>).futureValue, "A");
		assert.deepEqual(group.future, { group: "A" }, "group-level fields follow the config they came with");
	});

	it("choosing a pasted copy writes the pasted copy's fields, not the dial's old ones", () => {
		const authority = baseOf(stored(4, "A"));
		const dialRaw = stored(4, "A");
		const pastedRaw = { ...stored(2, "B") };
		const dial: MemberDoc = { context: "d", settings: { stripGroup: dialRaw, stripGroupPasted: pastedRaw } };
		const other: MemberDoc = { context: "o", settings: { stripGroup: stored(4, "A") } };
		const plan = planResolve({ use: "thisDial", dial, prior: copyOf(dialRaw), foreign: copyOf(pastedRaw), authority, joined: [other] });
		for (const write of plan.writes) {
			const config = configOf(write.settings);
			assert.equal(config.futureValue, "B", `${write.context}: the pasted copy's field landed`);
			assert.deepEqual(config.futureList, [{ name: "screen B", style: "meters", series: [{ key: "f0:0:3" }] }]);
		}
		assert.equal(plan.writes.find((w) => w.context === "d")?.settings.stripGroupPasted, undefined, "the pasted copy kept apart goes");
	});

	it("an edit keeps the fields, and so does leaving", () => {
		const raw = stored(4, "A");
		const authority = baseOf(raw);
		const result = applyStripEdit(authority, 4, [{ op: "set", path: "window", value: "15m" }]);
		assert.equal(result.ok, true);
		if (!result.ok) return;
		const member: MemberDoc = { context: "m", settings: { stripGroup: raw } };
		const edited = configOf(planEditWrites(result.copy, [member])[0]?.settings ?? {});
		assert.equal(edited.window, "15m");
		assert.equal(edited.futureValue, "A");
		assert.equal((edited.panes as Record<string, unknown>[])[0]?.paneFuture, "A");
		const left = configOf(planLeave(authority, [member])[0]?.settings ?? {});
		assert.equal(left.futureValue, "A");
	});

	it("a copy written by this build and read back is the same copy", () => {
		const authority = baseOf(stored(4, "A"));
		const fresh: MemberDoc = { context: "fresh", settings: {} };
		const written = groupOf(planJoin(authority, [fresh]).writes[0]?.settings ?? {});
		const again = groupOf(planJoin(baseOf(written), [fresh]).writes[0]?.settings ?? {});
		assert.deepEqual(again, written);
	});
});

const K1 = "f0001234:0:1000001";
const K2 = "f0001234:0:1000002";
const K3 = "f0001234:0:1000003";
type Doc = Record<string, unknown>;
type Op = { op: string; path: string; value: unknown };

// The shipped panel model: the edits below are the ones it builds.
type Working = Doc & { panes: { series: Doc[]; bands: Doc[] }[]; readingFormats: Doc | null };
const { hwStripModel: panel } = loadPanelModels<{ workingOf(config: unknown): Working; diffOps(before: unknown, after: unknown): Op[] }>();

/** A strip copy as this build writes it, with a newer version's field inside
 * each entry of its lists (`later`): two formats, two readings, and three
 * alert bands, two of them on one reading. */
function listed(rev: number, later = true): Doc {
	const extra = (fields: Doc): Doc => (later ? fields : {});
	const overlays = { current: true, minmax: false, unit: true, legend: true, time: true };
	return {
		v: 1,
		id: ID,
		rev,
		joined: true,
		config: {
			layout: "whole",
			encoders: 4,
			window: "5m",
			sharedWindow: true,
			textDimSecondary: false,
			background: "clear",
			fahrenheit: false,
			decimals: "auto",
			panes: [
				{
					style: "trend",
					series: [{ key: K1, ...extra({ laterSeries: 1 }) }, { key: K2, name: "Second", ...extra({ laterSeries: 2 }) }],
					overlays,
					scale: {},
					bands: [
						{ key: K1, warn: 80, below: false, ...extra({ laterBand: "high" }) },
						{ key: K1, warn: 20, below: true, ...extra({ laterBand: "low" }) },
						{ key: K2, warn: 60, below: false, ...extra({ laterBand: "second" }) }
					]
				},
				{ style: "trend", series: [], overlays, scale: {}, bands: [] }
			],
			readingFormats: { [K1]: { unit: "GiB", decimals: "2", ...extra({ laterFormat: { keep: 1 } }) }, [K2]: { decimals: "1", ...extra({ laterFormat: { keep: 2 } }) } }
		}
	};
}
const paneOf = (copy: Doc): { series: Doc[]; bands: Doc[] } => ((copy.config as Doc).panes as { series: Doc[]; bands: Doc[] }[])[0] as { series: Doc[]; bands: Doc[] };
/** The expected copy: the stored one, one revision up, changed by hand. */
function next(change: (copy: Doc) => void, later = true): Doc {
	const copy = listed(5, later);
	change(copy);
	return copy;
}
/** What one edit writes into a dial holding `raw`. */
function afterEdit(raw: Doc, ops: readonly Op[]): Doc {
	const result = applyStripEdit(baseOf(raw), raw.rev, ops, { deviceEncoders: 4 });
	assert.ok(result.ok, JSON.stringify(result));
	return JSON.parse(JSON.stringify(groupOf(planEditWrites(result.copy, [{ context: "m", settings: { stripGroup: raw } }])[0]?.settings ?? {}))) as Doc;
}
/** The edit the panel sends when a person changes its working draft. */
function panelEdit(raw: Doc, change: (working: Working) => void): Op[] {
	const before = panel.workingOf(raw.config);
	const after = JSON.parse(JSON.stringify(before)) as Working;
	change(after);
	return panel.diffOps(before, after);
}

describe("a newer version's fields inside a strip's list entries", () => {
	const dial = (raw: Doc): MemberDoc => ({ context: "m", settings: { stripGroup: raw } });
	const WRITES: readonly { readonly name: string; readonly run: (raw: Doc) => Doc; readonly change: (copy: Doc) => void }[] = [
		{ name: "an edit of the Time window", run: (raw) => afterEdit(raw, [{ op: "set", path: "window", value: "15m" }]), change: (c) => void Object.assign(c.config as Doc, { window: "15m" }) },
		{ name: "Use it everywhere", run: (raw) => groupOf(planLooksReset(baseOf(raw), [dial(raw)]).writes[0]?.settings ?? {}), change: (c) => void delete (c.config as Doc).background },
		{ name: "the repair of a save that carried an older copy", run: (raw) => groupOf(withStripGroup({ label: "edited", stripGroup: listed(2) }, copyOf(raw))), change: (c) => void (c.rev = 4) },
		{ name: "a dial with no copy joining", run: (raw) => groupOf(planJoin(baseOf(raw), [{ context: "m", settings: {} }]).writes[0]?.settings ?? {}), change: (c) => void (c.rev = 4) },
		{ name: "leaving", run: (raw) => groupOf(planLeave(baseOf(raw), [dial(raw)])[0]?.settings ?? {}), change: (c) => void Object.assign(c, { rev: 4, joined: false }) },
		{ name: "Make independent of copies", run: (raw) => groupOf(planReid(baseOf(raw), NEW_ID, [dial(raw)]).writes[0]?.settings ?? {}), change: (c) => void Object.assign(c, { id: NEW_ID, rev: 1 }) },
		{
			name: "Use this dial's copy",
			run: (raw) => groupOf(planResolve({ use: "thisDial", dial: { context: "d", settings: { stripGroupPasted: raw } }, prior: undefined, foreign: copyOf(raw), authority: baseOf(listed(2, false)), joined: [dial(listed(2, false))] }).writes[0]?.settings ?? {}),
			change: () => {}
		}
	];
	for (const { name, run, change } of WRITES) {
		it(`${name} keeps them, in the formats, the readings and the bands`, () => {
			assert.deepEqual(run(listed(4)), next(change));
		});
	}

	it("one more reading ticked: the readings that stay keep theirs", () => {
		const ops = panelEdit(listed(4), (w) => void w.panes[0]?.series.push({ key: K3 }));
		assert.deepEqual(ops, [{ op: "set", path: "panes.0.series", value: [{ key: K1 }, { key: K2, name: "Second" }, { key: K3 }] }]);
		assert.deepEqual(afterEdit(listed(4), ops), next((c) => void paneOf(c).series.push({ key: K3 })));
	});

	it("one reading unticked: it takes its own with it, and does not get them back when it is ticked again", () => {
		const gone = afterEdit(listed(4), [
			{ op: "set", path: "panes.0.series", value: [{ key: K1 }] },
			{ op: "set", path: "panes.0.bands", value: [{ key: K1, warn: 80, below: false }, { key: K1, warn: 20, below: true }] }
		]);
		const without = next((c) => {
			paneOf(c).series.pop();
			paneOf(c).bands.pop();
		});
		assert.deepEqual(gone, without);
		assert.deepEqual(paneOf(afterEdit(gone, [{ op: "set", path: "panes.0.series", value: [{ key: K1 }, { key: K2, name: "Second" }] }])).series, [{ key: K1, laterSeries: 1 }, { key: K2, name: "Second" }]);
	});

	it("an alert band's number changed: the band keeps its own", () => {
		const ops = panelEdit(listed(4), (w) => void Object.assign(w.panes[0]?.bands[0] ?? {}, { warn: 85 }));
		assert.equal(ops.length, 1);
		assert.deepEqual(afterEdit(listed(4), ops), next((c) => void Object.assign(paneOf(c).bands[0] ?? {}, { warn: 85 })));
	});

	it("a band moved to another reading takes nobody else's, and that reading's band keeps its own", () => {
		const ops = panelEdit(listed(4), (w) => void Object.assign(w.panes[0]?.bands[0] ?? {}, { key: K2 }));
		assert.deepEqual(paneOf(afterEdit(listed(4), ops)).bands, [
			{ key: K2, warn: 80, below: false },
			{ key: K1, warn: 20, below: true, laterBand: "low" },
			{ key: K2, warn: 60, below: false, laterBand: "second" }
		]);
	});

	it("the first of two bands on one reading removed: the other keeps its own, never the removed one's", () => {
		const ops = panelEdit(listed(4), (w) => void w.panes[0]?.bands.shift());
		assert.deepEqual(afterEdit(listed(4), ops), next((c) => void paneOf(c).bands.shift()));
	});

	it("one reading's format changed: both keep theirs; one cleared is gone, and so is a cleared map", () => {
		const set = (value: unknown): Op[] => [{ op: "set", path: "readingFormats", value }];
		const formats = (copy: Doc): unknown => (copy.config as Doc).readingFormats;
		const changed = afterEdit(listed(4), set({ [K1]: { unit: "MB", decimals: "2" }, [K2]: { decimals: "1" } }));
		assert.deepEqual(formats(changed), { [K1]: { unit: "MB", decimals: "2", laterFormat: { keep: 1 } }, [K2]: { decimals: "1", laterFormat: { keep: 2 } } });
		const cleared = afterEdit(listed(4), set({ [K2]: { decimals: "1" } }));
		assert.deepEqual(formats(cleared), { [K2]: { decimals: "1", laterFormat: { keep: 2 } } });
		assert.deepEqual(formats(afterEdit(cleared, set({ [K1]: { decimals: "0" }, [K2]: { decimals: "1" } }))), { [K1]: { decimals: "0" }, [K2]: { decimals: "1", laterFormat: { keep: 2 } } }, "set again, it starts clean");
		assert.equal(formats(afterEdit(listed(4), set(null))), undefined);
	});

	it("a strip with none of them is written exactly as the edit says", () => {
		const raw = listed(4, false);
		const ops = panelEdit(raw, (w) => void w.panes[0]?.series.push({ key: K3 }));
		assert.deepEqual(afterEdit(raw, ops), next((c) => void paneOf(c).series.push({ key: K3 }), false));
	});
});

describe("the authority check sees a newer version's fields", () => {
	const member = (context: string, column: number, raw: Record<string, unknown>): StripMember => ({ context, deviceId: "dev", column, epoch: 1, copy: copyOf(raw), foreign: undefined, known: "" });

	it("two copies at the same revision that differ only in an unknown field are a tie", () => {
		const { tie } = resolveAuthority([member("a", 0, stored(4, "A")), member("b", 1, stored(4, "B"))]);
		assert.deepEqual(tie.sort(), ["a", "b"]);
	});

	it("equal copies agree, and the leftmost is the source", () => {
		const { authority, tie } = resolveAuthority([member("b", 1, stored(4, "A")), member("a", 0, stored(4, "A"))]);
		assert.deepEqual(tie, []);
		assert.equal(authority?.from, "a");
	});
});

describe("the unit stamp through a build that does not know it", () => {
	const older = JSON.parse(readFileSync(new URL("./golden/strip-older-build-stamp.json", import.meta.url), "utf8")) as { window: Record<string, unknown>; numbers: Record<string, unknown> };
	const scaleOf = (doc: Record<string, unknown>): Record<string, unknown> => ((doc.panes as Record<string, unknown>[])[0]?.scale ?? {}) as Record<string, unknown>;
	const bandOf = (doc: Record<string, unknown>): Record<string, unknown> => ((doc.panes as Record<string, unknown>[])[0]?.bands as Record<string, unknown>[])[0] ?? {};
	const limitsOf = (doc: Record<string, unknown>): Record<string, unknown> => (((doc.panes as Record<string, unknown>[])[1]?.group as Record<string, unknown>).limits ?? {}) as Record<string, unknown>;

	it("an older build's rewrite keeps displayUnit and displayUnitFor on the scale, a band and Group limits, and they still count here", () => {
		for (const pick of [scaleOf, bandOf, limitsOf]) {
			assert.equal(pick(older.window).displayUnit, "°C");
			assert.ok(typeof pick(older.window).displayUnitFor === "object");
		}
		const config = stripConfigOf(older.window);
		assert.equal(config.panes[0].scale.displayUnit, "°C");
		assert.equal(config.panes[0].bands[0]?.displayUnit, "°C");
		assert.equal(config.panes[1].group?.limits?.displayUnit, "°C");
	});

	it("after an older build changes a number, this build reads that scale and those limits as stored before the stamp", () => {
		const config = stripConfigOf(older.numbers);
		assert.deepEqual(config.panes[0].scale, { min: 30, max: 91 }, "the record says 90: legacy");
		assert.equal(config.panes[1].group?.limits?.displayUnit, undefined, "the record says 85: legacy");
		assert.equal(config.panes[0].bands[0]?.displayUnit, "°C", "the band it left alone still counts");
	});

	it("this build's own rewrite recomputes the record from the numbers it writes", () => {
		const own = stampRewrites();
		const window = own.window as Record<string, unknown>;
		assert.deepEqual(scaleOf(window), { min: 30, max: 90, displayUnit: "°C", displayUnitFor: { min: "30", max: "90" } });
		// A number changed without a stamp: the stamp no longer counts and is dropped.
		assert.deepEqual(scaleOf(own.numbers as Record<string, unknown>), { min: 30, max: 91 });
	});
});
