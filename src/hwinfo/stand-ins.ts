/**
 * A reading shown in place of one HWiNFO no longer lists (a card was
 * changed): the shared `readingStandIns` list, its row rules, the decision
 * that applies a row, and the row-scoped edit of an explicit press. Never
 * part of `readingLinks`: a link pairs two spellings of one measurement
 * across the providers, both ways; a row here names another measurement of
 * the same provider, one way. 1.8.x does not read the field and keeps it.
 *
 * Applied after the links, over the linked view, before the calculated
 * readings. A row applies while `from` is not listed and `to` is, in the
 * unit and type stored at the press. `from` back shows itself; a key saved
 * under `to` never follows to `from`; a `to` that is itself missing is not
 * followed further (one hop). Nothing here writes an action: every key and
 * dial keeps the key it saved.
 */
import type { JsonValue } from "@elgato/utils";

import { LINK_SHARED_MEMORY_KEY, READING_LINK_UNIT_MAX, liveKeyOf } from "./reading-links";
import { SensorType, type Reading, type SensorSnapshot } from "./types";

export type ReadingStandIn = {
	/** The saved key HWiNFO no longer lists. */
	from: string;
	/** The reading shown in its place. */
	to: string;
	/** The unit and HWiNFO type of `to` at the press. */
	unit: string;
	sensorType: number;
};

/** More stored rows than this turns the whole list off. */
export const STAND_INS_MAX = 128;

export type StandInRowVerdict =
	| { readonly index: number; readonly verdict: "valid"; readonly row: ReadingStandIn }
	/** Not an object, a key that is not a Shared Memory key, one reading
	 * named twice, or a bad unit or type. */
	| { readonly index: number; readonly verdict: "malformed" }
	/** Well formed, but another well-formed row has the same `from`: which
	 * reading to show cannot be told, so none of them applies. */
	| { readonly index: number; readonly verdict: "conflict"; readonly row: ReadingStandIn }
	/** The list holds more than 128 rows, so none of them applies. */
	| { readonly index: number; readonly verdict: "cap" };

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

function wellFormed(item: unknown): ReadingStandIn | undefined {
	if (!isRecord(item)) return undefined;
	const { from, to, unit, sensorType } = item;
	if (typeof from !== "string" || typeof to !== "string" || from === to || !LINK_SHARED_MEMORY_KEY.test(from) || !LINK_SHARED_MEMORY_KEY.test(to)) return undefined;
	if (typeof unit !== "string" || unit.length > READING_LINK_UNIT_MAX || typeof sensorType !== "number" || !Number.isInteger(sensorType) || sensorType < 0 || sensorType > 8) return undefined;
	return { from, to, unit, sensorType };
}

/** One verdict per stored row, in stored order: the row rules, read by the
 * parser (which applies) and by the panel's list (which explains). */
export function standInRows(raw: unknown): readonly StandInRowVerdict[] {
	if (!Array.isArray(raw)) return [];
	const items = raw as unknown[];
	if (items.length > STAND_INS_MAX) return Array.from({ length: items.length }, (_unused, index): StandInRowVerdict => ({ index, verdict: "cap" }));
	const parsed = Array.from({ length: items.length }, (_unused, index) => wellFormed(items[index]));
	const counts = new Map<string, number>();
	for (const row of parsed) if (row !== undefined) counts.set(row.from, (counts.get(row.from) ?? 0) + 1);
	return parsed.map((row, index): StandInRowVerdict => (row === undefined ? { index, verdict: "malformed" } : counts.get(row.from) === 1 ? { index, verdict: "valid", row } : { index, verdict: "conflict", row }));
}

export function parseStandIns(raw: unknown): readonly ReadingStandIn[] {
	const valid: ReadingStandIn[] = [];
	for (const row of standInRows(raw)) if (row.verdict === "valid") valid.push(row.row);
	return valid;
}

