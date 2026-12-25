/**
 * Renders 144×144 SVG key faces (passed to `setImage` as raw SVG strings —
 * Stream Deck's renderer is not a browser: explicit x/y + text-anchor only,
 * no CSS blocks, no dominant-baseline, local fonts only).
 *
 * Geometry is locked by the display spec: anchors move only when the spec
 * does (the unit baseline lifted 118→112 in the 2026-07 bottom-zone fix,
 * then settled at 114 when the spark span was inset for its stroke);
 * value and label glyph sizes flex with content.
 */
import type { HistoryView } from "../history/types";
import { HISTORY_LENGTH } from "../series";
import { cappedUnit, cutToFit, estimateKeyTextWidth, exactRung, fitLadderBy, fitTextLadder, INK_CLEAR_GAP, inkEdges, inksWithin, legacyLabelSize, truncateLabel, type FittedText, type TextRun } from "./format";
import type { Measurement } from "./measure";
import { themeTextColors, type QuadIdentity, type TextColors } from "./text-colors";
import type { Palette } from "./themes";
import { faceFont, isTahoma, type FaceFontProfile } from "./face-font";
import { SEE_THROUGH_FALLBACK_ADVANCE_12 } from "./dial-background";
import { fitName, nameFor, type ReadingLabel } from "./short-names";
import { keyFace, keyStructureFill, keyStructurePaint, keyUnderFill, seeThrough, type KeyBackground } from "./key-background";
import { svgOpen } from "./svg-canvas";
import { timelineSvg } from "./timeline";

// One family name, never a fallback list: the Stream Deck app draws faces
// with QtSvg, which takes the whole attribute as a single family. The deck's
// face font (face-font.ts) names it and supplies the advances every fit here
// is measured on.
export function fontFamily(): string {
	return faceFont().family;
}

/** Tahoma keeps the 1.6.0 char-count size and steps down 2 px only while
 * the measured Tahoma Bold width overruns the band. Segoe UI returns the
 * size untouched. */
export function capValueSize(text: string, size: number, budget: number, floor: number): number {
	if (!isTahoma()) return size;
	let s = size;
	while (s > floor && estimateKeyTextWidth(text, s, { fontWeight: 700 }) > budget) s -= 2;
	return s;
}

/** A gauge zone with its fill already resolved by the caller (the renderers
 * never decide alert colors). Normalized 0..1 along the track. */
export type DrawnZone = { from: number; to: number; color: string };

/** A resolved bounded-value gauge for the single-key Bar and Ring displays. */
export type KeyGauge = {
	kind: "bar" | "ring";
	/** Fill fraction 0..1; NaN draws the empty track only. */
	fraction: number;
	zones: readonly DrawnZone[];
};

/** The canvas open every renderer shares (svg-canvas.ts), re-exported for
 * the renderers that take it from here. */
export { svgOpen };

/**
 * The snoozed cue: a 3 px band along the top edge of the area the key's
 * lens shows (columns 10..133, from row 10). Drawn right after the
 * background, under everything else, so no text or graph ever loses ink to
 * it. It appears only after a deliberate snooze; with no band set, every
 * face is byte for byte what it was.
 */
export function snoozeBandSvg(color: string): string {
	return `<rect x="10" y="10" width="124" height="3" fill="${color}"/>`;
}

/** Spark strip box: x 8–136, line span y 122–134 (underfill bottom stays
 * 134). The polyline tops out 2 px above its span (stroke 4), so the top
 * inset pins worst-case spark ink at exactly the y=120 band edge instead
 * of overshooting to 118; that reclaimed air is what lets the unit sit at
 * 114 with an even corridor. Sits above a bottom margin so the line at a
 * session low and the r=5 end dot (down to y≈139) never clip the 144 key
 * edge. */
const SPARK = { x: 8, y: 122, w: 128, h: 12 } as const;
/** The strip on a see-through Back tile: it starts clear of the return
 * hook (x 15..33) where a Theme face masks that corner with its
 * background, so the whole graph stays visible, a little narrower. */
const SPARK_HOOK_CLEAR = { x: 40, y: 122, w: 96, h: 12 } as const;
/** A Trend window's columns on the key: one per pixel of the strip. */
export const KEY_TREND_WIDTH_PX = SPARK.w;
/** Accent polyline stroke; the spec's absolute minimum is 3. */
const SPARK_STROKE = 4;

/** Bar gauge track: raised above the sparkline strip's row and inset from
 * the sides, because the physical key's lens crops the outer ~10 px of the
 * canvas and rounds its corners (hardware-verified 2026-07-16: a pill at
 * x8/y124 ran into the crop). 10 px tall is 5 physical px on the 72 px
 * key — clearly readable, with 14 px of bottom clearance. */
const KEY_BAR = { x: 16, y: 120, w: 112, h: 10, r: 5 } as const;
/** The bar on a see-through Back tile, clear of the return hook. */
const KEY_BAR_HOOK_CLEAR = { x: 40, y: 120, w: 88, h: 10, r: 5 } as const;

/** Ring gauge: an automotive-style arc opening DOWNWARD (the gauge pattern
 * every tachometer and dashboard meter trains: sweep starts bottom-left,
 * crests the top, ends bottom-right, so a high-is-bad redline lands at the
 * lower right). r=46 at cy=90: the crown's outer stroke edge sits at y=39,
 * clear of the label band, and the arc ends' round caps reach y≈130, inside
 * the physical lens crop that cuts below ~y=134 (hardware-verified
 * 2026-07-16). Value and unit keep their locked anchors inside the ring. */
const RING = { cx: 72, cy: 90, r: 46, stroke: 10, gapDeg: 80 } as const;

/** Ring-mode value sizes by character count: the same shrink idea as the
 * single layout, stepped so the widest rendered value (~0.55 em per glyph)
 * stays inside the ring's inner chord across the glyph band. The fit rule
 * is the inner-circle chord at the glyph-band TOP (value baseline y=94,
 * digit tops ~0.70 em above it, inner radius r minus stroke/2), not the
 * midline diameter: text half-width n*0.55*F/2 must stay inside the chord
 * half-width at that height. */
const RING_VALUE_SIZES = [44, 44, 44, 40, 32, 27, 23, 20, 18] as const;

export function ringValueFontSize(text: string): number {
	const count = Array.from(text).length;
	return count >= 9 ? 16 : (RING_VALUE_SIZES[count] as number);
}

/** Label fitting: a size ladder against the 120 px band every label owns
 * (x=12..132, the lens-safe span), so a short label ("CCD1") renders large
 * and a long one ellipsizes at the floor — which stays the pre-adaptive 16:
 * sizes only ever grow (the issue #3 ask), never shrink an existing
 * profile's label. */
const LABEL_BUDGET = 120;
const LABEL_SIZES = [20, 18, 16] as const;
/** The band a title or label row may spend: Tahoma about the 134 px its
 * 1.6.0 titles drew in, Segoe UI the 120 px lens band. */
function labelBand(): number {
	return faceFont().titleBand;
}
/** The physical key's lens shows ink columns 10..133 of the 144 px canvas
 * (hardware-verified 2026-07-16: a pill at x8/y124 ran into the crop). */
const LENS = { first: 10, last: 133 } as const;
/** True when a line centered on the key inks only what the lens shows. */
export function inKeyLens(runs: readonly TextRun[]): boolean {
	return inksWithin(runs, "middle", 72, LENS.first, LENS.last);
}
/** A line exactly as 1.6.0 drew it (same text, sizes and tight runs) draws
 * exactly 1.6.0's ink, so one whose modeled ink sits within the rule's
 * measured uncertainty of the lens (right edge to 134.1, left to 9.35) keeps
 * that drawing: of 396 values rendered so at 1.6.0's size, the only crops sat
 * at 134.15. */
function drawnAs160(runs: readonly TextRun[]): boolean {
	const edges = inkEdges(runs, "middle", 72);
	return edges.left >= 9.35 && edges.right <= 134.1;
}
/** A centered label line on Tahoma: the largest size the lens shows whole;
 * or the size 1.6.0 drew the same label at (its look, the same ink), inside
 * the title band; else cut inside the lens at the floor. */
function fitLensLabel(label: string, sizes: readonly number[]): FittedText {
	// Pure in the label, the ladder and the face font's fixed tables, and
	// asked again for every label on every repaint: remembered per font.
	const font = faceFont();
	let memo = LENS_LABEL_MEMO.get(font);
	if (memo === undefined) {
		memo = new Map();
		LENS_LABEL_MEMO.set(font, memo);
	}
	const key = `${sizes.join(",")}|${label}`;
	const known = memo.get(key);
	if (known !== undefined) return known;
	const drew = legacyLabelSize(label, sizes);
	const fitted = Object.freeze(fitLadderBy(label, sizes, (line, size) => inKeyLens([{ text: line, fontSize: size }]) || (line === label && size === drew && estimateKeyTextWidth(line, size) <= labelBand())));
	if (memo.size >= LENS_LABEL_MEMO_MAX) memo.clear();
	memo.set(key, fitted);
	return fitted;
}
/** Fitted lens labels per face font (see fitLensLabel); a deck holds a few
 * hundred labels at most, and a full memo starts over. */
const LENS_LABEL_MEMO = new WeakMap<FaceFontProfile, Map<string, FittedText>>();
const LENS_LABEL_MEMO_MAX = 2048;
/** The single key's value: the 1.6.0 char-count size (kept while it draws
 * as 1.6.0 did), stepping down 2 px only while Tahoma's ink would leave the
 * lens. */
function singleValueSize(text: string): number {
	let size = valueFontSize(text);
	if (!isTahoma()) return size;
	if (drawnAs160([{ text, fontSize: size, fontWeight: 700 }])) return size;
	while (size > 20 && !inKeyLens([{ text, fontSize: size, fontWeight: 700 }])) size -= 2;
	return size;
}
/**
 * A single key's value when the reading has its own format (exact text):
 * the size the face draws it at while that keeps it inside the lens (the
 * 1.6.0 tolerance included), else 2 px steps down to 20 on either face
 * font; null when it cannot fit whole at all (the key then draws the next
 * of the reading's texts, singleExactRung). The Ring keeps its own
 * char-count size and needs the lens there.
 */
export function exactSingleValueSize(text: string, ring: boolean): number | null {
	const run = (size: number): TextRun[] => [{ text, fontSize: size, fontWeight: 700 }];
	if (ring) {
		const size = ringValueFontSize(text);
		return inKeyLens(run(size)) || drawnAs160(run(size)) ? size : null;
	}
	let size = valueFontSize(text);
	if (drawnAs160(run(size))) return size;
	while (size > 20 && !inKeyLens(run(size))) size -= 2;
	return inKeyLens(run(size)) ? size : null;
}

/** A reading's texts in the order a face tries them: the exact one, then
 * measure.ts exactFallback's. */
