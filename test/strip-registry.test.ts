/**
 * Strip membership and authority: groups are device id + group id, the
 * authority is the highest revision among visible joined members, ties and
 * foreign copies are conflicts that are never written back, geometry comes
 * from src/devices.ts, and stale or out-of-order lifecycle events never move
 * a member.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { deriveCapabilities, type DeviceCapabilities } from "../src/devices";
import { StripRegistry, stripGroupKey, VIEW_LINEAGE_TTL_MS } from "../src/strip/registry";
import { stripGroupToJson, stripConfigOf, type StripGroupCopy } from "../src/strip/settings";

const ID = "0123456789abcdef0123456789abcdef";
const OTHER = "fedcba9876543210fedcba9876543210";
const DEVICES: Record<string, DeviceCapabilities> = {
	plus: deriveCapabilities({ type: 7, columns: 4, rows: 2 }),
	xl: deriveCapabilities({ type: 13, columns: 9, rows: 4 }),
	xl2: deriveCapabilities({ type: 13, columns: 9, rows: 4 }),
	mk2: deriveCapabilities({ type: 0, columns: 5, rows: 3 })
};
const caps = { get: (id: string): DeviceCapabilities => DEVICES[id] ?? deriveCapabilities({}) };

function copy(rev: number, opts: { id?: string; joined?: boolean; encoders?: number; layout?: string; window?: string } = {}): StripGroupCopy {
	return { v: 1, id: opts.id ?? ID, rev, joined: opts.joined ?? true, config: stripConfigOf({ layout: opts.layout ?? "whole", encoders: opts.encoders ?? 6, window: opts.window ?? "5m" }) };
}
const doc = (c: StripGroupCopy | undefined, extra: Record<string, unknown> = {}): Record<string, unknown> => ({ readingKey: "a:0:1", ...extra, ...(c === undefined ? {} : { stripGroup: stripGroupToJson(c) }) });

/** A page's dials arriving together: one moment on the clock, so a slow
 * test host never turns a later line of a test into a later arrival. */
function registryWith(members: { ctx: string; device?: string; column: number; copy?: StripGroupCopy }[]): StripRegistry {
	const r = new StripRegistry(caps, () => 0);
	for (const m of members) r.appear({ context: m.ctx, deviceId: m.device ?? "xl", column: m.column, settings: doc(m.copy) });
	return r;
}

describe("authority", () => {
	it("the highest revision among visible joined members wins, sourced from its column", () => {
		const r = registryWith([
			{ ctx: "a", column: 0, copy: copy(2) },
			{ ctx: "b", column: 1, copy: copy(5, { window: "15m" }) },
			{ ctx: "c", column: 2, copy: copy(3) }
		]);
		const g = r.group(stripGroupKey("xl", ID));
		assert.equal(g?.authority?.rev, 5);
		assert.equal(g?.authority?.from, "b");
		assert.equal(g?.authority?.config.window, "15m");
		assert.equal(g?.conflict, null);
	});

	it("an equal-revision tie with equal content is no conflict (leftmost source)", () => {
		const r = registryWith([
			{ ctx: "b", column: 3, copy: copy(4) },
			{ ctx: "a", column: 1, copy: copy(4) }
		]);
		const g = r.group(stripGroupKey("xl", ID));
		assert.equal(g?.conflict, null);
		assert.equal(g?.authority?.from, "a");
	});

	it("an equal-revision tie with different content is a tie conflict drawn from the leftmost copy", () => {
		const r = registryWith([
			{ ctx: "right", column: 4, copy: copy(4, { window: "1m" }) },
			{ ctx: "left", column: 2, copy: copy(4, { window: "15m" }) },
			{ ctx: "old", column: 0, copy: copy(1) }
		]);
		const g = r.group(stripGroupKey("xl", ID));
		assert.deepEqual(g?.conflict, { kind: "tie", contexts: ["left", "right"] });
		assert.equal(g?.authority?.from, "left");
		assert.equal(g?.authority?.config.window, "15m");
	});

	it("dormant copies never take part in the authority", () => {
		const r = registryWith([
			{ ctx: "a", column: 0, copy: copy(2) },
			{ ctx: "b", column: 1, copy: copy(9, { joined: false, window: "1m" }) }
		]);
		const g = r.group(stripGroupKey("xl", ID));
		assert.equal(g?.authority?.rev, 2);
		assert.deepEqual(g?.dormant.map((m) => m.context), ["b"]);
		assert.equal(r.claims("b"), false);
		assert.equal(r.memberStatus("b"), "dormant");
	});

	it("a copy with rev 0 (malformed) never outranks a valid copy", () => {
		const r = registryWith([{ ctx: "a", column: 0, copy: copy(1) }]);
		r.appear({ context: "z", deviceId: "xl", column: 1, settings: { stripGroup: { ...stripGroupToJson(copy(1, { window: "1m" })), rev: "99" } } });
		assert.equal(r.group(stripGroupKey("xl", ID))?.authority?.from, "a");
	});
});

