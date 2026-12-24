/**
 * How a dial shows an alert besides its bar. A dial keeps its theme while it
 * alerts, so the change has to read at a glance on every theme and over every
 * background look:
 *
 *   number  the reading's number takes the alert color, on every view;
 *   field   the one-reading face, or the reading's row, is filled like a
 *           key's alert face: amber with black text, red with white text;
 *   shade   the face or row is filled with the level's muted zone shade and
 *           the number takes the alert color on it.
 *
 * None of them moves a word or adds a mark. DIAL_ALERT_LOOK is the one line
 * that picks; scripts/dial-alert-looks.ts draws the three side by side.
 */
import type { AlertLevel } from "../alerts/types";
import { ciede2000 } from "./color-difference";
import type { DialBackground } from "./dial-background";
import { ZONE_BG_BLEND } from "./gauge";
import { mixToward } from "./text-colors";
import { alertValueColor, type Palette, type ThemesConfig } from "./themes";

export type DialAlertLook = "number" | "field" | "shade";
export const DIAL_ALERT_LOOK: DialAlertLook = "number";

/** CIEDE2000 at or under which a healthy color reads as the alert's. */
export const ALERT_COLOR_DISTANCE = 10;

/** Whether the number alone can show an alert. It cannot when an alert color
 * reads as a color the number has while healthy: the one it draws now, or
 * the theme's own, so a Dimmed Ember dial does not warn by looking like a
 * healthy Ember one. It cannot on Clear either, which puts no panel and no
 * edge between an amber number and an orange picture. Both levels are asked
 * at once: a reading that needs the field for one takes it for the other
 * too, or its critical would look calmer than its warning. */
function numberShowsAlert(number: string, on: string, background: DialBackground, palette: Palette, config: ThemesConfig): boolean {
	return background !== "clear" && (["warn", "crit"] as const).every((level) => {
		const alert = alertValueColor(config, level, on);
		return [number, palette.value].every((healthy) => ciede2000(healthy, alert) > ALERT_COLOR_DISTANCE);
	});
}

/**
 * The palette an alerting reading's face or row is filled and drawn in, or
 * null when it keeps its own surface and only its number changes color.
 * `number` is the color its number has while healthy and `on` the surface
 * under it. Where the number cannot show the alert, the number look fills
 * too: on Ember, whose amber number sits 9.2 (CIEDE2000) from the warning
 * amber, on Clear, and for a number color someone chose close to an alert's.
 */
export function dialAlertSurface(look: DialAlertLook, level: AlertLevel, number: string, on: string, background: DialBackground, palette: Palette, config: ThemesConfig): Palette | null {
	if (level === "normal" || (look === "number" && numberShowsAlert(number, on, background, palette, config))) return null;
	const alert = config.alerts[level];
	if (look !== "shade") return alert;
	const bg = mixToward(alert.bg, palette.bg, ZONE_BG_BLEND);
	const value = alertValueColor(config, level, bg);
	return { ...palette, bg, value, accent: value };
}
