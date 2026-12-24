// Regenerates the plugin-rendered images used by the documentation site that no
// other tool covers — the status-screen grid, the dial state faces (pinned /
// cycle paused / critical hold), the Stream Deck + XL six-dial strip, and the
// HWiNFO Control key face. (Theme/alert key faces come from `npm run
// contact-sheet`; the settings panel from the pi-harness.) Everything except
// the shipped Control key SVG is drawn by the real renderers; the dial boards
// read live HWiNFO values, so HWiNFO must be running.
//   npx tsx scripts/gen-docs-shots.mjs [outDir=docs/assets/img]
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import sharp from "sharp";

import { composeBackFace, composeChunkFace, composePagerFace, composeReadingFace, composeTitleFace } from "../src/detail/detail-faces.ts";
import { pageOf, resolveDetailGroup } from "../src/detail/detail-group.ts";
import { DETAIL_PROFILES } from "../src/detail/managed-profiles.ts";
import { SharedMemoryProvider } from "../src/hwinfo/provider.ts";
import { renderDial, renderDialOverview, renderDialTwoRow } from "../src/ui/dial-renderer.ts";
import { dedupeSharedLabelPrefix, formatQuadValue, formatValue } from "../src/ui/format.ts";
import { computeGauge, drawnZones } from "../src/ui/gauge.ts";
import { formatMeasurement } from "../src/ui/measure.ts";
import { QUAD_DEFAULT_COLORS, renderDualKey, renderQuadKey, renderReadingKey, renderStatusKey, renderTripleKey } from "../src/ui/key-renderer.ts";
import { missingReadingScreen, noSelectionScreen, statusScreen } from "../src/ui/state-screens.ts";
import { effectiveTextSettings, parseTextSettings, resolveTextColors } from "../src/ui/text-colors.ts";
import { classifyTypeAccent, loadThemes, resolvePalette } from "../src/ui/themes.ts";
import { dialAlertText } from "./lib/dial-alert-text.ts";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const outDir = process.argv[2] ?? path.join(repoRoot, "docs", "assets", "img");
mkdirSync(outDir, { recursive: true });

const BOARD_BG = "#111317";
const LABEL_STYLE = `font-family="Segoe UI, Arial" font-size="18" fill="#c8c8c8"`;

// ---------- status-screen grid (docs/status-screens.md, faq, troubleshooting) ----------

const unavailable = (reason) => statusScreen({ state: "unavailable", reason, message: "" });
const stale = (source) => statusScreen({ state: "stale", snapshot: {}, source, staleForMs: 20_000 });

async function statusBoard() {
	const items = [
		["closed, or not sharing", unavailable("not-running")],
		["busy", unavailable("busy")],
		["shared memory off", unavailable("disabled")],
		["access denied", unavailable("access-denied")],
		["gadget empty", unavailable("gadget-empty")],
		["stale (shared memory)", stale("shared-memory")],
		["stale (gadget)", stale("gadget")],
		["no selection", noSelectionScreen()],
		["sensor missing", missingReadingScreen("GPU Temperature")]
	];

	const KEY = 288; // 144 * 2
	const LABEL = 30;
	const GAP = 16;
	const COLS = 4;
	const rows = Math.ceil(items.length / COLS);
	const W = COLS * KEY + (COLS + 1) * GAP;
	const H = rows * (KEY + LABEL) + (rows + 1) * GAP;

	// Rounded-corner mask so a flat 144px SVG reads like a physical deck key.
	const mask = Buffer.from(`<svg width="${KEY}" height="${KEY}"><rect width="${KEY}" height="${KEY}" rx="26" ry="26" fill="#fff"/></svg>`);

	const layers = [];
	for (let i = 0; i < items.length; i++) {
		const [name, opts] = items[i];
		if (!opts) continue;
		const x = GAP + (i % COLS) * (KEY + GAP);
		const y = GAP + Math.floor(i / COLS) * (KEY + LABEL + GAP);
		const key = await sharp(Buffer.from(renderStatusKey(opts))).resize(KEY, KEY).composite([{ input: mask, blend: "dest-in" }]).png().toBuffer();
		const label = Buffer.from(`<svg width="${KEY}" height="${LABEL}"><text x="${KEY / 2}" y="20" text-anchor="middle" ${LABEL_STYLE}>${name}</text></svg>`);
		layers.push({ input: key, left: x, top: y }, { input: label, left: x, top: y + KEY + 4 });
	}

	const outFile = path.join(outDir, "status-screens.png");
	writeFileSync(outFile, await sharp({ create: { width: W, height: H, channels: 3, background: BOARD_BG } }).composite(layers).png().toBuffer());
	console.log(`wrote ${outFile} (${W}x${H})`);
}

// ---------- dial faces from live HWiNFO data (production renderer) ----------

