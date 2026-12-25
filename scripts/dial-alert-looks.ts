// The ways a dial can show an alert (src/ui/dial-alert.ts), side by side from
// the production composer: the number, the filled face or row, the muted shade.
// One sheet per background, at the 200 x 100 px the touch strip draws. These
// are renderer samples, not captures of a deck.
// Usage: npx tsx scripts/dial-alert-looks.ts [outputDir]
import "./lib/script-failures.mjs";
import { mkdirSync } from "node:fs";
import path from "node:path";
import sharp from "sharp";

import { composeDialSvg, type DialSettings } from "../src/actions/sensor-dial";
import { SensorType, type Reading } from "../src/hwinfo/types";
import { SessionStatsStore } from "../src/stats";
import { DIAL_ALERT_LOOK, type DialAlertLook } from "../src/ui/dial-alert";
import { artPlace, paintArt } from "../src/ui/deck-art";
import { applyGlobalThemeSettings } from "../src/ui/theme-store";
import { loadThemes } from "../src/ui/themes";
import { picturePng, PICTURES } from "./lib/boards-18";

const LOOKS: readonly DialAlertLook[] = ["number", "field", "shade"];
const VIEWS = [["one, warning", "single", 82.4], ["one, critical", "single", 96.2], ["two, warning", "tworow", 82.4], ["three, critical", "overview", 96.2]] as const;
const [W, H, GAP, LEFT, TOP] = [200, 100, 8, 90, 28];

const output = path.resolve(process.argv[2] ?? "release/dial-alert-looks");
mkdirSync(output, { recursive: true });
applyGlobalThemeSettings({ theme: "void", typeAccents: "on", textMode: "theme" });

const reading = (id: number, label: string, unit: string, type: SensorType, value: number, valueMin: number, valueMax: number): Reading => ({ key: `31:0:${id}`, sensorIndex: 0, id, label, type, unit, value, valueMin, valueMax, valueAvg: value });

function face(look: DialAlertLook, theme: string, dialBackground: string, dialView: string, value: number): string {
	const readings = [reading(1, "CPU (Tctl/Tdie)", "°C", SensorType.Temperature, value, 38, value), reading(2, "GPU Hot Spot", "°C", SensorType.Temperature, 54.9, 40, 83), reading(3, "GPU Power", "W", SensorType.Power, 236, 22, 349)];
	const stats = new SessionStatsStore();
	for (const r of readings) for (const v of [r.valueMin, r.valueMax, r.value]) stats.sample(r.key, v);
	const settings: DialSettings = { readingKey: "31:0:1", rotationKeys: readings.map((r) => r.key), theme, dialBackground, dialView, warnValue: "80", critValue: "90", alertUnit: "°C" };
	const snapshot = { pollTime: 1, version: 2, revision: 0, sensors: [{ index: 0, id: 0x31, instance: 0, name: "Sample sensors" }], readings, byKey: new Map(readings.map((r) => [r.key, r])) };
	const svg = composeDialSvg({ settings, stats, statMode: "current", overlay: null, pinned: false, cyclePaused: false }, { state: "ok", source: "shared-memory", snapshot }, () => [60, 64, 62, 71, 69, 76, 74, value], undefined, look);
	return paintArt(svg, artPlace({ id: "sample", type: 13, columns: 9, rows: 4 }, { column: 2, row: 0 }, "dial-alert-looks", true));
}

const picture = await picturePng(PICTURES.cliffs, 1600, 600);
const under = await sharp(picture).extract({ left: 860, top: 330, width: W, height: H }).png().toBuffer();
const themes = Object.keys(loadThemes().themes);
for (const background of ["theme", "clear", "nebula"]) {
	const columns = LOOKS.flatMap((look) => VIEWS.map(([name, view, value]) => ({ look, name, view, value })));
	const [width, height] = [LEFT + columns.length * (W + GAP), TOP + themes.length * (H + GAP)];
	const text = columns.map(({ look, name }, c) => `<text x="${LEFT + c * (W + GAP) + W / 2}" y="18" text-anchor="middle">${look}${look === DIAL_ALERT_LOOK ? " (ships)" : ""}: ${name}</text>`);
	const layers = [];
	for (const [r, theme] of themes.entries()) {
		text.push(`<text x="6" y="${TOP + r * (H + GAP) + H / 2}">${theme}</text>`);
		for (const [c, { look, view, value }] of columns.entries()) {
			const at = { left: LEFT + c * (W + GAP), top: TOP + r * (H + GAP) };
			if (background === "clear") layers.push({ input: under, ...at });
			layers.push({ input: await sharp(Buffer.from(face(look, theme, background, view, value))).png().toBuffer(), ...at });
		}
	}
	const labels = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}"><g font-family="Segoe UI, Arial, sans-serif" font-size="12" fill="#FFFFFF">${text.join("")}</g></svg>`;
	const file = path.join(output, `dial-alert-looks-${background}.png`);
	await sharp({ create: { width, height, channels: 4, background: "#303030" } }).composite([{ input: Buffer.from(labels), left: 0, top: 0 }, ...layers]).png().toFile(file);
	console.log(file);
}
