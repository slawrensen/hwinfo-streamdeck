/**
 * Pure resolution of a drill-down detail group: which readings the detail
 * view lists for an opener key, in what order, under what title, and how
 * they paginate. Receives snapshots and settings, returns immutable
 * projections; never touches the SDK or the poller.
 */
import type { Reading, SensorSnapshot } from "../hwinfo/types";
import { liveKeyOf, readingMatchesKey } from "../hwinfo/reading-links";
import { compileDetailFilter, detailFilterOf, detailKeysOf, detailModeOf, detailTilesVersionOf, detailTitleOf, type DetailDensity, type DetailMode, type DetailTileSpec } from "./detail-settings";

/**
 * A resolved detail group. `keys` never contains the primary (the opener's
 * own reading lives on the Back tile); in custom mode a configured reading
 * the snapshot does not publish KEEPS its position (rendered as missing)
 * so later readings never shift.
 */
export type DetailGroup = {
	readonly mode: DetailMode;
	readonly primaryKey: string;
	readonly title: string;
	readonly keys: readonly string[];
	/** The custom-list cells the tile plan walks, before linked duplicates
	 * were suppressed. A version 2 plan (detailTilesVersion) keeps the
	 * opener's own reading here too, so its cell is hidden in place; the
	 * 1.7.0 walk leaves it out. Present only when tile dressing needs the
	 * same projection as the keys; the saved settings remain untouched. */
	readonly sourceKeys?: readonly string[];
};

/** The settings slice the resolver reads (a subset of ReadingSettings). */
export type DetailGroupSettings = {
	readingKey?: unknown;
	detailMode?: unknown;
	detailKeys?: unknown;
	detailTitle?: unknown;
	detailFilter?: unknown;
	detailTilesVersion?: unknown;
};

function primaryKeyOf(settings: DetailGroupSettings): string | undefined {
	const raw = settings.readingKey;
	return typeof raw === "string" && raw !== "" ? raw : undefined;
}

/**
 * Resolves the group against a snapshot. Source mode identifies the
 * primary reading's owning sensor by the reading's STABLE key and selects
 * every reading currently belonging to that source in snapshot order —
 * never by label, index or name similarity. With no snapshot (HWiNFO
 * down) or a missing primary, source mode returns null so the caller can
 * ride on its last valid resolution; custom mode never needs the snapshot
 * and always resolves.
 */
export function resolveDetailGroup(snapshot: SensorSnapshot | null, settings: DetailGroupSettings): DetailGroup | null {
	const primaryKey = primaryKeyOf(settings);
	if (primaryKey === undefined) {
		return null;
	}
	const mode = detailModeOf(settings);
	const customTitle = detailTitleOf(settings);
	if (mode === "custom") {
		return {
			mode,
			primaryKey,
			title: customTitle ?? "Custom set",
			...customKeys(snapshot, primaryKey, detailKeysOf(settings), detailTilesVersionOf(settings) === 2)
		};
	}
	if (snapshot === null) {
		return null;
	}
	// The opener's reading lives on the Back tile, so it stays off the
	// tiles: every spelling of it, and the reading shown in place of a
	// missing opener (stand-ins.ts), which no spelling names.
	const opener = snapshot.byKey.get(primaryKey);
	const onBack = (reading: Reading): boolean => readingMatchesKey(reading, primaryKey) || (opener?.standIn !== undefined && reading.key === opener.aliasOf);
	if (mode === "filter") {
		// Pattern-driven: the primary identifies nothing here (it lives on
		// the Back tile and is excluded like everywhere else), so the group
		// resolves even while the primary reading itself is missing. An
		// unset pattern is unresolvable, not everything: entry alerts
		// instead of opening a firehose nobody asked for.
		const pattern = detailFilterOf(settings);
		if (pattern === undefined) {
			return null;
		}
		const matches = compileDetailFilter(pattern);
		const keys: string[] = [];
		for (const reading of snapshot.readings) {
			if (onBack(reading)) {
				continue;
			}
			const sourceName = snapshot.sensors[reading.sensorIndex]?.name ?? "";
			if (matches(`${sourceName} ${reading.label}`)) {
				keys.push(reading.key);
			}
		}
		return {
			mode,
			primaryKey,
			title: customTitle ?? pattern,
			keys
		};
	}
	const primary = opener;
	if (primary === undefined) {
		return null;
	}
	if (primary.sensorIndex < 0) {
		// An orphan reading (its SHM row pointed past the sensor table; the
		// reader parks those at -1). Every orphan shares that -1, so grouping
		// by it would list OTHER sources' strays under this reading's label.
		// Unresolvable is the honest answer: entry alerts, an open view rides
		// its last valid list.
		return null;
	}
	const keys: string[] = [];
	for (const reading of snapshot.readings) {
		if (reading.sensorIndex === primary.sensorIndex && !onBack(reading)) {
			keys.push(reading.key);
		}
	}
	const sourceName = snapshot.sensors[primary.sensorIndex]?.name;
	return {
		mode,
		primaryKey,
		title: customTitle ?? sourceName ?? primary.label,
		keys
	};
}

