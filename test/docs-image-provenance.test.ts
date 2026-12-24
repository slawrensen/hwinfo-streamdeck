// The documentation board docs/assets/img/dial-reading-colors-1.7.png is
// drawn by scripts/docs-v17-images.mjs through the production dial
// composer, and its provenance file records every scenario's inputs and
// the SHA-256 of the SVG the composer returned. Nothing read those records
// back: a renderer change would leave the committed board showing what
// the plugin no longer draws. This re-runs each recorded scenario through
// the same composer over the same fixture and holds the SVG to its
// recorded hash, and holds the committed PNG to its recorded hash, so a
// drift on either side fails here and the board is regenerated with the
// generator, never edited by hand.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

import { BOARDS, DECKS, FILLED_GROUPS, FILLED_PAGE, FILLED_STRIP } from "../scripts/lib/boards-18";
import { dialGalleryFixture } from "../scripts/lib/dial-gallery";
import { composeDialSvg } from "../src/actions/sensor-dial";
import { catalogKeys, englishOf } from "../src/i18n";
import { PANEL } from "../src/i18n-catalog";
import { applyStripEdit } from "../src/strip/edits";
import { newStripConfig, screenCountOf, stripSeedOf } from "../src/strip/settings";
import { applyGlobalThemeSettings } from "../src/ui/theme-store";
import { loadPanelModels } from "./panel-models";

const ROOT = fileURLToPath(new URL("../", import.meta.url));
const IMG = path.join(ROOT, "docs", "assets", "img");
const sha256 = (bytes: Buffer | string): string => createHash("sha256").update(bytes).digest("hex");

type Scenario = {
	view: "overview" | "tworow";
	individualColors: boolean;
	settings: Record<string, unknown>;
	readings: readonly Record<string, unknown>[];
	histories: Record<string, readonly number[]>;
	svgSha256: string;
};
type Asset = { file: string; sha256: string; globals?: { theme: string; textMode: string; typeAccents: string }; scenarios?: Scenario[]; source?: string | string[] };
type Provenance = { version: string; command: string; assets: Asset[] };

describe("documentation renderer boards match their recorded provenance", () => {
	const provenance = JSON.parse(fs.readFileSync(path.join(IMG, "renderer-images-1.7.provenance.json"), "utf8")) as Provenance;

	it("every recorded PNG is the committed file", () => {
		for (const asset of provenance.assets) {
			assert.equal(sha256(fs.readFileSync(path.join(IMG, asset.file))), asset.sha256, asset.file);
		}
	});

	it("the dial color board's scenarios still compose to the recorded SVGs", () => {
		const board = provenance.assets.find((asset) => asset.file === "dial-reading-colors-1.7.png");
		assert.ok(board?.scenarios && board.globals, "the board records its scenarios and globals");
		applyGlobalThemeSettings(board.globals);
		assert.equal(board.scenarios.length, 4);
		for (const scenario of board.scenarios) {
			const fixture = dialGalleryFixture(scenario.view);
			// The recorded inputs are what the generator saw: the fixture must
			// still produce them, or the record describes another picture.
			assert.deepEqual(JSON.parse(JSON.stringify(fixture.snapshot.readings)), scenario.readings, `${scenario.view}: fixture readings`);
			assert.deepEqual(Object.fromEntries(fixture.snapshot.readings.map((reading) => [reading.key, fixture.historyOf(reading.key)])), scenario.histories, `${scenario.view}: fixture histories`);
			const svg = composeDialSvg({ ...fixture.state, settings: scenario.settings as typeof fixture.state.settings }, { state: "ok", snapshot: fixture.snapshot, source: "shared-memory" }, fixture.historyOf);
			assert.equal(sha256(svg), scenario.svgSha256, `${scenario.view}${scenario.individualColors ? " with individual colors" : ""}: the composer no longer draws the committed board; regenerate it with ${provenance.command}`);
		}
	});
});

describe("the dial color panel capture matches its recorded provenance", () => {
	// The capture is a screenshot of the shipped panel files. The record
	// holds the PNG's hash and the hashes of the panel sources it was taken
	// from; bin/plugin.js is recorded too but not held here, because every
	// bundle rebuild changes it while the panel it feeds does not.
	type Capture = { evidence: { build: string }; file: string; sha256: string; sourceSha256: Record<string, string> };
	const capture = JSON.parse(fs.readFileSync(path.join(IMG, "pi-dial-reading-colors-1.7.provenance.json"), "utf8")) as Capture;

	// A retake left its caption naming an older build (external review AX71).
	it("its caption names the captured panel build", () => {
		const page = fs.readFileSync(path.join(ROOT, "docs", "sensor-dial.md"), "utf8");
		const named = [...page.matchAll(/panel build (\d+(?:\.\d+){3}-[a-z]*\d+)(?![\w-])/g)].map((match) => match[1]);
		assert.deepEqual(named, [capture.evidence.build], "docs/sensor-dial.md names the build in the capture record, once");
	});

	it("the committed PNG is the recorded capture", () => {
		assert.equal(sha256(fs.readFileSync(path.join(IMG, capture.file))), capture.sha256, capture.file);
	});

	it("the panel sources it was captured from are the shipped ones", () => {
		const held = Object.entries(capture.sourceSha256).filter(([source]) => !source.endsWith("bin/plugin.js"));
		assert.ok(held.length >= 3, "the record names the panel sources");
		for (const [source, hash] of held) {
			assert.equal(sha256(fs.readFileSync(path.join(ROOT, source))), hash, `${source} changed since the capture; regenerate it with node scripts/capture-pi-reading-colors.mjs`);
		}
	});
});