const config = loadThemes();
const provider = SharedMemoryProvider.open();
const snapshot = provider.read();
if (snapshot === null) {
	throw new Error("shared memory mid-update: rerun");
}
const byKey = (key) => {
	const r = snapshot.byKey.get(key);
	if (r === undefined) {
		throw new Error(`reading ${key} missing`);
	}
	return r;
};

// The live showcase sensors (same table as scripts/marketplace-shots.mjs).
const K = {
	cpuTemp: "f0000501:0:1000000",
	cpuPower: "f0000501:0:5000000",
	cpuLoad: "f0000300:0:7000021",
	gpuTemp: "e0002000:0:1000000",
	// The bench GPU (an RTX 5080 since September 2026) reports no hot spot;
	// its memory junction stands in (same unit and type). Faces that force a
	// sample value keep the "GPU Hot Spot" label most GPUs show.
	gpuHot: "e0002000:0:1000004",
	cpuFan: "f7006687:0:3000000",
	pump: "f7006687:0:3000001"
};

/**
 * One dial face exactly as `renderSlot` composes it in production: live value,
 * `▼ min   ▲ max   <tag>` stats line, session bar fraction, themed palette,
 * bar fill and number in the alert colors only when a threshold would trip.
 */
function dialFace({ key, label, tag = "session", level = "normal", forceValue, statMode = "" }) {
	const r = byKey(key);
	const value = forceValue ?? r.value;
	const min = Math.min(r.valueMin, value);
	const max = Math.max(r.valueMax, value);
	const span = max - min;
	const fraction = span > 0 ? Math.max(0, Math.min(1, (value - min) / span)) : 0.5;
	const palette = resolvePalette(config, "void", classifyTypeAccent(r.type, r.unit, r.label), "normal");
	return renderDial({
		title: label ?? r.label,
		valueText: formatValue(value, "auto"),
		unitText: `${r.unit}${statMode !== "" ? " · " + statMode : ""}`.trim(),
		statsText: `▼ ${formatValue(min, "auto")}   ▲ ${formatValue(max, "auto")}   ${tag}`,
		fraction,
		palette,
		barColor: level !== "normal" ? config.alerts[level].bg : palette.accent,
		...(level !== "normal" ? { text: dialAlertText(config, level, palette) } : {})
	});
}

const DIAL_W = 400; // 200x100 * 2
const DIAL_H = 200;
const dialMask = Buffer.from(`<svg width="${DIAL_W}" height="${DIAL_H}"><rect width="${DIAL_W}" height="${DIAL_H}" rx="12" fill="#fff"/></svg>`);

async function dialPng(svg) {
	const scaled = svg.replace(`width="200" height="100"`, `width="${DIAL_W}" height="${DIAL_H}"`);
	return sharp(Buffer.from(scaled)).png().composite([{ input: dialMask, blend: "dest-in" }]).png().toBuffer();
}

/** Pinned, cycle-paused, and critical-hold faces side by side, labelled. */
async function dialStates() {
	const items = [
		["pinned (turns and cycle locked out)", dialFace({ key: K.cpuTemp, label: "CPU Temp", tag: "pinned" })],
		["cycle paused", dialFace({ key: K.pump, label: "Pump", tag: "cycle paused" })],
		["critical: auto cycle holds here", dialFace({ key: K.gpuHot, label: "GPU Hot Spot", level: "crit", forceValue: 106.2, statMode: "MAX" })]
	];
	const GAP = 20;
	const LABEL = 30;
	const W = items.length * DIAL_W + (items.length + 1) * GAP;
	const H = GAP + DIAL_H + LABEL + GAP;
	const layers = [];
	for (let i = 0; i < items.length; i++) {
		const [name, svg] = items[i];
		const x = GAP + i * (DIAL_W + GAP);
		layers.push({ input: await dialPng(svg), left: x, top: GAP });
		layers.push({ input: Buffer.from(`<svg width="${DIAL_W}" height="${LABEL}"><text x="${DIAL_W / 2}" y="20" text-anchor="middle" ${LABEL_STYLE}>${name}</text></svg>`), left: x, top: GAP + DIAL_H + 4 });
	}
	const outFile = path.join(outDir, "dial-states.png");
	writeFileSync(outFile, await sharp({ create: { width: W, height: H, channels: 3, background: BOARD_BG } }).composite(layers).png().toBuffer());
	console.log(`wrote ${outFile} (${W}x${H})`);
}

/**
 * The Stream Deck + XL encoder strip: six real 200x100 segments side by side
 * (the device's actual per-encoder touch geometry), knob chrome below. Six
 * independent segments on purpose — that is what the hardware shows.
 */
