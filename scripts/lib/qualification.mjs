// What scripts/qualify.mjs writes and scripts/check-qualification.mjs reads:
// the stage order, the record's schema number, and the canonical JSON form
// the archive stage compares manifest.json by. One module, so the checker
// holds a record to the very stage list the qualification ran against.
// Builtins only.

/** Every stage of a qualification, in the order a clean clone runs them. */
export const STAGE_IDS = Object.freeze(["prerequisites", "lint", "typecheck", "build:native", "toolchain", "build", "native-identity", "bundle", "unit", "native", "pack", "archive", "abi", "recovery", "native-gate", "cli-validate", "copy", "tree"]);

/** The record layout version. 1 added schema, selected, complete, argv, a
 * logSha256 per stage, manifest.json's canonicalSha256 and the copy of a
 * vendored native manifest to the fields earlier records carry; 2 renames
 * its releaseEligible to softwareQualified, since a complete software
 * qualification is not release eligibility. Schema 1 only ever existed in
 * unreleased 1.8.1 rehearsal records, so no reader of it is kept: the
 * checker refuses one with that single reason. */
export const RECORD_SCHEMA = 2;

/** What scripts/check-qualification.mjs cannot prove, printed with every
 * outcome and carried on the record's page. */
export const CANNOT_PROVE = Object.freeze([
	"This check binds a candidate to a record by hashes. It cannot prove that the logged commands ran, or ran honestly:",
	"a record, its logs and their hashes can be fabricated together, and nothing here is signed.",
	"It guards against mistakes: a subset run, a stale or changed pack, a changed member.",
	"It reads an archive by its central directory: bytes that no directory entry points to are not examined, and manifest.json is compared as parsed JSON, where a key written twice keeps its last value.",
	"It does not decide release eligibility: the VirusTotal reanalyses of the file that ships and of its native members, and the owner's validation of that file, are done by hand."
]);

/** The record page's lines on what the record is (a software
 * qualification, complete or not) and what it is not (a release decision). */
export function qualificationStatement(qualified, reasons) {
	return [
		qualified ? "Software qualification complete: **yes** (every stage, in order, passed on a clean tree)." : `Software qualification complete: **no** (${reasons.join("; ")}).`,
		"Release eligibility is not decided by this record: `scripts/check-qualification.mjs` holds the file that ships to it, and the owner's validation and the VirusTotal reanalyses of that file are done by hand.",
		`What the checker prints with every result holds for this record too: ${CANNOT_PROVE.join(" ")}`
	];
}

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