describe("device scoping and geometry", () => {
	it("the same group id on two decks is two groups", () => {
		const r = registryWith([
			{ ctx: "a", device: "xl", column: 0, copy: copy(1) },
			{ ctx: "b", device: "xl2", column: 0, copy: copy(7, { window: "1m" }) }
		]);
		assert.equal(r.group(stripGroupKey("xl", ID))?.authority?.rev, 1);
		assert.equal(r.group(stripGroupKey("xl2", ID))?.authority?.rev, 7);
		assert.equal(r.groups().length, 2);
	});

	it("slots: pane and group offset from the encoder column (+ XL split)", () => {
		const r = registryWith([0, 1, 2, 3, 4, 5].map((column) => ({ ctx: `c${column}`, column, copy: copy(1, { layout: "split" }) })));
		assert.deepEqual([0, 1, 2, 3, 4, 5].map((c) => r.slotOf(`c${c}`)?.pane), [0, 0, 0, 1, 1, 1]);
		assert.deepEqual([0, 1, 2, 3, 4, 5].map((c) => r.slotOf(`c${c}`)?.offsetX), [0, 200, 400, 600, 800, 1000]);
	});

	it("a config designed for another encoder count is a mismatch (no slot, no stretching)", () => {
		const r = registryWith([{ ctx: "a", device: "plus", column: 0, copy: copy(1, { encoders: 6 }) }]);
		assert.equal(r.group(stripGroupKey("plus", ID))?.health, "mismatch");
		assert.equal(r.memberStatus("a"), "mismatch");
		assert.equal(r.claims("a"), true);
		assert.equal(r.slotOf("a"), undefined);
		const absent = registryWith([{ ctx: "b", device: "plus", column: 0, copy: { ...copy(1), config: stripConfigOf({}) } }]);
		assert.equal(absent.memberStatus("b"), "mismatch");
	});

	it("a device with no touch strip is the unknown-device state", () => {
		const r = registryWith([
			{ ctx: "a", device: "mk2", column: 0, copy: copy(1, { encoders: 4 }) },
			{ ctx: "b", device: "never-seen", column: 0, copy: copy(1, { encoders: 4 }) }
		]);
		assert.equal(r.memberStatus("a"), "unknown-device");
		assert.equal(r.memberStatus("b"), "unknown-device");
		assert.equal(r.slotOf("a"), undefined);
	});

	it("a column outside the device's encoders is outside, not a slot", () => {
		const r = registryWith([
			{ ctx: "a", device: "plus", column: 0, copy: copy(1, { encoders: 4 }) },
			{ ctx: "b", device: "plus", column: 5, copy: copy(1, { encoders: 4 }) }
		]);
		assert.equal(r.memberStatus("b"), "outside");
		assert.deepEqual(r.group(stripGroupKey("plus", ID))?.outside.map((m) => m.context), ["b"]);
	});
});

