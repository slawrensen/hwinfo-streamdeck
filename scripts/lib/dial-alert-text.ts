/** An alerting one-reading dial's words, as the plugin colors them (composeDialSvg): the theme's, with the number in the alert color. For the themes and looks whose number can show it (src/ui/dial-alert.ts); the pictures use Void, Graphite, Ultraviolet and Forest. */
import { themeTextColors, type TextColors } from "../../src/ui/text-colors";
import { alertValueColor, type Palette, type ThemesConfig } from "../../src/ui/themes";

export function dialAlertText(config: ThemesConfig, level: "warn" | "crit", palette: Palette): TextColors {
	return { ...themeTextColors(palette), value: alertValueColor(config, level, palette.bg) };
}
