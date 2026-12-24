/**
 * "Replace this key's settings" (and "Replace this dial's settings") stamps
 * the pasted document with this PC's looks generation (pi-model.js
 * stampOwnLooks, src/ui/shared-looks.ts), read from the shared settings the
 * panel holds. The panel hears those settings once, at load (pi-shell.js
 * globalsReady); until then it holds an empty document, which reads as "no
 * reset made here" and drops the stamp. A Replace pressed in that window
 * must wait for the shared settings, as "Replace shared settings" does, or
 * a pasted look chosen after this PC's last Use it everywhere is dropped on
 * the action's next appear. And it must say Replaced, and reload, only once
 * the write is made: the reload would drop a write still waiting, after the
 * panel had said it was done. Use it everywhere raises this PC's count of
 * resets from the one in the shared settings, so it waits for them too: a
 * count that went down would let older looks outlive the next presses.
 *
 * The config section is sliced out of the shipped ui/pi-common.js and run
 * in a node vm over stubs, as test/pi-shared-settings.test.mjs does.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import vm from "node:vm";

import { staleLooksReset, type LooksKind } from "../src/ui/shared-looks";
import { panelPage } from "./panel-page";

const UI = new URL("../com.lawrensen.hwinfo.sdPlugin/ui/", import.meta.url);
const SOURCE = readFileSync(new URL("pi-common.js", UI), "utf8");
const modelScope: { hwModel?: unknown } = {};
new Function("self", readFileSync(new URL("pi-model.js", UI), "utf8"))(modelScope);

/** Values cross the vm realm; compare by value. */
const plain = (v: unknown): Record<string, unknown> => JSON.parse(JSON.stringify(v)) as Record<string, unknown>;

function slice(start: string, end: string): string {
	const a = SOURCE.indexOf(start);
	const b = SOURCE.indexOf(end, a);
	assert.ok(a >= 0 && b > a, `pi-common.js anchors moved: ${start} / ${end}`);
	return SOURCE.slice(a, b);
}

type Handler = (ev: Record<string, unknown>) => unknown;

class FakeElement {
	value = "";
	hidden = true;
	checked = false;
	textContent = "";
	/** How often focus was moved here. */
	focused = 0;
	readonly dataset: Record<string, string> = {};
	private readonly handlers = new Map<string, Handler[]>();
	constructor(readonly id: string) {}
	addEventListener(type: string, fn: Handler): void {
		this.handlers.set(type, [...(this.handlers.get(type) ?? []), fn]);
	}
	select(): void {}
	focus(): void {
		this.focused++;
	}
	async fire(type: string, ev: Record<string, unknown> = {}): Promise<void> {
		for (const fn of this.handlers.get(type) ?? []) await fn({ type, target: this, ...ev });
	}
}

/** The config wells of a key or dial panel whose shared settings have not
 * arrived yet: `hearGlobals` delivers them the way pi-shell.js does (the
 * shell's copy first, then globalsReady settles). */