export type ExactTexts = readonly [Measurement, ...Measurement[]];
type ExactPick = { rung: Measurement; index: number; fits: boolean };

/** Which of a reading's texts a single key draws (exactRung): the first
 * exactSingleValueSize holds. */
export function singleExactRung(rungs: ExactTexts, ring: boolean): ExactPick {
	return exactRung(rungs, (r) => exactSingleValueSize(r.valueText, ring) !== null);
}
/** The stat badge's shared-badge rows: gap 38..52, caps on baseline 48 —
 * between the label band and the widest value's digit tops (y≈56.6). */
const BADGE_GAP_Y = 38;
const BADGE_TEXT_Y = 48;

/** Every code unit XML 1.0 forbids in a document: the C0 controls except
 * tab, newline and return (U+0000..U+0008, U+000B, U+000C, U+000E..U+001F),
 * the two non-characters U+FFFE and U+FFFF, and any unpaired surrogate.
 * A conforming SVG parser rejects the whole face over one of them. */
// eslint-disable-next-line no-control-regex
const XML_ILLEGAL = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]|[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g;

/** The device draws faces with an SVG Tiny engine (QtSvg) that ignores
 * dx on a tspan and, by default, trims the whitespace at both ends of every
 * text chunk: on the bench (2026-09-23, Stream Deck 7.4.2) the keys showed
 * "59.7°C" and "°CMAX" jammed while Chromium spaced them. So an inline gap
 * is a space character at the start of the tspan, sized by that tspan's own
 * font (an en space, 1/2 em, up to 14 px; a three-per-em space, 1/3 em,
 * above: about 6 px either way), inside a text element marked
 * xml:space="preserve" (PRESERVE), which both engines honor. */
export function inlineGap(fontSize: number): string {
	return fontSize <= 14 ? "\u2002" : "\u2004";
}
/** The attribute that keeps an inlineGap alive; set only on text elements
 * that carry one (their other text has no spaces to keep). */
export const PRESERVE = ' xml:space="preserve"';
/** An inlineGap in px for width budgets: exact for the 12 px badge (an
 * en space). */
export const INLINE_GAP_PX = 6;

export function escapeXml(text: string): string {
	// Fold XML-illegal code units first: settings text arrives through JSON
	// escapes and sensor labels as raw C strings or registry values, so a
	// control character or a lone surrogate can reach face text, and
	// encodeURIComponent throws URIError on a lone unit mid-render. U+FFFD
	// keeps the face rendering; legal text and real pairs pass untouched.
	return text.replace(XML_ILLEGAL, "�").replace(/[<>&'"]/g, (c) => {
		switch (c) {
			case "<":
				return "&lt;";
			case ">":
				return "&gt;";
			case "&":
				return "&amp;";
			case "'":
				return "&apos;";
			default:
				return "&quot;";
		}
	});
}

/**
 * Value glyph size by rendered character count (digits, dot, sign — the unit
 * is a separate element and never counts).
 */
export function valueFontSize(text: string): number {
	const count = Array.from(text).length;
	if (count <= 2) {
		return 52;
	}
	if (count >= 9) {
		return 26;
	}
	// 3:48 4:44 5:40 6:36 7:32 8:28 — a straight −4 px per character ramp.
	return 48 - (count - 3) * 4;
}

/** Maps a value series onto polyline points within the given box. Exported
 * for the dial's two-row view, which draws the same self-normalizing line. */
export function sparklinePoints(values: readonly number[], x: number, y: number, w: number, h: number): Array<{ px: number; py: number }> {
	if (values.length < 2 || values.some((v) => !Number.isFinite(v))) {
		return [];
	}
	let min = Number.POSITIVE_INFINITY;
	let max = Number.NEGATIVE_INFINITY;
	for (const v of values) {
		min = Math.min(min, v);
		max = Math.max(max, v);
	}
	const span = max - min;
	const points: Array<{ px: number; py: number }> = [];
	for (let i = 0; i < values.length; i++) {
		const px = x + (w * i) / (values.length - 1);
		const norm = span === 0 ? 0.5 : ((values[i] as number) - min) / span;
		const py = y + h - norm * h;
		points.push({ px, py });
	}
	return points;
}

/** Composes the sparkline triple (track under-fill, accent line, end dot)
 * from placed points. Exported for the dial's two-row view, which draws the
 * same idiom at its own bottom edge, stroke and dot radius, and on a Glass
 * dial its under-fill in structure ink (`underFill`, a fill attribute). */
export function sparklineSvg(points: ReadonlyArray<{ px: number; py: number }>, bottom: number, stroke: number, dotR: number, palette: Palette, underFill = `fill="${palette.track}"`): string[] {
	const line = points.map((p) => `${p.px.toFixed(1)},${p.py.toFixed(1)}`).join(" ");
	const first = points[0] as { px: number; py: number };
	const last = points[points.length - 1] as { px: number; py: number };
	return [
		`<path d="M${first.px.toFixed(1)},${bottom} L${line.split(" ").join(" L")} L${last.px.toFixed(1)},${bottom} Z" ${underFill}/>`,
		`<polyline points="${line}" fill="none" stroke="${palette.accent}" stroke-width="${stroke}" stroke-linejoin="round" stroke-linecap="round"/>`,
		`<circle cx="${last.px.toFixed(1)}" cy="${last.py.toFixed(1)}" r="${dotR}" fill="${palette.accent}"/>`
	];
}

/**
 * One horizontal bar-track segment, squared or pill-rounded per end. Rounding
 * both ends is one rect; a single rounded end is the rounded rect plus a
 * same-color square overpaint on the other end — solid fills are the only
 * clipping primitive proven on the Stream Deck engine. Shared with the dial
 * bar's zones, so this idiom has exactly one home.
 */
export function barSegment(x: number, w: number, y: number, h: number, r: number, color: string, roundLeft: boolean, roundRight: boolean): string {
	if (!roundLeft && !roundRight) {
		return `<rect x="${x.toFixed(1)}" y="${y}" width="${w.toFixed(1)}" height="${h}" fill="${color}"/>`;
	}
	const rounded = `<rect x="${x.toFixed(1)}" y="${y}" width="${w.toFixed(1)}" height="${h}" rx="${r}" fill="${color}"/>`;
	if (roundLeft && roundRight) {
		return rounded;
	}
	const squareW = Math.min(r, w / 2);
	const squareX = roundLeft ? x + w - squareW : x;
	return `${rounded}<rect x="${squareX.toFixed(1)}" y="${y}" width="${squareW.toFixed(1)}" height="${h}" fill="${color}"/>`;
}

/** The key Bar gauge: pill track in the sparkline strip's row, threshold
 * zones on the track, accent fill following the live value. */
function keyBarSvg(gauge: KeyGauge, palette: Palette, look?: KeyBackground, box: { x: number; y: number; w: number; h: number; r: number } = KEY_BAR): string[] {
	const { x, y, w, h, r } = box;
	// Clear: the track is the fill's backing, 1 px larger all round, so the
	// fill and the zones never touch the picture (the dial's Clear groove).
	const parts = [
		look === "clear"
			? `<rect x="${x - 1}" y="${y - 1}" width="${w + 2}" height="${h + 2}" rx="${r + 1}" fill="${palette.track}"/>`
			: `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="${r}" ${keyStructureFill(look, palette)}/>`
	];
	for (const zone of gauge.zones) {
		const zx = x + zone.from * w;
		const zw = (zone.to - zone.from) * w;
		if (zw <= 0) {
			continue;
		}
		parts.push(barSegment(zx, zw, y, h, r, zone.color, zone.from <= 0, zone.to >= 1));
	}
	if (Number.isFinite(gauge.fraction) && gauge.fraction > 0) {
		const fw = Math.max(h, Math.min(1, gauge.fraction) * w);
		parts.push(`<rect x="${x}" y="${y}" width="${fw.toFixed(1)}" height="${h}" rx="${r}" fill="${palette.accent}"/>`);
	}
	return parts;
}

/** Point on the ring at `deg` degrees clockwise from 12 o'clock. */
function ringPoint(deg: number): { x: number; y: number } {
	const rad = (deg * Math.PI) / 180;
	return { x: RING.cx + RING.r * Math.sin(rad), y: RING.cy - RING.r * Math.cos(rad) };
}

/** One stroked arc along the ring from `fromDeg` to `toDeg` (clockwise).
 * Arc path commands are proven on this engine (the status-key lock icon). */
function ringArc(fromDeg: number, toDeg: number, color: string, width: number = RING.stroke): string {
	const from = ringPoint(fromDeg);
	const to = ringPoint(toDeg);
	const large = toDeg - fromDeg > 180 ? 1 : 0;
	return `<path d="M${from.x.toFixed(1)},${from.y.toFixed(1)} A${RING.r},${RING.r} 0 ${large} 1 ${to.x.toFixed(1)},${to.y.toFixed(1)}" fill="none" stroke="${color}" stroke-width="${width}" stroke-linecap="round"/>`;
}

/** Degrees either side of 12 o'clock a see-through ring leaves open for
 * the stat badge, where a Theme ring is notched by the badge's background
 * rect (x 47..97): the crown's centerline crosses the gap's edges at about
 * 33 degrees, and the round cap (5 px) needs about 8 more. */
export const RING_BADGE_HOLE_DEG = 41;

/** The arcs of `fromDeg`..`toDeg` outside the crown hole (none when the
 * hole is 0): one arc, or the pieces either side of 12 o'clock (360). */
function ringArcs(fromDeg: number, toDeg: number, color: string, hole: number, width: number = RING.stroke): string[] {
	if (hole <= 0) return [ringArc(fromDeg, toDeg, color, width)];
	const pieces: [number, number][] = [
		[fromDeg, Math.min(toDeg, 360 - hole)],
		[Math.max(fromDeg, 360 + hole), toDeg]
	];
	return pieces.filter(([a, b]) => b - a > 0).map(([a, b]) => ringArc(a, b, color, width));
}

/** The key Ring gauge: one restrained arc around the value, opening
 * downward like a meter dial. Track, threshold zones, then the accent fill
 * sweeping clockwise from the bottom-left end. A see-through face draws the
 * track as structure (Glass ink, a 1 px wider backing on Clear) and, under
 * a stat badge, leaves the crown open (`hole`). */
function keyRingSvg(gauge: KeyGauge, palette: Palette, look?: KeyBackground, hole = 0): string[] {
	const start = 180 + RING.gapDeg / 2;
	const sweep = 360 - RING.gapDeg;
	const parts = ringArcs(start, start + sweep, keyStructurePaint(look, palette), hole, look === "clear" ? RING.stroke + 2 : RING.stroke);
	for (const zone of gauge.zones) {
		if (zone.to - zone.from <= 0) {
			continue;
		}
		parts.push(...ringArcs(start + zone.from * sweep, start + zone.to * sweep, zone.color, hole));
	}
	if (Number.isFinite(gauge.fraction) && gauge.fraction > 0) {
		// Round caps keep a minimum sweep visible, like the bar's h-wide floor.
		const fillSweep = Math.max(4, Math.min(1, gauge.fraction) * sweep);
		parts.push(...ringArcs(start, start + fillSweep, palette.accent, hole));
	}
	return parts;
}

export interface ReadingKeyOptions extends ReadingLabel {
	valueText: string;
	unitText: string;
	/** "MIN" | "MAX" | "AVG" badge; empty for the live value. */
	statBadge: string;
	/** Recent values (display unit); rendered as a sparkline when 2+ points. */
	history?: readonly number[];
	/** A Trend window's time-axis view (Sparkline display only). When set
	 * it is drawn in the strip instead of `history`. */
	timeline?: HistoryView;
	/** Bounded-value gauge (Bar or Ring display); the caller passes either
	 * this or `history`, never both. */
	gauge?: KeyGauge;
	/** Fully resolved tokens (alert override and type accent already applied). */
	palette: Palette;
	/** Resolved textual fills; defaults to the palette's own text tokens. */
	text?: TextColors;
	/** Detail view's Back tile: a restrained return arrow, bottom-left. */
	returnMark?: boolean;
	/** A deliberate snooze is silencing an alert: the band color
	 * (snoozeBandSvg). Absent draws no band. */
	snoozeBand?: string;
	/** What the key draws behind its readout (key-background.ts); absent
	 * is Theme, today's face byte for byte. */
	background?: KeyBackground;
	/** The reading has its own format: draw valueText whole
	 * (exactSingleValueSize), else the first of exactFallback that fits.
	 * Absent keeps the established sizing byte for byte. */
	exactValue?: boolean;
	/** With exactValue: measure.ts exactFallback for this value. */
	exactFallback?: readonly Measurement[];
}

/** The Back tile's return arrow: a small enter-key hook drawn as a vector
 * because glyph fallback for arrow characters is unproven on the deck's
 * renderer. One primitive, one shape, placed per layout: the default
 * (15, 119) is the single/status bottom-left lens-safe corner
 * (x 15..33, y 119..131); the multi layouts seat the same hook in a
 * masked gap on their divider instead. */
export function returnMarkSvg(color: string, x: number = 15, y: number = 119): string {
	return `<path d="M${x + 18} ${y} v5 a3 3 0 0 1 -3 3 h-9" fill="none" stroke="${color}" stroke-width="2.5" stroke-linecap="round"/><polygon points="${x + 9},${y + 4} ${x + 9},${y + 12} ${x + 1},${y + 8}" fill="${color}"/>`;
}

/** The return hook seated in a masked gap at the left end of a divider:
 * the gap rect paints bg over the divider's left segment (solid fills are
 * the engine's one proven clipping primitive), then the hook draws
 * centered on the divider midline at the single layout's proven lens-safe
 * x. Shared by the dual and quad layouts (midline 72) and the triple
 * (first separator, midline 48); the 16 px gap stays clear of every
 * row's labels, values and the centered shared-badge gap (x 47..97). */
function dividerReturnMarkSvg(midlineY: number, bg: string, color: string): [string, string] {
	return [`<rect x="12" y="${midlineY - 8}" width="28" height="16" fill="${bg}"/>`, returnMarkSvg(color, 15, midlineY - 6)];
}

/** The gaps a see-through rule leaves for the badge and the hook (none on
 * a Theme face, which paints them over instead). */
function ruleGaps(see: boolean, badge: boolean, hook: boolean): (readonly [number, number])[] {
	if (!see) return [];
	return [...(hook ? [HOOK_GAP_X] : []), ...(badge ? [BADGE_GAP_X] : [])];
}

/** The hook on a divider: in its painted gap (Theme), or alone on a
 * see-through face, whose divider already starts past it. */
function hookParts(see: boolean, midlineY: number, bg: string, color: string): string[] {
	const parts = dividerReturnMarkSvg(midlineY, bg, color);
	return see ? [parts[1]] : parts;
}

/** A horizontal rule from x0 to x1 (2 px by default) with gaps left out:
 * one rect when there are none, the form every Theme face draws. A
 * see-through face leaves the badge's and the hook's gaps out here, where a
 * Theme face paints them over with its background. */
function hRule(x0: number, x1: number, y: number, fill: string, gaps: readonly (readonly [number, number])[] = [], h = 2): string {
	return spans(x0, x1, gaps)
		.map(([a, b]) => `<rect x="${a}" y="${y}" width="${b - a}" height="${h}" ${fill}/>`)
		.join("");
}

/** The vertical twin of hRule (the quad cross's upright arm). */
function vRule(x: number, y0: number, y1: number, fill: string, gaps: readonly (readonly [number, number])[] = [], w = 2): string {
	return spans(y0, y1, gaps)
		.map(([a, b]) => `<rect x="${x}" y="${a}" width="${w}" height="${b - a}" ${fill}/>`)
		.join("");
}

/** [from, to] minus the gaps, in order, empty pieces dropped. */
function spans(from: number, to: number, gaps: readonly (readonly [number, number])[]): [number, number][] {
	let pieces: [number, number][] = [[from, to]];
	for (const [g0, g1] of gaps) {
		pieces = pieces.flatMap(([a, b]): [number, number][] => (g1 <= a || g0 >= b ? [[a, b]] : ([[a, g0], [g1, b]] as [number, number][]).filter(([c, d]) => d > c)));
	}
	return pieces;
}

/** The shared badge's gap along a rule (x 47..97, DUAL_BADGE_GAP's span). */
const BADGE_GAP_X = [47, 97] as const;
/** The return hook's gap at a rule's left end (x 12..40). */
const HOOK_GAP_X = [12, 40] as const;

/** The shared badge with its gap (Theme), or the word alone on a
 * see-through face, whose structure already leaves the gap open. */
function badgeParts(see: boolean, badge: string, palette: Palette, badgeColor: string, gapY?: number, textY?: number): string[] {
	const parts = sharedBadgeSvg(badge, palette, badgeColor, gapY, textY);
	return see ? [parts[1]] : parts;
}

export function renderReadingKey(opts: ReadingKeyOptions): string {
	const { statBadge, history, gauge, palette, background } = opts;
	const text = opts.text ?? themeTextColors(palette);
	const see = seeThrough(background);
	const ring = gauge?.kind === "ring";
	// A reading with its own format: its exact text where it fits, else the
	// next of its texts; the last draws at the layout's own size.
	const exact = opts.exactValue === true ? singleExactRung([{ valueText: opts.valueText, unitText: opts.unitText }, ...(opts.exactFallback ?? [])], ring) : null;
	const { valueText, unitText } = exact?.rung ?? opts;
	const exactSize = exact?.fits === true ? exactSingleValueSize(valueText, ring) : null;
	const valueSize = exactSize ?? (ring ? ringValueFontSize(valueText) : singleValueSize(valueText));
	const label = fitName(opts, (line) => (isTahoma() ? fitLensLabel(line, LABEL_SIZES) : fitTextLadder(line, labelBand(), LABEL_SIZES)));
	const face = keyFace(background, palette);
	if (opts.snoozeBand !== undefined) {
		face.structure(snoozeBandSvg(opts.snoozeBand));
	}
	if (ring && gauge !== undefined) {
		// The ring draws first so the value, unit and badge paint over its field.
		face.mark(...keyRingSvg(gauge, palette, background, see && statBadge !== "" ? RING_BADGE_HOLE_DEG : 0));
	}
	face.mark(`<text x="72" y="32" text-anchor="middle" font-family="${fontFamily()}" font-size="${label.fontSize}" font-weight="600" fill="${text.label}">${escapeXml(label.text)}</text>`);
	if (statBadge !== "") {
		// The stat reads as part of the whole "title / stat / number" stack, in
		// the family's shared-badge gap idiom: the bg rect notches the Ring
		// crown the way the dual gap notches its divider, and the label keeps
		// its full band — a stat must never cost title width.
		face.mark(...badgeParts(see, statBadge, palette, text.badge, BADGE_GAP_Y, BADGE_TEXT_Y));
	}
	face.mark(`<text x="72" y="94" text-anchor="middle" font-family="${fontFamily()}" font-size="${valueSize}" font-weight="700" fill="${text.value}">${escapeXml(valueText)}</text>`);
	if (unitText !== "") {
		// Baseline 114/18: worst-case spark/bar ink starts at y=120 (the spark
		// span is inset for its stroke), so the corridor is optically balanced
		// with the larger gap against the heavier neighbor — measured ink air
		// 6.5–7.0 up to the value vs 5.9 down to the band, and descender units
		// (Mbps) keep the same ≥1.9 px band clearance the 112 baseline had.
		face.mark(`<text x="72" y="114" text-anchor="middle" font-family="${fontFamily()}" font-size="18" font-weight="600" fill="${text.unit}">${escapeXml(unitText)}</text>`);
	}
	// A see-through Back tile sets its strip clear of the hook instead of
	// masking the corner they share.
	const hookClear = see && opts.returnMark === true;
	let stripDrawn = false;
	if (gauge !== undefined && gauge.kind === "bar") {
		face.mark(...keyBarSvg(gauge, palette, background, hookClear ? KEY_BAR_HOOK_CLEAR : KEY_BAR));
		stripDrawn = true;
	}
	const sparkBox = hookClear ? SPARK_HOOK_CLEAR : SPARK;
	const underFill = keyUnderFill(background, palette);
	if (gauge === undefined && opts.timeline !== undefined) {
		const trend = timelineSvg(opts.timeline, sparkBox, SPARK_STROKE, 5, palette, underFill);
		face.mark(...trend);
		stripDrawn = trend.length > 0;
	} else if (gauge === undefined && history !== undefined) {
		const samples = history.slice(-HISTORY_LENGTH);
		const points = sparklinePoints(samples, sparkBox.x, sparkBox.y, sparkBox.w, sparkBox.h);
		if (points.length > 0) {
			const spark = sparklineSvg(points, sparkBox.y + sparkBox.h, SPARK_STROKE, 5, palette, underFill ?? undefined);
			face.mark(...(underFill === null ? spark.slice(1) : spark));
			stripDrawn = true;
		}
	}
	if (opts.returnMark === true) {
		// A Bar or sparkline strip shares the hook's bottom band: mask its
		// left segment first so the hook stays legible over the strip. The
		// ring needs no mask (its arc caps end at x≈36, clear of the hook).
		if (stripDrawn && !see) {
			face.mark(`<rect x="0" y="116" width="40" height="28" fill="${palette.bg}"/>`);
		}
		face.mark(returnMarkSvg(text.unit));
	}
	return face.end();
}

/** Dual rows: label baselines y=22/94, value baselines y=56/128 — row B is
 * row A shifted exactly 72 px, the key's midline, with a 2 px track-color
 * divider centered between them. Everything centers on x=72 like the single
 * layout (keys are optically centered surfaces; the divider badge already
 * was). A stat both rows share sits in a gap at the divider's center; a
 * row's own stat (a pinned second row, and the first row beside it) rides
 * on that row's label line, after the label. A value never shares its line
 * with a badge, so it keeps its full size and its center on every press,
 * and nothing crowds the key's corners. */
const DUAL = { labelY: 22, valueY: 56, rowPitch: 72, dividerY: 71 } as const;
/** Dual labels fit the same 120 px band as the single layout, one step
 * smaller: a short row label gains a size, a long one keeps today's 14.
 * The TOP row caps at 15: from its y=22 baseline, 16 px cap tops reach
 * y≈10.8, grazing the ~10 px top lens crop, and accented caps would lose
 * their marks outright. The bottom row (baseline y=94) has no such edge. */
const DUAL_LABEL_SIZES_TOP = [15, 14] as const;
const DUAL_LABEL_SIZES = [16, 15, 14] as const;
const DUAL_VALUE_MAX = 14;
/** The divider gap that hosts the shared badge: centered on x=72. */
const DUAL_BADGE_GAP = { x: 47, y: 63, w: 50, h: 14 } as const;

/** Gap first (opaque bg over whatever lies beneath — divider, cross arms or
 * the single key's ring crown), then the badge into it: solid fills, the
 * only clipping primitive proven on this engine. The default gap/text rows
 * are the dual divider's; the triple and single layouts pass their own. */
function sharedBadgeSvg(badge: string, palette: Palette, badgeColor: string, gapY: number = DUAL_BADGE_GAP.y, textY = 76): [string, string] {
	return [
		`<rect x="${DUAL_BADGE_GAP.x}" y="${gapY}" width="${DUAL_BADGE_GAP.w}" height="${DUAL_BADGE_GAP.h}" fill="${palette.bg}"/>`,
		`<text x="72" y="${textY}" text-anchor="middle" font-family="${fontFamily()}" font-size="12" font-weight="700" fill="${badgeColor}">${escapeXml(badge.toUpperCase())}</text>`
	];
}

/** A dual row's value and unit center as one chunk, so a long custom unit
 * ("requests/sec") pushed the value's first digits off the key: a different
 * number. The unit never takes the value off the key: a unit that would
 * take the chunk past the 120 px band, by the width estimate, is shortened,
 * or left off when nothing fits. */
function dualUnitFit(unit: string, budget: number): string {
	if (unit === "" || estimateKeyTextWidth(unit, 14) <= budget) return unit;
	const fitted = fitTextLadder(unit, budget, [14]).text;
	return fitted === "…" ? "" : fitted;
}

/**
 * Dual-row value size by character count. One readout per half key: 32 px
 * for the numeric norm, stepped tiers for fixed-decimals extremes, never
 * below 14 px (the 12 px legibility floor plus margin). No badge shares the
 * value's line, so a stat never costs the value a size.
 */
export function dualValueFontSize(text: string): 32 | 24 | 17 | 14 {
	const count = Array.from(text).length;
	const tier = count <= 4 ? 0 : count <= 6 ? 1 : count <= 9 ? 2 : 3;
	const sizes = [32, 24, 17, 14] as const;
	return sizes[tier] as 32 | 24 | 17 | 14;
}

/** A row badge on the label line: 12/700 caps after the label, one inline
 * gap apart. Its width comes off the label's budget, so a long label steps
 * down or ellipsizes rather than pushing the badge off the face. */
const DUAL_ROW_BADGE_SIZE = 12;
function rowBadgeWidth(badge: string): number {
	return INLINE_GAP_PX + estimateKeyTextWidth(badge, DUAL_ROW_BADGE_SIZE, { fontWeight: 700 });
}

/** The gap before a two-reading key's unit: one word space, since the value
 * has its line to itself (the standards and HWiNFO's own "55.2 °C" put a
 * space there; an en space read loose). It is the first thing to give up
 * room: when it would cost either row's value a size step or cut its unit,
 * both rows draw the unit tight, as 1.6.0 drew every unit on the device. */
const DUAL_UNIT_GAP = " ";

type DualValueFit = { valueSize: number; unitText: string };

/** Tahoma: the value keeps its char-count tier while the value line's ink
 * stays inside the lens, then gives up to two 2 px steps (never under 14) for
 * its unit before the unit is shortened, or left off when nothing fits. */
function dualValueFitInk(valueText: string, unitText: string, gap: string): DualValueFit {
	const line = (size: number, unit: string): TextRun[] => [{ text: valueText, fontSize: size, fontWeight: 700 }, ...(unit === "" ? [] : [{ text: gap + unit, fontSize: 14 }])];
	let valueSize: number = dualValueFontSize(valueText);
	// The tight line at the char-count size is the one 1.6.0 drew.
	if (gap === "" && drawnAs160(line(valueSize, unitText))) return { valueSize, unitText };
	while (valueSize > 14 && !inKeyLens(line(valueSize, ""))) valueSize = Math.max(14, valueSize - 2);
	if (unitText !== "") {
		const floor = Math.max(14, valueSize - 4);
		while (valueSize > floor && !inKeyLens(line(valueSize, unitText))) valueSize = Math.max(floor, valueSize - 2);
	}
	if (unitText === "" || inKeyLens(line(valueSize, unitText))) return { valueSize, unitText };
	const cut = cutToFit(unitText, (unit) => inKeyLens(line(valueSize, unit)));
	return { valueSize, unitText: cut === "…" ? "" : cut };
}

function dualValueFit(valueText: string, unitText: string, gapPx: number): DualValueFit {
	if (isTahoma()) return dualValueFitInk(valueText, unitText, gapPx > 0 ? DUAL_UNIT_GAP : "");
	const valueSize = capValueSize(valueText, dualValueFontSize(valueText), LABEL_BUDGET, 14);
	return { valueSize, unitText: dualUnitFit(unitText, LABEL_BUDGET - estimateKeyTextWidth(valueText, valueSize, { fontWeight: 700 }) - gapPx) };
}

/** Tahoma: where a row's own badge goes when its label line has no room for
 * it, 1.6.0's badged value line: the value one tier down, then the unit and
 * the badge. The 1.7 gaps stay while the spaced line keeps inside the lens;
 * else the line draws tight, as 1.6.0 drew it on the device, and only a line
 * 1.6.0 itself ran past the lens steps its value (two steps at most) or
 * shortens its unit. */
type BadgedLine = { size: number; unit: string; spaced: boolean };
function badgedValueFit(valueText: string, unitText: string, badge: string): BadgedLine {
	const count = Array.from(valueText).length;
	const tier = count <= 4 ? 0 : count <= 6 ? 1 : count <= 9 ? 2 : 3;
	const start = ([32, 24, 17, 14] as const)[Math.min(3, tier + 1)] as number;
	const line = (size: number, unit: string, spaced: boolean): TextRun[] => [
		{ text: valueText, fontSize: size, fontWeight: 700 },
		...(unit === "" ? [] : [{ text: (spaced ? DUAL_UNIT_GAP : "") + unit, fontSize: 14 }]),
		{ text: (spaced ? inlineGap(DUAL_ROW_BADGE_SIZE) : "") + badge, fontSize: DUAL_ROW_BADGE_SIZE, fontWeight: 700 as const }
	];
	if (inKeyLens(line(start, unitText, true))) return { size: start, unit: unitText, spaced: true };
	if (drawnAs160(line(start, unitText, false))) return { size: start, unit: unitText, spaced: false };
	const floor = Math.max(14, start - 4);
	let size = start;
	while (size > floor && !inKeyLens(line(size, unitText, false))) size = Math.max(floor, size - 2);
	if (inKeyLens(line(size, unitText, false))) return { size, unit: unitText, spaced: false };
	const cut = cutToFit(unitText, (u) => inKeyLens(line(size, u, false)));
	const unit = cut === "…" ? "" : cut;
	// Past the lens even so: the closest this row gets, as 1.6.0's own line ran past it too.
	return { size, unit, spaced: false };
}

/** Whether a badged value line keeps its whole unit inside the lens. */
function badgedLineFits(valueText: string, unitText: string, fit: BadgedLine, badge: string): boolean {
	return fit.unit === unitText && inKeyLens([
		{ text: valueText, fontSize: fit.size, fontWeight: 700 },
		...(unitText === "" ? [] : [{ text: (fit.spaced ? DUAL_UNIT_GAP : "") + unitText, fontSize: 14 }]),
		{ text: (fit.spaced ? inlineGap(DUAL_ROW_BADGE_SIZE) : "") + badge, fontSize: DUAL_ROW_BADGE_SIZE, fontWeight: 700 as const }
	]);
}

/**
 * Whether a two-reading row with its own format draws its text whole with
 * its whole unit: no code-point cut, and the tight line (the narrowest the
 * row draws) keeps the unit inside the lens (Tahoma by ink, Segoe UI by its
 * width estimate in the 120 px band). Otherwise the row draws the next of
 * its texts (dualExactRung).
 */
export function exactDualValueFits(valueText: string, unitText: string): boolean {
	if (Array.from(valueText).length > DUAL_VALUE_MAX) return false;
	const fit = dualValueFit(valueText, unitText, 0);
	if (fit.unitText !== unitText) return false;
	if (isTahoma()) return true;
	return estimateKeyTextWidth(valueText, fit.valueSize, { fontWeight: 700 }) + (unitText === "" ? 0 : estimateKeyTextWidth(unitText, 14)) <= LABEL_BUDGET;
}

/** Which of a reading's texts a two-reading row draws (exactRung). */
export function dualExactRung(rungs: ExactTexts): ExactPick {
	return exactRung(rungs, (r) => exactDualValueFits(r.valueText, r.unitText));
}

function badgedValueSvg(valueText: string, fit: BadgedLine, badge: string, valueY: number, text: TextColors): string {
	const unitSpan = fit.unit === "" ? "" : `<tspan font-size="14" font-weight="600" fill="${text.unit}">${fit.spaced ? DUAL_UNIT_GAP : ""}${escapeXml(fit.unit)}</tspan>`;
	const badgeSpan = `<tspan font-size="${DUAL_ROW_BADGE_SIZE}" font-weight="700" fill="${text.badge}">${fit.spaced ? inlineGap(DUAL_ROW_BADGE_SIZE) : ""}${escapeXml(badge)}</tspan>`;
	return `<text x="72" y="${valueY}" text-anchor="middle"${fit.spaced ? PRESERVE : ""} font-family="${fontFamily()}" font-size="${fit.size}" font-weight="700" fill="${text.value}">${escapeXml(valueText)}${unitSpan}${badgeSpan}</text>`;
}

export interface DualKeyRow extends ReadingLabel {
	valueText: string;
	unitText: string;
	/** This row's own "MIN" | "MAX" | "AVG": drawn after the label while the
	 * label keeps its size there, else after the value as 1.6.0 drew it;
	 * empty for the live value or when sharedBadge covers both rows. */
	statBadge: string;
	/** This row's value color in place of the text value token: a key with
	 * per-reading alert rules draws a row that is not alerting in the alert
	 * palette's unit token. Absent keeps the shared value color. */
	valueColor?: string;
	/** The reading has its own format: its text draws whole
	 * (exactDualValueFits), else the first of fallback that fits, never
	 * cut, its unit never shortened. */
	exact?: boolean;
	/** With exact: measure.ts exactFallback for this value. */
	fallback?: readonly Measurement[];
}

export interface DualKeyOptions {
	top: DualKeyRow;
	bottom: DualKeyRow;
	/** Stat both rows display; drawn once, centered in the divider gap.
	 * The caller sets this INSTEAD of the per-row badges when the second
	 * row follows the first. Empty for none. */
	sharedBadge?: string;
	/** Fully resolved tokens (alert override and type accent already applied;
	 * alerts come from the primary reading's thresholds only). */
	palette: Palette;
	/** Resolved textual fills; defaults to the palette's own text tokens. */
	text?: TextColors;
	/** Detail view's Back tile: the return hook seated in a masked gap at
	 * the left end of the divider. Absent or false changes nothing. */
	returnMark?: boolean;
	/** The snoozed cue's color (snoozeBandSvg); absent draws no band. */
	snoozeBand?: string;
	/** What the key draws behind its readout (key-background.ts); absent
	 * is Theme, today's face byte for byte. */
	background?: KeyBackground;
}

/**
 * The dual layout: two stacked readouts on one key, each a label line plus a
 * value line with the unit inline, separated by a track-color divider. No
 * sparkline in this layout — two rows use the full face.
 */
export function renderDualKey(opts: DualKeyOptions): string {
	const { palette, background } = opts;
	const text = opts.text ?? themeTextColors(palette);
	const sharedBadge = opts.sharedBadge ?? "";
	const see = seeThrough(background);
	const face = keyFace(background, palette);
	if (opts.snoozeBand !== undefined) {
		face.structure(snoozeBandSvg(opts.snoozeBand));
	}
	const picks = [opts.top, opts.bottom].map((row) => (row.exact === true ? dualExactRung([{ valueText: row.valueText, unitText: row.unitText }, ...(row.fallback ?? [])]) : null));
	const ladder = (i: number): readonly number[] => (i === 0 ? DUAL_LABEL_SIZES_TOP : DUAL_LABEL_SIZES);
	const rows = [opts.top, opts.bottom].map((row, i) => {
		const pick = picks[i];
		// Tahoma settles the name's words before the badge's place, below.
		const label = isTahoma() ? nameFor(row.label, row.hwinfoName, (line) => fitLensLabel(line, ladder(i)).text === line) : row.label;
		return { ...row, label, ...(pick === null || pick === undefined ? {} : { valueText: pick.rung.valueText, unitText: pick.rung.unitText }) };
	});
	const values = rows.map((row) => truncateLabel(row.valueText, DUAL_VALUE_MAX));
	// The word space at the face font's own measured width, rounded up.
	const gapPx = Math.ceil(((faceFont().advance12[DUAL_UNIT_GAP] as number) * 14) / 12 * 10) / 10;
	const spaced = rows.map((row, i) => dualValueFit(values[i] as string, row.unitText, gapPx));
	const tight = rows.map((row, i) => dualValueFit(values[i] as string, row.unitText, 0));
	// Tahoma: each label fits the lens on its own first; a row's own badge
	// rides its label line only while the label keeps that fit whole and the
	// line stays inside the lens, else it goes after the unit, where 1.6.0
	// drew it, and that row sits out the shared unit-gap vote.
	const plain = rows.map((row, i) => (isTahoma() ? fitLensLabel(row.label, ladder(i)) : null));
	const onValue = rows.map((row, i) => {
		const fit = plain[i];
		if (fit === null || fit === undefined || row.statBadge === "") return false;
		return !(fit.text === row.label && inKeyLens([{ text: row.label, fontSize: fit.fontSize }, { text: inlineGap(DUAL_ROW_BADGE_SIZE) + row.statBadge.toUpperCase(), fontSize: DUAL_ROW_BADGE_SIZE, fontWeight: 700 }]));
	});
	const badgedFits = rows.map((row, i) => (onValue[i] === true ? badgedValueFit(values[i] as string, row.unitText, row.statBadge.toUpperCase()) : null));
	// A row with its own format never gives up its unit to a badge: where the
	// badged value line would shorten it, the badge stays on the label line
	// and the label yields instead.
	rows.forEach((row, i) => {
		const fit = badgedFits[i];
		if (row.exact === true && fit !== null && fit !== undefined && !badgedLineFits(values[i] as string, row.unitText, fit, row.statBadge.toUpperCase())) {
			onValue[i] = false;
			badgedFits[i] = null;
		}
	});
	const gap = spaced.every((fit, i) => onValue[i] === true || (fit.valueSize === tight[i]?.valueSize && fit.unitText === tight[i]?.unitText)) ? DUAL_UNIT_GAP : "";
	const ownFits = gap === "" ? tight : spaced;
	// Two rows that both have their own format (issue #59 G3) draw their
	// values at one size, the smaller of the two fits, so two readings in
	// one unit compare at a glance (the quad already shares one size); a
	// smaller size only frees room, so each row keeps the unit it fitted.
	// A row without a format, with its badge on its value line, or past
	// its exact text keeps its own size, byte for byte.
	const shared = rows.every((row, i) => row.exact === true && picks[i]?.index === 0 && onValue[i] !== true) ? Math.min(...ownFits.map((fit) => fit.valueSize)) : undefined;
	const fits = shared === undefined ? ownFits : ownFits.map((fit) => ({ ...fit, valueSize: shared }));
	rows.forEach((row, i) => {
		const labelY = DUAL.labelY + i * DUAL.rowPitch;
		const valueY = DUAL.valueY + i * DUAL.rowPitch;
		const badge = row.statBadge.toUpperCase();
		const lensFit = plain[i];
		if (onValue[i] === true && lensFit !== null && lensFit !== undefined) {
			face.mark(`<text x="72" y="${labelY}" text-anchor="middle" font-family="${fontFamily()}" font-size="${lensFit.fontSize}" font-weight="600" fill="${text.label}">${escapeXml(lensFit.text)}</text>`);
			face.mark(badgedValueSvg(values[i] as string, badgedFits[i] as BadgedLine, badge, valueY, row.valueColor === undefined ? text : { ...text, value: row.valueColor }));
			return;
		}
		const label =
			lensFit !== null && lensFit !== undefined && badge === ""
				? lensFit
				: fitName(row, (name) =>
						isTahoma()
							? fitLadderBy(name, ladder(i), (line, size) => inKeyLens([{ text: line, fontSize: size }, { text: inlineGap(DUAL_ROW_BADGE_SIZE) + badge, fontSize: DUAL_ROW_BADGE_SIZE, fontWeight: 700 }]))
							: fitTextLadder(name, labelBand() - (badge === "" ? 0 : rowBadgeWidth(badge)), ladder(i))
					);
		const badgeSpan = badge === "" ? "" : `<tspan font-size="${DUAL_ROW_BADGE_SIZE}" font-weight="700" fill="${text.badge}">${inlineGap(DUAL_ROW_BADGE_SIZE)}${escapeXml(badge)}</tspan>`;
		// One middle-anchored chunk: the label and its badge center as a unit.
		face.mark(`<text x="72" y="${labelY}" text-anchor="middle"${badge === "" ? "" : PRESERVE} font-family="${fontFamily()}" font-size="${label.fontSize}" font-weight="600" fill="${text.label}">${escapeXml(label.text)}${badgeSpan}</text>`);
		const valueText = values[i] as string;
		const { valueSize, unitText } = fits[i] as DualValueFit;
		const unit = unitText !== "" ? `<tspan font-size="14" font-weight="600" fill="${text.unit}">${gap}${escapeXml(unitText)}</tspan>` : "";
		face.mark(`<text x="72" y="${valueY}" text-anchor="middle"${unit === "" || gap === "" ? "" : PRESERVE} font-family="${fontFamily()}" font-size="${valueSize}" font-weight="700" fill="${row.valueColor ?? text.value}">${escapeXml(valueText)}${unit}</text>`);
	});
	face.structure(hRule(12, 132, DUAL.dividerY, keyStructureFill(background, palette), ruleGaps(see, sharedBadge !== "", opts.returnMark === true)));
	if (sharedBadge !== "") {
		face.mark(...badgeParts(see, sharedBadge, palette, text.badge));
	}
	if (opts.returnMark === true) {
		face.mark(...hookParts(see, DUAL.dividerY + 1, palette.bg, text.unit));
	}
	return face.end();
}

/** Triple rows: three 48 px horizontal bands, each one compact readout with
 * the label start-anchored at x=12 (the badge layout's hardware-proven left
 * anchor) and the value+unit chunk end-anchored at x=132 (the badge's proven
 * right anchor), separated by the dual divider's 2 px track-color rule.
 * Baselines sit at each band's optical center; the bottom row's descenders
 * stay above the ~y=134 physical lens crop. */
const TRIPLE = { labelX: 12, valueRight: 132, baselines: [30, 78, 126], separatorYs: [47, 95], rowWidth: 120 } as const;
/** Band interiors (between the face edges and the separators), used by the
 * chunk's solid under-mask so it never repaints a separator. */
const TRIPLE_BANDS = [
	{ top: 0, height: 47 },
	{ top: 49, height: 46 },
	{ top: 97, height: 47 }
] as const;
/** Value ladder: 18 px reads clearly at the physical half scale; the floor
 * shares the dual layout's 14 px (above the 12 px legibility floor). One
 * size serves all rows so the values read as one column. */
const TRIPLE_VALUE_SIZES = [18, 16, 14] as const;
/** Labels yield before values: the dual ladder extended to the 12 px
 * legibility floor (the quad micro-labels' and dial overview's size), so a
 * medium label like "Core Max" renders whole beside its value instead of
 * ellipsizing two sizes up. */
const TRIPLE_LABEL_SIZES = [16, 15, 14, 13, 12] as const;
/** Inline unit, the multi-readout family's 14 px step (dual and quad). */
const TRIPLE_UNIT_SIZE = 14;
/** Defensive value cut (the formatter compacts long before this). 11 keeps
 * even an all-digit value plus the widest data unit inside the canvas when
 * the chunk grows leftward from its end anchor. */
const TRIPLE_VALUE_MAX = 11;
/** Defensive unit cut: 5 covers every re-tiered unit ("MiB/s") and HWiNFO's
 * common native ones; an arbitrary custom-sensor unit ("requests/sec")
 * would otherwise push the value's most significant digits off the canvas,
 * a silently wrong number. */
const TRIPLE_UNIT_MAX = 5;
/** Labels on one face stay within one visible step of the smallest fitted
 * peer (values already share one size): 16 px beside 12 px reads as an
 * accidental hierarchy between rows that are semantic equals. */
const TRIPLE_LABEL_SPREAD = 2;
/** A value chunk may claim at most this much of the 120 px row, so every
 * fitted label keeps a readable minimum before it ellipsizes. */
const TRIPLE_CHUNK_MAX = 84;
/** Tahoma's 16 px step: 1.6.0 checked 84 against Segoe UI estimates plus a gap
 * the device never drew, so its 16 px chunks drew up to 94 px wide; the label
 * budget still comes from the real chunk. */
const TRIPLE_CHUNK_MAX_16_TAHOMA = 94;
/** Optical gap between a fitted label and its row's value chunk. */
const TRIPLE_LABEL_GAP = 8;
/** Whole one step under the ladder's floor beats cut at it: beside "61.0°C"
 * "GPU Temp" draws whole at 11 px where 12 px would cut it.
 * Tahoma only, and only when no ladder size fits the label whole. */
const TRIPLE_LABEL_WHOLE_MIN = 11;
/** No label renders below this budget: a lone ellipsis is noise, and the
 * band reads cleaner as value-only. */
const TRIPLE_LABEL_MIN_BUDGET = 16;
/** The shared badge's gap and text rows, the dual idiom re-centered on the
 * first separator (y=48): under the primary row, whose stat the badge names. */
const TRIPLE_BADGE_GAP_Y = 39;
const TRIPLE_BADGE_TEXT_Y = 52;

export interface TripleKeyRow extends ReadingLabel {
	valueText: string;
	unitText: string;
	/** This row's value color in place of the text value token (see
	 * DualKeyRow.valueColor). Absent keeps the shared value color. */
	valueColor?: string;
	/** The reading has its own format: whole text (exactTripleValueFits),
	 * else the first of fallback that fits, never cut. */
	exact?: boolean;
	/** With exact: measure.ts exactFallback for this value. */
	fallback?: readonly Measurement[];
}

export interface TripleKeyOptions {
	/** Up to three rows top to bottom. A null slot draws an empty band. */
	rows: readonly (TripleKeyRow | null)[];
	/** Stat every row displays (the key press cycles all rows together);
	 * one badge in a gap on the first separator. Empty for the live value. */
	sharedBadge?: string;
	/** Fully resolved tokens (alert override and type accent already applied;
	 * alerts come from the primary reading's thresholds only). */
	palette: Palette;
	/** Resolved textual fills; defaults to the palette's own text tokens. */
	text?: TextColors;
	/** Detail view's Back tile: the return hook seated in a masked gap at
	 * the left end of the first separator. Absent or false changes nothing. */
	returnMark?: boolean;
	/** The snoozed cue's color (snoozeBandSvg); absent draws no band. */
	snoozeBand?: string;
	/** What the key draws behind its readout (key-background.ts); absent
	 * is Theme, today's face byte for byte. */
	background?: KeyBackground;
}

/** Estimated width of one row's end-anchored value+unit chunk at the given
 * value size (the unit keeps its fixed step, like the dual chunks). The unit
 * sits against its value with no gap, as the device drew every three-row
 * key through 1.6.0 ("59.0°C": the app's QtSvg ignored the old dx); the
 * size and color step tells them apart, and the label keeps that room. */
function tripleChunkWidth(row: TripleKeyRow, valueSize: number): number {
	let width = estimateKeyTextWidth(row.valueText, valueSize, { fontWeight: 700 });
	if (row.unitText !== "") {
		width += estimateKeyTextWidth(row.unitText, TRIPLE_UNIT_SIZE);
	}
	return width;
}

/**
 * Whether a three-row row with its own format draws its text whole: no
 * code-point cut, and its value+unit chunk at the smallest value size stays
 * on the key (Tahoma: its ink starts inside the lens; Segoe UI: the 120 px
 * row by its width estimate). The label is what yields first, as always.
 */
export function exactTripleValueFits(valueText: string, unitText: string): boolean {
	if (Array.from(valueText).length > TRIPLE_VALUE_MAX) return false;
	const floor = TRIPLE_VALUE_SIZES[TRIPLE_VALUE_SIZES.length - 1] as number;
	const unit = cappedUnit(unitText, TRIPLE_UNIT_MAX);
	if (isTahoma()) {
		return inkEdges([{ text: valueText, fontSize: floor, fontWeight: 700 }, { text: unit, fontSize: TRIPLE_UNIT_SIZE }], "end", TRIPLE.valueRight).left >= LENS.first;
	}
	return tripleChunkWidth({ label: "", valueText, unitText: unit }, floor) <= TRIPLE.rowWidth;
}

/** Which of a reading's texts a three-row row draws (exactRung). */
export function tripleExactRung(rungs: ExactTexts): ExactPick {
	return exactRung(rungs, (r) => exactTripleValueFits(r.valueText, r.unitText));
}

/**
 * One value size for the whole face: the largest ladder step where every
 * configured row's chunk stays inside the chunk budget, so the values keep
 * a stable right-aligned column instead of three sizes stacked. Callers
 * pass rows whose valueText is already cut to the defensive maximum.
 */
export function tripleValueFontSize(rows: readonly (TripleKeyRow | null)[]): number {
	for (const size of TRIPLE_VALUE_SIZES) {
		if (rows.every((row) => row === null || tripleChunkWidth(row, size) <= (isTahoma() && size === 16 ? TRIPLE_CHUNK_MAX_16_TAHOMA : TRIPLE_CHUNK_MAX))) {
			return size;
		}
	}
	return TRIPLE_VALUE_SIZES[TRIPLE_VALUE_SIZES.length - 1] as number;
}

/**
 * The triple layout: three compact horizontal readouts, label left and
 * value+unit right on a shared baseline per band, thin track-color
 * separators between bands. No sparkline, gauge or per-row controls — three
 * rows use the whole face and stay calm. Each row's label budget derives
 * from its own chunk's estimated width; a bg-colored mask under the chunk
 * (paint order, the engine's one proven clipping primitive) guarantees an
 * estimation miss can never strike through the numbers.
 */
export function renderTripleKey(opts: TripleKeyOptions): string {
	const { palette, background } = opts;
	const text = opts.text ?? themeTextColors(palette);
	const sharedBadge = opts.sharedBadge ?? "";
	const see = seeThrough(background);
	// Cut, not mask: a see-through face has no value mask, so its labels
	// price fallback glyphs (emoji, symbols) at their measured width.
	const fallback = see ? SEE_THROUGH_FALLBACK_ADVANCE_12 : undefined;
	const rows = [0, 1, 2].map((i) => {
		const row = opts.rows[i] ?? null;
		if (row === null) return null;
		const shown = row.exact === true ? tripleExactRung([{ valueText: row.valueText, unitText: row.unitText }, ...(row.fallback ?? [])]).rung : row;
		return { ...row, valueText: truncateLabel(shown.valueText, TRIPLE_VALUE_MAX), unitText: cappedUnit(shown.unitText, TRIPLE_UNIT_MAX) };
	});
	const valueSize = tripleValueFontSize(rows);
	// Fit every label first: the face-wide spread cap needs the smallest
	// fitted peer before anything draws (a degenerate fit draws value-only
	// and doesn't drag the cap down).
	const fitted = rows.map((row) => {
		if (row === null) {
			return null;
		}
		const chunkWidth = tripleChunkWidth(row, valueSize);
		const tahoma = isTahoma();
		// Tahoma: the label's ink ends a clear gap before the chunk's first ink
		// column, both measured; Segoe UI keeps its advance budget and gap.
		const chunkInk = tahoma ? inkEdges([{ text: row.valueText, fontSize: valueSize, fontWeight: 700, fallbackAdvance12: fallback }, { text: row.unitText, fontSize: TRIPLE_UNIT_SIZE, fallbackAdvance12: fallback }], "end", TRIPLE.valueRight).left : 0;
		const labelBudget = tahoma ? chunkInk - INK_CLEAR_GAP - TRIPLE.labelX : TRIPLE.rowWidth - chunkWidth - TRIPLE_LABEL_GAP;
		if (labelBudget < TRIPLE_LABEL_MIN_BUDGET) {
			return { chunkWidth, chunkInk, label: null };
		}
		const fitsInk = (line: string, size: number): boolean => inkEdges([{ text: line, fontSize: size, fallbackAdvance12: fallback }], "start", TRIPLE.labelX).right <= chunkInk - INK_CLEAR_GAP;
		const label = fitName(row, (name) => {
			const fit = tahoma ? fitLadderBy(name, TRIPLE_LABEL_SIZES, fitsInk) : fitTextLadder(name, labelBudget, TRIPLE_LABEL_SIZES, see ? { minimumSlack: 2, fallbackAdvance12: fallback } : { minimumSlack: 2 });
			return tahoma && fit.text !== name && fitsInk(name, TRIPLE_LABEL_WHOLE_MIN) ? { text: name, fontSize: TRIPLE_LABEL_WHOLE_MIN } : fit;
		});
		return { chunkWidth, chunkInk, label: label.text === "" || label.text === "…" ? null : label };
	});
	const minLabelSize = Math.min(...fitted.map((f) => (f !== null && f.label !== null ? f.label.fontSize : Number.POSITIVE_INFINITY)));
	const face = keyFace(background, palette);
	if (opts.snoozeBand !== undefined) {
		face.structure(snoozeBandSvg(opts.snoozeBand));
	}
	rows.forEach((row, i) => {
		if (row === null) {
			return;
		}
		const baseline = TRIPLE.baselines[i] as number;
		const band = TRIPLE_BANDS[i] as (typeof TRIPLE_BANDS)[number];
		const fit = fitted[i] as { chunkWidth: number; chunkInk: number; label: FittedText | null };
		if (fit.label !== null) {
			// A size already fitted only shrinks under the cap, never grows,
			// so the fitted text stays valid at the capped size. A whole label
			// under the floor caps its peers as the floor would, no lower.
			const size = Math.min(fit.label.fontSize, Math.max(minLabelSize, TRIPLE_LABEL_SIZES[TRIPLE_LABEL_SIZES.length - 1] as number) + TRIPLE_LABEL_SPREAD);
			face.mark(`<text x="${TRIPLE.labelX}" y="${baseline}" text-anchor="start" font-family="${fontFamily()}" font-size="${size}" font-weight="600" fill="${text.label}">${escapeXml(fit.label.text)}</text>`);
			if (!see) {
				face.mark(
					// Tahoma: the mask starts 1.5 px before the chunk's ink, past the
					// label's last ink column, which ends the clear gap before it.
					isTahoma()
						? `<rect x="${(fit.chunkInk - 1.5).toFixed(1)}" y="${band.top}" width="${(141.5 - fit.chunkInk).toFixed(1)}" height="${band.height}" fill="${palette.bg}"/>`
						: `<rect x="${(TRIPLE.valueRight - fit.chunkWidth - 4).toFixed(1)}" y="${band.top}" width="${(fit.chunkWidth + 12).toFixed(1)}" height="${band.height}" fill="${palette.bg}"/>`
				);
			}
		}
		const unit = row.unitText !== "" ? `<tspan font-size="${TRIPLE_UNIT_SIZE}" font-weight="600" fill="${text.unit}">${escapeXml(row.unitText)}</tspan>` : "";
		face.mark(`<text x="${TRIPLE.valueRight}" y="${baseline}" text-anchor="end" font-family="${fontFamily()}" font-size="${valueSize}" font-weight="700" fill="${row.valueColor ?? text.value}">${escapeXml(row.valueText)}${unit}</text>`);
	});
	// A separator draws only between configured rows: a trailing rule over
	// an unpicked band would read as a row that failed to load. The empty
	// band an unpicked slot leaves behind stays plain whitespace.
	TRIPLE.separatorYs.forEach((y, k) => {
		const above = rows.slice(0, k + 1).some((r) => r !== null);
		const below = rows.slice(k + 1).some((r) => r !== null);
		if (above && below) {
			// The badge and the hook sit on the first separator only.
			face.structure(hRule(12, 132, y, keyStructureFill(background, palette), k === 0 ? ruleGaps(see, sharedBadge !== "", opts.returnMark === true) : []));
		}
	});
	if (sharedBadge !== "") {
		face.mark(...badgeParts(see, sharedBadge, palette, text.badge, TRIPLE_BADGE_GAP_Y, TRIPLE_BADGE_TEXT_Y));
	}
	if (opts.returnMark === true) {
		face.mark(...hookParts(see, (TRIPLE.separatorYs[0] as number) + 1, palette.bg, text.unit));
	}
	return face.end();
}

/** Quad grid: four readouts in a 2x2 grid split by a hairline track-color
 * cross. Cell centers sit at x=36/108 with the two rows at y offsets 0/72,
 * so each quadrant is one 72 px cell of the 144 canvas. The shared stat
 * badge reuses the dual layout's divider-gap idiom, centered where the
 * cross arms meet. */
const QUAD = { cellCenterX: [36, 108], rowTop: [0, 72] } as const;
/** The cross arms: the dual divider plus its vertical twin. */
const QUAD_CROSS_H = { x: 12, y: 71, w: 120, h: 2 } as const;
const QUAD_CROSS_V = { x: 71, y: 12, w: 2, h: 120 } as const;
/** Micro-label budget: 4 code points, hard cut (an ellipsis would eat a
 * third of a 12 px identifier). */
const QUAD_LABEL_MAX = 4;
/** Micro-label size ladder: 14 when the four glyphs fit the cell's safe
 * width, 12 (the old fixed size) when they run wide — four W-class caps at
 * 14 px would graze the lens crop on the outer cells. */
const QUAD_LABEL_SIZES = [14, 12] as const;
const QUAD_LABEL_BUDGET = 50;
/** Values ellipsize here; the quad formatter keeps readings through ±9999T
 * within 4 glyphs, so longer text only comes from beyond that range, and 7 glyphs at the ramp's 14 px still fit the
 * 72 px cell. */
const QUAD_VALUE_MAX = 7;

/** Default per-slot identity colors (top-left, top-right, bottom-left,
 * bottom-right): four identity hues. The action resolves their contrast
 * against the actual background and salvages user overrides per entry;
 * the PI's preset list starts from the same four. */
export const QUAD_DEFAULT_COLORS = ["#4CC2FF", "#FF7E8E", "#38CD89", "#D4AB33"] as const;

/** A slot's identity for quadIdentityColor: the chosen #RRGGBB when the
 * settings carry a valid one for that slot, else the slot's automatic
 * default. The flag is what lets a chosen hue render exact while a default
 * keeps its readable lift; the settings themselves are never rewritten. */
export function quadIdentityOf(chosen: string | null | undefined, slot: number): QuadIdentity {
	return typeof chosen === "string" ? { color: chosen, chosen: true } : { color: QUAD_DEFAULT_COLORS[slot] as string, chosen: false };
}

/**
 * Quad-cell value size by character count. The quad formatter keeps
 * readings through ±9999T within 4 glyphs, where the base size holds (26 px, or 24 px when a micro-label
 * shares the cell); anything longer steps down 4 px per extra glyph rather
 * than overflow a 72 px cell, never below the 12 px legibility floor.
 */
export function quadValueFontSize(text: string, labeled = false): number {
	const count = Array.from(text).length;
	const base = labeled ? 24 : 26;
	if (count <= 4) {
		return base;
	}
	return Math.max(12, base - (count - 4) * 4);
}

/** The columns a quad value with its own format may ink, either side of
 * its cell center: the ink of a four-digit value ("9999", 26 px, Tahoma)
 * as quads have drawn since 1.2.0, keeping two columns clear of the cross.
 * Fitted in BOTH columns, so moving a reading between slots keeps its size. */
const QUAD_EXACT_COLUMNS = [
	{ cx: 36, first: 3.5, last: 68 },
	{ cx: 108, first: 75, last: 140.5 }
] as const;
/** The step-down ladder below the cell's base size. */
const QUAD_EXACT_SIZES = [26, 24, 22, 20, 18, 16] as const;
/** The smallest size a cell draws a reading's exact text at; below it the
 * cell drops the decimals instead. */
const QUAD_EXACT_FLOOR = 18;
/** The smallest size a cell draws that value with no decimals at; below it
 * the cell takes the quad's four glyphs at its normal size. */
const QUAD_WHOLE_FLOOR = 16;

/**
 * The size a quad value with its own format draws at: the largest step,
 * from the cell's base size (26, or 24 labeled) down to `floor`, at which
 * the whole text inks inside its column in either column; null when even
 * the floor cannot hold it.
 */
export function quadExactValueSize(text: string, labeled: boolean, floor: number = QUAD_EXACT_FLOOR): number | null {
	const base = labeled ? 24 : 26;
	for (const size of QUAD_EXACT_SIZES) {
		if (size > base || size < floor) continue;
		const run: TextRun[] = [{ text, fontSize: size, fontWeight: 700 }];
		if (QUAD_EXACT_COLUMNS.every((col) => inksWithin(run, "middle", col.cx, col.first, col.last))) return size;
	}
	return null;
}

/**
 * Which of a reading's texts a quad cell draws, and at what size: the
 * exact text down to 18 px, else the value with no decimals down to 16 px,
 * else the quad's four glyphs (the last text) at the cell's normal size
 * (quadValueFontSize); never a lone "…".
 */
export function quadExactRung(rungs: ExactTexts, labeled: boolean): ExactPick & { size: number } {
	const floors = [QUAD_EXACT_FLOOR, QUAD_WHOLE_FLOOR];
	const pick = exactRung(rungs, (r, i) => i < floors.length && quadExactValueSize(r.valueText, labeled, floors[i]) !== null);
	const size = pick.fits ? (quadExactValueSize(pick.rung.valueText, labeled, floors[pick.index]) as number) : quadValueFontSize(pick.rung.valueText, labeled);
	return { ...pick, size };
}

/**
 * The size each quad cell with its own format draws at: the cells that
 * draw their exact text share the smallest of their sizes (18 px or more),
 * so two compared readings draw alike; a cell past its exact text keeps
 * its own size, so one long number never pulls an unrelated short one
 * down. Cells without a format are null here and keep the legacy size.
 */
function quadExactCellSizes(picks: readonly ((ExactPick & { size: number }) | null)[]): (number | null)[] {
	const exactSizes = picks.filter((p): p is ExactPick & { size: number } => p !== null && p.index === 0 && p.fits).map((p) => p.size);
	const shared = Math.min(...exactSizes);
	return picks.map((p) => (p === null ? null : p.index === 0 && p.fits ? shared : p.size));
}

export interface QuadKeyCell extends ReadingLabel {
	/** Micro-label source; drawn only in the labeled variant, hard-cut to 4
	 * code points and uppercased (a name's word in its short form first).
	 * Empty draws no label. */
	label: string;
	valueText: string;
	unitText: string;
	/** This slot's identity color, already salvaged by the caller. It fills
	 * the value in the default variant and the micro-label in the labeled
	 * one. On alert the caller passes the alert palette's own text token
	 * instead, so the whole key stays inside the global alert palette. */
	color: string;
	/** The labeled variant's value color in place of the text value token
	 * (a cell that is not alerting on a key with per-reading alert rules).
	 * The default variant's value takes `color`. */
	valueColor?: string;
	/** The reading has its own format: its text is kept whole and fitted by
	 * size (quadExactRung), its decimals dropped and then the four-glyph
	 * squeeze only when no size the cell allows holds it; never cut. */
	exact?: boolean;
	/** With exact: measure.ts exactFallback for this value (four glyphs). */
	fallback?: readonly Measurement[];
}

export interface QuadKeyOptions {
	/** Up to four cells in reading order (top-left, top-right, bottom-left,
	 * bottom-right). A null slot draws an empty quadrant. */
	cells: readonly (QuadKeyCell | null)[];
	/** Micro-label variant: a slot-colored 12 px label above a value in the
	 * theme's value color, instead of color-as-identity values. */
	labels?: boolean;
	/** Stat every slot displays; one badge centered at the cross
	 * intersection in the dual layout's gap idiom. Empty for the live value. */
	sharedBadge?: string;
	/** Fully resolved tokens (alert override and type accent already applied;
	 * alerts come from the primary reading's thresholds only). */
	palette: Palette;
	/** Resolved textual fills; defaults to the palette's own text tokens.
	 * Cell identity colors arrive per cell, already resolved by the caller. */
	text?: TextColors;
	/** Detail view's Back tile: the return hook seated in a masked gap at
	 * the left end of the horizontal cross arm. Absent or false changes
	 * nothing. */
	returnMark?: boolean;
	/** The snoozed cue's color (snoozeBandSvg); absent draws no band. */
	snoozeBand?: string;
	/** What the key draws behind its readout (key-background.ts); absent
	 * is Theme, today's face byte for byte. */
	background?: KeyBackground;
}

/**
 * The quad layout: a 2x2 grid of readouts behind a hairline cross. No
 * sparkline and no per-cell badges in this layout; four cells use the whole
 * face and the one shared badge sits at the cross center.
 */
export function renderQuadKey(opts: QuadKeyOptions): string {
	const { palette, background } = opts;
	const text = opts.text ?? themeTextColors(palette);
	const labeled = opts.labels === true;
	const sharedBadge = opts.sharedBadge ?? "";
	const see = seeThrough(background);
	const face = keyFace(background, palette);
	if (opts.snoozeBand !== undefined) {
		face.structure(snoozeBandSvg(opts.snoozeBand));
	}
	// Cells with their own format: their text and size by quadExactRung,
	// the ones drawing their exact text at one shared size.
	const picks = opts.cells.map((cell) => (cell !== null && cell !== undefined && cell.exact === true ? quadExactRung([{ valueText: cell.valueText, unitText: cell.unitText }, ...(cell.fallback ?? [])], labeled) : null));
	const drawnSizes = quadExactCellSizes(picks);
	for (let i = 0; i < 4; i++) {
		const cell = opts.cells[i] ?? null;
		if (cell === null) {
			continue;
		}
		const cx = QUAD.cellCenterX[i % 2] as number;
		const top = QUAD.rowTop[i < 2 ? 0 : 1] as number;
		const pick = picks[i] ?? null;
		const valueText = pick !== null ? pick.rung.valueText : truncateLabel(cell.valueText, QUAD_VALUE_MAX);
		const unitText = pick !== null ? pick.rung.unitText : cell.unitText;
		const valueSize = pick !== null ? (drawnSizes[i] as number) : quadValueFontSize(valueText, labeled);
		if (labeled) {
			// Uppercase before the cut: locale expansions (ß to SS) must never
			// push a micro-label past its 4-glyph budget.
			const name = cell.label.trim();
			const word = nameFor(name, cell.hwinfoName, (line) => Array.from(line.toUpperCase()).length <= QUAD_LABEL_MAX);
			// "Package/Ring" reads PKG, not PKG and a slash.
			const micro = Array.from(word.toUpperCase()).slice(0, QUAD_LABEL_MAX).join("").replace(word === name ? /\s+$/ : /\W+$/, "");
			if (micro !== "") {
				// The 4-code-point cut above keeps the identity budget; the fit
				// only picks the size (four bold Tahoma W's price 49.4 at 12,
				// inside 50; any slack here would push WWWW into an ellipsis).
				// No letter-spacing: the app's QtSvg draws none, so it is
				// neither priced nor written.
				// Tahoma: ink inside 26 px either side of the cell center, cut by
				// the lens on the outer side (10..62 left, 82..133 right).
				const fit = isTahoma()
					? fitLadderBy(micro, QUAD_LABEL_SIZES, (line, size) => inksWithin([{ text: line, fontSize: size, fontWeight: 700 }], "middle", cx, Math.max(LENS.first, cx - 26), Math.min(LENS.last, cx + 26)))
					: fitTextLadder(micro, QUAD_LABEL_BUDGET, QUAD_LABEL_SIZES, { fontWeight: 700 });
				face.mark(`<text x="${cx}" y="${top + 20}" text-anchor="middle" font-family="${fontFamily()}" font-size="${fit.fontSize}" font-weight="700" fill="${cell.color}">${escapeXml(fit.text)}</text>`);
			}
		}
		face.mark(`<text x="${cx}" y="${top + (labeled ? 45 : 40)}" text-anchor="middle" font-family="${fontFamily()}" font-size="${valueSize}" font-weight="700" fill="${labeled ? (cell.valueColor ?? text.value) : cell.color}">${escapeXml(valueText)}</text>`);
		if (unitText !== "") {
			// 14 px matches the dual layout's unit step (single 16, dual 14,
			// quad 14): the empty band under the value has the room, and the
			// unit is what tells 1785 RPM from 1785 MHz at a glance.
			face.mark(`<text x="${cx}" y="${top + (labeled ? 61 : 58)}" text-anchor="middle" font-family="${fontFamily()}" font-size="14" font-weight="600" fill="${text.unit}">${escapeXml(unitText)}</text>`);
		}
	}
	const structure = keyStructureFill(background, palette);
	// A see-through cross leaves the badge's gap open in both arms (the
	// upright arm crosses it at y 63..77) and the hook's gap at the left end.
	face.structure(
		hRule(QUAD_CROSS_H.x, QUAD_CROSS_H.x + QUAD_CROSS_H.w, QUAD_CROSS_H.y, structure, ruleGaps(see, sharedBadge !== "", opts.returnMark === true), QUAD_CROSS_H.h),
		vRule(QUAD_CROSS_V.x, QUAD_CROSS_V.y, QUAD_CROSS_V.y + QUAD_CROSS_V.h, structure, see && sharedBadge !== "" ? [[DUAL_BADGE_GAP.y, DUAL_BADGE_GAP.y + DUAL_BADGE_GAP.h]] : [], QUAD_CROSS_V.w)
	);
	if (sharedBadge !== "") {
		face.mark(...badgeParts(see, sharedBadge, palette, text.badge));
	}
	if (opts.returnMark === true) {
		face.mark(...hookParts(see, QUAD_CROSS_H.y + 1, palette.bg, text.unit));
	}
	return face.end();
}

/** Every adaptive text ladder on the key faces, exported so the policy
 * (largest-first order, 12 px floor) is testable against the REAL arrays
 * instead of copies that drift. */
export const KEY_TEXT_LADDERS = {
	singleLabel: LABEL_SIZES,
	dualLabelTop: DUAL_LABEL_SIZES_TOP,
	dualLabel: DUAL_LABEL_SIZES,
	tripleValue: TRIPLE_VALUE_SIZES,
	tripleLabel: TRIPLE_LABEL_SIZES,
	quadMicroLabel: QUAD_LABEL_SIZES
} as const;

type StatusIcon = "power" | "warning" | "clock" | "lock" | "target" | "question";

/** Simple vector glyphs, each drawn inside a 36×36 box centred at (72, 46). */
const ICONS: Record<StatusIcon, (accent: string) => string> = {
	power: (a) => `<circle cx="72" cy="46" r="19" fill="none" stroke="${a}" stroke-width="3.5"/><polygon points="67,36 82,46 67,56" fill="${a}"/>`,
	warning: (a) =>
		`<polygon points="72,28 91,62 53,62" fill="none" stroke="${a}" stroke-width="3.5" stroke-linejoin="round"/><rect x="70.2" y="40" width="3.6" height="12" rx="1.8" fill="${a}"/><circle cx="72" cy="57" r="2.4" fill="${a}"/>`,
	clock: (a) => `<circle cx="72" cy="46" r="19" fill="none" stroke="${a}" stroke-width="3.5"/><polyline points="72,35 72,47 81,52" fill="none" stroke="${a}" stroke-width="3.5" stroke-linecap="round"/>`,
	lock: (a) =>
		`<rect x="59" y="42" width="26" height="20" rx="3" fill="none" stroke="${a}" stroke-width="3.5"/><path d="M64 42 v-6 a8 8 0 0 1 16 0 v6" fill="none" stroke="${a}" stroke-width="3.5"/>`,
	target: (a) => `<circle cx="72" cy="46" r="18" fill="none" stroke="${a}" stroke-width="3.5"/><circle cx="72" cy="46" r="9" fill="none" stroke="${a}" stroke-width="3.5"/><circle cx="72" cy="46" r="2.5" fill="${a}"/>`,
	question: (a) =>
		`<circle cx="72" cy="46" r="19" fill="none" stroke="${a}" stroke-width="3.5"/><path d="M66 40 a6 6 0 1 1 8.5 5.4 c-2 1-2.5 2-2.5 4.1" fill="none" stroke="${a}" stroke-width="3.5" stroke-linecap="round"/><circle cx="72" cy="56" r="2.4" fill="${a}"/>`
};

export interface StatusKeyOptions {
	icon: StatusIcon;
	accent: string;
	/** 1–3 short lines below the icon. */
	lines: readonly string[];
	/** The sub-line is HWiNFO's name for a reading (ReadingLabel). */
	hwinfoName?: boolean;
	/** Detail view's Back tile riding a status screen: keep the return
	 * arrow visible so the way out never disappears with the data. */
	returnMark?: boolean;
}

/** The first column a Back tile's sub-line may ink: the return hook's ink
 * ends at column 34, then the census's two clear columns. */
const STATUS_HOOK_CLEAR = 37;

export function renderStatusKey(opts: StatusKeyOptions): string {
	// True black so the key vanishes into an OLED panel (no backlight glow,
	// no burn-in worry) and stays calm on the desk.
	const parts: string[] = [...svgOpen(144, 144, "#000000"), ICONS[opts.icon](opts.accent)];
	// One soft-white headline (never pure #fff — it blooms on OLED and tires the
	// eye) and at most one dim sub-line. Two lines, not three: the full recovery
	// step already lives in the PI hint, so the key can breathe.
	const lines = opts.lines.slice(0, 2);
	const single = lines.length === 1;
	for (let i = 0; i < lines.length; i++) {
		const headline = i === 0;
		const y = single ? 104 : 100 + i * 22;
		// Tahoma fits the status lines to its title band: Tahoma Bold "Sensor
		// missing" at 19 px is 146 px, wider than the key.
		// Tahoma: the largest size the lens shows whole. A Back tile's sub-line
		// shares the return hook's rows (its ink ends at column 34), so it keeps
		// a clear gap after it: centered while it clears, else centered on the
		// hook-free span, x=37..133.
		const hookSide = !headline && opts.returnMark === true;
		const clears = (line: string, size: number, x = 72): boolean => inksWithin([{ text: line, fontSize: size }], "middle", x, hookSide ? STATUS_HOOK_CLEAR : LENS.first, LENS.last);
		const fit = fitName({ label: lines[i] as string, hwinfoName: !headline && opts.hwinfoName === true }, (name): FittedText & { x: number } => {
			if (!isTahoma()) return { x: 72, ...(headline ? { text: name, fontSize: 19 } : fitTextLadder(name, labelBand(), [13, 12])) };
			const x = hookSide && !clears(name, 13) && !clears(name, 12) ? 85 : 72;
			return { x, ...fitLadderBy(name, headline ? [19, 18, 17, 16, 15, 14] : [13, 12], (line, size) => clears(line, size, x)) };
		});
		// Hierarchy comes from size + color, not weight — both stay >=600 so the
		// strokes survive the 0.5x downscale to the 72 px physical key.
		parts.push(
			`<text x="${fit.x}" y="${y}" text-anchor="middle" font-family="${fontFamily()}" font-size="${fit.fontSize}" font-weight="600" fill="${headline ? "#d6d9de" : "#6b7280"}">${escapeXml(fit.text)}</text>`
		);
	}
	if (opts.returnMark === true) {
		parts.push(returnMarkSvg("#6b7280"));
	}
	parts.push("</svg>");
	return parts.join("");
}
