// What scripts/qualify.mjs writes and scripts/check-qualification.mjs reads:
// the stage order, the record's schema number, and the canonical JSON form
// the archive stage compares manifest.json by. One module, so the checker
// holds a record to the very stage list the qualification ran against.
// Builtins only.

/** Every stage of a qualification, in the order a clean clone runs them. */
export const STAGE_IDS = Object.freeze(["prerequisites", "lint", "typecheck", "build:native", "toolchain", "build", "native-identity", "bundle", "unit", "native", "pack", "archive", "abi", "recovery", "native-gate", "cli-validate", "copy", "tree"]);

/** The record layout version: 1 adds schema, selected, complete, argv, a
 * logSha256 per stage, releaseEligible, manifest.json's canonicalSha256 and
 * the copy of a vendored native manifest to the fields earlier records
 * carry. */
export const RECORD_SCHEMA = 1;

/** JSON text with object keys sorted, so two serializations of the same
 * value compare equal: what the Elgato CLI may change about manifest.json
 * (it re-serializes it and drops the trailing newline). */
export function canonicalJson(text) {
	const sort = (v) => (Array.isArray(v) ? v.map(sort) : v && typeof v === "object" ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, sort(v[k])])) : v);
	return JSON.stringify(sort(JSON.parse(text)));
}

/** Whether a stage selection is every stage, in order. */
export function isCompleteSelection(selected) {
	return selected.length === STAGE_IDS.length && selected.every((id, index) => id === STAGE_IDS[index]);
}