/** The meaning of a validated list, whatever order it is stored in (every
 * `from` is unique after the repeat rule, so the sort is total). */
export function standInsSignature(rows: readonly ReadingStandIn[]): string {
	return JSON.stringify([...rows].sort((a, b) => (a.from < b.from ? -1 : a.from > b.from ? 1 : 0)));
}

/** The entry HWiNFO's own list gives a key: undefined when the key is not
 * listed, an entry made here (a reading shown in its place) included. */
function listed(view: Pick<SensorSnapshot, "byKey">, key: string): Reading | undefined {
	const reading = view.byKey.get(key);
	return reading === undefined || reading.standIn !== undefined ? undefined : reading;
}

export type StandInResolution =
	/** `from` is not listed and `to` is, as stored: `to` shows in its place. */
	| { readonly state: "in-force"; readonly to: Reading }
	/** `from` is listed again and shows itself. */
	| { readonly state: "resting" }
	/** `to` is not listed either. */
	| { readonly state: "waiting" }
	/** `to` now reports another unit or HWiNFO type. */
	| { readonly state: "changed" };

/**
 * What one row does against a view, the linked one or the published one:
 * the single decision applyStandIns applies and the panel's list explains.
 */
export function resolveStandIn(view: Pick<SensorSnapshot, "byKey">, row: ReadingStandIn): StandInResolution {
	if (listed(view, row.from) !== undefined) return { state: "resting" };
	const to = listed(view, row.to);
	if (to === undefined) return { state: "waiting" };
	// The type is HWiNFO's own only on a reading Shared Memory lists. One
	// that resolves through a link to a Gadget reading carries a type
	// guessed from the unit, which is compared already.
	return to.unit === row.unit && (to.aliasOf !== undefined || to.type === row.sensorType) ? { state: "in-force", to } : { state: "changed" };
}

/**
 * The linked view with an entry for every missing key a row applies to:
 * the reading shown, under the missing key. Each such entry names only the
 * reading shown, itself and that reading's own link partners, never another
 * missing key, so limits, formats, names and colors saved under two old
 * readings stay apart. The reading shown keeps its own entry untouched. With
 * no row in force the same snapshot instance comes back.
 */
export function applyStandIns(linked: SensorSnapshot, rows: readonly ReadingStandIn[]): SensorSnapshot {
	let byKey: Map<string, Reading> | undefined;
	for (const row of rows) {
		// Always against the linked view, never the entries made here: one hop.
		const resolution = resolveStandIn(linked, row);
		if (resolution.state !== "in-force") continue;
		const { to } = resolution;
		const shown = [row.to, ...(to.linkedKeys ?? []).filter((key) => key !== row.to)];
		byKey ??= new Map(linked.byKey);
		byKey.set(row.from, { ...to, key: row.from, aliasOf: liveKeyOf(to), linkedKeys: [row.to, row.from, ...shown.slice(1)], standIn: shown });
	}
	return byKey === undefined ? linked : { ...linked, byKey };
}

/** The published view as it would be with `to` shown in place of `from`:
 * what the panel's header draws before the press. */
export function withStandIn(view: SensorSnapshot, from: string, to: string): SensorSnapshot {
	const shown = view.byKey.get(to);
	return shown === undefined ? view : applyStandIns(view, [{ from, to, unit: shown.unit, sensorType: shown.type }]);
}

/**
 * The keys whose recorded runs belong on a reading's line (the linkedKeys a
 * history view is asked with). A reading shown in place of a missing one is
 * another device's measurement: the run recorded under the missing key is
 * left out, so the old card's line is never joined to the new one's.
 */
export function runKeysOf(reading: Pick<Reading, "linkedKeys" | "standIn">): readonly string[] | undefined {
	return reading.standIn ?? reading.linkedKeys;
}