// The picture boards since 1.8 (whole decks, key looks, dial alerts, strip
// graphs and the Marketplace stills made from them) are drawn by scripts/docs-v18-images.mjs
// from fixed sample values. The record holds each PNG's hash and the hash of
// every face the board drew, in drawing order, so a renderer change that
// would leave a committed picture showing what the plugin no longer draws
// fails here.
describe("the picture boards since 1.8 match their recorded provenance", () => {
	type Recorded = { file: string; sha256: string; faces: string[] };
	const record = JSON.parse(fs.readFileSync(path.join(IMG, "renderer-images-1.8.provenance.json"), "utf8")) as { command: string; assets: Recorded[] };

	it("the record lists the boards the generator draws, in its order", () => {
		assert.deepEqual(record.assets.map((asset) => asset.file), BOARDS.map((board) => board.file));
	});

	it("every recorded PNG is the committed file", () => {
		for (const asset of record.assets) {
			assert.equal(sha256(fs.readFileSync(path.join(ROOT, asset.file))), asset.sha256, asset.file);
		}
	});

	it("every board's faces still compose to the recorded SVGs", () => {
		for (const board of BOARDS) {
			const recorded = record.assets.find((asset) => asset.file === board.file);
			assert.deepEqual(board.faces().map((svg) => sha256(svg)), recorded?.faces, `${board.file}: the composers no longer draw the committed board; regenerate it with ${record.command}`);
		}
	});
});

// docs/assets/img/filled-page-1.9.jpg says what two presses give a new
// person. The panel's own rules choose the readings and the screens, so a
// change to either fails here before the picture tells it wrong.
describe("the filled page shows what Fill and Build screens make", () => {
	type Row = { key: string };
	const { hwModel, hwStripModel } = loadPanelModels<
		{ buildProposal(groups: unknown, options: { slots: number }): { screens: unknown[] }; buildScreensOps(screens: unknown[], options: { start: number; first: unknown }): unknown[] },
		{ offersOf(groups: unknown): Row[] }
	>();

	it("its keys hold the card's eight readings, in the card's order", () => {
		assert.deepEqual(FILLED_PAGE.map((settings) => settings.readingKey), hwModel.offersOf(FILLED_GROUPS).map((row) => row.key));
	});

	it("its strip is the first of Build's screens, with their count", () => {
		const base = newStripConfig("whole", 6, stripSeedOf({ readingKey: FILLED_PAGE[0]?.readingKey }));
		const patch = hwStripModel.buildScreensOps(hwStripModel.buildProposal(FILLED_GROUPS, { slots: 6 }).screens, { start: 0, first: base.panes[0] });
		const made = applyStripEdit({ id: "docs", rev: 1, config: base }, 1, patch);
		assert.ok(made.ok, JSON.stringify(made));
		assert.equal(screenCountOf(made.copy.config), FILLED_STRIP.screens);
		const pane = made.copy.config.panes[0];
		const { screenId, name, origin } = pane;
		assert.deepEqual({ ...DECKS.filled.strip.input.config.panes[0], screenId, name, origin }, { ...pane });
	});
});

describe("the panel captures match their records", () => {
	const read = <T>(file: string): T => JSON.parse(fs.readFileSync(path.join(IMG, file), "utf8")) as T;
	const { captures } = read<{ captures: { file: string; sha256: string; words: string[] }[] }>("panel-captures-1.9.provenance.json");

	it("every recorded PNG is the committed file", () => {
		for (const { file, sha256: recorded } of captures) assert.equal(sha256(fs.readFileSync(path.join(IMG, file))), recorded, file);
		const crop = read<{ source: string; source_sha256: string; output: string; output_sha256: string }>("sensor-picker-detail.provenance.json");
		assert.equal(sha256(fs.readFileSync(path.join(IMG, crop.source))), crop.source_sha256, crop.source);
		assert.equal(sha256(fs.readFileSync(path.join(IMG, crop.output))), crop.output_sha256, crop.output);
	});

	it("the panel still says every word on the two cards", () => {
		const said = new Set(catalogKeys(PANEL).map((key) => englishOf(key, PANEL)));
		for (const { file, words } of captures) {
			assert.ok(words.length >= 4, file);
			for (const word of words) assert.ok(said.has(word.replace(/\d+/, "{count}")), `${file}: the panel no longer says "${word}"; retake it with node scripts/capture-pi-guide.mjs`);
		}
	});
});
