/**
 * The label and unit a Shared Memory reading was picked under
 * (settings.savedAs: `{ "<reading key>": { label, unit } }`): what names a
 * reading HWiNFO no longer lists. Written only in the write of a pick or a
 * fill in the settings panel, for the readings the action still holds; read
 * only for a missing reading. Never the sensor's name, which can hold a
 * drive's serial number. A Gadget key carries its reading's name itself.
 */
import { SHARED_MEMORY_KEY } from "./hwinfo/key-namespace";
import type { Reading } from "./hwinfo/types";

type Doc = Record<string, unknown>;

/** Most labels an action keeps (ui/pi-model.js savedAsWith too). */
const SAVED_AS_MAX = 64;

const isDoc = (value: unknown): value is Doc => typeof value === "object" && value !== null && !Array.isArray(value);
const entriesOf = (savedAs: unknown): [string, unknown][] => (isDoc(savedAs) ? Object.entries(savedAs) : []);

/** The label `key` was picked under, "" when none was saved. */
export function savedLabelOf(savedAs: unknown, key: string): string {
	const entry = entriesOf(savedAs).find(([k]) => k === key)?.[1];
	return isDoc(entry) && typeof entry.label === "string" ? entry.label.trim() : "";
}

function withEntries(settings: Doc, entries: readonly (readonly [string, unknown])[]): Doc {
	const next: Doc = { ...settings, savedAs: Object.fromEntries(entries) };
	if (entries.length === 0) delete next.savedAs;
	return next;
}

/**
 * A key's settings with `key` as its reading: exactly what the panel's own
 * pick of that reading saves (ui/pi-model.js savedAsWith), so a filled key
 * and a picked one are the same key.
 */
export function withReading(settings: Doc, key: string, reading: Pick<Reading, "label" | "unit">): Doc {
	const next: Doc = { ...settings, readingKey: key };
	const held = [next.secondaryReadingKey, next.quadReadingKey3, next.quadReadingKey4];
	const kept = entriesOf(settings.savedAs).filter(([k]) => k !== key && held.includes(k));
	return withEntries(next, SHARED_MEMORY_KEY.test(key) ? [...kept.slice(0, SAVED_AS_MAX - 1), [key, { label: reading.label, unit: reading.unit }]] : kept);
}

/** The settings without the reading `key` and its label; everything else as
 * it stands now. */
export function withoutReading(settings: Doc, key: string): Doc {
	const next = withEntries(settings, entriesOf(settings.savedAs).filter(([k]) => k !== key));
	delete next.readingKey;
	return next;
}