/**
 * The custom list without the opener's own reading, which lives on the Back
 * tile. With a snapshot, a listed key that a confirmed link resolves to the
 * primary's measurement is excluded like the exact key is, and two listed
 * keys resolving to one measurement keep only the first (one reading, one
 * tile). Unresolvable keys keep their position: the list never shifts
 * because a sensor is asleep, and the saved keys are never rewritten.
 * `everyKey` (a version 2 plan) keeps every spelling of the opener's
 * reading in `sourceKeys`, so the plan's cells stay with their readings
 * when a link or a re-pick changes which key that is; without it the
 * 1.7.0 walk skips them.
 */
function customKeys(snapshot: SensorSnapshot | null, primaryKey: string, keys: readonly string[], everyKey: boolean): Pick<DetailGroup, "keys" | "sourceKeys"> {
	const primary = snapshot?.byKey.get(primaryKey);
	const seen = new Set<string>();
	const out: string[] = [];
	const sourceKeys: string[] = [];
	for (const key of keys) {
		const reading = snapshot?.byKey.get(key);
		const isPrimary = key === primaryKey || (reading !== undefined && primary !== undefined && liveKeyOf(reading) === liveKeyOf(primary));
		if (isPrimary) {
			if (everyKey) sourceKeys.push(key);
			continue;
		}
		sourceKeys.push(key);
		if (reading !== undefined) {
			const identity = liveKeyOf(reading);
			if (seen.has(identity)) continue;
			seen.add(identity);
		}
		out.push(key);
	}
	return sourceKeys.length === out.length ? { keys: out } : { keys: out, sourceKeys };
}

/** Removes suppressed cells (a linked duplicate, or under a version 2
 * plan the opener's own reading) from their authored tiles in parallel
 * with the keys. Surviving cells keep labels, hues and color provenance;
 * empty tiles dissolve, and the uniform tail still follows density. No
 * settings are rewritten, so unlinking restores the original plan. */
export function projectDetailTiles(group: Pick<DetailGroup, "keys" | "sourceKeys">, plan: readonly DetailTileSpec[]): readonly DetailTileSpec[] {
	if (group.sourceKeys === undefined) return plan;
	const kept = new Set(group.keys);
	const projected: DetailTileSpec[] = [];
	let head = 0;
	for (const spec of plan) {
		const cells = Array.from({ length: spec.size }, (_, i) => i).filter((i) => {
			const key = group.sourceKeys?.[head + i];
			return key === undefined || kept.has(key);
		});
		head += spec.size;
		if (cells.length === 0) continue;
		projected.push({
			size: cells.length as DetailDensity,
			labels: cells.map((i) => spec.labels[i] ?? ""),
			colors: cells.map((i) => spec.colors[i] ?? null),
			cellLabels: spec.cellLabels,
			...(spec.automaticColors === undefined ? {} : { automaticColors: cells.map((i) => spec.automaticColors?.[i] === true) })
		});
	}
	return projected;
}

