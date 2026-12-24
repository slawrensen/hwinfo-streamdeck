/**
 * Readings shown in place of ones HWiNFO no longer lists, plugin side of
 * the settings panel (src/hwinfo/stand-ins.ts holds the rules): the list
 * the panel shows under Reading links, each row with what it does now, and
 * the plan of an explicit Set or Remove press, which the editor service
 * commits through the global compare-and-swap writer. SDK-free. Building
 * the list writes nothing and reads no provider.
 */
import type { JsonObject, JsonValue } from "@elgato/utils";

import { globalFieldSignature, type GlobalWriterRefusal } from "../global-writer";
import type { ReadingCatalog } from "../hwinfo/link-pairing";
import { planStandInEdit, resolveStandIn, standInRows, type StandInEdit, type StandInPlan, type StandInRefusal } from "../hwinfo/stand-ins";
import type { SensorSnapshot } from "../hwinfo/types";
import { t } from "../i18n";
import type { PollerStatus } from "../poller";
import { readingNameOf } from "../strip/names";

export const STAND_INS_FIELD = "readingStandIns";

export interface StandInEditorDeps {
	status(): PollerStatus;
	readonly catalog: Pick<ReadingCatalog, "get">;
	/** The global document the plugin last received (the list's basis). */
	globals(): JsonObject | undefined;
}

export type StandInRowPayload = {
	index: number;
	from: string | null;
	to: string | null;
	/** What each end is called (see nameOf). */
	fromText: string;
	toText: string;
	/** What the row does now; "ignored" is a row the parser refuses,
	 * "unknown" is no HWiNFO data to judge it against. */
	state: "in-force" | "resting" | "waiting" | "changed" | "ignored" | "unknown";
	stateText: string;
	/** A Remove can match this row (it is an object with a `from`). */
	removable: boolean;
};

export type StandInWorkspace = { signature: string; rows: StandInRowPayload[] };

const STATE_TEXT: Readonly<Record<StandInRowPayload["state"], () => string>> = {
	"in-force": () => t("standin.state.inForce"),
	resting: () => t("standin.state.resting"),
	waiting: () => t("standin.state.waiting"),
	changed: () => t("standin.state.changed"),
	ignored: () => t("standin.state.ignored"),
	unknown: () => t("standin.state.unknown")
};

/** The words for a refused press; each also says nothing changed by being
 * shown instead of a change. */
const REFUSAL_TEXT: Readonly<Record<StandInRefusal | GlobalWriterRefusal, () => string>> = {
	malformed: () => t("standin.refused.malformed"),
	"unreadable-list": () => t("standin.refused.unreadableList"),
	cap: () => t("standin.refused.cap"),
	"not-stored": () => t("standin.refused.notStored"),
	"not-live": () => t("standin.refused.notLive"),
	listed: () => t("standin.refused.listed"),
	"to-missing": () => t("standin.refused.toMissing"),
	kind: () => t("standin.refused.kind"),
	"stale-basis": () => t("standin.refused.staleBasis"),
	"read-failed": () => t("standin.refused.failed"),
	"write-failed": () => t("standin.refused.failed")
};
export const standInRefusalText = (reason: StandInRefusal | GlobalWriterRefusal): string => REFUSAL_TEXT[reason]();

export class StandInEditor {
	constructor(private readonly deps: StandInEditorDeps) {}

	/** What an end of a row is called: as HWiNFO lists it now, else as this
	 * session last saw it, else by the kind its key tells and the key. An
	 * entry made for a missing key is not HWiNFO's name for that key. */
	private nameOf(key: string | null, snapshot: SensorSnapshot | null): string {
		if (key === null) return t("standin.notAKey");
		const listed = snapshot?.byKey.get(key);
		const known = listed === undefined || listed.standIn !== undefined ? this.deps.catalog.get("shared-memory", key) : { label: listed.label, sensor: snapshot?.sensors[listed.sensorIndex]?.name ?? "" };
		return known === undefined ? t("standin.unnamed", { kind: readingNameOf({ name: "", key }), key }) : `${known.label} (${known.sensor})`;
	}

	/** Every stored row, in stored order, with what it does now. */
	workspace(): StandInWorkspace {
		const stored = this.deps.globals()?.[STAND_INS_FIELD];
		const status = this.deps.status();
		const snapshot = status.state === "unavailable" ? null : status.snapshot;
		const items: readonly unknown[] = Array.isArray(stored) ? (stored as unknown[]) : [];
		const rows = standInRows(stored).map((row): StandInRowPayload => {
			const item = items[row.index];
			const record = typeof item === "object" && item !== null && !Array.isArray(item) ? (item as Record<string, unknown>) : null;
			const from = typeof record?.from === "string" ? record.from : null;
			const to = typeof record?.to === "string" ? record.to : null;
			const state = row.verdict !== "valid" ? "ignored" : snapshot === null ? "unknown" : resolveStandIn(snapshot, row.row).state;
			return { index: row.index, from, to, fromText: this.nameOf(from, snapshot), toText: this.nameOf(to, snapshot), state, stateText: STATE_TEXT[state](), removable: from !== null };
		});
		return { signature: globalFieldSignature(stored), rows };
	}

	/** Plans a press against the stored value the writer read and what
	 * HWiNFO lists at that moment: a Set needs live Shared Memory data. */
	plan(current: unknown, edit: StandInEdit): StandInPlan {
		const status = this.deps.status();
		return planStandInEdit(current, edit, { view: status.state === "ok" && status.source === "shared-memory" ? status.snapshot : null, seen: (key) => this.deps.catalog.get("shared-memory", key) });
	}
}

/** Reads an edit out of a panel message; undefined when malformed. */
export function standInEditOf(payload: Readonly<Record<string, JsonValue | undefined>>): StandInEdit | undefined {
	const { op, from, to } = payload;
	if (typeof from !== "string") return undefined;
	if (op === "set") return typeof to === "string" ? { op, from, to } : undefined;
	if (op === "remove") return to === undefined ? { op, from } : typeof to === "string" ? { op, from, to } : undefined;
	return undefined;
}
