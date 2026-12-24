/**
 * Readings the settings panel puts on the empty Sensor Reading keys of a
 * page in one press, and the undo of that press. Pure: the action
 * (actions/sensor-reading.ts) says which keys are on screen and does each
 * write; the panel's test host runs the same class over keys of its own.
 *
 * One request is one synchronous turn: check, plan, write, answer. Nothing
 * waits in between, so no key can change under the plan. The undo record is
 * memory only, one per deck.
 */
import { referencedSlotKeys } from "./alerts/key-alerts";
import type { Reading, SensorSnapshot } from "./hwinfo/types";
import type { PollerStatus } from "./poller";
import { withoutReading, withReading } from "./saved-as";
import { nonEmptyKey } from "./ui/key-layout";

type Doc = Record<string, unknown>;

/** One Sensor Reading key on screen. */
export type PageKey = {
	readonly context: string;
	readonly deviceId: string;
	/** Its cell; undefined for a key in a Multi Action, which has none. */
	readonly at: { readonly column: number; readonly row: number } | undefined;
	/** It sits on the page of an open detail view. */
	readonly onDetailPage: boolean;
	readonly settings: Doc;
};

export type PagePort = {
	keys(): readonly PageKey[];
	/** Saves a key's settings and shows them at once. */
	write(context: string, settings: Doc): void;
	now(): number;
};

/** The plugin's answer to fillKeys and undoFill. */
export type FillResult = {
	event: "fillResult";
	context: string;
	opId: string;
	op: "fill" | "undo";
	ok: boolean;
	/** Keys written. */
	written: number;
	/** Fill: empty keys there was no reading for. */
	left: number;
	/** Undo: keys that hold another reading since, or left the screen. */
	changed: number;
	/** The asking key's own settings as written; null when it was not. */
	settings: Doc | null;
};

/** What an empty key's panel needs to know about its page. */
export type PageView = {
	/** Keys a fill of the page may write. */
	empty: number;
	/** Readings the page's keys show already. */
	shown: string[];
};

type Filled = { readonly context: string; readonly key: string };
type FillRecord = { readonly at: number; readonly by: string; readonly left: number; readonly keys: readonly Filled[] };

const SLOTS = ["readingKey", "secondaryReadingKey", "quadReadingKey3", "quadReadingKey4"] as const;
/** What makes a key somebody's own already: a reading in any slot, a label
 * or a limit made for one, or a part in the detail view. */
const TAKEN = [...SLOTS, "label", "secondaryLabel", "quadLabel3", "quadLabel4", "warnValue", "critValue", "detailRole", "detailScope"] as const;

/** Most readings one request may name; the panel offers eight. */
const FILL_MAX = 32;
const UNDO_MS = 10 * 60_000;

const isSet = (value: unknown): boolean => (typeof value === "string" ? value.trim() !== "" : value !== undefined && value !== null);

function fillable(key: PageKey): boolean {
	const { settings, at, onDetailPage } = key;
	return at !== undefined && !onDetailPage && !TAKEN.some((field) => isSet(settings[field])) && (!isSet(settings.keyLayout) || settings.keyLayout === "single");
}

export class PageFill {
	private readonly records = new Map<string, FillRecord>();
	private last: FillResult | undefined;

	constructor(private readonly port: PagePort) {}

	/** Answers fillKeys and undoFill from the panel of `context`; undefined
	 * for any other message. A request delivered twice is done once. */
	answer(context: string, payload: Doc, status: PollerStatus): FillResult | undefined {
		const { event, opId } = payload;
		if ((event !== "fillKeys" && event !== "undoFill") || typeof opId !== "string") return undefined;
		if (this.last?.opId === opId) return this.last;
		const none = { event: "fillResult", context, opId, ok: false, written: 0, left: 0, changed: 0, settings: null } as const;
		const keys = this.port.keys();
		const mine = keys.find((key) => key.context === context);
		this.last =
			event === "undoFill"
				? { ...none, op: "undo", ...(mine === undefined ? {} : this.undo(mine, keys)) }
				: { ...none, op: "fill", ...(mine === undefined ? {} : this.fill(mine, keys, payload, status)) };
		return this.last;
	}