async function plusXlStrip() {
	const faces = [
		dialFace({ key: K.cpuTemp, label: "CPU Temp" }),
		dialFace({ key: K.gpuTemp, label: "GPU Temp" }),
		dialFace({ key: K.cpuFan, label: "CPU Fan", tag: "pinned" }),
		dialFace({ key: K.cpuPower, label: "CPU Power" }),
		dialFace({ key: K.cpuLoad, label: "CPU Load" }),
		dialFace({ key: K.gpuHot, label: "GPU Hot Spot", level: "crit", forceValue: 106.2 })
	];
	const GAP = 14;
	const PAD = 28;
	const KNOB = 84;
	const W = 2 * PAD + faces.length * DIAL_W + (faces.length - 1) * GAP;
	const H = PAD + DIAL_H + 20 + KNOB + PAD;
	const layers = [];
	for (let i = 0; i < faces.length; i++) {
		const x = PAD + i * (DIAL_W + GAP);
		layers.push({ input: await dialPng(faces[i]), left: x, top: PAD });
		const knobX = x + Math.round(DIAL_W / 2) - KNOB / 2;
		layers.push({
			input: Buffer.from(
				`<svg width="${KNOB}" height="${KNOB}"><circle cx="${KNOB / 2}" cy="${KNOB / 2}" r="${KNOB / 2 - 2}" fill="#1B1D22" stroke="#2E3138" stroke-width="2"/><circle cx="${KNOB / 2}" cy="${KNOB / 2}" r="${KNOB / 2 - 11}" fill="#101116"/><rect x="${KNOB / 2 - 1.5}" y="12" width="3" height="13" rx="1.5" fill="#4CC2FF"/></svg>`
			),
			left: knobX,
			top: PAD + DIAL_H + 20
		});
	}
	const outFile = path.join(outDir, "plusxl-dials.png");
	writeFileSync(outFile, await sharp({ create: { width: W, height: H, channels: 3, background: BOARD_BG } }).composite(layers).png().toBuffer());
	console.log(`wrote ${outFile} (${W}x${H})`);
}

/**
 * The 1.2.0 multi-readout faces: two dual keys and two overview dial faces
 * from live values, exactly as the actions compose them.
 */
