// Answers one question: is THIS archive the software THAT complete
// qualification of THAT commit covers?
//
//   node scripts/check-qualification.mjs --record <dir> --candidate <archive> --sha <commit> [--signer <subject>]
//
// <dir> is a scripts/qualify.mjs record directory (record.json and the
// stage logs beside it). The record must be schema 2 (scripts/lib/
// qualification.mjs), say softwareQualified, be a run of every stage in
// order, each listed exactly
// once and PASS, on a clean tree at <commit>, with every stage log present
// and hashing to the recorded value, and the ABI and recovery evidence
// lines in their logs naming the qualified native and plugin bytes.
//
// Software binding is per member, because the file that ships is the
// release workflow's own pack and its container bytes differ from any
// local pack (the packer writes timestamps): the candidate's members must
// be exactly the shipping contract (scripts/lib/pack-contract.mjs), each
// with the sha256 the record's archive stage saw (manifest.json compared as
// canonical JSON, as the archive stage compares it), and its native members
// must be the native identity stage's and, when the record says vendored,
// the native manifest copied into the record. The report says whether the
// candidate is the very file the record qualified or a repack with
// identical members. --signer <subject> means signing is required: the
// record's native binaries must be signed by exactly that subject, and a
// record that says signed needs it.
//
// It does not decide release eligibility. The VirusTotal reanalyses of the
// file that ships and of its native members, and the owner's own validation
// of that file, are done by hand: the report prints the sha256 of the
// candidate and of each native member to hold them to.
//
// Exit 0 SOFTWARE_QUALIFIED: the candidate's members are the ones the
// record qualified at that commit. Exit 1 REJECTED, with every reason.
// Exit 3: the command line itself is malformed. Read-only, builtins only.
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { NATIVE_MEMBERS, PLUGIN_ROOT, SHIPPED_MEMBERS } from "./lib/pack-contract.mjs";
import { CANNOT_PROVE, RECORD_SCHEMA, STAGE_IDS, canonicalJson, isCompleteSelection } from "./lib/qualification.mjs";
import { listZip, readZipEntry } from "./lib/zip.mjs";

const HEX64 = /^[0-9a-f]{64}$/;
const ISO_INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:\d{2})$/;
const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");
const short = (hex) => (typeof hex === "string" ? hex.slice(0, 12) : String(hex));
const instant = (text) => (typeof text === "string" && ISO_INSTANT.test(text) ? Date.parse(text) : Number.NaN);
const plainName = (name) => typeof name === "string" && name !== "" && name !== "." && name !== ".." && name === path.basename(name);

/**
 * Holds `candidate` (a path) to the record in `recordDir`.
 * Returns { outcome, reasons, facts }: `reasons` rejects.
 */
