/**
 * Short words for the names HWiNFO gives its readings, where a name does not
 * fit (the touch strip's rungs, strip/readout.ts).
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

/** A word's short form, or the word. */
export function shortWord(word: string): string {
	return SHORT_WORDS.get(word.toLowerCase()) ?? word;
}