async function multiReadouts() {
	const dualKey = (top, bottom, accentOf, sharedStat) => {
		const a = byKey(top.key);
		const b = byKey(bottom.key);
		const palette = resolvePalette(config, "void", classifyTypeAccent(accentOf.type, accentOf.unit, accentOf.label), "normal");
		const statOf = (o) => sharedStat ?? o.stat;
		const row = (r, o) => ({
			label: o.label ?? r.label,
			valueText: formatValue(statOf(o) === "max" ? r.valueMax : statOf(o) === "min" ? r.valueMin : r.value, "auto"),
			unitText: r.unit,
			// A stat shared by both rows badges once in the divider gap; only
			// a pinned, differing row carries its own inline badge.
			statBadge: sharedStat !== undefined ? "" : (o.stat ?? "").toUpperCase()
		});
		return renderDualKey({ top: row(a, top), bottom: row(b, bottom), sharedBadge: (sharedStat ?? "").toUpperCase(), palette });
	};
	const overviewFace = (keys, selectedKey, footerTag) => {
		const readings = keys.map(byKey);
		const selected = byKey(selectedKey);
		const palette = resolvePalette(config, "void", classifyTypeAccent(selected.type, selected.unit, selected.label), "normal");
		// Mirror the action's composition: shared label prefixes move into
		// the context line, whose stats element never clips (V3 wide tile).
		const deduped = dedupeSharedLabelPrefix(readings.map((r) => r.label), readings.map(() => false));
		return renderDialOverview({
			rows: readings.map((r, i) => ({ label: deduped.labels[i], valueText: formatValue(r.value, "auto"), unitText: r.unit, selected: r.key === selectedKey, valueColor: palette.value })),
			contextText: deduped.prefix !== "" ? deduped.prefix : footerTag,
			statsText: `▼${formatValue(selected.valueMin, "auto")} ▲${formatValue(selected.valueMax, "auto")}`,
			palette
		});
	};

	const KEY = 288;
	const GAP = 20;
	const LABEL = 30;
	const keyMask = Buffer.from(`<svg width="${KEY}" height="${KEY}"><rect width="${KEY}" height="${KEY}" rx="26" ry="26" fill="#fff"/></svg>`);
	const keyPng = async (svg) => sharp(Buffer.from(svg.replace(`width="144" height="144"`, `width="${KEY}" height="${KEY}"`))).png().composite([{ input: keyMask, blend: "dest-in" }]).png().toBuffer();

	// The quad face exactly as composeQuad draws it: live values through the
	// 4-glyph formatter, each cell in its default identity color.
	const quadKey = () => {
		const readings = [byKey(K.cpuTemp), byKey(K.gpuTemp), byKey(K.pump), byKey(K.cpuPower)];
		const first = readings[0];
		const palette = resolvePalette(config, "void", classifyTypeAccent(first.type, first.unit, first.label), "normal");
		return renderQuadKey({
			cells: readings.map((r, i) => ({ label: "", valueText: formatQuadValue(r.value, "auto"), unitText: r.unit, color: QUAD_DEFAULT_COLORS[i] })),
			palette
		});
	};

	// The triple face exactly as composeTriple draws it: three compact rows
	// over the first, second and third slots, full measurement formatting.
	const tripleKey = () => {
		const readings = [byKey(K.cpuTemp), byKey(K.gpuTemp), byKey(K.pump)];
		const first = readings[0];
		const palette = resolvePalette(config, "void", classifyTypeAccent(first.type, first.unit, first.label), "normal");
		// Short labels, as the panel's Label fields suggest: a row's label gets
		// about half the key, so HWiNFO's full names only ever draw cut.
		const labels = ["CPU", "GPU", "Pump"];
		return renderTripleKey({
			rows: readings.map((r, i) => {
				const m = formatMeasurement(r.value, r.unit, { decimals: "auto", fahrenheit: false, dataUnits: "decimal" });
				return { label: labels[i], valueText: m.valueText, unitText: m.unitText };
			}),
			palette
		});
	};

	const keys = [
		["two sensors, one key", dualKey({ key: K.cpuTemp }, { key: K.gpuTemp }, byKey(K.cpuTemp))],
		["same sensor, min and max", dualKey({ key: K.cpuTemp, label: "CPU low", stat: "min" }, { key: K.cpuTemp, label: "CPU high", stat: "max" }, byKey(K.cpuTemp))],
		["press cycled both to MAX", dualKey({ key: K.cpuTemp }, { key: K.gpuTemp }, byKey(K.cpuTemp), "max")],
		["three readings, rows", tripleKey()],
		["four readings, quad grid", quadKey()]
	];
	// Two-row face with live values and a recent-history ring (the ring is a
	// fixed capture so the board is reproducible; on hardware the poller
	// feeds it live).
	const trend = [52, 54, 53, 57, 60, 58, 62, 65, 63, 66, 70, 68, 71, 69, 72];
	const twoRowFace = () => {
		const a = byKey(K.cpuTemp);
		const b = byKey(K.gpuTemp);
		const palette = resolvePalette(config, "void", classifyTypeAccent(a.type, a.unit, a.label), "normal");
		return renderDialTwoRow({
			rows: [
				{ label: a.label, valueText: formatValue(a.value, "auto"), unitText: a.unit, selected: true, valueColor: palette.value, history: trend },
				{ label: b.label, valueText: formatValue(b.value, "auto"), unitText: b.unit, selected: false, valueColor: palette.value, history: trend.map((v) => 110 - v) }
			],
			footerText: `▼ ${formatValue(a.valueMin, "auto")}  ▲ ${formatValue(a.valueMax, "auto")}  session`,
			palette
		});
	};

	const dials = [
		["overview: the marked row is on the dial", overviewFace([K.cpuTemp, K.gpuTemp, K.pump], K.cpuTemp, "session")],
		["rotation moved two rows down", overviewFace([K.cpuTemp, K.gpuTemp, K.pump], K.pump, "session")],
		["two rows: big values + trend", twoRowFace()]
	];

	const W = GAP + keys.length * (KEY + GAP) + dials.length * (DIAL_W + GAP);
	const H = GAP + KEY + LABEL + GAP;
	const layers = [];
	let x = GAP;
	for (const [name, svg] of keys) {
		layers.push({ input: await keyPng(svg), left: x, top: GAP });
		layers.push({ input: Buffer.from(`<svg width="${KEY}" height="${LABEL}"><text x="${KEY / 2}" y="20" text-anchor="middle" ${LABEL_STYLE}>${name}</text></svg>`), left: x, top: GAP + KEY + 4 });
		x += KEY + GAP;
	}
	for (const [name, svg] of dials) {
		layers.push({ input: await dialPng(svg), left: x, top: GAP + Math.round((KEY - DIAL_H) / 2) });
		layers.push({ input: Buffer.from(`<svg width="${DIAL_W}" height="${LABEL}"><text x="${DIAL_W / 2}" y="20" text-anchor="middle" ${LABEL_STYLE}>${name}</text></svg>`), left: x, top: GAP + KEY + 4 });
		x += DIAL_W + GAP;
	}
	const outFile = path.join(outDir, "multi-readouts.png");
	writeFileSync(outFile, await sharp({ create: { width: W, height: H, channels: 3, background: BOARD_BG } }).composite(layers).png().toBuffer());
	console.log(`wrote ${outFile} (${W}x${H})`);
}