describe("epochs and lifecycle order", () => {
	it("every appear gets a new epoch; replays included", () => {
		const r = new StripRegistry(caps);
		const first = r.appear({ context: "a", deviceId: "xl", column: 0, settings: doc(copy(1)) }).epoch;
		const replay = r.appear({ context: "a", deviceId: "xl", column: 0, settings: doc(copy(1)) }).epoch;
		assert.ok(replay > first);
		assert.equal(r.isCurrent("a", first), false);
		assert.equal(r.isCurrent("a", replay), true);
	});

	it("a disappear whose column does not match the live record is ignored", () => {
		const r = registryWith([{ ctx: "a", column: 2, copy: copy(1) }]);
		assert.deepEqual(r.disappear("a", 3).groups, []);
		assert.ok(r.member("a"));
		assert.deepEqual(r.disappear("a", 2).groups, [stripGroupKey("xl", ID)]);
		assert.equal(r.member("a"), undefined);
		assert.deepEqual(r.disappear("a", 2).groups, []);
	});

	it("an appear on a new column before the old column's disappear: the late disappear changes nothing", () => {
		const r = new StripRegistry(caps);
		const one = r.appear({ context: "a", deviceId: "xl", column: 1, settings: doc(copy(1)) }).epoch;
		const two = r.appear({ context: "a", deviceId: "xl", column: 4, settings: doc(copy(1)) }).epoch;
		r.disappear("a", 1);
		assert.equal(r.member("a")?.column, 4);
		assert.equal(r.isCurrent("a", one), false);
		assert.equal(r.isCurrent("a", two), true);
		assert.equal(r.slotOf("a")?.offsetX, 800);
	});

	it("two contexts in one column: the later appear owns the slot, the other is outside", () => {
		const r = registryWith([
			{ ctx: "first", column: 1, copy: copy(1) },
			{ ctx: "second", column: 1, copy: copy(1) }
		]);
		assert.equal(r.slotOf("second")?.column, 1);
		assert.equal(r.slotOf("first"), undefined);
		assert.equal(r.memberStatus("first"), "outside");
	});

	it("deviceGone drops every member on that device only", () => {
		const r = registryWith([
			{ ctx: "a", device: "xl", column: 0, copy: copy(1) },
			{ ctx: "b", device: "xl", column: 1, copy: copy(1) },
			{ ctx: "c", device: "xl2", column: 0, copy: copy(1) }
		]);
		assert.deepEqual(r.deviceGone("xl").groups, [stripGroupKey("xl", ID)]);
		assert.equal(r.member("a"), undefined);
		assert.equal(r.member("b"), undefined);
		assert.ok(r.member("c"));
	});

	it("a group with no visible members is gone; its copies come back with their dials", () => {
		const r = registryWith([{ ctx: "a", column: 0, copy: copy(3) }]);
		r.disappear("a", 0);
		assert.equal(r.group(stripGroupKey("xl", ID)), undefined);
		r.appear({ context: "a", deviceId: "xl", column: 0, settings: doc(copy(3)) });
		assert.equal(r.group(stripGroupKey("xl", ID))?.authority?.rev, 3);
	});
});

