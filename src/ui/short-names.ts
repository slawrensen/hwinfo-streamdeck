/**
 * Short words for the names HWiNFO gives its readings, where a name does not
 * fit: one word list for the keys, the dials and the touch strip
 * (strip/readout.ts has its own rungs, which also know the pane's other
 * readings). A label the person typed never comes through nameFor: it is
 * drawn as typed, cut where it runs out of room.
 */
const SHORT_WORDS: ReadonlyMap<string, string> = new Map([
	["temperature", "Temp"],
	["package", "Pkg"],
	["average", "Avg"],
	["maximum", "Max"],
	["minimum", "Min"],
	["utilization", "Util"],
	["memory", "Mem"],
	["frequency", "Freq"],
	["voltage", "Volt"],
	["controller", "Ctrl"],
	["effective", "Eff"],
	["processor", "CPU"],
	["graphics", "GPU"],
	["total", "Total"]
]);

/** What names a reading on a face. `hwinfoName` marks the name HWiNFO gave
 * it, which the face may shorten: not a label the person typed. */
export type ReadingLabel = { label: string; hwinfoName?: boolean };

/** A word's short form, or the word. */
export function shortWord(word: string): string {
	return SHORT_WORDS.get(word.toLowerCase()) ?? word;
}

/**
 * Parts no two readings of one HWiNFO list differ by, left out before any
 * word is shortened: how AMD's current and power were read ("(SVI3 TFN)";
 * a board's own "CPU Core Voltage" keeps that tag telling on a voltage), the
 * "(Tdie)" every CCD's temperature carries, a core's rank ("(perf #2)", its
 * number stays), what a percentage is of (the unit stays), and "Physical",
 * because the other memory says "Virtual".
 */
const SAYS_NOTHING = /(?<=Current|Power) \(SVI\d TFN\)|(?<=CCD\d) \(Tdie\)| \(perf #[\d/]+\)| \[% of TDP\]|\bPhysical (?=Memory )/g;

/** HWiNFO's own English (and a dial line's "·"), up to the 128 bytes it keeps
 * a name in: a name in another language, and one of any length a registry
 * row can hold, draw as they are. */
const ENGLISH = /^[ -~·]{0,128}$/;

/**
 * The words a face draws for `name`: all of it while `fits` holds or when it
 * is not HWiNFO's (`hwinfoName`), else without the parts above, else with
 * short words too, which the face then draws whole or cuts. No two readings
 * of one list the whole name told apart get the same words (ink-fit.test.ts).
 */
export function nameFor(name: string, hwinfoName: boolean | undefined, fits: (line: string) => boolean): string {
	if (hwinfoName !== true || !ENGLISH.test(name) || fits(name)) return name;
	const telling = name.replace(SAYS_NOTHING, "");
	if (telling !== name && fits(telling)) return telling;
	return telling.replace(/[a-z]+/gi, (word) => {
		const short = SHORT_WORDS.get(word.toLowerCase()) ?? "";
		// "GPU" for "Graphics" is another word, and other names use it.
		if (!/[a-z]/.test(short)) return word;
		// "(average)" reads "(avg)", as HWiNFO writes it elsewhere.
		return /^[a-z]/.test(word) ? short.toLowerCase() : short;
	});
}

/** What `fit` (which cuts) makes of the words nameFor picks by that same
 * fit, each line fitted once. `drawn` is the face's own spelling of them. */
export function fitName<F extends { readonly text: string }>({ label, hwinfoName }: ReadingLabel, fit: (line: string) => F, drawn = (name: string): string => name): F {
	let last: { line: string; fitted: F } | undefined;
	const fitted = (name: string): F => {
		const line = drawn(name);
		if (last?.line !== line) last = { line, fitted: fit(line) };
		return last.fitted;
	};
	return fitted(nameFor(label, hwinfoName, (name) => fitted(name).text === drawn(name)));
}