/**
 * Display modes and the Text setting, exactly as the action composes them:
 * one row of Sparkline/Bar/Ring plus a zoned dial bar, one row of
 * Theme/Dim/Custom text faces.
 */
async function displayAndText() {
	const KEY = 288;
	const GAP = 20;
	const LABEL = 30;
	const keyMask = Buffer.from(`<svg width="${KEY}" height="${KEY}"><rect width="${KEY}" height="${KEY}" rx="26" ry="26" fill="#fff"/></svg>`);
	const keyPng = async (svg) => sharp(Buffer.from(svg.replace(`width="144" height="144"`, `width="${KEY}" height="${KEY}"`))).png().composite([{ input: keyMask, blend: "dest-in" }]).png().toBuffer();

	// One single-reading face mirroring compose(): measurement formatting,
	// HWiNFO session evidence, thresholds into dimmed zones, resolved text.
	const face = ({ key, display, warn, crit, alertBelow = false, themeId = "void", text, history }) => {
		const r = byKey(key);
		const palette = resolvePalette(config, themeId, classifyTypeAccent(r.type, r.unit, r.label), "normal");
		const m = formatMeasurement(r.value, r.unit, { decimals: "auto", fahrenheit: false, dataUnits: "decimal" });
		const gauge = display === "bar" || display === "ring" ? computeGauge({ value: r.value, evidence: { min: r.valueMin, max: r.valueMax }, unit: r.unit, warn, crit, alertBelow }) : null;
		return renderReadingKey({
			label: r.label,
			valueText: m.valueText,
			unitText: m.unitText,
			statBadge: "",
			history: display === "sparkline" ? history : undefined,
			gauge: gauge !== null ? { kind: display, fraction: gauge.fraction, zones: drawnZones(gauge.zones, config.alerts, palette.bg) } : undefined,
			palette,
			text: resolveTextColors(palette, text ?? { mode: "theme", color: undefined, dimSecondary: false }, "normal")
		});
	};

	const trend = [52, 54, 53, 57, 60, 58, 62, 65, 63, 66, 70, 68, 71, 69, 72];
	const dim = { mode: "dim", color: undefined, dimSecondary: false };
	const rows = [
		[
			["sparkline: recent history", face({ key: K.cpuTemp, display: "sparkline", history: trend })],
			["bar: value in its range", face({ key: K.cpuLoad, display: "bar" })],
			["bar: warn and critical zones", face({ key: K.cpuTemp, display: "bar", warn: 80, crit: 90 })],
			["ring: value in its range", face({ key: K.cpuTemp, display: "ring", warn: 80, crit: 90 })]
		],
		[
			["theme text (default)", face({ key: K.cpuTemp, display: "none" })],
			["dim text", face({ key: K.cpuTemp, display: "none", text: dim })],
			["custom text", face({ key: K.cpuTemp, display: "none", text: { mode: "custom", color: "#39D353", dimSecondary: false } })],
			["custom, secondary dimmed", face({ key: K.cpuTemp, display: "none", text: { mode: "custom", color: "#39D353", dimSecondary: true } })]
		]
	];
	// A dial bar with the same zones, sharing the row with the ring face.
	const r = byKey(K.cpuTemp);
	const dialGauge = computeGauge({ value: r.value, evidence: { min: r.valueMin, max: r.valueMax }, warn: 80, crit: 90, alertBelow: false });
	const dialPalette = resolvePalette(config, "void", classifyTypeAccent(r.type, r.unit, r.label), "normal");
	const zonedDial = renderDial({
		title: "CPU Package",
		valueText: formatValue(r.value, "auto"),
		unitText: r.unit,
		statsText: `▼ ${formatValue(r.valueMin, "auto")}   ▲ ${formatValue(r.valueMax, "auto")}   session`,
		fraction: dialGauge.fraction,
		palette: dialPalette,
		barColor: dialPalette.accent,
		zones: drawnZones(dialGauge.zones, config.alerts, dialPalette.bg)
	});

	const W = GAP + 4 * (KEY + GAP) + DIAL_W + GAP;
	const H = GAP + 2 * (KEY + LABEL + GAP);
	const layers = [];
	for (let rowI = 0; rowI < rows.length; rowI++) {
		let x = GAP;
		const y = GAP + rowI * (KEY + LABEL + GAP);
		for (const [name, svg] of rows[rowI]) {
			layers.push({ input: await keyPng(svg), left: x, top: y });
			layers.push({ input: Buffer.from(`<svg width="${KEY}" height="${LABEL}"><text x="${KEY / 2}" y="20" text-anchor="middle" ${LABEL_STYLE}>${name}</text></svg>`), left: x, top: y + KEY + 4 });
			x += KEY + GAP;
		}
		if (rowI === 0) {
			layers.push({ input: await dialPng(zonedDial), left: x, top: y + Math.round((KEY - DIAL_H) / 2) });
			layers.push({ input: Buffer.from(`<svg width="${DIAL_W}" height="${LABEL}"><text x="${DIAL_W / 2}" y="20" text-anchor="middle" ${LABEL_STYLE}>the dial bar shares the zones</text></svg>`), left: x, top: y + KEY + 4 });
		}
	}
	const outFile = path.join(outDir, "display-text.png");
	writeFileSync(outFile, await sharp({ create: { width: W, height: H, channels: 3, background: BOARD_BG } }).composite(layers).png().toBuffer());
	console.log(`wrote ${outFile} (${W}x${H})`);
}

