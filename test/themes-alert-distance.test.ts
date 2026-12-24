/**
 * When a dial's number alone can show an alert, measured. An alert colors the
 * bar's fill and the number, so both must read as different from their
 * healthy colors. This records the CIEDE2000 distance from every normal bar
 * color (each theme's accent, and each type accent) and every theme's number
 * to the alert colors, as themes.json ships them. themes.json is not changed:
 * where the number sits within ALERT_COLOR_DISTANCE (Ember's #FFB84D against
 * the warning, 9.2) the alert fills the face or row instead, and that also
 * covers the one bar color as close (Ember's accent, 3.26).
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { ciede2000 } from "../src/ui/color-difference";
import { ALERT_COLOR_DISTANCE, DIAL_ALERT_LOOK, dialAlertSurface } from "../src/ui/dial-alert";
import { DIAL_BACKGROUNDS, dialTextPalette, lookOn, type DialBackground } from "../src/ui/dial-background";
import { resolveTextColors } from "../src/ui/text-colors";
import { alertValueColor, loadThemes, type Palette } from "../src/ui/themes";
import { contrast } from "./wcag";

const config = loadThemes();

/** Theme accents: [accent, ΔE00 to the warning fill, ΔE00 to the critical fill]. */
const THEME_ACCENTS: Readonly<Record<string, readonly [string, number, number]>> = {
	void: ["#4CC2FF", 54.59, 61.79],
	graphite: ["#55C7FF", 53.53, 62.89],
	ultraviolet: ["#C08BFF", 56.33, 45.9],
	midnight: ["#6FCFFF", 51.76, 63.14],
	forest: ["#3FE09A", 47.1, 76.3],
	ember: ["#E0912F", 3.26, 31.56],
	paper: ["#3B382E", 49.77, 34.09]
};

/** Type accents (they replace the theme accent on the bar when enabled). */
const TYPE_ACCENTS: Readonly<Record<string, readonly [string, number, number]>> = {
	temperature: ["#FF7E8E", 35.98, 27.33],
	fan: ["#3FBEDD", 48.39, 68.53],
	power: ["#D4AB33", 11.95, 43.6],
	clock: ["#38CD89", 45.77, 73.78],
	load: ["#B195FF", 54.91, 46.91],
	network: ["#6FA7FF", 52.19, 52.17],
	memory: ["#CE8BE0", 52.63, 42.16]
};

const round2 = (value: number): number => Math.round(value * 100) / 100;

describe("normal bar color against the alert fills, as shipped", () => {
	it("the alert fills are the ones measured here", () => {
		assert.equal(config.alerts.warn.bg, "#E8940D");
		assert.equal(config.alerts.crit.bg, "#CB2114");
	});

	it("records every theme accent", () => {
		assert.deepEqual(Object.keys(config.themes).sort(), Object.keys(THEME_ACCENTS).sort());
		for (const [name, [accent, warn, crit]] of Object.entries(THEME_ACCENTS)) {
			assert.equal(config.themes[name]?.accent, accent, `${name} accent`);
			assert.equal(round2(ciede2000(accent, config.alerts.warn.bg)), warn, `${name} vs warning`);
			assert.equal(round2(ciede2000(accent, config.alerts.crit.bg)), crit, `${name} vs critical`);
		}
	});

	it("records every type accent", () => {
		assert.deepEqual(Object.keys(config.typeAccents).sort(), Object.keys(TYPE_ACCENTS).sort());
		for (const [name, [accent, warn, crit]] of Object.entries(TYPE_ACCENTS)) {
			assert.equal(config.typeAccents[name as keyof typeof config.typeAccents], accent, `${name} accent`);
			assert.equal(round2(ciede2000(accent, config.alerts.warn.bg)), warn, `${name} vs warning`);
			assert.equal(round2(ciede2000(accent, config.alerts.crit.bg)), crit, `${name} vs critical`);
		}
	});

	it("a bar whose healthy color reads as an alert fill belongs to a face the alert fills", () => {
		const close: string[] = [];
		for (const [name, [accent]] of [...Object.entries(THEME_ACCENTS), ...Object.entries(TYPE_ACCENTS)]) {
			for (const level of ["warn", "crit"] as const) {
				if (ciede2000(accent, config.alerts[level].bg) <= ALERT_COLOR_DISTANCE) close.push(`${name} ${level}`);
			}
		}
		assert.deepEqual(close, ["ember warn"]);
		assert.equal(surfaceOf("ember", "warn"), config.alerts.warn);
		// The next closest pair (the power type accent) clears the limit.
		assert.ok(TYPE_ACCENTS.power![1] > ALERT_COLOR_DISTANCE);
	});
});