describe("settings from outside the plugin", () => {
	it("an unchanged stripGroup in a new document is not a strip change", () => {
		const c = copy(2);
		const r = registryWith([{ ctx: "a", column: 0, copy: c }]);
		// The app reorders keys; the canonical comparison ignores that.
		const reordered = { label: "new", stripGroup: JSON.parse(JSON.stringify({ config: stripGroupToJson(c).config, joined: true, rev: 2, id: ID, v: 1 })) as unknown };
		assert.equal(r.settingsChanged("a", reordered).settings, "unrelated");
	});

	it("a stale whole document (same id, not newer) keeps the group and asks for a re-stamp", () => {
		const r = registryWith([
			{ ctx: "a", column: 0, copy: copy(4, { window: "15m" }) },
			{ ctx: "b", column: 1, copy: copy(4, { window: "15m" }) }
		]);
		const change = r.settingsChanged("a", doc(copy(3, { window: "1m" })));
		assert.equal(change.settings, "stale");
		assert.equal(change.restamp?.context, "a");
		assert.equal(change.restamp?.copy.rev, 4);
		assert.equal(change.restamp?.copy.config.window, "15m");
		assert.equal(r.group(stripGroupKey("xl", ID))?.authority?.config.window, "15m");
		assert.equal(r.group(stripGroupKey("xl", ID))?.conflict, null);
	});

	it("a document that lost its stripGroup (written from before the join) is stale too", () => {
		const r = registryWith([{ ctx: "a", column: 0, copy: copy(2) }]);
		const change = r.settingsChanged("a", { readingKey: "a:0:1" });
		assert.equal(change.settings, "stale");
		assert.equal(change.restamp?.copy.rev, 2);
		assert.equal(r.claims("a"), true);
	});

	it("a newer or different copy is foreign: shown as a conflict, never adopted", () => {
		const r = registryWith([
			{ ctx: "a", column: 0, copy: copy(2) },
			{ ctx: "b", column: 1, copy: copy(2) }
		]);
		const pasted = copy(9, { window: "1m" });
		const change = r.settingsChanged("b", doc(pasted));
		assert.equal(change.settings, "foreign");
		const g = r.group(stripGroupKey("xl", ID));
		assert.equal(g?.authority?.rev, 2);
		assert.equal(g?.authority?.config.window, "5m");
		assert.deepEqual(g?.conflict, { kind: "foreign", contexts: ["b"] });
		assert.equal(r.member("b")?.foreign?.rev, 9);
	});

	it("a pending foreign copy survives a page swipe instead of winning on max revision", () => {
		const r = registryWith([
			{ ctx: "a", column: 0, copy: copy(2) },
			{ ctx: "b", column: 1, copy: copy(2) }
		]);
		const pasted = doc(copy(9, { window: "1m" }));
		r.settingsChanged("b", pasted);
		r.disappear("a", 0);
		r.disappear("b", 1);
		r.appear({ context: "a", deviceId: "xl", column: 0, settings: doc(copy(2)) });
		r.appear({ context: "b", deviceId: "xl", column: 1, settings: pasted });
		const g = r.group(stripGroupKey("xl", ID));
		assert.equal(g?.authority?.rev, 2);
		assert.equal(g?.conflict?.kind, "foreign");
	});

	it("a foreign copy on an independent dial does not make it a member", () => {
		const r = registryWith([{ ctx: "solo", column: 0 }]);
		assert.equal(r.settingsChanged("solo", doc(copy(1, { id: OTHER }))).settings, "foreign");
		assert.equal(r.claims("solo"), false);
		assert.equal(r.group(stripGroupKey("xl", OTHER))?.conflict?.kind, "foreign");
	});

	it("the plugin's own write ends a conflict and becomes the accepted copy", () => {
		const r = registryWith([{ ctx: "a", column: 0, copy: copy(2) }]);
		r.settingsChanged("a", doc(copy(9, { window: "1m" })));
		r.noteWritten("a", doc(copy(10, { window: "1m" })));
		const g = r.group(stripGroupKey("xl", ID));
		assert.equal(g?.conflict, null);
		assert.equal(g?.authority?.rev, 10);
	});

	it("settings for a context that is not visible are untracked", () => {
		assert.equal(new StripRegistry(caps).settingsChanged("ghost", {}).settings, "untracked");
	});
});