/**
 * The dial face that fronts docs/sensor-dial.md and README: one live reading
 * with the warn/critical zones drawn on the range-bar track, exactly as the
 * action composes it (computeGauge evidence range, drawnZones blend).
 */
async function dialsBoard() {
	const r = byKey(K.cpuTemp);
	const gauge = computeGauge({ value: r.value, evidence: { min: r.valueMin, max: r.valueMax }, unit: r.unit, warn: 80, crit: 90, alertBelow: false });
	const palette = resolvePalette(config, "void", classifyTypeAccent(r.type, r.unit, r.label), "normal");
	const svg = renderDial({
		title: "CPU Temp",
		valueText: formatValue(r.value, "auto"),
		unitText: r.unit,
		statsText: `▼ ${formatValue(r.valueMin, "auto")}   ▲ ${formatValue(r.valueMax, "auto")}   session`,
		fraction: gauge.fraction,
		palette,
		barColor: palette.accent,
		zones: drawnZones(gauge.zones, config.alerts, palette.bg)
	});
	const GAP = 20;
	const W = DIAL_W + 2 * GAP;
	const H = DIAL_H + 2 * GAP;
	const outFile = path.join(outDir, "dials.png");
	writeFileSync(outFile, await sharp({ create: { width: W, height: H, channels: 3, background: BOARD_BG } }).composite([{ input: await dialPng(svg), left: GAP, top: GAP }]).png().toBuffer());
	console.log(`wrote ${outFile} (${W}x${H})`);
}

// ---------- the sensor-details drill-down page (docs/sensor-details.md) ----------

/**
 * Two full 15-key detail pages exactly as the detail controller composes
 * them from the live snapshot. detail-view.png is the default: the opener's
 * reading as the Back tile with the return mark, the title tile with the
 * source range, dimmed/live pagers, and the first page of the source's
 * readings in the shipped layout. detail-second-back.png is the same page
 * with the opener's "Repeat Back under this key's own cell" ticked: pageOf
 * reserves the opener's slot (the center cell 2,1), the readings flow
 * around it, and the reserved cell renders the identical Back face.
 */