export function checkQualification({ recordDir, candidate, sha, signer = null }) {
	const reasons = [];
	const facts = [];
	const reject = (code, message) => reasons.push(`[${code}] ${message}`);
	const done = () => ({ outcome: reasons.length > 0 ? "REJECTED" : "SOFTWARE_QUALIFIED", reasons, facts });
	const manifestName = `${PLUGIN_ROOT}/manifest.json`;
	const expectedNames = SHIPPED_MEMBERS.map((rel) => `${PLUGIN_ROOT}/${rel}`);

	// The candidate: read first, so every outcome names the file it judged.
	let candidateBytes = null;
	try {
		candidateBytes = fs.readFileSync(candidate);
	} catch (err) {
		reject("candidate", `${candidate} cannot be read: ${err.message}`);
	}
	const candidateSha = candidateBytes === null ? null : sha256(candidateBytes);
	if (candidateBytes !== null) facts.push(`candidate ${candidate}: ${candidateBytes.length} bytes, sha256 ${candidateSha}`);
	const candidateMembers = new Map();
	if (candidateBytes !== null) {
		const { entries, problems } = listZip(candidateBytes);
		for (const problem of problems) reject("candidate", `not an archive this project ships: ${problem}`);
		const listed = new Set();
		const folded = new Map();
		for (const entry of entries) {
			const previous = folded.get(entry.name.toLowerCase());
			if (previous !== undefined) {
				reject("inventory", previous === entry.name ? `the candidate lists ${entry.name} twice` : `the candidate lists ${previous} and ${entry.name}, which collide on a case-insensitive file system`);
				continue;
			}
			folded.set(entry.name.toLowerCase(), entry.name);
			listed.add(entry.name);
			if (!expectedNames.includes(entry.name)) {
				reject("inventory", `the candidate carries ${entry.name}, which the shipping contract does not list`);
				continue;
			}
			try {
				candidateMembers.set(entry.name, readZipEntry(candidateBytes, entry));
			} catch (err) {
				reject("candidate", err.message);
			}
		}
		if (problems.length === 0) for (const name of expectedNames) if (!listed.has(name)) reject("inventory", `the candidate lacks ${name}`);
	}
	const candidateSha256Of = (name) => (candidateMembers.has(name) ? sha256(candidateMembers.get(name)) : null);

	// The record.
	let record;
	try {
		record = JSON.parse(fs.readFileSync(path.join(recordDir, "record.json"), "utf8"));
	} catch (err) {
		reject("record", `${path.join(recordDir, "record.json")} cannot be read as JSON: ${err.message}`);
		return done();
	}
	if (record === null || typeof record !== "object" || Array.isArray(record)) {
		reject("record", "record.json is not a qualification record");
		return done();
	}
	if (record.schema !== RECORD_SCHEMA) {
		// Another layout cannot be read field by field; this one reason decides.
		reject("schema", record.schema === undefined ? `the record carries no schema number (written before schema ${RECORD_SCHEMA}); qualify the candidate again` : `record schema ${JSON.stringify(record.schema)} is not supported; this checker reads schema ${RECORD_SCHEMA}`);
		return done();
	}
	facts.push(`record ${recordDir}: ${record.version} at ${record.sourceSha}, finished ${record.finishedAt}, verdict ${record.verdict}`);

	// Every stage exactly once, PASS, in order, from a run of every stage.
	const stages = Array.isArray(record.stages) ? record.stages : [];
	if (!Array.isArray(record.stages)) reject("stages", "the record lists no stages");
	const byId = new Map();
	for (const stage of stages) {
		const id = stage?.id;
		if (!STAGE_IDS.includes(id)) {
			reject("stage-unknown", `the record lists a stage this qualification does not have: ${JSON.stringify(id ?? null)}`);
			continue;
		}
		byId.set(id, [...(byId.get(id) ?? []), stage]);
	}
	for (const id of STAGE_IDS) {
		const listed = byId.get(id) ?? [];
		if (listed.length === 0) reject("stage-missing", `stage ${id} is not in the record`);
		else if (listed.length > 1) reject("stage-duplicate", `stage ${id} is listed ${listed.length} times (${listed.map((s) => s.status).join(", ")})`);
		else if (listed[0].status !== "PASS") reject("stage-not-pass", `stage ${id} is ${listed[0].status}${listed[0].reason ? ` (${listed[0].reason})` : ""}${listed[0].missing ? ` (${listed[0].missing} missing)` : ""}`);
	}
	const order = stages.map((stage) => stage?.id).filter((id) => STAGE_IDS.includes(id));
	if (STAGE_IDS.every((id) => (byId.get(id) ?? []).length === 1) && !isCompleteSelection(order)) reject("stage-order", `the stages are listed out of order: ${order.join(", ")}`);
	if (!(Array.isArray(record.selected) && isCompleteSelection(record.selected)) || record.complete !== true) {
		reject("subset", `the run selected ${Array.isArray(record.selected) ? `${record.selected.length} of ${STAGE_IDS.length} stages (${record.selected.join(", ")})` : "no stage list"} and calls itself ${record.complete === true ? "complete" : "not complete"}; only a run of every stage, in order, is a complete qualification`);
	}
	if (record.verdict !== "PASS") reject("verdict", `the record's verdict is ${record.verdict}`);
	if (record.softwareQualified !== true) reject("qualified", "the record says its software qualification is not complete");

	// The source.
	if (record.sourceSha !== sha) reject("source", `the record qualified ${record.sourceSha || "no commit"}, not ${sha}`);
	const dirty = Array.isArray(record.dirtyBefore) ? record.dirtyBefore : null;
	if (record.attributable !== true || dirty === null || dirty.length > 0) reject("dirty", `the tree was not clean before the run (${dirty === null ? "no record of it" : `${dirty.length} changed paths`}), so the record is not attributable to the commit alone`);
	if (Number.isNaN(instant(record.finishedAt))) reject("record", "the record has no finishedAt time");

	// Raw execution evidence: every stage's log beside the record, unaltered.
	const logs = new Map();
	for (const stage of stages) {
		// A skipped stage ran nothing and has no log; it is rejected above.
		if (!STAGE_IDS.includes(stage?.id) || (byId.get(stage.id) ?? []).length !== 1 || stage.status === "SKIPPED") continue;
		if (!plainName(stage.log)) {
			reject("log-missing", `stage ${stage.id} names no log file in the record directory`);
			continue;
		}
		const file = path.join(recordDir, stage.log);
		if (!fs.existsSync(file)) {
			reject("log-missing", `stage ${stage.id}'s log ${stage.log} is not in the record directory`);
			continue;
		}
		const bytes = fs.readFileSync(file);
		if (!HEX64.test(String(stage.logSha256))) reject("log-hash", `stage ${stage.id} records no sha256 for its log`);
		else if (sha256(bytes) !== stage.logSha256) reject("log-hash", `stage ${stage.id}'s log ${stage.log} is ${short(sha256(bytes))}, the record says ${short(stage.logSha256)}: changed after the run`);
		else logs.set(stage.id, bytes.toString("utf8").split(/\r?\n/));
	}

	// The record's own member inventory.
	const recordMembers = new Map();
	for (const member of Array.isArray(record.members) ? record.members : []) {
		if (typeof member?.name !== "string" || !HEX64.test(String(member.sha256))) {
			reject("record-members", `the record lists a member without a name or sha256: ${JSON.stringify(member)}`);
			continue;
		}
		if (recordMembers.has(member.name)) reject("record-members", `the record lists ${member.name} twice`);
		recordMembers.set(member.name, member);
	}
	if (recordMembers.size === 0) reject("record-members", "the record lists no archive members: its archive stage did not run or did not pass");
	else {
		for (const name of expectedNames) if (!recordMembers.has(name)) reject("record-members", `the record has no member ${name}`);
		for (const name of recordMembers.keys()) if (!expectedNames.includes(name)) reject("record-members", `the record lists ${name}, which the shipping contract does not`);
	}
	if (recordMembers.has(manifestName) && !HEX64.test(String(recordMembers.get(manifestName).canonicalSha256))) reject("record-members", "the record has no canonical sha256 for manifest.json");
	if (!HEX64.test(String(record.artifact?.sha256))) reject("record", "the record names no archive sha256");
	const qualifiedSha256Of = (rel) => recordMembers.get(`${PLUGIN_ROOT}/${rel}`)?.sha256 ?? null;

	// The ABI and recovery stages ran on those members.
	const abiLines = Array.isArray(record.abi) ? record.abi : [];
	if (abiLines.length !== 1 || typeof abiLines[0] !== "string" || !abiLines[0].startsWith("ABI-CHECK PASS ")) reject("evidence-abi", `the record carries ${abiLines.length} ABI evidence lines, not one ABI-CHECK PASS line`);
	else {
		if (logs.has("abi") && !logs.get("abi").includes(abiLines[0])) reject("evidence-abi", "the ABI-CHECK PASS line is not in the abi stage's log");
		const prefix = /addon=sha256:([0-9a-f]{16})/.exec(abiLines[0])?.[1] ?? null;
		const addon = qualifiedSha256Of("bin/hwsm.node");
		if (prefix === null || addon === null || !addon.startsWith(prefix)) reject("evidence-abi", `the ABI check names addon ${prefix ?? "(none)"}, not the qualified bin/hwsm.node ${short(addon)}`);
	}
	const recoveryLines = Array.isArray(record.recovery) ? record.recovery.filter((line) => typeof line === "string") : [];
	for (const rel of ["bin/plugin.js", "bin/hwsm.node"]) {
		const parsed = recoveryLines.map((line) => {
			try {
				return line.startsWith("PLUGIN BYTES ") ? { ...JSON.parse(line.slice("PLUGIN BYTES ".length)), line } : null;
			} catch {
				return null;
			}
		}).filter((entry) => entry !== null && entry.member === rel);
		if (parsed.length !== 1) {
			reject("evidence-recovery", `the record carries ${parsed.length} PLUGIN BYTES lines for ${rel}, not one`);
			continue;
		}
		const [{ line, dir, sha256: driven }] = parsed;
		if (typeof dir !== "string" || !dir.replaceAll("\\", "/").endsWith(`/extracted/${PLUGIN_ROOT}`)) reject("evidence-recovery", `recovery drove ${dir}, not the record's extracted ${PLUGIN_ROOT}`);
		if (driven !== qualifiedSha256Of(rel)) reject("evidence-recovery", `recovery drove ${rel} ${short(driven)}, not the qualified ${short(qualifiedSha256Of(rel))}`);
		if (logs.has("recovery") && !logs.get("recovery").includes(line)) reject("evidence-recovery", `the PLUGIN BYTES line for ${rel} is not in the recovery stage's log`);
	}

	// The candidate's members are the qualified ones.
	let equal = 0;
	let formattingOnly = false;
	for (const name of expectedNames) {
		const data = candidateMembers.get(name);
		const qualified = recordMembers.get(name);
		if (data === undefined || qualified === undefined) continue;
		const got = sha256(data);
		if (got === qualified.sha256) {
			equal += 1;
			continue;
		}
		if (name === manifestName) {
			let canonical;
			try {
				canonical = sha256(canonicalJson(data.toString("utf8")));
			} catch (err) {
				reject("member", `manifest.json in the candidate is not JSON: ${err.message}`);
				continue;
			}
			if (canonical === qualified.canonicalSha256) {
				equal += 1;
				formattingOnly = true;
				continue;
			}
		}
		reject("member", `${name} is ${short(got)}, the record qualified ${short(qualified.sha256)}`);
	}
	if (candidateMembers.size > 0) facts.push(`members: ${equal} of ${expectedNames.length} equal to the record${formattingOnly ? " (manifest.json equal as canonical JSON, its bytes formatted differently)" : ""}`);
	const manifestData = candidateMembers.get(manifestName);
	if (manifestData !== undefined) {
		let version = null;
		try {
			version = String(JSON.parse(manifestData.toString("utf8")).Version ?? "");
		} catch {
			// Reported as a member difference above.
		}
		if (version !== null && version.split(".").slice(0, 3).join(".") !== record.version) reject("version", `the candidate's manifest says ${version}, the record qualified ${record.version}`);
	}

	// The native members are the native identity stage's, and the manifest's.
	const binaries = record.native?.binaries;
	for (const rel of NATIVE_MEMBERS) {
		const file = rel.slice("bin/".length);
		const identity = binaries?.[file];
		const got = candidateSha256Of(`${PLUGIN_ROOT}/${rel}`);
		if (got !== null) facts.push(`native member ${rel}: sha256 ${got}`);
		if (!HEX64.test(String(identity?.sha256))) {
			reject("native", `the record's native identity names no sha256 for ${file}`);
			continue;
		}
		if (got !== null && got !== identity.sha256) reject("native", `the candidate's ${rel} is ${short(got)}, the native identity stage recorded ${short(identity.sha256)}`);
		if (qualifiedSha256Of(rel) !== null && qualifiedSha256Of(rel) !== identity.sha256) reject("native", `the record's archive member ${rel} (${short(qualifiedSha256Of(rel))}) is not its native identity (${short(identity.sha256)})`);
		if (identity.signed === true) {
			if (signer === null) reject("signer", `the record says ${file} is signed by ${identity.signer ?? "an unrecorded signer"}; name the expected signer with --signer`);
			else if (identity.signer !== signer) reject("signer", `${file} is signed by ${identity.signer ?? "an unrecorded signer"}, not ${signer}`);
		} else if (signer !== null) reject("signer", `--signer requires a signed ${file}; the record's is ${identity.signed === false ? "unsigned" : "of unrecorded signature state"}`);
	}
	if (record.native?.source === "vendored") {
		const copy = record.native.manifestCopy;
		if (!plainName(copy) || !fs.existsSync(path.join(recordDir, copy))) reject("native-manifest", "the record says vendored, and the native manifest it was held to is not in the record directory");
		else {
			const bytes = fs.readFileSync(path.join(recordDir, copy));
			let manifest = null;
			if (sha256(bytes) !== record.native.manifestSha256) reject("native-manifest", `${copy} is ${short(sha256(bytes))}, the record says ${short(record.native.manifestSha256)}`);
			else {
				try {
					manifest = JSON.parse(bytes.toString("utf8").replace(/^\uFEFF/, ""));
				} catch (err) {
					reject("native-manifest", `${copy} is not JSON: ${err.message}`);
				}
			}
			for (const rel of manifest === null ? [] : NATIVE_MEMBERS) {
				const file = rel.slice("bin/".length);
				const entry = Array.isArray(manifest.binaries) ? manifest.binaries.find((binary) => binary?.file === file) : undefined;
				const got = candidateSha256Of(`${PLUGIN_ROOT}/${rel}`);
				if (entry === undefined) reject("native-manifest", `${copy} does not describe ${file}`);
				else if (got !== null && entry.sha256 !== got) reject("native-manifest", `the candidate's ${rel} is ${short(got)}, ${copy} records ${short(entry.sha256)}`);
			}
		}
		facts.push(`native binaries: the release's files, held to ${record.native.manifest} (copied as ${copy})`);
	} else if (record.native?.source === "local-build") facts.push("native binaries: a local build (the candidate's native members must still be those exact bytes)");
	else reject("native", "the record does not say which native bytes it qualified");

	const sameMembers = !reasons.some((reason) => /^\[(?:candidate|inventory|member|record-members)\]/.test(reason));
	if (sameMembers && candidateSha !== null && HEX64.test(String(record.artifact?.sha256))) {
		facts.push(candidateSha === record.artifact.sha256 ? `container: the very file the record qualified (${candidateSha})` : `container: a repack with identical members (the record qualified ${record.artifact.sha256}; this file is ${candidateSha})`);
	}
	return done();
}