describe("a copy that appears on a strip already on screen", () => {
	const KEY = stripGroupKey("xl", ID);
	/** A registry on a hand clock, with a strip of two dials at revision 2
	 * (5 min) that came into view at 0 and has stood for a minute. */
	function standing(): { r: StripRegistry; at: (ms: number) => void } {
		let t = 0;
		const r = new StripRegistry(caps, () => t);
		r.appear({ context: "a", deviceId: "xl", column: 0, settings: doc(copy(2)) });
		r.appear({ context: "b", deviceId: "xl", column: 1, settings: doc(copy(2)) });
		t = 60_000;
		return { r, at: (ms) => (t = ms) };
	}
	const strip = (r: StripRegistry): unknown[] => {
		const g = r.group(KEY);
		return [g?.authority?.rev, g?.authority?.config.window, g?.conflict];
	};

	it("a dial new to the plugin with a higher revision is a question, never the strip's setup", () => {
		const { r } = standing();
		const pasted = doc(copy(9, { window: "15m" }));
		r.appear({ context: "z", deviceId: "xl", column: 2, settings: pasted });
		assert.deepEqual(strip(r), [2, "5m", { kind: "foreign", contexts: ["z"] }]);
		assert.equal(r.claims("z"), false, "it is not in the strip");
		assert.equal(r.member("z")?.copy, undefined, "it has no copy of its own the plugin accepted");
		assert.equal(r.member("z")?.foreign?.rev, 9, "its copy waits for a choice");
		assert.equal(r.memberStatus("z"), "independent");
	});

	it("the same revision with another setup is a question too, never a tie the leftmost copy wins", () => {
		const { r } = standing();
		// Column 0 would be the leftmost top copy of a tie.
		r.disappear("a", 0);
		r.appear({ context: "z", deviceId: "xl", column: 0, settings: doc(copy(2, { window: "15m" })) });
		assert.deepEqual(strip(r), [2, "5m", { kind: "foreign", contexts: ["z"] }]);
		assert.equal(r.claims("z"), false);
	});

	it("an older copy, the same copy and a left copy join or wait as before, with no question", () => {
		const { r } = standing();
		r.appear({ context: "old", deviceId: "xl", column: 2, settings: doc(copy(1, { window: "1m" })) });
		r.appear({ context: "same", deviceId: "xl", column: 3, settings: doc(copy(2)) });
		r.appear({ context: "left", deviceId: "xl", column: 4, settings: doc(copy(9, { joined: false, window: "15m" })) });
		assert.deepEqual(strip(r), [2, "5m", null]);
		assert.deepEqual([r.memberStatus("old"), r.memberStatus("same"), r.memberStatus("left")], ["joined", "joined", "dormant"]);
		assert.equal(r.member("old")?.foreign, undefined);
	});

	it("the same group id on another deck is that deck's own strip", () => {
		const { r } = standing();
		r.appear({ context: "z", deviceId: "xl2", column: 0, settings: doc(copy(9, { window: "15m" })) });
		assert.deepEqual(strip(r), [2, "5m", null]);
		assert.equal(r.group(stripGroupKey("xl2", ID))?.authority?.rev, 9);
		assert.equal(r.claims("z"), true);
	});

	it("a strip coming into view takes its dials' copies by revision until a second passes with no new one", () => {
		let t = 0;
		const r = new StripRegistry(caps, () => t);
		r.appear({ context: "a", deviceId: "xl", column: 0, settings: doc(copy(2)) });
		t = 600;
		r.appear({ context: "b", deviceId: "xl", column: 1, settings: doc(copy(2)) });
		// 999 ms after the last dial it took: still the page arriving.
		t = 1599;
		r.appear({ context: "c", deviceId: "xl", column: 2, settings: doc(copy(5, { window: "15m" })) });
		assert.deepEqual(strip(r), [5, "15m", null], "the newest copy among a page's dials, as before");
		assert.equal(r.claims("c"), true);
		// A full second after it: the strip stands.
		t = 2599;
		r.appear({ context: "d", deviceId: "xl", column: 3, settings: doc(copy(9, { window: "1m" })) });
		assert.deepEqual(strip(r), [5, "15m", { kind: "foreign", contexts: ["d"] }]);
	});

	it("a dial that joined a standing strip with an older copy does not open it to a paste", () => {
		const { r, at } = standing();
		r.appear({ context: "old", deviceId: "xl", column: 2, settings: doc(copy(1)) });
		at(60_010);
		r.appear({ context: "z", deviceId: "xl", column: 3, settings: doc(copy(9, { window: "15m" })) });
		assert.deepEqual(strip(r), [2, "5m", { kind: "foreign", contexts: ["z"] }]);
	});

	it("a strip the plugin made itself stands at once", () => {
		const r = new StripRegistry(caps, () => 0);
		r.appear({ context: "a", deviceId: "xl", column: 0, settings: doc(undefined) });
		r.appear({ context: "b", deviceId: "xl", column: 1, settings: doc(undefined) });
		r.noteWritten("a", doc(copy(1)));
		r.noteWritten("b", doc(copy(1)));
		const held = r.appear({ context: "z", deviceId: "xl", column: 2, settings: doc(copy(9, { window: "15m" })) }).change.held;
		assert.deepEqual(strip(r), [1, "5m", { kind: "foreign", contexts: ["z"] }]);
		assert.deepEqual(held?.beside, ["a", "b"], "the dials its own write put in the strip say it stood, with no wait");
	});

	it("a copy is held beside the dials that were in the strip before its page began to arrive, never beside one that came with it", () => {
		const { r, at } = standing();
		// A dial of the arriving page that holds the setup on screen joins.
		r.appear({ context: "c", deviceId: "xl", column: 2, settings: doc(copy(2)) });
		assert.equal(r.claims("c"), true);
		const newer = doc(copy(9, { window: "15m" }));
		const first = r.appear({ context: "z", deviceId: "xl", column: 3, settings: newer }).change.held;
		assert.deepEqual(first?.beside, ["a", "b"], "the dial that came a moment before it was not there to see the strip stand");
		// Dials less than a second apart are still one page arriving.
		at(60_600);
		r.appear({ context: "d", deviceId: "xl", column: 4, settings: doc(copy(2)) });
		at(61_200);
		const besideOf = (): string[] => [...(r.appear({ context: "y", deviceId: "xl", column: 5, settings: newer }).change.held?.beside ?? ["not held"])].sort();
		assert.deepEqual(besideOf(), ["a", "b"], "1200 ms after the first dial of the page, 600 ms after the one before: the same page still");
		// A dial of the strip shown again keeps the time it has been in it.
		r.appear({ context: "a", deviceId: "xl", column: 0, settings: doc(copy(2)) });
		at(61_300);
		assert.deepEqual(besideOf(), ["a", "b"], "a replayed appear does not make a dial new to its strip");
		// One second with no dial arriving: the dials that came are the
		// strip's own now.
		at(62_300);
		assert.deepEqual(besideOf(), ["a", "b", "c", "d"]);
		assert.deepEqual(strip(r), [2, "5m", { kind: "foreign", contexts: ["z", "y"] }], "and all along the strip kept its setup");
	});

	it("a held copy let go means the page changed: the strip takes its page's dials by revision again, and stands a second after the last", () => {
		const { r, at } = standing();
		const newer = doc(copy(5, { window: "15m" }));
		r.appear({ context: "c", deviceId: "xl", column: 2, settings: doc(copy(2)) });
		assert.deepEqual(r.appear({ context: "z", deviceId: "xl", column: 3, settings: newer }).change.held?.beside, ["a", "b"]);
		// The page that showed the strip leaves; the dial that came with the
		// held one stays, in the strip.
		r.disappear("a", 0);
		r.disappear("b", 1);
		at(61_000);
		assert.deepEqual(strip(r), [2, "5m", { kind: "foreign", contexts: ["z"] }]);
		assert.equal(r.releaseHeld("z", newer), true);
		// The dial appears again with its document (the controller's step).
		const again = r.appear({ context: "z", deviceId: "xl", column: 3, settings: newer }).change;
		assert.equal(again.held, undefined, "not held again beside the dial that came with it");
		assert.deepEqual(strip(r), [5, "15m", null], "the newest copy among the page's dials");
		assert.equal(r.claims("z"), true);
		// Another dial of that page inside the second is taken the same way.
		at(61_900);
		assert.equal(r.appear({ context: "y", deviceId: "xl", column: 4, settings: doc(copy(7, { window: "1m" })) }).change.held, undefined);
		assert.deepEqual(strip(r), [7, "1m", null]);
		// A second after the last dial it took, the strip stands, and its
		// dials say so.
		at(62_900);
		const late = r.appear({ context: "x", deviceId: "xl", column: 5, settings: doc(copy(9)) }).change.held;
		assert.deepEqual(strip(r), [7, "1m", { kind: "foreign", contexts: ["x"] }]);
		assert.deepEqual([...(late?.beside ?? [])].sort(), ["c", "y", "z"]);
	});

	it("a dial that comes back with the document it left with is taken as before, even above the copy left on screen", () => {
		let t = 0;
		const r = new StripRegistry(caps, () => t);
		r.appear({ context: "stale", deviceId: "xl", column: 0, settings: doc(copy(2)) });
		r.appear({ context: "newer", deviceId: "xl", column: 1, settings: doc(copy(5, { window: "15m" })) });
		t = 60_000;
		// The newer dial is hidden (its dial stack turned): the older copy is all that is on screen.
		r.disappear("newer", 1);
		assert.deepEqual(strip(r), [2, "5m", null]);
		t = 120_000;
		r.appear({ context: "newer", deviceId: "xl", column: 1, settings: doc(copy(5, { window: "15m" })) });
		assert.deepEqual(strip(r), [5, "15m", null], "its own dial, its own document: no question");
		// The same dial back with another document is new to the plugin.
		r.disappear("newer", 1);
		t = 180_000;
		r.appear({ context: "newer", deviceId: "xl", column: 1, settings: doc(copy(9, { window: "1m" })) });
		assert.deepEqual(strip(r), [2, "5m", { kind: "foreign", contexts: ["newer"] }]);
	});

	it("a replayed appear that brings another setup to the only dial of a strip keeps the dial in its strip", () => {
		let t = 0;
		const r = new StripRegistry(caps, () => t);
		r.appear({ context: "a", deviceId: "xl", column: 0, settings: doc(copy(2)) });
		t = 60_000;
		r.appear({ context: "a", deviceId: "xl", column: 0, settings: doc(copy(9, { window: "15m" })) });
		assert.deepEqual(strip(r), [2, "5m", { kind: "foreign", contexts: ["a"] }]);
		assert.equal(r.claims("a"), true, "still a dial of its strip");
		assert.equal(r.member("a")?.foreign?.rev, 9);
	});

	it("a copy kept apart in its own field is a question at a cold start too, wherever its dial arrives", () => {
		for (const order of [
			["a", "b", "z"],
			["z", "a", "b"]
		]) {
			const r = new StripRegistry(caps, () => 0);
			const docs: Record<string, Record<string, unknown>> = { a: doc(copy(2)), b: doc(copy(2)), z: { readingKey: "a:0:1", stripGroupPasted: stripGroupToJson(copy(9, { window: "15m" })) } };
			for (const [i, ctx] of order.entries()) r.appear({ context: ctx, deviceId: "xl", column: i, settings: docs[ctx] });
			assert.deepEqual(strip(r), [2, "5m", { kind: "foreign", contexts: ["z"] }], order.join());
			assert.equal(r.claims("z"), false);
		}
	});
});

