/**
 * Legacy invariance for dial alerts: a Sensor Dial whose settings carry only
 * the 1.7.1 alert fields composes byte for byte the faces it composed before
 * the alert store existed, both when the dial's tick steps the store (the
 * production stepDialAlerts, every tick, on monotonic time) and when a face
 * is composed with no step at all (samples and galleries). The golden is the
 * SHA-256 of every face test/dial-alerts-legacy-driver.ts composed against
 * the integration base (claude/release-1.8.0 at 616964b).
 *
 * A healthy face is that face exactly. An alerting one differs in the ways
 * 1.9 chose, and each is proved against the same 1.7.1 hash or words:
 *
 *   the number    a one-reading face draws its number in the alert color.
 *                 Put the healthy color back and it is the 1.7.1 face.
 *   the empty bar a fan at its session low, past its low limit, drew an
 *                 empty bar. Take the lit track and the smallest fill out
 *                 again and it is the 1.7.1 face.
 *   the field     on Ember and on Clear the number cannot show the alert, so
 *                 the face or row is filled like a key's alert face. Its
 *                 words are the same words in the same places.
 */
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";

import { stepDialAlerts } from "../src/alerts/dial";
import { instantAlert } from "../src/alerts/instant";
import { parseAlertConfig } from "../src/alerts/rules";
import { AlertStore } from "../src/alerts/store";
import type { AlertLevel } from "../src/alerts/types";
import { loadThemes } from "../src/ui/themes";
import { DIAL_CASES, frame, legacyDialFaces, TICKS } from "./dial-alerts-legacy-driver";

const golden = JSON.parse(readFileSync(new URL("./golden/dial-alerts-legacy-faces.json", import.meta.url), "utf8")) as Record<string, string[]>;
const ALERTS = loadThemes().alerts;

const sha = (svg: string): string => createHash("sha256").update(svg).digest("hex");
const settingsOf = (name: string): Record<string, unknown> => DIAL_CASES[name] as Record<string, unknown>;
const isSingle = (name: string): boolean => settingsOf(name).dialView === undefined;
const isFilled = (name: string): boolean => settingsOf(name).theme === "ember" || settingsOf(name).dialBackground === "clear";

/** The levels the face's readings are at: the selected one, or on a
 * multi-row view every row's. */
function levelsAt(name: string, tick: number): AlertLevel[] {
	const settings = settingsOf(name);
	const { byKey } = frame(tick);
	const keys = isSingle(name) ? [settings.readingKey as string] : (settings.rotationKeys as string[] | undefined) ?? [...byKey.keys()];
	return keys.flatMap((key) => {
		const reading = byKey.get(key);
		return reading === undefined ? [] : [instantAlert(parseAlertConfig(settings), "dial", reading, 0, settings.fahrenheit === true).level];
	});
}

/** A one-reading face's number: its color, and the face with another one. */
const NUMBER = /(<text x="12" y="58" [^>]*? fill=")(#[0-9A-F]{6})(")/;
const numberColor = (svg: string): string | undefined => NUMBER.exec(svg)?.[2];
/** Every word of a face with its place, font and size, colors left out. */
const words = (svg: string): string[] => [...svg.matchAll(/<text\b[\s\S]*?<\/text>/g)].map((m) => m[0].replace(/ fill="#[0-9A-F]{6}"/g, ""));

/** The two cases whose fan reads 300 RPM, its lowest and past the critical
 * 400, at ticks 5 and 9. On black the critical zone shade is #70120B. */
const EMPTY_BAR = (name: string, tick: number): boolean => name === "single, fan below" && (tick === 5 || tick === 9);
const LIT_BAR: readonly string[] = ['<rect x="12" y="84" width="176" height="6" rx="3" fill="#70120B"/>', '<rect x="12" y="84" width="6.0" height="6" rx="3" fill="#CB2114"/>'];
/** The alert colors as they draw on black. The other themes and Glass lift
 * them on their own surface, which test/themes.test.ts holds. */
const ON_BLACK: Readonly<Record<string, string>> = { warn: "#E8940D", crit: "#FF3B30" };
const onBlack = (name: string): boolean => settingsOf(name).theme === undefined && settingsOf(name).dialBackground !== "glass";