/** The report a person reads. */
function renderReport(result) {
	const lines = [`QUALIFICATION CHECK: ${result.outcome}`, ...result.facts.map((fact) => `  ${fact}`)];
	if (result.reasons.length > 0) lines.push("  rejected because:", ...result.reasons.map((reason) => `    ${reason}`));
	lines.push("", ...CANNOT_PROVE);
	return `${lines.join("\n")}\n`;
}

const EXIT = Object.freeze({ SOFTWARE_QUALIFIED: 0, REJECTED: 1, USAGE: 3 });

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
	const usage = (message) => {
		console.error(`check-qualification: ${message}`);
		console.error("usage: node scripts/check-qualification.mjs --record <dir> --candidate <archive> --sha <commit> [--signer <subject>]");
		process.exit(EXIT.USAGE);
	};
	const args = process.argv.slice(2);
	const options = new Map();
	for (let i = 0; i < args.length; i += 2) {
		if (!["--record", "--candidate", "--sha", "--signer"].includes(args[i])) usage(`unknown argument ${JSON.stringify(args[i])}`);
		if (options.has(args[i])) usage(`${args[i]} is given twice`);
		if (args[i + 1] === undefined || args[i + 1].startsWith("--")) usage(`${args[i]} needs a value`);
		options.set(args[i], args[i + 1]);
	}
	for (const name of ["--record", "--candidate", "--sha"]) if (!options.has(name)) usage(`${name} is required`);
	const sha = options.get("--sha");
	if (!/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(sha)) usage("--sha must be the full commit id, lowercase hex");
	const result = checkQualification({ recordDir: path.resolve(options.get("--record")), candidate: path.resolve(options.get("--candidate")), sha, signer: options.get("--signer") ?? null });
	process.stdout.write(renderReport(result));
	process.exit(EXIT[result.outcome]);
}
