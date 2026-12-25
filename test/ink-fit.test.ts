/**
 * Proposed additions to test/face-font.test.ts (describe "Tahoma, the default
 * face"): every fit reads measured ink against the edge a person sees, and a
 * line 1.6.0 drew whole and clean keeps that drawing. Each case is a face the
 * review rendered through the app's QtSvg 6.9.3: 1.6.0 drew it whole and
 * clean, the 1.7 candidate cut it, stepped it down or ran it into the lens.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { composeDialSvg } from "../src/actions/sensor-dial";
import { compose } from "../src/actions/sensor-reading";
import { composeChunkFace, type DetailFaceContext } from "../src/detail/detail-faces";
import type { DeviceDetailState } from "../src/detail/navigation";
import type { Reading, SensorSnapshot } from "../src/hwinfo/types";
import { SessionStatsStore } from "../src/stats";
import { setFaceFont } from "../src/ui/face-font";
import { renderDetailTitleKey } from "../src/ui/detail-renderer";
import { footerFits, renderDial, renderDialOverview, renderDialTwoRow, wideValueFit } from "../src/ui/dial-renderer";
import { renderDualKey, renderQuadKey, renderReadingKey, renderStatusKey, renderTripleKey } from "../src/ui/key-renderer";
import { loadThemes, resolvePalette } from "../src/ui/themes";
import { CATALOGS } from "./panel-catalogs";

const VOID = resolvePalette(loadThemes(), "void", null, "normal");
type Drawn = { x: number; y: number; size: number; text: string; raw: string };
const drawn = (svg: string): Drawn[] =>
	[...svg.matchAll(/<text x="([\d.]+)" y="([\d.]+)"[^>]*font-size="(\d+)"[^>]*>(.*?)<\/text>/g)].map((m) => ({ x: Number(m[1]), y: Number(m[2]), size: Number(m[3]), text: (m[4] as string).replace(/<[^>]+>/g, ""), raw: m[4] as string }));
const at = (svg: string, y: number, x?: number): Drawn => {
	const t = drawn(svg).find((d) => d.y === y && (x === undefined || d.x === x));
	assert.ok(t, `no text at y=${y} in ${svg}`);
	return t;
};
const single = (label: string, valueText = "56.3", unitText = "°C"): string => renderReadingKey({ label, valueText, unitText, statBadge: "", palette: VOID });
const row = (label: string, valueText: string, unitText: string, statBadge = "") => ({ label, valueText, unitText, statBadge });
const orow = (label: string, valueText: string, unitText: string, selected = false) => ({ label, valueText, unitText, selected, valueColor: "#FFFFFF" });

describe("Tahoma fits read measured ink against the edge a person sees", () => {
	it("accented Latin titles keep the text and size 1.6.0 drew", () => {
		setFaceFont("tahoma");
		assert.deepEqual([at(single("Użycie pamięci"), 32).text, at(single("Użycie pamięci"), 32).size], ["Użycie pamięci", 16]);
		assert.equal(at(single("Hőmérséklet"), 32).size, 18);
	});

	it("a title takes a larger size only where the lens shows its ink or 1.6.0 drew it there", () => {
		setFaceFont("tahoma");
		assert.equal(at(single("AMD Ryzen 9"), 32).size, 18, "20 px ran ink to x=6..137; 1.6.0 drew 18");
		assert.equal(at(single("CPU Package"), 32).size, 20, "1.6.0 drew it at 20");
		assert.deepEqual([at(single("Total CPU Usage"), 32).text, at(single("Total CPU Usage"), 32).size], ["Total CPU Usage", 16]);
	});

	it("a single value keeps 1.6.0's size while it draws there as 1.6.0 did", () => {
		setFaceFont("tahoma");
		assert.equal(at(single("+12V", "12.096", "V"), 94).size, 36);
		assert.equal(at(single("Count", "99999", ""), 94).size, 40);
		assert.equal(at(single("Used", "5462.4", ""), 94).size, 34, "at 36 its ink crossed x=133 in 1.6.0 too");
	});

	it("status lines fit the lens, and a Back tile's sub-line clears the return hook", () => {
		setFaceFont("tahoma");
		const face = (lines: string[], returnMark = false): string => renderStatusKey({ icon: "clock", accent: "#f5a623", lines, returnMark });
		assert.equal(at(face(["Age unknown", "check Gadget"]), 100).size, 18);
		assert.equal(at(face(["Not updating", "check sharing"]), 100).size, 19);
		assert.equal(at(face(["Access denied", "open settings"], true), 122).x, 85);
		assert.equal(at(face(["Access denied", "open settings"]), 122).x, 72);
	});

	it("a pinned row's badge rides its label line only where that line stays in the lens; else 1.6.0's value line", () => {
		setFaceFont("tahoma");
		const svg = renderDualKey({ top: row("CPU Package", "88.9", "°C", "MAX"), bottom: row("CPU Fan", "1785", "RPM"), palette: VOID });
		assert.equal(at(svg, 22).text, "CPU Package");
		assert.equal(at(svg, 22).size, 15);
		assert.match(at(svg, 56).text, /88\.9\s*°C\s*MAX$/);
		const short = renderDualKey({ top: row("CPU Fan", "2210", "RPM", "MAX"), bottom: row("CPU", "56.3", "°C"), palette: VOID });
		assert.match(at(short, 22).text, /^CPU Fan\s+MAX$/);
	});

	it("two-reading values keep 1.6.0's size and unit wherever the line draws as 1.6.0 did", () => {
		setFaceFont("tahoma");
		const value = (top: ReturnType<typeof row>): Drawn => at(renderDualKey({ top, bottom: row("CPU", "56.3", "°C"), palette: VOID }), 56);
		assert.equal(value(row("Read", "1011", "MiB/s")).size, 32);
		assert.equal(value(row("Core 0 Clock", "98765432.00", "MHz")).text, "98765432.00MHz");
		assert.ok(value(row("Flow", "98765432", "m³/h")).size >= 14, "never under the 14 px floor");
	});

	it("a shared badge reads N/A only when no row has the stat, and a same-stat pin shares the divider badge", () => {
		setFaceFont("tahoma");
		const glitch: Reading = { key: "g:0:1", sensorIndex: 0, id: 1, label: "Sensor glitch", type: 1, unit: "°C", value: Number.NaN, valueMin: Number.NaN, valueMax: Number.NaN, valueAvg: Number.NaN };
		const gpu: Reading = { key: "g:0:2", sensorIndex: 0, id: 2, label: "GPU Power", type: 5, unit: "W", value: 316.4, valueMin: 22.7, valueMax: 349, valueAvg: 210.8 };
		const snapshot: SensorSnapshot = { pollTime: 1, valueRevision: 1, version: 1, revision: 0, sensors: [{ index: 0, id: 1, instance: 0, name: "GPU" }], readings: [glitch, gpu], byKey: new Map([[glitch.key, glitch], [gpu.key, gpu]]) };
		const ok = { state: "ok" as const, source: "shared-memory" as const, snapshot };
		const divider = (svg: string): string => at(svg, 76).text;
		assert.equal(divider(compose({ readingKey: glitch.key, secondaryReadingKey: gpu.key, keyLayout: "dual", statMode: "max" }, ok)), "MAX");
		const pinnedSame = compose({ readingKey: gpu.key, secondaryReadingKey: gpu.key, keyLayout: "dual", statMode: "max", secondaryStatMode: "max" }, ok);
		assert.equal(divider(pinnedSame), "MAX");
		assert.doesNotMatch(pinnedSame, /<tspan font-size="12" font-weight="700"[^>]*>\s*MAX<\/tspan>/);
	});

	it("three-row labels keep a measured clear gap to their value instead of a 5 px advance gap", () => {
		setFaceFont("tahoma");
		const labels = (rows: Array<ReturnType<typeof row>>): string[] => drawn(renderTripleKey({ rows, palette: VOID })).filter((d) => d.x === 12).map((d) => `${d.text}@${d.size}`);
		assert.equal(labels([row("CPU Package Power", "253", "W"), row("GPU Power", "349", "W"), row("Total System Power", "1950", "W")])[1], "GPU Power@12");
		assert.deepEqual(labels([row("CCD1", "66.9", "°C"), row("CCD2", "64.1", "°C"), row("Core Max", "71.4", "°C")]), ["CCD1@15", "CCD2@15", "Core Max@13"]);
	});

	it("three-row values keep 1.6.0's 16 px where Tahoma's chunk is up to 94 px", () => {
		setFaceFont("tahoma");
		const svg = renderTripleKey({ rows: [row("CPU Package", "56.3", "°C"), row("CPU Package", "56.3", "°C"), row("CPU Fan", "1785.0", "RPM")], palette: VOID });
		assert.ok(drawn(svg).filter((d) => d.x === 132).every((d) => d.size === 16));
	});

	it("a quad micro-label draws at 14 px wherever its ink stays inside the cell's lens side", () => {
		setFaceFont("tahoma");
		const cell = (label: string) => ({ label, valueText: "56", unitText: "°C", color: "#4CC2FF" });
		const svg = renderQuadKey({ cells: [cell("CPU"), cell("QWQW"), cell("QWQW"), cell("WWWW")], labels: true, palette: VOID });
		assert.equal(at(svg, 20, 108).size, 14);
		assert.equal(at(svg, 92, 108).size, 12, "four W's would cross x=133 at 14");
	});

	it("a detail title wraps by its lines' ink, so 1.6.0's two whole lines stay whole", () => {
		setFaceFont("tahoma");
		const lines = (title: string): string[] => drawn(renderDetailTitleKey({ title, rangeText: "1-11 / 58", palette: VOID, text: { label: "#FFF", unit: "#AAA" } } as never)).filter((d) => d.size === 16).map((d) => d.text);
		assert.deepEqual(lines("CPU [#0]: AMD Ryzen 9 7950X"), ["CPU [#0]: AMD", "Ryzen 9 7950X"]);
		assert.deepEqual(lines("*Temperature*"), ["*Temperature*"]);
	});

	it("single-dial lines end by the slot's last visible column: value, stats and title keep 1.6.0's size", () => {
		setFaceFont("tahoma");
		const dial = (title: string, valueText: string, unitText: string, statsText: string): string => renderDial({ title, valueText, unitText, statsText, fraction: 0.5, palette: VOID, barColor: VOID.accent });
		assert.equal(at(dial("CPU Fan", "2210", "RPM · MAX", ""), 58).size, 34);
		assert.equal(at(dial("Current UP rate", "312", "KiB/s", "▼0.00B/s ▲1.14MiB/s session"), 78).size, 12);
		assert.equal(at(dial("GPU HOTSPOT TEMP", "78.5", "°C", ""), 24).text, "GPU HOTSPOT TEMP");
		assert.equal(at(dial("İşlemci Sıcaklığı", "56.3", "°C", ""), 24).text, "İşlemci Sıcaklığı");
	});

	it("three-row dials keep 1.6.0's context name size, row labels and value size", () => {
		setFaceFont("tahoma");
		const ctx = renderDialOverview({ rows: [orow("Load", "41.8", "%", true), orow("Used", "23.5", "GB"), orow("Available", "41.2", "GB")], contextText: "Physical Memory", statsText: "▼39.2 ▲77.1", palette: VOID });
		assert.equal(at(ctx, 11, 2).size, 13);
		const rows = renderDialOverview({ rows: [orow("CPU Package", "56.3", "°C", true), orow("CPU Fan", "1785", "RPM"), orow("Package Power", "142", "W")], contextText: "", statsText: "▼41.2 ▲88.9", palette: VOID });
		assert.ok(drawn(rows).some((d) => d.text === "PACKAGE POWER"));
		assert.equal(wideValueFit(["123456789"]).size, 18);
	});

	it("two-row dials keep the footer and wrapped labels 1.6.0 drew whole", () => {
		setFaceFont("tahoma");
		const footer = renderDialTwoRow({ rows: [orow("Load", "41.8", "%", true), orow("Used", "640", "RPM")], footerText: "▼640 ▲2210 MAX · Процессор", palette: VOID });
		assert.equal(at(footer, 96).text, "▼640 ▲2210 MAX · Процессор");
		const labels = renderDialTwoRow({ rows: [orow("GPU Memory Junction Temperature", "924", "°C", true), orow("Pump", "125k", "RPM")], footerText: "", palette: VOID });
		assert.equal(at(labels, 40, 12).text, "Temperature");
		// The dial action picks the roomy footer by the same ink test; the
		// candidate's 188 px estimate (199.2 here) chose the tight one.
		assert.equal(footerFits("▼ 41.2  ▲ 88.9  MAX  · Processor"), true);
	});
});

/**
 * HWiNFO's own names on the faces (src/ui/short-names.ts). The same words
 * typed as a label draw what every release drew for the name, so the typed
 * face is each case's "before".
 */