async function detailBoard() {
	const primary = byKey(K.cpuTemp);
	const group = resolveDetailGroup(snapshot, { readingKey: primary.key });
	if (group === null) {
		throw new Error("detail board: the live CPU reading did not resolve");
	}
	const profile = DETAIL_PROFILES.find((p) => p.key === "standard");
	const ctx = {
		config,
		deckThemeId: "void",
		typeAccents: true,
		measure: { decimals: "auto", fahrenheit: false, dataUnits: "decimal" },
		text: effectiveTextSettings(parseTextSettings({}), null)
	};
	const status = { state: "ok", snapshot, source: "shared-memory" };

	const render = async (outName, mirrorIndex, view = { group, groupSettings: { readingKey: primary.key } }) => {
		const state = {
			deviceId: "docs",
			profileName: profile.name,
			pageSize: profile.layout.readings.length,
			primaryKey: primary.key,
			groupSettings: view.groupSettings,
			presentation: {},
			group: view.group,
			offset: 0,
			statModes: new Map(),
			surfaceCount: 1,
			pending: false,
			mirrorSlotIndex: mirrorIndex ?? null
		};
		const page = pageOf(view.group.keys, 0, state.pageSize, mirrorIndex);
		const faceAt = (column, row) => {
			const nav = profile.layout.nav;
			if (nav.back.column === column && nav.back.row === row) return composeBackFace(state, status, ctx);
			if (nav.title !== null && nav.title.column === column && nav.title.row === row) return composeTitleFace(state, page, ctx);
			if (nav.previous !== null && nav.previous.column === column && nav.previous.row === row) return composePagerFace("previous", page, state, ctx);
			if (nav.next !== null && nav.next.column === column && nav.next.row === row) return composePagerFace("next", page, state, ctx);
			const index = profile.layout.readings.findIndex((c) => c.column === column && c.row === row);
			if (mirrorIndex !== undefined && index === mirrorIndex) return composeBackFace(state, status, ctx);
			const key = page.slots[index];
			const mode = mirrorIndex === undefined && index === 1 ? "max" : "current"; // one tile shows a cycled stat
			return composeReadingFace(state, key, key === undefined ? "current" : mode, status, ctx);
		};

		const KEY = 216;
		const GAP = 14;
		const COLS = profile.layout.columns;
		const ROWS = profile.layout.rows;
		const W = COLS * KEY + (COLS + 1) * GAP;
		const H = ROWS * KEY + (ROWS + 1) * GAP;
		const mask = Buffer.from(`<svg width="${KEY}" height="${KEY}"><rect width="${KEY}" height="${KEY}" rx="20" ry="20" fill="#fff"/></svg>`);
		const layers = [];
		for (let row = 0; row < ROWS; row++) {
			for (let column = 0; column < COLS; column++) {
				const face = await sharp(Buffer.from(faceAt(column, row))).resize(KEY, KEY).composite([{ input: mask, blend: "dest-in" }]).png().toBuffer();
				layers.push({ input: face, left: GAP + column * (KEY + GAP), top: GAP + row * (KEY + GAP) });
			}
		}
		const outFile = path.join(outDir, outName);
		writeFileSync(outFile, await sharp({ create: { width: W, height: H, channels: 3, background: BOARD_BG } }).composite(layers).png().toBuffer());
		console.log(`wrote ${outFile} (${W}x${H})`);
	};

	await render("detail-view.png", undefined);
	await render("detail-second-back.png", 4); // reading slot 4 = cell 2,1

	// The README's board: a filter whose matches carry short labels (the
	// per-core temperatures, Core0 (CCD1) and on) under a title tile set to
	// "CPU", so every tile reads whole. The docs page keeps the default
	// whole-sensor page above.
	const filterSettings = { readingKey: primary.key, detailMode: "filter", detailFilter: "(CCD", detailTitle: "CPU" };
	const filterGroup = resolveDetailGroup(snapshot, filterSettings);
	if (filterGroup === null || filterGroup.keys.length < 11) {
		throw new Error("detail board: the (CCD filter matched fewer than a page of readings");
	}
	await render("detail-view-filter.png", undefined, { group: filterGroup, groupSettings: filterSettings });
}

/**
 * Two more 15-key pages for the 1.6.0 density work, composed the way the
 * controller composes them (pageOf with a density and a tile plan, then
 * composeChunkFace per tile). detail-dense-view.png is the same CPU
 * source with Tile shows at four readings per tile, the mirror Back on
 * by default at the opener's cell (2,1): eleven tiles minus the mirror
 * carry up to 40 readings, and the title counts readings, not tiles.
 * detail-mixed-view.png is a hand-grouped custom list: a single, a
 * stacked pair with its own cell labels, three rows, a quad with chosen
 * cell colors, a bare-values quad, then the rest of the list flowing on
 * at the page's two-per-tile setting.
 */
