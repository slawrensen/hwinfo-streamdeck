// The qualification checker (scripts/check-qualification.mjs) against
// synthetic evidence. Every fixture starts from one honestly complete record
// (every stage once, PASS, in order, logs hashed, ABI and recovery lines in
// their logs, the archive's members, a vendored native manifest) over an
// archive built from the packaging fixture, and each case is wrong in
// exactly one way. The expected hashes come from the bytes the fixture
// writes, never from the checker.
//
// Synthetic fixtures only test the checker: they qualify nothing, and no
// real release may cite them.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, before, describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { checkQualification } from "../scripts/check-qualification.mjs";
import { PLUGIN_ROOT } from "../scripts/lib/pack-contract.mjs";
import { archiveEntries, FIXTURE_VERSION, makeStaging } from "../scripts/lib/pack-fixture.mjs";
import { buildPe } from "../scripts/lib/pe-fixture.mjs";
import { writeZip } from "../scripts/lib/zip.mjs";

const ROOT = fileURLToPath(new URL("../", import.meta.url));
const SCRIPT = path.join(ROOT, "scripts", "check-qualification.mjs");
// The stage order is restated here, not imported: a record must name these.
const STAGES = ["prerequisites", "lint", "typecheck", "build:native", "toolchain", "build", "native-identity", "bundle", "unit", "native", "pack", "archive", "abi", "recovery", "native-gate", "cli-validate", "copy", "tree"];
const SHA = "0123456789abcdef0123456789abcdef01234567";
const OTHER_SHA = "fedcba9876543210fedcba9876543210fedcba98";
const FINISHED = "2026-01-10T00:10:00.000Z";
const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");
const member = (rel) => `${PLUGIN_ROOT}/${rel}`;
/** Sorted-key JSON, written out here as the oracle for the canonical hash. */
const sortedJson = (value) => (Array.isArray(value) ? `[${value.map(sortedJson).join(",")}]` : value !== null && typeof value === "object" ? `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${sortedJson(value[key])}`).join(",")}}` : JSON.stringify(value));
const logName = (id) => `${String(STAGES.indexOf(id) + 1).padStart(2, "0")}-${id.replace(/[^a-z-]/g, "-")}.log`;

let staging;
before(() => { staging = makeStaging("hwinfo-check-qualification-staging-"); });
after(() => fs.rmSync(staging, { recursive: true, force: true }));

/**
 * One fixture: a record directory and a candidate archive.
 * `record(record, dir)` edits the record before it is written,
 * `candidate(entries)` returns the candidate's entries (default: the
 * qualified archive itself), `files(dir)` edits the record directory last.
 */
function fixture(t, edits = {}) {
	const root = fs.mkdtempSync(path.join(os.tmpdir(), "hwinfo-check-qualification-"));
	t.after(() => fs.rmSync(root, { recursive: true, force: true }));
	const recordDir = path.join(root, "record");
	fs.mkdirSync(recordDir);
	const qualified = archiveEntries(staging);
	const qualifiedArchive = writeZip(qualified);
	const memberSha = (entries, rel) => sha256(entries.find((entry) => entry.name === member(rel)).data);
	const hwsm = memberSha(qualified, "bin/hwsm.node");
	const pluginJs = memberSha(qualified, "bin/plugin.js");
	const extracted = path.join(root, "release", "qualification", "extracted", PLUGIN_ROOT);
	const abiLine = `ABI-CHECK PASS node=v20.20.0 napi=10 modules=115 addon=sha256:${hwsm.slice(0, 16)}… protocol=1 native=1.1.0 sourceId=9a59578e9b066121`;
	const recoveryLines = [["bin/plugin.js", pluginJs], ["bin/hwsm.node", hwsm]].map(([rel, sha]) => `PLUGIN BYTES ${JSON.stringify({ dir: extracted, member: rel, sha256: sha })}`);
	const logText = { abi: `${abiLine}\n`, recovery: `${recoveryLines.join("\n")}\nPASS  every poller state\n` };
	const stages = STAGES.map((id) => {
		const text = logText[id] ?? `${id}: synthetic log\n`;
		fs.writeFileSync(path.join(recordDir, logName(id)), text);
		return { id, status: "PASS", seconds: 1, log: logName(id), logSha256: sha256(Buffer.from(text)) };
	});
	const nativeManifest = Buffer.from(JSON.stringify({ manifestVersion: 2, sha256: hwsm, binaries: [{ file: "hwsm.node", sha256: hwsm, unsignedSha256: hwsm, signature: null }] }, null, "\t"));
	fs.writeFileSync(path.join(recordDir, "release-native-manifest.json"), nativeManifest);
	const record = {
		schema: 2,
		version: FIXTURE_VERSION,
		sourceSha: SHA,
		dirtyBefore: [],
		attributable: true,
		startedAt: "2026-11-14T00:00:00.000Z",
		node: "v20.20.0",
		os: "win32 synthetic",
		tools: {},
		note: "synthetic fixture",
		selected: [...STAGES],
		complete: true,
		argv: ["--native", "release-files", "--native-manifest", "release-files/release-native-manifest.json"],
		stages,
		artifact: { path: "release/com.lawrensen.hwinfo.streamDeckPlugin", bytes: qualifiedArchive.length, sha256: sha256(qualifiedArchive) },
		payload: null,
		members: qualified.map((entry) => ({ name: entry.name, bytes: entry.data.length, sha256: sha256(entry.data), ...(entry.name === member("manifest.json") ? { canonicalSha256: sha256(sortedJson(JSON.parse(entry.data.toString("utf8")))) } : {}) })).sort((a, b) => a.name.localeCompare(b.name)),
		toolchain: null,
		native: { source: "vendored", manifest: "release-files/release-native-manifest.json", binaries: { "hwsm.node": { sha256: hwsm, unsignedSha256: hwsm, signed: false, signer: null } }, manifestCopy: "release-native-manifest.json", manifestSha256: sha256(nativeManifest) },
		bundle: null,
		abi: [abiLine],
		recovery: recoveryLines,
		finishedAt: FINISHED,
		verdict: "PASS",
		softwareQualified: true
	};
	edits.record?.(record, recordDir);
	fs.writeFileSync(path.join(recordDir, "record.json"), `${JSON.stringify(record, null, "\t")}\n`);
	const candidateEntries = edits.candidate ? edits.candidate(qualified.map((entry) => ({ ...entry }))) : qualified;
	const packed = edits.candidate ? writeZip(candidateEntries) : qualifiedArchive;
	// `bytes(buffer)` damages the container itself, after packing.
	const candidateBytes = edits.bytes ? edits.bytes(Buffer.from(packed)) : packed;
	const candidate = path.join(root, "candidate.streamDeckPlugin");
	fs.writeFileSync(candidate, candidateBytes);
	edits.files?.(recordDir);
	return {
		root,
		recordDir,
		candidate,
		candidateSha: sha256(candidateBytes),
		hwsmSha: hwsm,
		qualifiedSha: sha256(qualifiedArchive),
		check: (options = {}) => checkQualification({ recordDir, candidate, sha: SHA, ...options })
	};
}

/** Asserts a rejection that carries a reason with `code` matching `pattern`. */
function rejects(result, code, pattern) {
	assert.equal(result.outcome, "REJECTED", JSON.stringify(result, null, 1));
	const hit = result.reasons.filter((reason) => reason.startsWith(`[${code}] `));
	assert.ok(hit.some((reason) => pattern.test(reason)), `no [${code}] reason matching ${pattern}:\n${result.reasons.join("\n")}`);
}

describe("an honest complete qualification", () => {
	it("accepts the very file the record qualified", (t) => {
		const f = fixture(t);
		const result = f.check();
		assert.equal(result.outcome, "SOFTWARE_QUALIFIED", JSON.stringify(result, null, 1));
		assert.deepEqual(result.reasons, []);
		assert.ok(result.facts.includes(`container: the very file the record qualified (${f.candidateSha})`), result.facts.join("\n"));
		assert.ok(result.facts.some((fact) => fact === "members: 53 of 53 equal to the record"), result.facts.join("\n"));
	});

	it("accepts a repack with identical members, and says it is a repack", (t) => {
		// The release workflow's own pack: the same members in a container of
		// its own (here stored instead of deflated, so the bytes differ).
		const f = fixture(t, { candidate: (entries) => entries.map((entry) => ({ ...entry, method: 0 })) });
		assert.notEqual(f.candidateSha, f.qualifiedSha);
		const result = f.check();
		assert.equal(result.outcome, "SOFTWARE_QUALIFIED", JSON.stringify(result, null, 1));
		assert.ok(result.facts.includes(`container: a repack with identical members (the record qualified ${f.qualifiedSha}; this file is ${f.candidateSha})`), result.facts.join("\n"));
	});

	it("compares manifest.json as canonical JSON, as the archive stage does", (t) => {
		const f = fixture(t, { candidate: (entries) => entries.map((entry) => entry.name === member("manifest.json") ? { ...entry, data: Buffer.from(`${JSON.stringify(JSON.parse(entry.data.toString("utf8")), null, 2)}\n`) } : entry) });
		const result = f.check();
		assert.equal(result.outcome, "SOFTWARE_QUALIFIED", JSON.stringify(result, null, 1));
		assert.ok(result.facts.some((fact) => /manifest\.json equal as canonical JSON/.test(fact)), result.facts.join("\n"));
	});
});

describe("the record", () => {
	it("rejects an omitted mandatory stage", (t) => {
		const result = fixture(t, { record: (r) => { r.stages = r.stages.filter((s) => s.id !== "copy"); } }).check();
		rejects(result, "stage-missing", /stage copy is not in the record/);
	});

	it("rejects a successful subset, whose own verdict is PASS", (t) => {
		const ran = ["pack", "archive", "abi", "recovery", "tree"];
		const result = fixture(t, { record: (r) => {
			r.selected = ran;
			r.complete = false;
			r.softwareQualified = false;
			r.stages = r.stages.map((s) => (ran.includes(s.id) ? s : { id: s.id, status: "SKIPPED", reason: "not selected" }));
		} }).check();
		rejects(result, "subset", /selected 5 of 18 stages \(pack, archive, abi, recovery, tree\)/);
		rejects(result, "stage-not-pass", /stage lint is SKIPPED \(not selected\)/);
		rejects(result, "qualified", /software qualification is not complete/);
		assert.ok(!result.reasons.some((reason) => reason.startsWith("[verdict]")), "the subset's verdict is PASS; that is not enough");
	});

	it("editing a subset record's flags does not make it complete", (t) => {
		const result = fixture(t, { record: (r) => {
			r.stages = r.stages.map((s) => (s.id === "unit" ? { id: "unit", status: "SKIPPED", reason: "not selected" } : s));
		} }).check();
		rejects(result, "stage-not-pass", /stage unit is SKIPPED/);
		const forged = fixture(t, { record: (r) => {
			r.stages = r.stages.map((s) => (s.id === "unit" ? { id: "unit", status: "PASS", seconds: 0 } : s));
		} }).check();
		rejects(forged, "log-missing", /stage unit names no log file/);
	});

	it("rejects a duplicate stage and a conflicting one", (t) => {
		const twice = fixture(t, { record: (r) => { r.stages.splice(9, 0, { ...r.stages.find((s) => s.id === "unit") }); } }).check();
		rejects(twice, "stage-duplicate", /stage unit is listed 2 times \(PASS, PASS\)/);
		const conflict = fixture(t, { record: (r) => { r.stages.push({ id: "abi", status: "FAIL", seconds: 1, log: "13-abi.log", logSha256: r.stages.find((s) => s.id === "abi").logSha256 }); } }).check();
		rejects(conflict, "stage-duplicate", /stage abi is listed 2 times \(PASS, FAIL\)/);
	});

	it("rejects an unknown stage and stages out of order", (t) => {
		rejects(fixture(t, { record: (r) => { r.stages.push({ id: "smoke", status: "PASS" }); } }).check(), "stage-unknown", /"smoke"/);
		rejects(fixture(t, { record: (r) => { [r.stages[1], r.stages[2]] = [r.stages[2], r.stages[1]]; } }).check(), "stage-order", /out of order: prerequisites, typecheck, lint/);
	});

	it("rejects a record of another commit, and a dirty tree", (t) => {
		const f = fixture(t);
		rejects(f.check({ sha: OTHER_SHA }), "source", new RegExp(`qualified ${SHA}, not ${OTHER_SHA}`));
		const dirty = fixture(t, { record: (r) => { r.dirtyBefore = [" M src/plugin.ts"]; r.attributable = false; r.softwareQualified = false; } }).check();
		rejects(dirty, "dirty", /not clean before the run \(1 changed paths\)/);
	});

	it("rejects an unsupported schema, and a record from before schemas", (t) => {
		const two = fixture(t, { record: (r) => { r.schema = 3; } }).check();
		rejects(two, "schema", /record schema 3 is not supported/);
		assert.equal(two.reasons.length, 1, "another layout is not read field by field");
		const none = fixture(t, { record: (r) => { delete r.schema; } }).check();
		rejects(none, "schema", /carries no schema number/);
	});

	it("a record that says releaseEligible (schema 1, from before the rename) is refused with that one reason, and a complete qualification is called that", (t) => {
		const old = fixture(t, { record: (r) => { r.schema = 1; delete r.softwareQualified; r.releaseEligible = true; } }).check();
		rejects(old, "schema", /record schema 1 is not supported; this checker reads schema 2/);
		assert.equal(old.reasons.length, 1, "a record from before the rename is refused on its schema alone");
		const notComplete = fixture(t, { record: (r) => { r.softwareQualified = false; } }).check();
		rejects(notComplete, "qualified", /the record says its software qualification is not complete/);
	});

	it("rejects a missing stage log, an altered one, and one without a recorded hash", (t) => {
		rejects(fixture(t, { files: (dir) => fs.rmSync(path.join(dir, "09-unit.log")) }).check(), "log-missing", /stage unit's log 09-unit\.log is not in the record directory/);
		rejects(fixture(t, { files: (dir) => fs.appendFileSync(path.join(dir, "09-unit.log"), "one more line\n") }).check(), "log-hash", /stage unit's log 09-unit\.log is [0-9a-f]{12}, the record says [0-9a-f]{12}: changed after the run/);
		rejects(fixture(t, { record: (r) => { delete r.stages.find((s) => s.id === "native").logSha256; } }).check(), "log-hash", /stage native records no sha256 for its log/);
		rejects(fixture(t, { record: (r) => { r.stages.find((s) => s.id === "lint").log = "../outside.log"; } }).check(), "log-missing", /stage lint names no log file in the record directory/);
	});

	it("rejects missing ABI and recovery evidence, and evidence for other bytes", (t) => {
		rejects(fixture(t, { record: (r) => { r.abi = []; } }).check(), "evidence-abi", /0 ABI evidence lines/);
		rejects(fixture(t, { files: (dir) => fs.writeFileSync(path.join(dir, "13-abi.log"), "") , record: (r) => { r.stages.find((s) => s.id === "abi").logSha256 = sha256(Buffer.from("")); } }).check(), "evidence-abi", /not in the abi stage's log/);
		rejects(fixture(t, { record: (r) => { r.abi = [r.abi[0].replace(/addon=sha256:[0-9a-f]{16}/, "addon=sha256:0000000000000000")]; } }).check(), "evidence-abi", /names addon 0000000000000000, not the qualified bin\/hwsm\.node/);
		rejects(fixture(t, { record: (r) => { r.recovery = r.recovery.slice(0, 1); } }).check(), "evidence-recovery", /0 PLUGIN BYTES lines for bin\/hwsm\.node/);
		rejects(fixture(t, { record: (r) => { r.recovery = r.recovery.map((line) => line.replace(/"dir":"[^"]*"/, "\"dir\":\"C:/Users/someone/git/hwinfo-streamdeck/com.lawrensen.hwinfo.sdPlugin\"")); } }).check(), "evidence-recovery", /recovery drove C:\/Users\/someone\/git\/hwinfo-streamdeck\/com\.lawrensen\.hwinfo\.sdPlugin, not the record's extracted/);
	});

	it("rejects a run whose copy stage was UNAVAILABLE, and a failed stage", (t) => {
		const unavailable = fixture(t, { record: (r) => {
			Object.assign(r.stages.find((s) => s.id === "copy"), { status: "UNAVAILABLE", missing: "private release docs" });
			r.verdict = "UNAVAILABLE";
			r.softwareQualified = false;
		} }).check();
		rejects(unavailable, "stage-not-pass", /stage copy is UNAVAILABLE \(private release docs missing\)/);
		rejects(unavailable, "verdict", /verdict is UNAVAILABLE/);
		const failed = fixture(t, { record: (r) => { r.stages.find((s) => s.id === "recovery").status = "FAIL"; r.verdict = "FAIL"; r.softwareQualified = false; } }).check();
		rejects(failed, "stage-not-pass", /stage recovery is FAIL/);
	});

	it("rejects a record without the archive's members once, and one that lacks a member", (t) => {
		const none = fixture(t, { record: (r) => { r.members = []; } }).check();
		rejects(none, "record-members", /lists no archive members: its archive stage did not run or did not pass/);
		assert.equal(none.reasons.filter((reason) => reason.startsWith("[record-members]")).length, 1);
		rejects(fixture(t, { record: (r) => { r.members = r.members.filter((m) => m.name !== member("themes.json")); } }).check(), "record-members", /has no member com\.lawrensen\.hwinfo\.sdPlugin\/themes\.json/);
	});

	it("rejects a record of another version than the candidate's manifest", (t) => {
		rejects(fixture(t, { record: (r) => { r.version = "9.9.8"; } }).check(), "version", /manifest says 9\.9\.9\.0, the record qualified 9\.9\.8/);
	});

	it("recovery evidence must name the qualified members, and stand in its log", (t) => {
		// The record line and the log line both name other bytes for
		// bin/plugin.js (the log rehashed), so only the byte rule can refuse it.
		const otherBytes = fixture(t, { record: (r, dir) => {
			const swap = (line) => (line.includes("\"member\":\"bin/plugin.js\"") ? line.replace(/"sha256":"[0-9a-f]{64}"/, `"sha256":"${"a".repeat(64)}"`) : line);
			r.recovery = r.recovery.map(swap);
			const file = path.join(dir, logName("recovery"));
			fs.writeFileSync(file, fs.readFileSync(file, "utf8").split("\n").map(swap).join("\n"));
			r.stages.find((s) => s.id === "recovery").logSha256 = sha256(fs.readFileSync(file));
		} }).check();
		rejects(otherBytes, "evidence-recovery", /recovery drove bin\/plugin\.js aaaaaaaaaaaa, not the qualified [0-9a-f]{12}/);
		const notInLog = fixture(t, { record: (r, dir) => {
			const file = path.join(dir, logName("recovery"));
			fs.writeFileSync(file, fs.readFileSync(file, "utf8").split("\n").filter((line) => !line.includes("\"member\":\"bin/hwsm.node\"")).join("\n"));
			r.stages.find((s) => s.id === "recovery").logSha256 = sha256(fs.readFileSync(file));
		} }).check();
		rejects(notInLog, "evidence-recovery", /the PLUGIN BYTES line for bin\/hwsm\.node is not in the recovery stage's log/);
	});

	it("rejects a record whose own inventory is wrong: a member outside the contract, one listed twice, no canonical manifest hash", (t) => {
		rejects(fixture(t, { record: (r) => { r.members.push({ name: member("bin/hwsm.pdb"), bytes: 3, sha256: "e".repeat(64) }); } }).check(), "record-members", /lists com\.lawrensen\.hwinfo\.sdPlugin\/bin\/hwsm\.pdb, which the shipping contract does not/);
		rejects(fixture(t, { record: (r) => { r.members.push({ ...r.members.find((m) => m.name === member("en.json")) }); } }).check(), "record-members", /lists com\.lawrensen\.hwinfo\.sdPlugin\/en\.json twice/);
		rejects(fixture(t, { record: (r) => { delete r.members.find((m) => m.name === member("manifest.json")).canonicalSha256; } }).check(), "record-members", /no canonical sha256 for manifest\.json/);
	});

	it("rejects a record that does not say which native bytes it qualified, or whose archive member is not its native identity", (t) => {
		rejects(fixture(t, { record: (r) => { r.native.source = "unknown"; } }).check(), "native", /does not say which native bytes it qualified/);
		rejects(fixture(t, { record: (r) => { r.native.binaries["hwsm.node"].sha256 = "f".repeat(64); } }).check(), "native", /the record's archive member bin\/hwsm\.node \([0-9a-f]{12}\) is not its native identity \(ffffffffffff\)/);
	});

	it("rejects a record without a finish time", (t) => {
		rejects(fixture(t, { record: (r) => { delete r.finishedAt; } }).check(), "record", /no finishedAt time/);
	});
});

describe("the candidate's members", () => {
	it("rejects a repack with one changed member", (t) => {
		const f = fixture(t, { candidate: (entries) => entries.map((entry) => entry.name === member("ui/pi.css") ? { ...entry, data: Buffer.from("body { color: red; }\n") } : entry) });
		rejects(f.check(), "member", /com\.lawrensen\.hwinfo\.sdPlugin\/ui\/pi\.css is [0-9a-f]{12}, the record qualified [0-9a-f]{12}/);
	});

	it("rejects a missing, an extra and a twice-listed member", (t) => {
		rejects(fixture(t, { candidate: (entries) => entries.filter((entry) => entry.name !== member("themes.json")) }).check(), "inventory", /lacks com\.lawrensen\.hwinfo\.sdPlugin\/themes\.json/);
		rejects(fixture(t, { candidate: (entries) => [...entries, { name: member("bin/hwsm.pdb"), data: Buffer.from("pdb") }] }).check(), "inventory", /carries com\.lawrensen\.hwinfo\.sdPlugin\/bin\/hwsm\.pdb, which the shipping contract does not list/);
		rejects(fixture(t, { candidate: (entries) => [...entries, entries.find((entry) => entry.name === member("en.json"))] }).check(), "inventory", /lists com\.lawrensen\.hwinfo\.sdPlugin\/en\.json twice/);
	});

	it("rejects a manifest that differs beyond formatting", (t) => {
		const f = fixture(t, { candidate: (entries) => entries.map((entry) => {
			if (entry.name !== member("manifest.json")) return entry;
			const manifest = JSON.parse(entry.data.toString("utf8"));
			manifest.Description = `${manifest.Description} changed`;
			return { ...entry, data: Buffer.from(JSON.stringify(manifest, null, "\t")) };
		}) });
		rejects(f.check(), "member", /manifest\.json is [0-9a-f]{12}, the record qualified/);
	});

	it("rejects a modified native file against the record, its native identity and its manifest", (t) => {
		const f = fixture(t, { candidate: (entries) => entries.map((entry) => entry.name === member("bin/hwsm.node") ? { ...entry, data: buildPe({ pdb: "hwsm.pdb", code: Buffer.from("another hwsm build") }) } : entry) });
		const result = f.check();
		rejects(result, "member", /bin\/hwsm\.node is [0-9a-f]{12}, the record qualified/);
		rejects(result, "native", /the candidate's bin\/hwsm\.node is [0-9a-f]{12}, the native identity stage recorded/);
		rejects(result, "native-manifest", /the candidate's bin\/hwsm\.node is [0-9a-f]{12}, release-native-manifest\.json records/);
	});

	it("rejects a vendored record whose native manifest copy is missing, altered or for other bytes", (t) => {
		rejects(fixture(t, { files: (dir) => fs.rmSync(path.join(dir, "release-native-manifest.json")) }).check(), "native-manifest", /not in the record directory/);
		rejects(fixture(t, { files: (dir) => fs.appendFileSync(path.join(dir, "release-native-manifest.json"), " ") }).check(), "native-manifest", /release-native-manifest\.json is [0-9a-f]{12}, the record says/);
		const other = Buffer.from(JSON.stringify({ manifestVersion: 2, binaries: [{ file: "hwsm.node", sha256: "a".repeat(64) }] }));
		rejects(fixture(t, { record: (r, dir) => { fs.writeFileSync(path.join(dir, "release-native-manifest.json"), other); r.native.manifestSha256 = sha256(other); } }).check(), "native-manifest", /release-native-manifest\.json records aaaaaaaaaaaa/);
	});

	it("refuses a container that is not one this project ships: trailing bytes, ZIP64, more than one disk", (t) => {
		const eocdAt = (bytes) => bytes.length - 22;
		rejects(fixture(t, { bytes: (bytes) => Buffer.concat([bytes, Buffer.alloc(16, 0x41)]) }).check(), "candidate", /bytes follow the end-of-central-directory record/);
		rejects(fixture(t, { bytes: (bytes) => { bytes.writeUInt16LE(1, eocdAt(bytes) + 4); return bytes; } }).check(), "candidate", /multi-disk archives are not accepted/);
		rejects(fixture(t, { bytes: (bytes) => {
			// A ZIP64 end-of-central-directory locator right before the end record.
			const locator = Buffer.alloc(20);
			locator.writeUInt32LE(0x07064b50, 0);
			return Buffer.concat([bytes.subarray(0, eocdAt(bytes)), locator, bytes.subarray(eocdAt(bytes))]);
		} }).check(), "candidate", /ZIP64 archives are not accepted/);
	});

	it("when the record says signed, the signer must be the one --signer names", (t) => {
		const signedBy = (subject) => (r) => { Object.assign(r.native.binaries["hwsm.node"], { signed: true, signer: subject }); };
		rejects(fixture(t, { record: signedBy("CN=Someone Else") }).check({ signer: "CN=Stephen Lawrensen" }), "signer", /hwsm\.node is signed by CN=Someone Else, not CN=Stephen Lawrensen/);
		rejects(fixture(t, { record: signedBy("CN=Stephen Lawrensen") }).check(), "signer", /name the expected signer with --signer/);
		rejects(fixture(t).check({ signer: "CN=Stephen Lawrensen" }), "signer", /--signer requires a signed hwsm\.node; the record's is unsigned/);
		assert.equal(fixture(t, { record: signedBy("CN=Stephen Lawrensen") }).check({ signer: "CN=Stephen Lawrensen" }).outcome, "SOFTWARE_QUALIFIED");
	});
});

describe("the command", () => {
	const cli = (...args) => spawnSync(process.execPath, [SCRIPT, ...args], { cwd: ROOT, encoding: "utf8" });

	it("exits 0 and 1 for qualified and rejected, never calls a file release eligible, and always says what it cannot prove", (t) => {
		const f = fixture(t);
		const qualified = cli("--record", f.recordDir, "--candidate", f.candidate, "--sha", SHA);
		assert.equal(qualified.status, 0, qualified.stdout + qualified.stderr);
		assert.match(qualified.stdout, /^QUALIFICATION CHECK: SOFTWARE_QUALIFIED$/m);
		assert.ok(qualified.stdout.includes(`sha256 ${f.candidateSha}`), "the report prints the file's sha256, which its manual scan and the validation are held to");
		assert.ok(qualified.stdout.includes(`native member bin/hwsm.node: sha256 ${f.hwsmSha}`), "and each native member's sha256, for that member's own scan");
		assert.match(qualified.stdout, /cannot prove that the logged commands ran, or ran honestly/);
		assert.match(qualified.stdout, /It reads an archive by its central directory: bytes that no directory entry points to are not examined/);
		assert.match(qualified.stdout, /It does not decide release eligibility: the VirusTotal reanalyses .* and the owner's validation of that file, are done by hand\./);
		assert.doesNotMatch(qualified.stdout, /RELEASE_ELIGIBLE|release eligible/i);
		const rejected = cli("--record", f.recordDir, "--candidate", f.candidate, "--sha", OTHER_SHA);
		assert.equal(rejected.status, 1, rejected.stdout + rejected.stderr);
		assert.match(rejected.stdout, /^QUALIFICATION CHECK: REJECTED$/m);
		assert.match(rejected.stdout, /\[source\]/);
		assert.match(rejected.stdout, /cannot prove/);
	});

	it("refuses a malformed command line, an approvals file included: it reads none", (t) => {
		const f = fixture(t);
		for (const args of [
			["--record", f.recordDir, "--candidate", f.candidate],
			["--record", f.recordDir, "--candidate", f.candidate, "--sha", SHA.slice(0, 8)],
			["--record", f.recordDir, "--candidate", f.candidate, "--sha", SHA, "--skip", "lint"],
			["--record", f.recordDir, "--candidate", f.candidate, "--sha", SHA, "--approvals", path.join(f.root, "approvals.json")],
			["--record", f.recordDir, "--candidate", f.candidate, "--sha", SHA, "--require", "defender-scan"]
		]) {
			const r = cli(...args);
			assert.equal(r.status, 3, `${args.join(" ")}\n${r.stdout}${r.stderr}`);
			assert.match(r.stderr, /usage: node scripts\/check-qualification\.mjs/);
		}
	});
});
