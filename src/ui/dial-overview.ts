import { instantAlert } from "../alerts/instant";
import { parseAlertConfig, type AlertSettings } from "../alerts/rules";
import type { AlertLevel } from "../alerts/types";
import { resolveControls, schemeCanSwitchGroups } from "../controls";
import type { Reading, SensorSnapshot } from "../hwinfo/types";
import { groupReadings, rotationReadings, type RotationGroup } from "../rotation";
import { DIAL_ALERT_LOOK, dialAlertSurface, type DialAlertLook } from "./dial-alert";
import { sensorValueColor } from "./sensor-value-color";
import { dialBackgroundFor } from "./shared-looks";
import { resolveTextColors, themeTextColors, type TextSettings } from "./text-colors";
import { alertValueColor, resolvePalette, type Palette, type ThemesConfig } from "./themes";

/** Settings are untyped JSON: anything but an array of usable strings
 * degrades to no set. Runtime and preview must resolve the same row identity. */
export function rotationKeysOf(settings: { rotationKeys?: unknown }): string[] | undefined {
	if (!Array.isArray(settings.rotationKeys)) return undefined;
	const keys = settings.rotationKeys.filter((key): key is string => typeof key === "string");
	return keys.length > 0 ? keys : undefined;
}

/** Only exact multi-row markers count; absent, malformed or future views
 * retain the single face after a rollback, without rewriting settings. */
export function dialViewOf(settings: { dialView?: unknown }): "single" | "overview" | "tworow" {
	return settings.dialView === "overview" ? "overview" : settings.dialView === "tworow" ? "tworow" : "single";
}

/** Groups scope stepping only when the control scheme can switch groups.
 * Otherwise the mirrored flat set keeps Legacy and rollback behavior. */
export function stepListOf(settings: Parameters<typeof resolveControls>[0] & { rotationKeys?: unknown }, key: string | undefined, groups: readonly RotationGroup[] | undefined, snapshot: SensorSnapshot): readonly Reading[] {
	if (groups !== undefined && schemeCanSwitchGroups(resolveControls(settings))) {
		return groupReadings(groups, key, snapshot);
	}
	return rotationReadings(rotationKeysOf(settings), key, snapshot);
}

/** The actual row surface and numeric precedence, shared with Live value.
 * Alerts depend on the live reading, even when the face shows a session stat.
 * `level` is the row's shown alert level from the dial's alert store (after
 * dwell, recovery and snooze); without it the row's rule is read from its
 * live value alone (the legacy pair under alertUnit, or the reading's own
 * limits), which is exactly the 1.7.1 result for legacy settings. An
 * alerting row that needs more than its number's color (dialAlertSurface)
 * comes back with `surface`, the palette its whole row is filled and drawn
 * in; `background`, `text` and `value` are then that palette's.
 * A `rowCount` of 1 is the one-reading face for Live value: it has no
 * selected band, and its number takes no sensor type or reading color. */
export function overviewRowColors(options: {
	settings: AlertSettings & { sensorValueColors?: unknown; readingColors?: unknown; fahrenheit?: boolean; dialBackground?: unknown };
	reading: Reading;
	level?: AlertLevel;
	shownValue: number;
	selected: boolean;
	rowCount: 1 | 2 | 3;
	palette: Palette;
	config: ThemesConfig;
	themeId: string;
	typeAccents: boolean;
	textSettings: TextSettings;
	alertLook?: DialAlertLook;
}): { background: string; text: ReturnType<typeof resolveTextColors>; value: string; surface: Palette | null } {
	const { settings, reading, shownValue, selected, rowCount, palette, config, themeId, typeAccents, textSettings } = options;
	const background = rowCount === 2 && selected ? palette.track : palette.bg;
	const own = { ...palette, bg: background };
	const text = resolveTextColors(own, textSettings, "normal");
	const healthyOn = (surface: Palette, normalColor = resolveTextColors(surface, textSettings, "normal").value): string => rowCount === 1 ? normalColor : sensorValueColor({
		enabled: settings.sensorValueColors, readingColors: settings.readingColors, reading, value: shownValue,
		config, themeId, typeAccents, textSettings, normalColor, background: surface.bg
	});
	const level = options.level ?? instantAlert(parseAlertConfig(settings), "dial", reading, 0, settings.fahrenheit === true).level;
	if (level === "normal") return { background, text, value: healthyOn(own, text.value), surface: null };
	const surface = dialAlertSurface(options.alertLook ?? DIAL_ALERT_LOOK, level, dialBackgroundFor(settings.dialBackground), resolvePalette(config, themeId, null, "normal"), config, rowCount === 2, healthyOn);
	return surface === null ? { background, text, value: alertValueColor(config, level, background), surface } : { background: surface.bg, text: themeTextColors(surface), value: surface.value, surface };
}