describe("dials with only 1.7.1 alert settings: healthy faces are 1.7.1's, alerting ones change only as 1.9 chose", () => {
	it("covers every case the golden holds, at every tick", () => {
		assert.deepEqual(Object.keys(DIAL_CASES).sort(), Object.keys(golden).sort());
		for (const list of Object.values(golden)) assert.equal(list.length, TICKS);
	});

	const stores = new Map<string, AlertStore>();
	const stepped = legacyDialFaces((name, settings, status, now) => {
		let store = stores.get(name);
		if (store === undefined) {
			store = new AlertStore();
			stores.set(name, store);
		}
		return stepDialAlerts(store, "ctx", settings, status, now);
	});
	const instant = legacyDialFaces();

	/** Checks one face and says how it differs from 1.7.1's. */
	function check(faces: Record<string, string[]>, name: string, tick: number): "same" | "number" | "field" {
		const svg = faces[name]?.[tick] as string;
		const expected = golden[name]?.[tick];
		const where = `${name} tick ${tick}`;
		assert.notEqual(expected, undefined, `${where} is in the golden`);
		const levels = levelsAt(name, tick);
		if (levels.every((level) => level === "normal")) {
			assert.equal(sha(svg), expected, `${where}: a healthy face changed from 1.7.1`);
			return "same";
		}
		if (isFilled(name)) return "field";
		if (!isSingle(name)) {
			assert.equal(sha(svg), expected, `${where}: rows already drew their number in the alert color`);
			return "same";
		}
		const calmTick = Array.from({ length: TICKS }, (_, t) => levelsAt(name, t)[0]).indexOf("normal");
		const calm = numberColor(faces[name]?.[calmTick] as string);
		assert.ok(calm !== undefined && numberColor(svg) !== calm, `${where}: the number takes another color`);
		if (onBlack(name)) assert.equal(numberColor(svg), ON_BLACK[levels[0] as string], `${where}: the alert's`);
		let back = svg.replace(NUMBER, `$1${calm}$3`);
		if (EMPTY_BAR(name, tick)) {
			for (const rect of LIT_BAR) {
				assert.equal(back.split(rect).length, 2, `${where}: ${rect} once`);
				back = back.replace(rect, "");
			}
		}
		assert.equal(sha(back), expected, `${where}: with the healthy number back it is the 1.7.1 face`);
		return "number";
	}

	const seen = new Map<string, number>();
	for (const name of Object.keys(DIAL_CASES)) {
		it(`${name}: stepped every tick`, () => {
			for (let tick = 0; tick < TICKS; tick++) {
				const kind = check(stepped, name, tick);
				seen.set(kind, (seen.get(kind) ?? 0) + 1);
			}
		});
		it(`${name}: composed with no step draws the same faces`, () => {
			assert.deepEqual(instant[name], stepped[name]);
		});
	}

	// Each filled case beside the same readings and limits on a face whose
	// words the tests above tie to 1.7.1.
	const TWINS: Readonly<Record<string, string>> = { "single, Ember": "single, unscoped", "single, Clear": "single, unscoped", "single, Ember fan below": "single, fan below", "overview, Ember": "overview, scoped to °C" };
	for (const [name, twin] of Object.entries(TWINS)) {
		it(`${name}: an alert fills the face or row in the key's alert palette and moves no word`, () => {
			let filled = 0;
			for (let tick = 0; tick < TICKS; tick++) {
				const svg = stepped[name]?.[tick] as string;
				const levels = levelsAt(name, tick);
				assert.deepEqual(words(svg), words(stepped[twin]?.[tick] as string), `tick ${tick}: the same words in the same places`);
				const alerting = levels.filter((level) => level !== "normal").map((level) => ALERTS[level as "warn" | "crit"]);
				const fields = [...svg.matchAll(/<rect (?:x="0" y="[\d.]+" )?width="200" height="(?:100|26)" fill="(#E8940D|#CB2114)"\/>/g)].map((m) => m[1]);
				assert.deepEqual(fields, alerting.map((alert) => alert.bg), `tick ${tick}: one field per alerting reading, in its level's color`);
				if (isSingle(name) && alerting[0] !== undefined) assert.equal(numberColor(svg), alerting[0].value, `tick ${tick}: the key's number color`);
				filled += fields.length;
			}
			assert.ok(filled >= 5, `${filled} fields drawn`);
		});
	}

	it("all three outcomes happened", () => {
		assert.ok((seen.get("same") ?? 0) > 200 && (seen.get("number") ?? 0) > 80 && (seen.get("field") ?? 0) > 20, JSON.stringify([...seen]));
	});
});