function panelBeforeGlobals(kind: LooksKind, settings: Record<string, unknown>) {
	const ids = ["config-key", "config-deck", "config-note", "config-key-copy", "config-key-apply", "config-deck-copy", "config-deck-apply"];
	const els = new Map(ids.map((id) => [id, new FakeElement(id)]));
	const writes: Record<string, unknown>[] = [];
	const sharedWrites: Record<string, unknown>[] = [];
	/** The reloads set off so far, and a person's clock for the two presses. */
	const reloads: number[] = [];
	let now = 1000;
	let heard: () => void = () => {};
	const hw = {
		kind,
		// pi-shell.js holds {} until the first didReceiveGlobalSettings.
		state: { settings, globals: {} as Record<string, unknown> },
		globalsReady: new Promise<void>((resolve) => (heard = resolve)),
		on() {}
	};
	const context = vm.createContext({
		document: { getElementById: (id: string) => els.get(id) ?? null, querySelector: () => null, activeElement: null },
		streamDeckClient: {
			getConnectionInfo: async () => ({}),
			setSettings: (doc: unknown) => {
				writes.push(plain(doc));
				return Promise.resolve();
			},
			setGlobalSettings: (doc: unknown) => {
				sharedWrites.push(plain(doc));
				return Promise.resolve();
			}
		},
		hw,
		model: modelScope.hwModel,
		mapReadingKeys: (doc: unknown) => doc,
		namedKey: (v: unknown) => v,
		bareKey: (v: unknown) => v,
		navigator: { clipboard: { writeText: async () => {} } },
		performance: { now: () => now },
		setTimeout: (_fn: () => void, ms: number) => reloads.push(ms),
		window: { location: { reload() {} } }
	});
	vm.runInContext(slice("\t// --- config export and apply", "\t// --- section summaries"), context);
	const settle = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));
	const el = (id: string): FakeElement => {
		const found = els.get(id);
		assert.ok(found !== undefined, `#${id}`);
		return found;
	};
	/** Types a document into a well. */
	const type = async (well: "config-key" | "config-deck", doc: Record<string, unknown>): Promise<void> => {
		el(well).value = JSON.stringify(doc);
		await el(well).fire("input");
	};
	/** One press of its Replace, a second after the last. */
	const press = async (well: "config-key" | "config-deck"): Promise<void> => {
		now += 1000;
		await el(`${well}-apply`).fire("click", { detail: 1 });
		await settle();
	};
	return {
		writes,
		sharedWrites,
		reloads,
		type,
		press,
		note: (): string => el("config-note").textContent,
		replace: async (doc: Record<string, unknown>): Promise<void> => {
			await type("config-key", doc);
			await press("config-key");
		},
		hearGlobals: async (globals: Record<string, unknown>): Promise<void> => {
			hw.state.globals = globals;
			heard();
			await settle();
		}
	};
}

describe("Replace pressed before the panel hears the shared settings", () => {
	for (const kind of ["key", "dial"] as const) {
		it(`a ${kind} document copied here after this PC's second press keeps its own look`, async () => {
			const field = kind === "key" ? "keyBackground" : "dialBackground";
			const panel = panelBeforeGlobals(kind, { readingKey: "r1" });
			// Copied on this PC after its second Use it everywhere: stamped 2.
			const pasted = { readingKey: "r1", [field]: "glass", looksGen: 2 };
			await panel.replace(pasted);
			await panel.hearGlobals({ looksResetGen: 2 });
			assert.equal(panel.writes.length, 1, "Replace wrote the document once");
			const written = panel.writes[0] as Record<string, unknown>;
			assert.deepEqual(written, pasted, "written with this PC's generation");
			// The plugin is at generation 2; the action's next appear runs this.
			assert.equal(staleLooksReset(written, kind, 2), undefined, `the next appear keeps the Glass; written ${JSON.stringify(written)}`);
		});
	}

	it("a key document from a PC at generation 5, pasted on a PC at generation 1, still goes at the next press", async () => {
		const panel = panelBeforeGlobals("key", { readingKey: "r1" });
		await panel.replace({ readingKey: "r1", keyBackground: "glass", looksGen: 5 });
		await panel.hearGlobals({ looksResetGen: 1 });
		const written = panel.writes[0] as Record<string, unknown>;
		assert.equal(written.looksGen, 1, "another PC's higher stamp comes down to this PC's generation");
		assert.notEqual(staleLooksReset(written, "key", 2), undefined, "the next press here drops it");
	});
});