	/** The page as an empty key's panel needs it; undefined for a key that
	 * holds a reading. */
	page(context: string, snapshot: SensorSnapshot): PageView | undefined {
		const keys = this.port.keys();
		const mine = keys.find((key) => key.context === context);
		if (mine === undefined || nonEmptyKey(mine.settings.readingKey) !== undefined) return undefined;
		const page = keys.filter((key) => key.deviceId === mine.deviceId);
		const shown = page.flatMap((key) => referencedSlotKeys(key.settings)).flatMap((key) => (key === undefined ? [] : [snapshot.byKey.get(key)?.aliasOf ?? key]));
		return { empty: page.filter(fillable).length, shown: [...new Set(shown)] };
	}

	/** The undo the panel of `context` offers: how many filled keys still
	 * hold their reading, and how many the fill left empty. */
	offer(context: string): { count: number; left: number } | undefined {
		if (this.records.size === 0) return undefined;
		const keys = this.port.keys();
		const record = this.recordFor(keys.find((key) => key.context === context)?.deviceId);
		if (record === undefined || (record.by !== context && !record.keys.some((filled) => filled.context === context))) return undefined;
		const count = record.keys.filter((filled) => stillFilled(keys, filled) !== undefined).length;
		return count === 0 ? undefined : { count, left: record.left };
	}

	/** A deck was unplugged: its keys may never say they left. */
	deviceGone(deviceId: string): void {
		this.records.delete(deviceId);
	}

	private recordFor(deviceId: string | undefined): FillRecord | undefined {
		const record = deviceId === undefined ? undefined : this.records.get(deviceId);
		return record === undefined || this.port.now() - record.at > UNDO_MS ? undefined : record;
	}

	private fill(mine: PageKey, keys: readonly PageKey[], { scope, readings }: Doc, status: PollerStatus): Partial<FillResult> {
		if (status.state !== "ok" || !Array.isArray(readings) || readings.length > FILL_MAX) return {};
		const { byKey } = status.snapshot;
		const wanted = readings.flatMap((key: unknown) => (typeof key === "string" ? (byKey.get(key) ?? []) : []));
		// One reading HWiNFO does not list now, and the panel showed an old list.
		if (wanted.length === 0 || wanted.length !== readings.length) return {};
		const page = keys.filter((key) => key.deviceId === mine.deviceId && fillable(key)).sort((a, b) => (a.at?.row ?? 0) - (b.at?.row ?? 0) || (a.at?.column ?? 0) - (b.at?.column ?? 0));
		const empty = scope === "page" ? page : scope === "key" && nonEmptyKey(mine.settings.readingKey) === undefined ? [mine] : [];
		const writes = empty.slice(0, wanted.length).map(({ context, settings }, i) => {
			const key = readings[i] as string;
			return { context, key, settings: withReading(settings, key, wanted[i] as Reading) };
		});
		const left = empty.length - writes.length;
		// Before the writes, so the previews they push already offer the undo.
		// A press that found nothing to write leaves the undo before it alone.
		if (writes.length > 0) this.records.set(mine.deviceId, { at: this.port.now(), by: mine.context, left, keys: writes.map(({ context, key }) => ({ context, key })) });
		for (const { context, settings } of writes) this.port.write(context, settings);
		return { ok: true, written: writes.length, left, settings: writes.find(({ context }) => context === mine.context)?.settings ?? null };
	}

	/** Takes back what the fill wrote on each key that still holds it; any
	 * other setting made since stays. */
	private undo(mine: PageKey, keys: readonly PageKey[]): Partial<FillResult> {
		const record = this.recordFor(mine.deviceId);
		if (record === undefined) return {};
		this.records.delete(mine.deviceId);
		const writes = record.keys.flatMap((filled) => {
			const now = stillFilled(keys, filled);
			return now === undefined ? [] : [{ context: filled.context, settings: withoutReading(now.settings, filled.key) }];
		});
		for (const { context, settings } of writes) this.port.write(context, settings);
		return { ok: true, written: writes.length, changed: record.keys.length - writes.length, settings: writes.find(({ context }) => context === mine.context)?.settings ?? null };
	}
}

const stillFilled = (keys: readonly PageKey[], { context, key }: Filled): PageKey | undefined => keys.find((now) => now.context === context && now.settings.readingKey === key);