/** One logical page of a group under a device's reading-slot capacity. */
export type DetailPage = {
	/** The readings each physical tile carries, tile indices 0..pageSize-1
	 *  in page order: `density` keys per tile (or the tile plan's own
	 *  sizes), fewer on the page's last filled tile, empty for a tile
	 *  past the group end or reserved for the mirror Back. */
	readonly chunks: readonly (readonly string[])[];
	/** Each tile's hand-grouped spec (labels, colors, variant), parallel
	 *  to `chunks`; undefined = default styling (uniform-density tiles,
	 *  the reserved mirror, tiles past the plan). */
	readonly specs: readonly (DetailTileSpec | undefined)[];
	/** Each tile's FIRST reading; undefined = empty or reserved tile. At
	 *  density 1 this is exactly the pre-density shape (one key per tile),
	 *  which the docs/marketing shot scripts still read. */
	readonly slots: readonly (string | undefined)[];
	/** Clamped page offset actually shown (a real page boundary). */
	readonly offset: number;
	/** READINGS this page consumes, so the mirror Back costs one TILE per
	 *  page, not one reading. Hand-grouped pages make this vary per page;
	 *  forward paging adds it, backward paging uses previousOffset. */
	readonly step: number;
	/** The previous page's first reading (equal to `offset` on page one):
	 *  variable tile sizes mean the page BEFORE this one may consume a
	 *  different count than this one, so backward paging cannot subtract. */
	readonly previousOffset: number;
	readonly hasPrevious: boolean;
	readonly hasNext: boolean;
	/** "3-7 / 12" style range text counting READINGS, never tiles;
	 *  "0 / 0" for an empty group. */
	readonly rangeText: string;
	/** Which logical page this is, 0 for the first. */
	readonly pageIndex: number;
	/** The tile indices this page reserved (the mirror Back and the
	 *  opener's intentional empty cells), ascending; their chunks are
	 *  empty. Empty when nothing was reserved. */
	readonly reserved: readonly number[];
};

/** Reserved tile indices: one index on every page (the mirror Back, the
 * original form), or a per-page set (the mirror plus the opener's
 * intentional empty cells, detailGaps). */
export type ReservedSlots = number | ((pageIndex: number) => ReadonlySet<number>);

const NO_RESERVED: ReadonlySet<number> = new Set<number>();

/** Normalizes either reserved form to a per-page set of valid tile
 * indices. An index outside 0..pageSize-1 never counts, and a page whose
 * reservations would leave no tile at all keeps none, so every page
 * carries at least one reading tile and the walk always advances. The
 * single-index form keeps its original rule exactly (ignored on a
 * one-tile page), which is the same set the per-page form yields for it. */
function reservedSetsOf(reserved: ReservedSlots | undefined, pageSize: number): (pageIndex: number) => ReadonlySet<number> {
	const valid = (index: number): boolean => Number.isInteger(index) && index >= 0 && index < pageSize;
	if (typeof reserved === "function") {
		return (pageIndex) => {
			const out = new Set<number>();
			for (const index of reserved(pageIndex)) {
				if (valid(index)) out.add(index);
			}
			return out.size >= pageSize ? NO_RESERVED : out;
		};
	}
	const single = reserved !== undefined && valid(reserved) && pageSize > 1 ? new Set([reserved]) : NO_RESERVED;
	return () => single;
}