describe("independent dials", () => {
	it("absent stripGroup: independent, never claimed, no group", () => {
		const r = registryWith([{ ctx: "a", column: 0 }]);
		assert.equal(r.claims("a"), false);
		assert.equal(r.memberStatus("a"), "independent");
		assert.equal(r.groupOf("a"), undefined);
		assert.deepEqual(r.groups(), []);
	});
});

describe("view lineage across page swipes and same-device copies", () => {
	const KEY = stripGroupKey("xl", ID);
	function clocked(): { r: StripRegistry; at: (ms: number) => void } {
		let t = 0;
		return { r: new StripRegistry(caps, () => t), at: (ms) => (t = ms) };
	}
	const show = (r: StripRegistry, ctx: string, column: number, c: StripGroupCopy = copy(3)) => r.appear({ context: ctx, deviceId: "xl", column, settings: doc(c) }).change.shown;

	it("a new group comes into view fresh; members that follow it do not show it again", () => {
		const { r } = clocked();
		assert.deepEqual(show(r, "a0", 0), [{ key: KEY, restoreView: false }]);
		assert.equal(show(r, "a1", 1), undefined);
		assert.deepEqual(r.lineageOf(KEY), ["a0", "a1"]);
	});

	it("back from a page swipe within the TTL, the group's own members restore its view", () => {
		const { r, at } = clocked();
		show(r, "a0", 0);
		show(r, "a1", 1);
		at(1000);
		r.disappear("a0", 0);
		r.disappear("a1", 1);
		at(1000 + VIEW_LINEAGE_TTL_MS);
		assert.deepEqual(show(r, "a1", 1), [{ key: KEY, restoreView: true }]);
		assert.equal(show(r, "a0", 0), undefined);
	});

	it("past the TTL the view starts fresh", () => {
		const { r, at } = clocked();
		show(r, "a0", 0);
		at(1000);
		r.disappear("a0", 0);
		at(1001 + VIEW_LINEAGE_TTL_MS);
		assert.deepEqual(show(r, "a0", 0), [{ key: KEY, restoreView: false }]);
	});

	it("a same-device profile copy (same device id, same group id, other contexts) never inherits the paused view", () => {
		const { r, at } = clocked();
		show(r, "a0", 0);
		show(r, "a1", 1);
		r.disappear("a0", 0);
		r.disappear("a1", 1);
		at(5000);
		assert.deepEqual(show(r, "b0", 0), [{ key: KEY, restoreView: false }], "the copy starts live");
		show(r, "b1", 1);
		assert.deepEqual(r.lineageOf(KEY), ["b0", "b1"]);
		r.disappear("b0", 0);
		r.disappear("b1", 1);
		at(6000);
		// The copy's view does not leak back to the first profile either.
		assert.deepEqual(show(r, "a0", 0), [{ key: KEY, restoreView: false }]);
	});

	it("a dial that joins a visible group (a plugin write) is in the lineage after it", () => {
		const { r } = clocked();
		show(r, "a0", 0);
		r.appear({ context: "c", deviceId: "xl", column: 2, settings: doc(undefined) });
		assert.equal(r.noteWritten("c", doc(copy(3))).shown, undefined, "the group was already in view");
		r.disappear("a0", 0);
		r.disappear("c", 2);
		assert.deepEqual(show(r, "c", 2), [{ key: KEY, restoreView: true }]);
	});

	it("leaving and a device disconnect hide the group; another device's group is its own", () => {
		const { r } = clocked();
		show(r, "a0", 0);
		assert.equal(r.noteWritten("a0", doc(copy(3, { joined: false }))).shown, undefined);
		assert.deepEqual(r.noteWritten("a0", doc(copy(3))).shown, [{ key: KEY, restoreView: true }], "restore after leave is the same member");
		r.appear({ context: "x0", deviceId: "xl2", column: 0, settings: doc(copy(3)) });
		r.deviceGone("xl");
		assert.deepEqual(r.appear({ context: "a0", deviceId: "xl2", column: 1, settings: doc(copy(3)) }).change.shown, undefined, "xl2's group is already in view, and a0 was never its member");
		assert.deepEqual(r.lineageOf(stripGroupKey("xl2", ID)), ["x0", "a0"]);
		assert.deepEqual(show(r, "a0", 0), [{ key: KEY, restoreView: true }]);
	});

	it("lineages of hidden groups are bounded", () => {
		const { r, at } = clocked();
		for (let i = 0; i < 100; i++) {
			const id = i.toString(16).padStart(32, "0");
			at(i);
			r.appear({ context: `g${i}`, deviceId: "xl", column: 0, settings: doc(copy(1, { id })) });
			r.disappear(`g${i}`, 0);
		}
		at(200);
		show(r, "a0", 0);
		const kept = Array.from({ length: 100 }, (_, i) => r.lineageOf(stripGroupKey("xl", i.toString(16).padStart(32, "0"))).length > 0).filter(Boolean).length;
		assert.ok(kept <= 64, String(kept));
		assert.ok(r.lineageOf(stripGroupKey("xl", (99).toString(16).padStart(32, "0"))).length > 0, "the most recently hidden are kept");
	});
});

describe("public sources", () => {
	it("cite no private design records", async () => {
		const { readdirSync, readFileSync } = await import("node:fs");
		const files = [...readdirSync("src/strip").map((f) => `src/strip/${f}`), "scripts/lib/strip-fixtures.ts", "scripts/strip-boards.mjs", ...readdirSync("test").filter((f) => f.startsWith("strip-")).map((f) => `test/${f}`)];
		for (const file of files) {
			const text = readFileSync(file, "utf8");
			// Spelled in pieces so this file does not match itself.
			for (const banned of [["council", "wave"].join("-"), ["next", "release"].join("-"), ["design", ""].join("/"), ["ledger", '"'].join(" ")]) {
				assert.ok(!text.includes(banned), `${file} cites ${banned}`);
			}
		}
	});
});
