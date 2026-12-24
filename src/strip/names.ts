/**
 * What the strip calls a reading. A saved key is an address, never a name
 * (as in screens.ts), so it is never drawn: a reading HWiNFO does not list,
 * that has no name on this strip and was not seen since the plugin started,
 * takes what its key does tell. A Gadget key carries the reading's label; a
 * Shared Memory reading id carries HWiNFO's sensor type in its high byte.
 */
import { SHARED_MEMORY_KEY } from "../hwinfo/key-namespace";
import { SensorType } from "../hwinfo/types";
import { t } from "../i18n";

export function readingNameOf(s: { readonly name: string; readonly key: string }): string {
	return s.name || gadgetLabelOf(s.key) || kindOf(s.key);
}

/** The label in a Gadget key (gadgetReadingKey), "" for any other key. The
 * oldest spelling, "g:<source>:<label>", can hold a colon in its source and
 * end in "~2" for a second row of the same names. */
export function gadgetLabelOf(key: string): string {
	if (key.startsWith("g:")) return key.slice(key.lastIndexOf(":") + 1).replace(/~\d+$/, "").trim();
	if (!key.startsWith("g2:")) return "";
	try {
		const parts: unknown = JSON.parse(Buffer.from(key.slice(3), "base64url").toString("utf8"));
		const label: unknown = Array.isArray(parts) && parts.length >= 2 ? parts[parts.length - 1] : undefined;
		return typeof label === "string" ? label.trim() : "";
	} catch {
		return "";
	}
}

function kindOf(key: string): string {
	const id = SHARED_MEMORY_KEY.test(key) ? parseInt(key.slice(key.lastIndexOf(":") + 1), 16) : 0;
	switch (id >>> 24) {
		case SensorType.Temperature:
			return t("strip.kind.temperature");
		case SensorType.Voltage:
			return t("strip.kind.voltage");
		case SensorType.Fan:
			return t("strip.kind.fan");
		case SensorType.Current:
			return t("strip.kind.current");
		case SensorType.Power:
			return t("strip.kind.power");
		case SensorType.Clock:
			return t("strip.kind.clock");
		case SensorType.Usage:
			return t("strip.kind.usage");
		default:
			return t("strip.kind.reading");
	}
}
