/**
 * The reading keys an action draws: the one list of them. A key draws the
 * readings its layout shows; a dial draws its own reading and its rotation,
 * or, joined to a strip, the strip's readings instead (its own are dormant
 * then). The panel's guide reads it to name what HWiNFO no longer lists.
 */
import { referencedSlotKeys, type KeyAlertSettings } from "./alerts/key-alerts";
import { rotationGroupsOf } from "./rotation";
import { rotationKeysOf } from "./ui/dial-overview";

/** Where a drawn key sits: reading 1 to 4 of a key, a dial's own reading
 * ("1"), its rotation, or a joined dial's strip. */
export type DrawnKey = { key: string; slot: "1" | "2" | "3" | "4" | "rotation" | "strip" };

type DrawnSettings = KeyAlertSettings & { readonly rotationKeys?: unknown; readonly rotationGroups?: unknown };

/** Each key once, at its first place. `stripKeys` are the readings a joined
 * dial's strip names (StripController.readingKeysOf); absent for a key and
 * for a dial that draws its own face. */
export function drawnReadingKeys(kind: "key" | "dial", settings: DrawnSettings, stripKeys?: readonly string[]): DrawnKey[] {
	const out = new Map<string, DrawnKey>();
	const add = (key: unknown, slot: DrawnKey["slot"]): void => {
		if (typeof key === "string" && key !== "" && !out.has(key)) out.set(key, { key, slot });
	};
	if (kind === "key") referencedSlotKeys(settings).forEach((key, i) => add(key, String(i + 1) as DrawnKey["slot"]));
	else if (stripKeys !== undefined) for (const key of stripKeys) add(key, "strip");
	else {
		add(settings.readingKey, "1");
		for (const key of rotationKeysOf(settings) ?? []) add(key, "rotation");
		for (const group of rotationGroupsOf(settings.rotationGroups) ?? []) for (const key of group.keys) add(key, "rotation");
	}
	return [...out.values()];
}

/** What each action class draws on screen now, one list per visible action;
 * set by the class itself, which alone holds its instances. */
const onScreen: { key?: () => Iterable<readonly DrawnKey[]>; dial?: () => Iterable<readonly DrawnKey[]> } = {};

export function drawnOnScreen(kind: "key" | "dial", list: () => Iterable<readonly DrawnKey[]>): void {
	onScreen[kind] = list;
}

const countOf = (kind: "key" | "dial", drawsOne: (key: string) => boolean): number => [...(onScreen[kind]?.() ?? [])].filter((drawn) => drawn.some((d) => drawsOne(d.key))).length;

/** How many keys and dials on screen draw `key`. */
export function drawnUses(key: string): { keys: number; dials: number } {
	const same = (drawn: string): boolean => drawn === key;
	return { keys: countOf("key", same), dials: countOf("dial", same) };
}

/** How many keys and dials on screen draw a reading `listed` lacks. */
export function drawnLacking(listed: Pick<ReadonlyMap<string, unknown>, "has">): number {
	const lacks = (drawn: string): boolean => !listed.has(drawn);
	return countOf("key", lacks) + countOf("dial", lacks);
}