describe("a name HWiNFO gave takes short words before it is cut", () => {
	type Row = readonly [label: string, unit: string, value: number];
	const snapshotOf = (rows: readonly Row[], keyOf = (i: number): string => `e0002000:0:${(0x1000000 + i).toString(16)}`): SensorSnapshot => {
		const readings = rows.map(([label, unit, value], i): Reading => ({ key: keyOf(i), sensorIndex: 0, id: i, label, type: 1, unit, value, valueMin: value, valueMax: value, valueAvg: value }));
		return { pollTime: 1, valueRevision: 1, version: 1, revision: 0, sensors: [{ index: 0, id: 1, instance: 0, name: "GPU" }], readings, byKey: new Map(readings.map((r) => [r.key, r])) };
	};
	/** Every layout that draws a name; `typed` puts the same words in as labels. */
	const FACES: Record<string, (snapshot: SensorSnapshot, r: Reading, typed: boolean) => string> = {
		"one reading": (s, r, typed) => key(s, { readingKey: r.key, ...(typed ? { label: r.label } : {}) }),
		"two readings": (s, r, typed) => key(s, { readingKey: r.key, secondaryReadingKey: r.key, keyLayout: "dual", ...(typed ? { label: r.label, secondaryLabel: r.label } : {}) }),
		"two readings, a stat each": (s, r, typed) => key(s, { readingKey: r.key, secondaryReadingKey: r.key, keyLayout: "dual", statMode: "max", secondaryStatMode: "min", ...(typed ? { label: r.label, secondaryLabel: r.label } : {}) }),
		"three readings": (s, r, typed) => key(s, { readingKey: r.key, secondaryReadingKey: r.key, keyLayout: "triple", ...(typed ? { label: r.label, secondaryLabel: r.label } : {}) }),
		"dial, one reading": (s, r, typed) => dial(s, r, typed ? { label: r.label } : {}),
		"dial, two rows": (s, r, typed) => dial(s, r, { dialView: "tworow", overviewLabels: "full", ...(typed ? { label: r.label } : {}) }),
		"dial, three rows": (s, r, typed) => dial(s, r, { dialView: "overview", overviewLabels: "full", ...(typed ? { label: r.label } : {}) }),
		"details tile": (s, r, typed) => composeChunkFace(DETAIL, [r.key], "current", okOf(s), DETAIL_CTX, typed ? { size: 1, labels: [r.label], colors: [], cellLabels: true } : undefined),
		"details tile of three": (s, r, typed) => composeChunkFace(DETAIL, [r.key, r.key, r.key], "current", okOf(s), DETAIL_CTX, typed ? { size: 3, labels: [r.label, r.label, r.label], colors: [], cellLabels: true } : undefined)
	};
	const okOf = (snapshot: SensorSnapshot) => ({ state: "ok" as const, source: "shared-memory" as const, snapshot });
	const key = (snapshot: SensorSnapshot, settings: object): string => compose(settings, okOf(snapshot), false, 1);
	const dial = (snapshot: SensorSnapshot, r: Reading, settings: object): string => composeDialSvg({ settings: { readingKey: r.key, ...settings }, stats: new SessionStatsStore(), statMode: "current", overlay: null, pinned: false, cyclePaused: false }, okOf(snapshot), () => []);
	const DETAIL = { deviceId: "d", primaryKey: "", group: { title: "GPU", keys: [] }, presentation: {} } as unknown as DeviceDetailState;
	const DETAIL_CTX: DetailFaceContext = { config: loadThemes(), deckThemeId: "void", typeAccents: false, measure: { decimals: "auto", fahrenheit: false, dataUnits: "decimal" }, text: { mode: "theme" } } as unknown as DetailFaceContext;
	const words = (svg: string): string[] => drawn(svg).map((d) => d.text.replace(/&amp;/g, "&"));
	const face = (layout: string, row: Row, typed = false): string[] => {
		const s = snapshotOf([row]);
		return words((FACES[layout] as (typeof FACES)[string])(s, s.readings[0] as Reading, typed));
	};

	it("on every layout, at the largest size the shorter name takes", () => {
		setFaceFont("tahoma");
		const title = (label: string, unit: string, value: number): [string, number] => {
			const d = at(key(snapshotOf([[label, unit, value]]), { readingKey: "e0002000:0:1000000" }), 32);
			return [d.text, d.size];
		};
		assert.deepEqual(title("CPU Package Power", "W", 42.2), ["CPU Pkg Power", 16]);
		assert.deepEqual(title("Physical Memory Load", "%", 40.8), ["Memory Load", 18]);
		assert.deepEqual(title("GPU Temperature", "°C", 45.8), ["GPU Temp", 20]);
		assert.deepEqual(title("CPU Core Power (SVI3 TFN)", "W", 45.8)[0], "CPU Core Power");
		assert.deepEqual(title("Core 10 Clock (perf #11)", "MHz", 5412)[0], "Core 10 Clock");
		assert.deepEqual(title("CPU CCD2 (Tdie)", "°C", 45.3), ["CPU CCD2", 20]);
		assert.deepEqual(title("CPU Die (average)", "°C", 52.2)[0], "CPU Die (avg)");
		// Words the strip does not shorten come last: "Mem Clock" stays where it fits.
		assert.deepEqual(title("GPU Memory Clock", "MHz", 2750), ["GPU Mem Clock", 16]);
		assert.deepEqual(title("GPU Memory Available", "GB", 13.5), ["GPU Mem Avail", 16]);
		assert.deepEqual(title("GPU Memory Allocated", "GB", 2.85), ["GPU Mem Alloc", 16]);
		assert.deepEqual(title("GPU Memory Usage", "%", 17.5), ["GPU Mem Use", 18]);
		assert.deepEqual(title("Virtual Memory Load", "%", 62.5), ["Virt Mem Load", 18]);
		assert.deepEqual(title("Core 3 T1 Effective Clock", "MHz", 90), ["Core 3 T1 Eff Clk", 16]);
		assert.deepEqual(title("CPU PACKAGE TEMPERATURE", "°C", 52.2)[0], "CPU PKG TEMP");
		for (const layout of ["one reading", "three readings", "details tile", "details tile of three"]) assert.ok(face(layout, ["GPU Temperature", "°C", 45.8]).includes("GPU Temp"), layout);
		assert.ok(face("two readings", ["Core 0 T0 Effective Clock", "MHz", 90]).includes("Core 0 T0 Eff Clock"));
		assert.ok(face("two readings, a stat each", ["Physical Memory Load", "%", 40.8]).includes("Memory Load"));
		setFaceFont("segoe-ui");
		assert.ok(face("two readings, a stat each", ["GPU Temperature", "°C", 45.8]).some((w) => /^GPU Temp\s+MAX$/.test(w)), "Segoe UI gives the stat its room on the label line");
		setFaceFont("tahoma");
		assert.ok(face("dial, one reading", ["GPU Memory Controller Load", "%", 1]).includes("GPU Mem Ctrl Load"));
		assert.ok(face("dial, three rows", ["CPU Package Power", "W", 142.6]).includes("CPU PKG POWER"));
	});

	it("in the words a dial's rows share, which its last or first line carries", () => {
		setFaceFont("tahoma");
		const s = snapshotOf([["Physical Memory Load", "%", 69.7], ["Physical Memory Available", "%", 30.3], ["Physical Memory Used", "%", 1069.7]]);
		const shared = (dialView: string, y: number, extra = {}): string => at(dial(s, s.readings[0] as Reading, { dialView, ...extra }), y).text;
		assert.equal(shared("tworow", 96), "▼69.7 ▲69.7 · Physical Mem");
		assert.equal(shared("tworow", 96, { overviewLabels: "full" }), "▼ 69.7  ▲ 69.7  session");
		const wide = snapshotOf([["GPU Memory Allocated", "x", 1234.56], ["GPU Memory Available", "x", 1], ["GPU Memory Usage", "x", 1]]);
		assert.equal(at(dial(wide, wide.readings[0] as Reading, { dialView: "overview", decimals: "2" }), 11, 2).text, "GPU Mem");
	});

	it("on a four-reading key and tile, where a name's word has four letters", () => {
		setFaceFont("tahoma");
		const s = snapshotOf([["Memory Clock", "MHz", 3200], ["Package C6 Residency", "%", 1], ["Average Effective Clock", "MHz", 90], ["Core 0 Clock", "MHz", 5400]]);
		const [a, b, c, d] = s.readings.map((r) => r.key) as [string, string, string, string];
		const micros = (svg: string): string[] => drawn(svg).filter((t) => t.y === 20 || t.y === 92).map((t) => t.text);
		const quad = { readingKey: a, secondaryReadingKey: b, quadReadingKey3: c, quadReadingKey4: d, keyLayout: "quad", quadLabels: true };
		assert.deepEqual(micros(key(s, quad)), ["MEM", "PKG", "AVG", "CORE"]);
		assert.deepEqual(micros(key(s, { ...quad, label: "Memory" })), ["MEMO", "PKG", "AVG", "CORE"], "a typed label keeps its first four letters");
		assert.deepEqual(micros(key(s, { ...quad, label: "GPU%" })), ["GPU%", "PKG", "AVG", "CORE"], "and its last sign");
		assert.deepEqual(micros(composeChunkFace(DETAIL, [a, b, c, d], "current", okOf(s), DETAIL_CTX)), ["MEM", "PKG", "AVG", "CORE"]);
		const ring = snapshotOf([["Package/Ring Thermal Throttling", "Yes/No", 0]]);
		assert.deepEqual(micros(key(ring, { readingKey: a, secondaryReadingKey: "x", keyLayout: "quad", quadLabels: true })), ["PKG"]);
	});

	it("on a missing reading's key, by the name it was picked under", () => {
		setFaceFont("tahoma");
		const gone = (label: string, typed = false): string[] => words(compose({ readingKey: "e0002000:0:10000ff", ...(typed ? { label } : { savedAs: { "e0002000:0:10000ff": { label, unit: "°C" } } }) }, okOf(snapshotOf([])), false, 1));
		assert.deepEqual(gone("GPU Memory Controller Load"), ["Sensor missing", "GPU Mem Ctrl Load"]);
		assert.match(gone("GPU Memory Controller Load", true)[1] as string, /^GPU Memory Con.*…$/);
	});

	it("never for a label the person typed, HWiNFO's own words included, nor for a calculated reading's name", () => {
		setFaceFont("tahoma");
		assert.equal(at(key(snapshotOf([["GPU Temperature", "°C", 45.8]]), { readingKey: "e0002000:0:1000000", label: "GPU Temperature" }), 32).text, "GPU Tempera…");
		const calc = snapshotOf([["CPU Package Power", "W", 42.2]], () => "calc:AAAAAAAAAAAAAAAAAAAAAA");
		assert.equal(at(key(calc, { readingKey: "calc:AAAAAAAAAAAAAAAAAAAAAA" }), 32).text, "CPU Package…");
	});

	it("leaves a name that fits, one with no word to shorten or longer than HWiNFO's own, and one in another language, byte for byte as it was", () => {
		const other: Row[] = [["Température ambiante (Zürich)", "°C", 24.5], ["Temperatur der Grafikkarte", "°C", 51], ["Température maximum du processeur", "°C", 61], ["Physischer Speicher belegt", "MB", 18342], ["Загрузка процессора", "%", 12], ["電力消費量テスト計測値", "W", 142.8]];
		const plain: Row[] = [["Chipset 1 (xHCI)", "°C", 54.6], ["Thermal Throttling (PROCHOT EXT)", "Yes/No", 0], ["Total Graphics Power (TGP)", "W", 212], ["GPU Memory Temperature ".repeat(6).trimEnd(), "°C", 51]];
		const fits: Row[] = [["GPU Hot Spot", "°C", 51], ["Total CPU Usage", "%", 9.7], ["Memory Clock", "MHz", 3200], ["CPU Package", "°C", 59]];
		for (const font of ["tahoma", "segoe-ui"] as const) {
			setFaceFont(font);
			for (const [rows, layouts] of [[[...other, ...plain], Object.keys(FACES)], [fits, ["one reading", "dial, one reading", "details tile"]]] as const) {
				for (const row of rows) for (const layout of layouts) {
					const s = snapshotOf([row]);
					const draw = FACES[layout] as (typeof FACES)[string];
					assert.equal(draw(s, s.readings[0] as Reading, false), draw(s, s.readings[0] as Reading, true), `${font}: ${row[0]} on ${layout}`);
				}
			}
		}
		setFaceFont("tahoma");
	});

	it("draws a name that is nothing but a part it leaves out", () => {
		setFaceFont("tahoma");
		assert.ok(face("three readings", [" [% of TDP]", "%", 52]).some((w) => /^ ?\[% of/.test(w)));
	});

	it("tells apart every two readings of one list that the whole name told apart before", () => {
		// The pairs a dropped or shortened word could have made one.
		const close = ["CPU", "CPU (Tctl)", "CPU (Tdie)", "CPU CCD1 (Tdie)", "CPU CCD2 (Tdie)", "CPU Core Voltage", "CPU Core Voltage (SVI2 TFN)", "CPU Core Current (SVI2 TFN)", "Virtual Memory Load", "Physical Memory Load", "Physical Memory Used", "GPU Power Limit (rated)", "GPU Power Limit (max)", "Framerate (avg)", "Framerate (1% Low)", "Framerate (0.1% Low)", "GPU Hot Spot Temperature", "GPU Memory Junction Temperature", "GPU Memory Temperature", "GPU Temperature", "DRAM Read Bandwidth", "DRAM Write Bandwidth", "Core 0 T0 Effective Clock", "Core 0 T1 Effective Clock", "Total GPU Power [% of TDP]", "Total GPU Power (normalized) [% of TDP]", "Total Graphics Power (TGP)", "GPU Memory Available", "GPU Memory Allocated", "GPU Memory Usage", "GPU Memory Clock", "GPU Memory Controller Load", "Virtual Memory Available", "Virtual Memory Committed"];
		const timings = ["Memory Clock", "Memory Clock Ratio", "Memory Controller Clock (UCLK)", "Infinity Fabric Clock (FCLK)", "Command Rate"];
		for (const font of ["tahoma", "segoe-ui"] as const) {
			setFaceFont(font);
			for (const [pc, names] of [["close names", close], ["memory timings", timings], ...Object.entries(CATALOGS).map(([pc, groups]) => [pc, [...new Set(groups.flatMap((g) => g.readings.map((r) => r.label)))]])] as [string, string[]][]) {
				for (const [layout, draw] of Object.entries(FACES)) {
					// One value everywhere, so only the names can differ.
					const drawAll = (typed: boolean): string[] => names.map((name) => {
						const s = snapshotOf([[name, "MHz", 5412]]);
						return words(draw(s, s.readings[0] as Reading, typed)).join("|");
					});
					const [before, after] = [drawAll(true), drawAll(false)];
					names.forEach((a, i) => names.forEach((b, j) => {
						if (j > i && before[i] !== before[j]) assert.notEqual(after[i], after[j], `${font}, ${pc}, ${layout}: "${a}" and "${b}" both read ${after[i]}`);
					}));
				}
			}
		}
		setFaceFont("tahoma");
	});
});