describe("Replace says Replaced, and reloads, only after its write", () => {
	const cases = [
		{ what: "key", kind: "key", well: "config-key", presses: 1 },
		{ what: "dial", kind: "dial", well: "config-key", presses: 1 },
		{ what: "shared", kind: "key", well: "config-deck", presses: 2 }
	] as const;
	for (const { what, kind, well, presses } of cases) {
		it(`${what}: pressed before the shared settings arrive, it waits, and more presses do nothing`, async () => {
			const panel = panelBeforeGlobals(kind, { readingKey: "r1" });
			const made = well === "config-key" ? panel.writes : panel.sharedWrites;
			await panel.type(well, { label: "Restored" });
			for (let i = 0; i < presses; i++) await panel.press(well);
			assert.deepEqual([made.length, panel.reloads.length], [0, 0]);
			assert.equal(panel.note(), `Replacing the ${what} settings.`, "nothing is replaced yet");
			// Pressed again, and on another document, while it waits.
			await panel.press(well);
			await panel.type(well, { label: "Typed meanwhile" });
			for (let i = 0; i < presses; i++) await panel.press(well);
			await panel.hearGlobals({ theme: "void" });
			assert.deepEqual(made, [{ label: "Restored" }], "one write, of the document that was confirmed");
			assert.equal(panel.note(), `Replaced the ${what} settings; reloading the panel.`);
			assert.deepEqual(panel.reloads, [350], "one reload, after the write");
		});

		it(`${what}: with the shared settings there, the write, the line and the reload follow the press`, async () => {
			const panel = panelBeforeGlobals(kind, { readingKey: "r1" });
			await panel.hearGlobals({ theme: "void" });
			await panel.type(well, { label: "Restored" });
			for (let i = 0; i < presses; i++) await panel.press(well);
			assert.deepEqual(well === "config-key" ? panel.writes : panel.sharedWrites, [{ label: "Restored" }]);
			assert.equal(panel.note(), `Replaced the ${what} settings; reloading the panel.`);
			assert.deepEqual(panel.reloads, [350]);
		});
	}
});

/** Advanced, Shared defaults over the shipped client and shell: what a
 * confirmed Use it everywhere sends the app. */
async function useItEverywhere(kind: LooksKind & ("key" | "dial"), stored: Record<string, unknown>, late: boolean): Promise<{ sent: Record<string, unknown>[]; focused: number[] }> {
	const elements = new Map(["shared-background", "shared-accent-words", "own-looks", "own-looks-text", "own-looks-use"].map((id) => [id, new FakeElement(id)]));
	const sent: Record<string, unknown>[] = [];
	let now = 1000;
	const page = panelPage({ kind, context: "ctx", now: () => now, elements, sent: (event, payload) => void (event === "setGlobalSettings" && sent.push(payload)) });
	const section = slice("\tconst sharedLookEl = document.getElementById(", "\t// An unbound checkbox (no data-setting)");
	page.run(`(() => { const { streamDeckClient, useGlobalSettings } = SDPIComponents; const hw = hwShell; const model = hw.model; const ownDrawnLook = null; const fitPair = () => {}; const watchPair = () => {}; const offerOff = () => {};\n${section}\n})()`);
	await page.connect({});
	const arrive = (): Promise<void> => page.deliver("didReceiveGlobalSettings", { settings: stored });
	if (!late) await arrive();
	const use = elements.get("own-looks-use") as FakeElement;
	const focused: number[] = [];
	for (let press = 0; press < 2; press++) {
		now += 1000;
		void use.fire("click", { detail: 1 }); // a browser waits for no handler
		await new Promise((resolve) => setImmediate(resolve));
	}
	focused.push(elements.get("shared-background")?.focused ?? 0);
	if (late) await arrive();
	focused.push(elements.get("shared-background")?.focused ?? 0);
	return { sent, focused };
}

describe("Use it everywhere pressed before the panel hears the shared settings", () => {
	for (const kind of ["key", "dial"] as const) {
		for (const late of [false, true]) {
			it(`${kind}, ${late ? "the settings after the press" : "the settings there"}: one write, the count one up, both kinds on the look this panel shows`, async () => {
				const stored = { theme: "void", looksResetGen: 3, keyBackground: "glass", dialBackground: "nebula", laterShared: { keep: 1 } };
				const { sent, focused } = await useItEverywhere(kind, stored, late);
				const look = kind === "key" ? "glass" : "nebula";
				assert.deepEqual(sent, [{ ...stored, looksResetGen: 4, keyBackground: look, dialBackground: look }]);
				assert.deepEqual(focused, [1, 1], "focus moves with the press, not when the settings arrive");
			});
		}
	}
});