/** What an alert does on a theme's one-reading face: the palette it fills the
 * face with, or null when the number carries it. */
function surfaceOf(theme: string, level: "warn" | "crit" | "normal", options: { look?: DialBackground; mode?: "theme" | "dim"; color?: string } = {}): Palette | null {
	const palette = config.themes[theme]!;
	const look = lookOn(options.look, palette);
	const on = dialTextPalette(look, palette);
	const number = options.color ?? resolveTextColors(on, { mode: options.mode ?? "theme", color: undefined, dimSecondary: false }, "normal").value;
	return dialAlertSurface(DIAL_ALERT_LOOK, level, number, on.bg, look, palette, config);
}

/** Theme numbers: [number, ΔE00 to the warning number, to the critical one],
 * each alert color as it draws on that theme's background. */
const THEME_NUMBERS: Readonly<Record<string, readonly [string, number, number]>> = {
	void: ["#FFFFFF", 35.0, 42.5],
	graphite: ["#F4F6FA", 35.6, 42.4],
	ultraviolet: ["#F3EDFF", 39.9, 42.3],
	midnight: ["#EFF6FF", 37.8, 44.3],
	forest: ["#ECFBF2", 36.6, 48.7],
	ember: ["#FFB84D", 9.2, 35.2],
	paper: ["#14120D", 35.8, 39.2]
};

describe("when the number alone shows a dial's alert, and when the alert fills the face", () => {
	it("records every theme's number against the alert numbers", () => {
		assert.deepEqual(Object.keys(config.themes).sort(), Object.keys(THEME_NUMBERS).sort());
		for (const [name, [number, warn, crit]] of Object.entries(THEME_NUMBERS)) {
			const { value, bg } = config.themes[name]!;
			assert.equal(value, number, `${name} number`);
			for (const [level, distance] of [["warn", warn], ["crit", crit]] as const) {
				assert.equal(Math.round(ciede2000(value, alertValueColor(config, level, bg)) * 10) / 10, distance, `${name} vs ${level}`);
			}
		}
	});

	it("Ember fills at both levels, on every look and in Dimmed text; no other theme does, but on Clear all do", () => {
		for (const theme of Object.keys(config.themes)) for (const look of DIAL_BACKGROUNDS) for (const mode of ["theme", "dim"] as const) for (const level of ["warn", "crit"] as const) {
			const fills = theme === "ember" || look === "clear";
			assert.equal(surfaceOf(theme, level, { look, mode }), fills ? config.alerts[level] : null, `${theme} ${look} ${mode} ${level}`);
		}
	});

	it("nothing fills while no alert shows", () => {
		for (const theme of Object.keys(config.themes)) for (const look of DIAL_BACKGROUNDS) assert.equal(surfaceOf(theme, "normal", { look }), null, `${theme} ${look}`);
	});

	it("a number color someone chose close to either alert color fills at both levels; a distant one never does", () => {
		for (const color of ["#FF9F0A", "#FFA500", "#FF453A", "#FF3B30"]) for (const level of ["warn", "crit"] as const) assert.equal(surfaceOf("void", level, { color }), config.alerts[level], `${color} ${level}`);
		for (const color of ["#FFFFFF", "#123ABC", "#FFD60A", "#34C759"]) for (const level of ["warn", "crit"] as const) assert.equal(surfaceOf("void", level, { color }), null, `${color} ${level}`);
	});

	it("draws the line at the limit itself", () => {
		const gray = { ...config, alertValues: { warn: "#808080", crit: "#CB2114" } };
		const palette = config.themes.void!;
		// Walk grays toward the alert color until the distance first drops to the limit.
		let inside: string | undefined;
		let outside: string | undefined;
		for (let v = 0; v <= 255; v++) {
			const hex = `#${v.toString(16).padStart(2, "0").repeat(3)}`.toUpperCase();
			const distance = ciede2000(hex, "#808080");
			if (distance <= ALERT_COLOR_DISTANCE && inside === undefined) inside = hex;
			if (distance > ALERT_COLOR_DISTANCE) outside = hex;
			if (inside !== undefined) break;
		}
		assert.ok(inside !== undefined && outside !== undefined);
		assert.ok(contrast("#808080", palette.bg) >= 4.5, "the gray draws unlifted");
		assert.equal(dialAlertSurface("number", "warn", inside, palette.bg, "theme", palette, gray), gray.alerts.warn);
		assert.equal(dialAlertSurface("number", "warn", outside, palette.bg, "theme", palette, gray), null);
	});
});