/**
 * Projects one logical page; pure math, safe for any offset. RESERVED
 * tile indices are skipped by the key mapping: readings flow around
 * them and no reading is ever hidden. The single-index form is the
 * mirror Back tile riding on the opener's own cell, and every page pays
 * exactly one TILE for it. The per-page form adds the opener's
 * intentional empty cells (detailGaps), so each page has its own
 * capacity and page boundaries are found by walking the pages in order.
 * A reserved index outside 0..pageSize-1 is ignored, and so is a page
 * whose reservations would leave no tile (a one-slot page included).
 * `density` readings ride on each tile (issue #5 follow-up), and an
 * optional hand-grouped tile `plan` overrides the uniform density tile
 * by tile: plan tiles take their own sizes (and carry their specs onto
 * the page), readings past the plan flow on at the density. The default
 * inputs reproduce the original one-reading pages exactly, chunk for
 * chunk, and `pageOf(k, o, s, m)` equals `pageOf(k, o, s, () => new
 * Set([m]))` for any inputs.
 */
export function pageOf(keys: readonly string[], offset: number, pageSize: number, reservedSlots?: ReservedSlots, density: DetailDensity = 1, plan: readonly DetailTileSpec[] = []): DetailPage {
	const safeSize = Math.max(1, Math.trunc(pageSize));
	const reservedAt = reservedSetsOf(reservedSlots, safeSize);
	// The whole group as a tile run: plan entries first, then the uniform
	// fill. Tiles exist only while readings remain, so a plan longer than
	// the list never mints styled empties.
	const tiles: { start: number; size: number; spec: DetailTileSpec | undefined }[] = [];
	for (let cursor = 0; cursor < keys.length; ) {
		const spec = tiles.length < plan.length ? plan[tiles.length] : undefined;
		const size = spec === undefined ? density : spec.size;
		tiles.push({ start: cursor, size, spec });
		cursor += size;
	}
	// Page boundaries in tile units, each page advancing by its own
	// capacity (never zero, see reservedSetsOf), then the page holding the
	// offset (snapping DOWN onto a boundary, like the offset always clamped).
	const pageStarts: number[] = [];
	const pageReserved: ReadonlySet<number>[] = [];
	let boundary = 0;
	do {
		const reserved = reservedAt(pageStarts.length);
		pageStarts.push(boundary);
		pageReserved.push(reserved);
		boundary += safeSize - reserved.size;
	} while (boundary < tiles.length);
	const wanted = Number.isFinite(offset) ? Math.max(0, Math.trunc(offset)) : 0;
	let pageIndex = 0;
	for (let i = 1; i < pageStarts.length; i++) {
		if ((tiles[pageStarts[i] as number] as { start: number }).start <= wanted) {
			pageIndex = i;
		} else {
			break;
		}
	}
	const firstTile = pageStarts[pageIndex] as number;
	const reserved = pageReserved[pageIndex] as ReadonlySet<number>;
	const capacity = safeSize - reserved.size;
	const start = tiles[firstTile]?.start ?? 0;
	const nextStart = tiles[firstTile + capacity]?.start;
	const chunks: (readonly string[])[] = [];
	const specs: (DetailTileSpec | undefined)[] = [];
	let ordinal = 0;
	for (let i = 0; i < safeSize; i++) {
		if (reserved.has(i)) {
			chunks.push([]);
			specs.push(undefined);
		} else {
			const tile = tiles[firstTile + ordinal];
			ordinal++;
			chunks.push(tile === undefined ? [] : keys.slice(tile.start, tile.start + tile.size));
			specs.push(tile?.spec);
		}
	}
	const shown = Math.max(0, (nextStart ?? keys.length) - start);
	const step = nextStart !== undefined ? nextStart - start : Math.max(0, keys.length - start);
	const rangeText = keys.length === 0 ? "0 / 0" : `${start + 1}-${start + shown} / ${keys.length}`;
	return {
		chunks,
		specs,
		slots: chunks.map((chunk) => chunk[0]),
		offset: start,
		step,
		previousOffset: pageIndex > 0 ? ((tiles[pageStarts[pageIndex - 1] as number] as { start: number }).start ?? 0) : start,
		hasPrevious: pageIndex > 0,
		hasNext: nextStart !== undefined,
		rangeText,
		pageIndex,
		reserved: [...reserved].sort((a, b) => a - b)
	};
}