/** Why an edit is refused. Every refusal writes nothing. */
export type StandInRefusal =
	/** Not two different Shared Memory keys. */
	| "malformed"
	/** The stored value is not a list (never replaced here). */
	| "unreadable-list"
	/** The list holds 128 rows already. */
	| "cap"
	/** Remove: no stored row holds that pair. */
	| "not-stored"
	/** Shared Memory is not the live source, so nothing can be checked. */
	| "not-live"
	/** HWiNFO lists `from`: there is nothing to show another reading for. */
	| "listed"
	/** HWiNFO does not list `to` itself. */
	| "to-missing"
	/** This session saw `from`, and it was another kind of reading. */
	| "kind";

export type StandInEdit = { readonly op: "set"; readonly from: string; readonly to: string } | { readonly op: "remove"; readonly from: string; readonly to?: string };

export type StandInPlan = { readonly ok: true; readonly next: JsonValue[] } | { readonly ok: false; readonly reason: StandInRefusal };

/** What a Set press is checked against. */
export interface StandInFacts {
	/** The published view while Shared Memory is the source and its data is
	 * live; null otherwise. */
	readonly view: Pick<SensorSnapshot, "byKey"> | null;
	/** What this plugin session saw a key report on Shared Memory. */
	seen(key: string): { readonly type: SensorType; readonly unit: string } | undefined;
}

/**
 * Plans one edit of the stored value. Set writes the row of its `from`:
 * replaced where it is, keeping what that row carries, or appended. Remove
 * takes the rows of that `from` (and that `to`, when the press names it).
 * Every other stored element rides along as it is. An absent value is an
 * empty list; any other non-list value is refused, never overwritten.
 */
export function planStandInEdit(raw: unknown, edit: StandInEdit, facts: StandInFacts): StandInPlan {
	if (raw !== undefined && raw !== null && !Array.isArray(raw)) return { ok: false, reason: "unreadable-list" };
	const rows: readonly unknown[] = Array.isArray(raw) ? (raw as unknown[]) : [];
	const mine = (item: unknown): boolean => isRecord(item) && item.from === edit.from;
	if (edit.op === "remove") {
		const next = rows.filter((item) => !(mine(item) && (edit.to === undefined || (item as Record<string, unknown>).to === edit.to)));
		return next.length === rows.length ? { ok: false, reason: "not-stored" } : { ok: true, next: next as JsonValue[] };
	}
	if (edit.from === edit.to || !LINK_SHARED_MEMORY_KEY.test(edit.from) || !LINK_SHARED_MEMORY_KEY.test(edit.to)) return { ok: false, reason: "malformed" };
	const at = rows.findIndex(mine);
	if (at < 0 && rows.length >= STAND_INS_MAX) return { ok: false, reason: "cap" };
	if (facts.view === null) return { ok: false, reason: "not-live" };
	if (listed(facts.view, edit.from) !== undefined) return { ok: false, reason: "listed" };
	const to = listed(facts.view, edit.to);
	// Only a reading Shared Memory lists itself: never a link's alias.
	if (to === undefined || to.aliasOf !== undefined || to.unit.length > READING_LINK_UNIT_MAX) return { ok: false, reason: "to-missing" };
	const seen = facts.seen(edit.from);
	// Other and None name no kind of quantity: there the unit must agree.
	const named = to.type >= SensorType.Temperature && to.type <= SensorType.Usage;
	if (seen !== undefined && (seen.type !== to.type || (!named && seen.unit !== to.unit))) return { ok: false, reason: "kind" };
	const row: ReadingStandIn = { from: edit.from, to: edit.to, unit: to.unit, sensorType: to.type };
	if (at < 0) return { ok: true, next: [...rows, row] as JsonValue[] };
	// Rows that repeat this `from` voided each other: the press leaves one.
	const next = rows.map((item, i) => (i === at ? { ...(item as Record<string, unknown>), ...row } : item)).filter((item, i) => i === at || !mine(item));
	return { ok: true, next: next as JsonValue[] };
}