async function detailDensityBoards() {
	const primary = byKey(K.cpuTemp);
	const profile = DETAIL_PROFILES.find((p) => p.key === "standard");
	const ctx = {
		config,
		deckThemeId: "void",
		typeAccents: true,
		measure: { decimals: "auto", fahrenheit: false, dataUnits: "decimal" },
		text: effectiveTextSettings(parseTextSettings({}), null)
	};
	const status = { state: "ok", snapshot, source: "shared-memory" };
	const MIRROR = 4; // reading slot 4 = cell 2,1, the opener's own cell

	const render = async (outName, { group, density, plan, mirrorIndex }) => {
		const state = {
			deviceId: "docs",
			pageSize: profile.layout.readings.length,
			density,
			tilePlan: plan,
			primaryKey: primary.key,
			groupSettings: { readingKey: primary.key },
			presentation: {},
			group,
			openerCell: mirrorIndex === undefined ? null : { column: 2, row: 1 },
			mirrorSlotIndex: mirrorIndex ?? null,
			offset: 0,
			statModes: new Map(),
			surfaceCount: 1,
			pending: false,
			dispatchedAt: 0
		};
		const page = pageOf(group.keys, 0, state.pageSize, mirrorIndex, density, plan);
		const faceAt = (column, row) => {
			const nav = profile.layout.nav;
			if (nav.back.column === column && nav.back.row === row) return composeBackFace(state, status, ctx);
			if (nav.title !== null && nav.title.column === column && nav.title.row === row) return composeTitleFace(state, page, ctx);
			if (nav.previous !== null && nav.previous.column === column && nav.previous.row === row) return composePagerFace("previous", page, state, ctx);
			if (nav.next !== null && nav.next.column === column && nav.next.row === row) return composePagerFace("next", page, state, ctx);
			const index = profile.layout.readings.findIndex((c) => c.column === column && c.row === row);
			if (mirrorIndex !== undefined && index === mirrorIndex) return composeBackFace(state, status, ctx);
			const chunk = page.chunks[index] ?? [];
			// One tile shows a cycled stat, the way a press leaves it.
			const mode = index === 1 && chunk.length > 0 ? "max" : "current";
			return composeChunkFace(state, chunk, mode, status, ctx, page.specs[index]);
		};
		await writeBoard(outName, profile, faceAt);
	};

	// Dense: the live CPU source at four readings per tile.
	const sourceGroup = resolveDetailGroup(snapshot, { readingKey: primary.key });
	if (sourceGroup === null) {
		throw new Error("dense board: the live CPU reading did not resolve");
	}
	await render("detail-dense-view.png", { group: sourceGroup, density: 4, plan: [], mirrorIndex: MIRROR });

	// Mixed: a hand-built custom list. The showcase readings lead, then
	// the CPU source fills the flow, so every tile carries a live value.
	const showcase = [K.cpuPower, K.cpuLoad, K.gpuTemp, K.gpuHot, K.cpuFan, K.pump];
	const fill = sourceGroup.keys.filter((key) => !showcase.includes(key)).slice(0, 18);
	const mixedGroup = resolveDetailGroup(snapshot, {
		readingKey: primary.key,
		detailMode: "custom",
		detailTitle: "Mixed bench",
		detailKeys: [...showcase, ...fill]
	});
	if (mixedGroup === null) {
		throw new Error("mixed board: the custom list did not resolve");
	}
	const plan = [
		{ size: 1, labels: [""], colors: [null], cellLabels: true },
		{ size: 2, labels: ["Load", "GPU"], colors: [null, null], cellLabels: true },
		{ size: 3, labels: ["", "", ""], colors: [null, null, null], cellLabels: true },
		{ size: 4, labels: ["", "", "", ""], colors: ["#4CC2FF", "#FF7E8E", "#7CFFB2", "#FFD166"], cellLabels: true },
		{ size: 4, labels: ["", "", "", ""], colors: [null, null, null, null], cellLabels: false }
	];
	await render("detail-mixed-view.png", { group: mixedGroup, density: 2, plan, mirrorIndex: MIRROR });
}

/** Composites one profile's worth of faces onto the dark board. */
async function writeBoard(outName, profile, faceAt) {
	const KEY = 216;
	const GAP = 14;
	const COLS = profile.layout.columns;
	const ROWS = profile.layout.rows;
	const W = COLS * KEY + (COLS + 1) * GAP;
	const H = ROWS * KEY + (ROWS + 1) * GAP;
	const mask = Buffer.from(`<svg width="${KEY}" height="${KEY}"><rect width="${KEY}" height="${KEY}" rx="20" ry="20" fill="#fff"/></svg>`);
	const layers = [];
	for (let row = 0; row < ROWS; row++) {
		for (let column = 0; column < COLS; column++) {
			const face = await sharp(Buffer.from(faceAt(column, row))).resize(KEY, KEY).composite([{ input: mask, blend: "dest-in" }]).png().toBuffer();
			layers.push({ input: face, left: GAP + column * (KEY + GAP), top: GAP + row * (KEY + GAP) });
		}
	}
	const outFile = path.join(outDir, outName);
	writeFileSync(outFile, await sharp({ create: { width: W, height: H, channels: 3, background: BOARD_BG } }).composite(layers).png().toBuffer());
	console.log(`wrote ${outFile} (${W}x${H})`);
}

// ---------- the HWiNFO Control key face (the shipped action image) ----------

async function controlKey() {
	const SIZE = 288;
	const svg = readFileSync(path.join(repoRoot, "com.lawrensen.hwinfo.sdPlugin", "imgs", "actions", "control", "key.svg"));
	const mask = Buffer.from(`<svg width="${SIZE}" height="${SIZE}"><rect width="${SIZE}" height="${SIZE}" rx="26" ry="26" fill="#fff"/></svg>`);
	const key = await sharp(svg, { density: 288 }).resize(SIZE, SIZE).composite([{ input: mask, blend: "dest-in" }]).png().toBuffer();
	const GAP = 16;
	const W = SIZE + 2 * GAP;
	const H = SIZE + 2 * GAP;
	const outFile = path.join(outDir, "control-key.png");
	writeFileSync(outFile, await sharp({ create: { width: W, height: H, channels: 3, background: BOARD_BG } }).composite([{ input: key, left: GAP, top: GAP }]).png().toBuffer());
	console.log(`wrote ${outFile} (${W}x${H})`);
}

try {
	await statusBoard();
	await dialStates();
	await plusXlStrip();
	await multiReadouts();
	await displayAndText();
	await dialsBoard();
	await detailBoard();
await detailDensityBoards();
	await controlKey();
} finally {
	provider.close();
}
