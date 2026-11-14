// The release gate's checker (scripts/check-qualification.mjs) against
// synthetic evidence. Every fixture starts from one honestly complete record
// (every stage once, PASS, in order, logs hashed, ABI and recovery lines in
// their logs, the archive's members, a vendored native manifest) over an
// archive built from the packaging fixture, with approvals naming that exact
// file, and each case is wrong in exactly one way. The expected hashes come
// from the bytes the fixture writes, never from the checker.
//
// Synthetic fixtures only test the checker: they qualify nothing and approve
// nothing, and no real release may cite them.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, before, describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { checkQualification, renderReport } from "../scripts/check-qualification.mjs";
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
// Every date lies in the past of any real clock this test runs under, so
// the command line (which checks against the real time) accepts AFTER; the
// function is handed NOW, the moment of the check.
const FINISHED = "2026-01-10T00:10:00.000Z";
const AFTER = "2026-01-11T09:00:00Z";
const BEFORE = "2026-01-09T09:00:00Z";
const NOW = "2026-01-12T00:00:00.000Z";
const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");
const member = (rel) => `${PLUGIN_ROOT}/${rel}`;
/** Sorted-key JSON, written out here as the oracle for the canonical hash. */
const sortedJson = (value) => (Array.isArray(value) ? `[${value.map(sortedJson).join(",")}]` : value !== null && typeof value === "object" ? `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${sortedJson(value[key])}`).join(",")}}` : JSON.stringify(value));
const logName = (id) => `${String(STAGES.indexOf(id) + 1).padStart(2, "0")}-${id.replace(/[^a-z-]/g, "-")}.log`;

let staging;
before(() => { staging = makeStaging("hwinfo-check-qualification-staging-"); });
after(() => fs.rmSync(staging, { recursive: true, force: true }));

/**
 * One fixture: a record directory, a candidate archive and an approvals
 * file. `record(record, dir)` edits the record before it is written,
 * `candidate(entries)` returns the candidate's entries (default: the
 * qualified archive itself), `approvals(list)` edits the approvals (which
 * by default name the final candidate's hashes), `files(dir)` edits the
 * record directory last.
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
	const candidateSha = sha256(candidateBytes);
	const candidateMemberSha = (rel) => {
		const found = candidateEntries.find((entry) => entry.name === member(rel));
		return found ? sha256(found.data) : null;
	};
	const approval = (id, extra = {}) => ({ id, sha256: candidateSha, status: "completed", identifier: `${id}-synthetic-1`, reviewer: "synthetic reviewer", disposition: id === "owner-validation" ? "approved" : "clean", completedAt: AFTER, ...extra });
	const approvals = [approval("owner-validation"), approval("virustotal-package"), approval("virustotal-member", { member: "bin/hwsm.node", memberSha256: candidateMemberSha("bin/hwsm.node") })];
	edits.approvals?.(approvals, { approval, candidateSha, memberSha: candidateMemberSha });
	const approvalsPath = path.join(root, "approvals.json");
	fs.writeFileSync(approvalsPath, JSON.stringify({ schema: 1, approvals }, null, "\t"));
	edits.files?.(recordDir);
	return {
		root,
		recordDir,
		candidate,
		candidateSha,
		approvalsPath,
		qualifiedSha: sha256(qualifiedArchive),
		check: (options = {}) => checkQualification({ recordDir, candidate, sha: SHA, approvals: approvalsPath, now: Date.parse(NOW), ...options })
	};
}

/** Asserts a rejection that carries a reason with `code` matching `pattern`. */
function rejects(result, code, pattern) {
	assert.equal(result.outcome, "REJECTED", JSON.stringify(result, null, 1));
	const hit = result.reasons.filter((reason) => reason.startsWith(`[${code}] `));
	assert.ok(hit.some((reason) => pattern.test(reason)), `no [${code}] reason matching ${pattern}:\n${result.reasons.join("\n")}`);
}

/** Asserts the software side holds and `label` is a missing approval matching `pattern`. */
function blocks(result, label, pattern) {
	assert.equal(result.outcome, "SOFTWARE_QUALIFIED_RELEASE_BLOCKED", JSON.stringify(result, null, 1));
	assert.deepEqual(result.reasons, []);
	const hit = result.missing.filter((line) => line.startsWith(`${label}: `));
	assert.ok(hit.some((line) => pattern.test(line)), `no missing ${label} matching ${pattern}:\n${result.missing.join("\n")}`);
}

describe("an honest complete qualification", () => {
	it("accepts the very file the record qualified, with its approvals", (t) => {
		const f = fixture(t);
		const result = f.check();
		assert.equal(result.outcome, "RELEASE_ELIGIBLE", JSON.stringify(result, null, 1));
		assert.deepEqual(result.reasons, []);
		assert.deepEqual(result.missing, []);
		assert.ok(result.facts.includes(`container: the very file the record qualified (${f.candidateSha})`), result.facts.join("\n"));
		assert.ok(result.facts.some((fact) => fact === "members: 53 of 53 equal to the record"), result.facts.join("\n"));
	});

	it("accepts a repack with identical members, and says it is a repack", (t) => {
		// The release workflow's own pack: the same members in a container of
		// its own (here stored instead of deflated, so the bytes differ).
		const f = fixture(t, { candidate: (entries) => entries.map((entry) => ({ ...entry, method: 0 })) });
		assert.notEqual(f.candidateSha, f.qualifiedSha);
		const result = f.check();
		assert.equal(result.outcome, "RELEASE_ELIGIBLE", JSON.stringify(result, null, 1));
		assert.ok(result.facts.includes(`container: a repack with identical members (the record qualified ${f.qualifiedSha}; this file is ${f.candidateSha})`), result.facts.join("\n"));
	});

	it("compares manifest.json as canonical JSON, as the archive stage does", (t) => {
		const f = fixture(t, { candidate: (entries) => entries.map((entry) => entry.name === member("manifest.json") ? { ...entry, data: Buffer.from(`${JSON.stringify(JSON.parse(entry.data.toString("utf8")), null, 2)}\n`) } : entry) });
		const result = f.check();
		assert.equal(result.outcome, "RELEASE_ELIGIBLE", JSON.stringify(result, null, 1));
		assert.ok(result.facts.some((fact) => /manifest\.json equal as canonical JSON/.test(fact)), result.facts.join("\n"));
	});

	it("without approvals it is software qualified and release blocked, each approval listed", (t) => {
		const f = fixture(t);
		const result = f.check({ approvals: null });
		assert.equal(result.outcome, "SOFTWARE_QUALIFIED_RELEASE_BLOCKED");
		assert.deepEqual(result.missing, ["owner-validation: no entry", "virustotal-package: no entry", "virustotal-member bin/hwsm.node: no entry"]);
	});
});

describe("the record", () => {
	it("R1: rejects an omitted mandatory stage", (t) => {
		const result = fixture(t, { record: (r) => { r.stages = r.stages.filter((s) => s.id !== "copy"); } }).check();
		rejects(result, "stage-missing", /stage copy is not in the record/);
	});

	it("R2: rejects a successful subset, whose own verdict is PASS", (t) => {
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

	it("R2: editing a subset record's flags does not make it complete", (t) => {
		const result = fixture(t, { record: (r) => {
			r.stages = r.stages.map((s) => (s.id === "unit" ? { id: "unit", status: "SKIPPED", reason: "not selected" } : s));
		} }).check();
		rejects(result, "stage-not-pass", /stage unit is SKIPPED/);
		const forged = fixture(t, { record: (r) => {
			r.stages = r.stages.map((s) => (s.id === "unit" ? { id: "unit", status: "PASS", seconds: 0 } : s));
		} }).check();
		rejects(forged, "log-missing", /stage unit names no log file/);
	});

	it("R3: rejects a duplicate stage and a conflicting one", (t) => {
		const twice = fixture(t, { record: (r) => { r.stages.splice(9, 0, { ...r.stages.find((s) => s.id === "unit") }); } }).check();
		rejects(twice, "stage-duplicate", /stage unit is listed 2 times \(PASS, PASS\)/);
		const conflict = fixture(t, { record: (r) => { r.stages.push({ id: "abi", status: "FAIL", seconds: 1, log: "13-abi.log", logSha256: r.stages.find((s) => s.id === "abi").logSha256 }); } }).check();
		rejects(conflict, "stage-duplicate", /stage abi is listed 2 times \(PASS, FAIL\)/);
	});

	it("rejects an unknown stage and stages out of order", (t) => {
		rejects(fixture(t, { record: (r) => { r.stages.push({ id: "smoke", status: "PASS" }); } }).check(), "stage-unknown", /"smoke"/);
		rejects(fixture(t, { record: (r) => { [r.stages[1], r.stages[2]] = [r.stages[2], r.stages[1]]; } }).check(), "stage-order", /out of order: prerequisites, typecheck, lint/);
	});

	it("R4: rejects a record of another commit, and a dirty tree", (t) => {
		const f = fixture(t);
		rejects(f.check({ sha: OTHER_SHA }), "source", new RegExp(`qualified ${SHA}, not ${OTHER_SHA}`));
		const dirty = fixture(t, { record: (r) => { r.dirtyBefore = [" M src/plugin.ts"]; r.attributable = false; r.softwareQualified = false; } }).check();
		rejects(dirty, "dirty", /not clean before the run \(1 changed paths\)/);
	});

	it("R8: rejects an unsupported schema, and a record from before schemas", (t) => {
		const two = fixture(t, { record: (r) => { r.schema = 3; } }).check();
		rejects(two, "schema", /record schema 3 is not supported/);
		assert.equal(two.reasons.length, 1, "another layout is not read field by field");
		const none = fixture(t, { record: (r) => { delete r.schema; } }).check();
		rejects(none, "schema", /carries no schema number/);
	});

	it("B3: a record that says releaseEligible (schema 1, from before the rename) is refused with that one reason, and a complete qualification is called that", (t) => {
		const old = fixture(t, { record: (r) => { r.schema = 1; delete r.softwareQualified; r.releaseEligible = true; } }).check();
		rejects(old, "schema", /record schema 1 is not supported; this checker reads schema 2/);
		assert.equal(old.reasons.length, 1, "B3: a record from before the rename is refused on its schema alone");
		const notComplete = fixture(t, { record: (r) => { r.softwareQualified = false; } }).check();
		rejects(notComplete, "qualified", /the record says its software qualification is not complete/);
	});

	it("R9: rejects a missing stage log, an altered one, and one without a recorded hash", (t) => {
		rejects(fixture(t, { files: (dir) => fs.rmSync(path.join(dir, "09-unit.log")) }).check(), "log-missing", /stage unit's log 09-unit\.log is not in the record directory/);
		rejects(fixture(t, { files: (dir) => fs.appendFileSync(path.join(dir, "09-unit.log"), "one more line\n") }).check(), "log-hash", /stage unit's log 09-unit\.log is [0-9a-f]{12}, the record says [0-9a-f]{12}: changed after the run/);
		rejects(fixture(t, { record: (r) => { delete r.stages.find((s) => s.id === "native").logSha256; } }).check(), "log-hash", /stage native records no sha256 for its log/);
		rejects(fixture(t, { record: (r) => { r.stages.find((s) => s.id === "lint").log = "../outside.log"; } }).check(), "log-missing", /stage lint names no log file in the record directory/);
	});

	it("R9: rejects missing ABI and recovery evidence, and evidence for other bytes", (t) => {
		rejects(fixture(t, { record: (r) => { r.abi = []; } }).check(), "evidence-abi", /0 ABI evidence lines/);
		rejects(fixture(t, { files: (dir) => fs.writeFileSync(path.join(dir, "13-abi.log"), "") , record: (r) => { r.stages.find((s) => s.id === "abi").logSha256 = sha256(Buffer.from("")); } }).check(), "evidence-abi", /not in the abi stage's log/);
		rejects(fixture(t, { record: (r) => { r.abi = [r.abi[0].replace(/addon=sha256:[0-9a-f]{16}/, "addon=sha256:0000000000000000")]; } }).check(), "evidence-abi", /names addon 0000000000000000, not the qualified bin\/hwsm\.node/);
		rejects(fixture(t, { record: (r) => { r.recovery = r.recovery.slice(0, 1); } }).check(), "evidence-recovery", /0 PLUGIN BYTES lines for bin\/hwsm\.node/);
		rejects(fixture(t, { record: (r) => { r.recovery = r.recovery.map((line) => line.replace(/"dir":"[^"]*"/, "\"dir\":\"C:/Users/someone/git/hwinfo-streamdeck/com.lawrensen.hwinfo.sdPlugin\"")); } }).check(), "evidence-recovery", /recovery drove C:\/Users\/someone\/git\/hwinfo-streamdeck\/com\.lawrensen\.hwinfo\.sdPlugin, not the record's extracted/);
	});

	it("R13: rejects a run whose copy stage was UNAVAILABLE, and a failed stage", (t) => {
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

	it("R9: recovery evidence must name the qualified members, and stand in its log", (t) => {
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

	it("rejects a record without a finish time, since no approval can be dated after it", (t) => {
		rejects(fixture(t, { record: (r) => { delete r.finishedAt; } }).check(), "record", /no finishedAt time/);
	});
});

describe("the candidate's members", () => {
	it("R6: rejects a repack with one changed member", (t) => {
		const f = fixture(t, { candidate: (entries) => entries.map((entry) => entry.name === member("ui/pi.css") ? { ...entry, data: Buffer.from("body { color: red; }\n") } : entry) });
		rejects(f.check(), "member", /com\.lawrensen\.hwinfo\.sdPlugin\/ui\/pi\.css is [0-9a-f]{12}, the record qualified [0-9a-f]{12}/);
	});

	it("R6: rejects a missing, an extra and a twice-listed member", (t) => {
		rejects(fixture(t, { candidate: (entries) => entries.filter((entry) => entry.name !== member("themes.json")) }).check(), "inventory", /lacks com\.lawrensen\.hwinfo\.sdPlugin\/themes\.json/);
		rejects(fixture(t, { candidate: (entries) => [...entries, { name: member("bin/hwsm.pdb"), data: Buffer.from("pdb") }] }).check(), "inventory", /carries com\.lawrensen\.hwinfo\.sdPlugin\/bin\/hwsm\.pdb, which the shipping contract does not list/);
		rejects(fixture(t, { candidate: (entries) => [...entries, entries.find((entry) => entry.name === member("en.json"))] }).check(), "inventory", /lists com\.lawrensen\.hwinfo\.sdPlugin\/en\.json twice/);
	});

	it("R6: rejects a manifest that differs beyond formatting", (t) => {
		const f = fixture(t, { candidate: (entries) => entries.map((entry) => {
			if (entry.name !== member("manifest.json")) return entry;
			const manifest = JSON.parse(entry.data.toString("utf8"));
			manifest.Description = `${manifest.Description} changed`;
			return { ...entry, data: Buffer.from(JSON.stringify(manifest, null, "\t")) };
		}) });
		rejects(f.check(), "member", /manifest\.json is [0-9a-f]{12}, the record qualified/);
	});

	it("R7: rejects a modified native file against the record, its native identity and its manifest", (t) => {
		const f = fixture(t, { candidate: (entries) => entries.map((entry) => entry.name === member("bin/hwsm.node") ? { ...entry, data: buildPe({ pdb: "hwsm.pdb", code: Buffer.from("another hwsm build") }) } : entry) });
		const result = f.check();
		rejects(result, "member", /bin\/hwsm\.node is [0-9a-f]{12}, the record qualified/);
		rejects(result, "native", /the candidate's bin\/hwsm\.node is [0-9a-f]{12}, the native identity stage recorded/);
		rejects(result, "native-manifest", /the candidate's bin\/hwsm\.node is [0-9a-f]{12}, release-native-manifest\.json records/);
	});

	it("R7: rejects a vendored record whose native manifest copy is missing, altered or for other bytes", (t) => {
		rejects(fixture(t, { files: (dir) => fs.rmSync(path.join(dir, "release-native-manifest.json")) }).check(), "native-manifest", /not in the record directory/);
		rejects(fixture(t, { files: (dir) => fs.appendFileSync(path.join(dir, "release-native-manifest.json"), " ") }).check(), "native-manifest", /release-native-manifest\.json is [0-9a-f]{12}, the record says/);
		const other = Buffer.from(JSON.stringify({ manifestVersion: 2, binaries: [{ file: "hwsm.node", sha256: "a".repeat(64) }] }));
		rejects(fixture(t, { record: (r, dir) => { fs.writeFileSync(path.join(dir, "release-native-manifest.json"), other); r.native.manifestSha256 = sha256(other); } }).check(), "native-manifest", /release-native-manifest\.json records aaaaaaaaaaaa/);
	});

	it("R6: refuses a container that is not one this project ships: trailing bytes, ZIP64, more than one disk", (t) => {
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

	it("R12: when the record says signed, the signer must be the one --signer names", (t) => {
		const signedBy = (subject) => (r) => { Object.assign(r.native.binaries["hwsm.node"], { signed: true, signer: subject }); };
		rejects(fixture(t, { record: signedBy("CN=Someone Else") }).check({ signer: "CN=Stephen Lawrensen" }), "signer", /hwsm\.node is signed by CN=Someone Else, not CN=Stephen Lawrensen/);
		rejects(fixture(t, { record: signedBy("CN=Stephen Lawrensen") }).check(), "signer", /name the expected signer with --signer/);
		rejects(fixture(t).check({ signer: "CN=Stephen Lawrensen" }), "signer", /--signer requires a signed hwsm\.node; the record's is unsigned/);
		assert.equal(fixture(t, { record: signedBy("CN=Stephen Lawrensen") }).check({ signer: "CN=Stephen Lawrensen" }).outcome, "RELEASE_ELIGIBLE");
	});
});

describe("approvals bind to this exact file", () => {
	it("R10: a stale approval, dated before the record finished, is missing", (t) => {
		const f = fixture(t, { approvals: (list) => { list[0].completedAt = BEFORE; } });
		blocks(f.check(), "owner-validation", new RegExp(`dated ${BEFORE}, not after the record finished \\(${FINISHED.replaceAll(".", "\\.")}\\)`));
	});

	it("R10: an approval for other bytes is missing: another package, or a scan of another member", (t) => {
		blocks(fixture(t, { approvals: (list) => { list[1].sha256 = "b".repeat(64); } }).check(), "virustotal-package", /names the package bbbbbbbbbbbb, not this candidate's/);
		blocks(fixture(t, { approvals: (list) => { list[2].memberSha256 = "c".repeat(64); } }).check(), "virustotal-member bin/hwsm.node", /names bin\/hwsm\.node cccccccccccc, not this candidate's/);
		// An approval of the qualified file does not carry over to a repack.
		const repack = fixture(t, { candidate: (entries) => entries.map((entry) => ({ ...entry, method: 0 })), approvals: (list, { approval }) => { list[0] = approval("owner-validation", { sha256: "d".repeat(64) }); } });
		blocks(repack.check(), "owner-validation", /names the package dddddddddddd/);
	});

	it("R11: a pending, unavailable, undated, unidentified or unreviewed approval is missing", (t) => {
		blocks(fixture(t, { approvals: (list) => { list[1].status = "pending"; } }).check(), "virustotal-package", /status "pending", not completed/);
		blocks(fixture(t, { approvals: (list) => { Object.assign(list[2], { status: "unavailable", disposition: "clean" }); } }).check(), "virustotal-member bin/hwsm.node", /status "unavailable", not completed/);
		blocks(fixture(t, { approvals: (list) => { delete list[0].completedAt; } }).check(), "owner-validation", /undated/);
		blocks(fixture(t, { approvals: (list) => { list[0].completedAt = "2026-11-15"; } }).check(), "owner-validation", /undated/);
		blocks(fixture(t, { approvals: (list) => { list[1].identifier = ""; } }).check(), "virustotal-package", /no identifier/);
		blocks(fixture(t, { approvals: (list) => { delete list[0].reviewer; } }).check(), "owner-validation", /no reviewer/);
		blocks(fixture(t, { approvals: (list) => { delete list[1].disposition; } }).check(), "virustotal-package", /no disposition/);
	});

	it("a completed entry that withholds the approval wins over an approving one", (t) => {
		const f = fixture(t, { approvals: (list, { approval }) => { list.push(approval("virustotal-package", { disposition: "rejected", identifier: "second look" })); } });
		blocks(f.check(), "virustotal-package", /disposition "rejected"/);
	});

	it("--require adds approvals and nothing removes a default", (t) => {
		blocks(fixture(t).check({ requireIds: ["defender-scan"] }), "defender-scan", /no entry/);
		assert.equal(fixture(t, { approvals: (list, { approval }) => { list.push(approval("defender-scan")); } }).check({ requireIds: ["defender-scan"] }).outcome, "RELEASE_ELIGIBLE");
		const onlyExtra = fixture(t, { approvals: (list, { approval }) => { list.splice(0, list.length, approval("defender-scan")); } }).check({ requireIds: ["defender-scan"] });
		assert.equal(onlyExtra.outcome, "SOFTWARE_QUALIFIED_RELEASE_BLOCKED");
		assert.deepEqual(onlyExtra.missing, ["owner-validation: no entry", "virustotal-package: no entry", "virustotal-member bin/hwsm.node: no entry"]);
	});

	it("a package entry that carries a member does not stand in for the package approval", (t) => {
		const f = fixture(t, { approvals: (list, { memberSha }) => { Object.assign(list[1], { member: "bin/hwsm.node", memberSha256: memberSha("bin/hwsm.node") }); } });
		blocks(f.check(), "virustotal-package", /no entry/);
	});

	it("B1: an entry for this file that does not approve blocks the release whatever its id, and the report names it", (t) => {
		const rule = "B1: an entry naming this file that does not approve must block the release whatever its id";
		const unrequired = fixture(t, { approvals: (list, { approval }) => { list.push(approval("defender-scan", { disposition: "detected" })); } });
		const result = unrequired.check();
		assert.equal(result.outcome, "SOFTWARE_QUALIFIED_RELEASE_BLOCKED", `${rule}\n${JSON.stringify(result, null, 1)}`);
		blocks(result, "defender-scan", /entry 4 for this file has disposition "detected"/);
		const plugin = fixture(t, { approvals: (list, { approval, memberSha }) => { list.push(approval("virustotal-member", { member: "bin/plugin.js", memberSha256: memberSha("bin/plugin.js"), disposition: "malicious" })); } }).check();
		assert.equal(plugin.outcome, "SOFTWARE_QUALIFIED_RELEASE_BLOCKED", `${rule} (a member the defaults do not require)`);
		blocks(plugin, "virustotal-member bin/plugin.js", /entry 4 for this file has disposition "malicious"/);
		const typo = fixture(t, { approvals: (list, { approval }) => { list.push(approval("virustotal-pakage", { disposition: "malicious" })); } }).check();
		assert.equal(typo.outcome, "SOFTWARE_QUALIFIED_RELEASE_BLOCKED", `${rule} (a mistyped id)`);
		blocks(typo, "virustotal-pakage", /entry 4 for this file has disposition "malicious"/);
		assert.match(renderReport(typo), /virustotal-pakage: entry 4 for this file has disposition "malicious"/);
	});

	it("B1: a negative scan of this candidate's member inside another package blocks too", (t) => {
		const f = fixture(t, { approvals: (list, { approval, memberSha }) => { list.push(approval("virustotal-member", { sha256: "a".repeat(64), member: "bin/hwsm.node", memberSha256: memberSha("bin/hwsm.node"), disposition: "malicious" })); } });
		const result = f.check();
		assert.equal(result.outcome, "SOFTWARE_QUALIFIED_RELEASE_BLOCKED", "B1: an entry naming this candidate's member by memberSha256 that does not approve must block");
		blocks(result, "virustotal-member bin/hwsm.node", /entry 4 names bin\/hwsm\.node [0-9a-f]{12}, a member of this file, with disposition "malicious"/);
		const upper = fixture(t, { approvals: (list, { approval, memberSha }) => { list.push(approval("virustotal-member", { sha256: "a".repeat(64), member: "bin/hwsm.node", memberSha256: memberSha("bin/hwsm.node").toUpperCase(), disposition: "malicious" })); } }).check();
		assert.equal(upper.outcome, "SOFTWARE_QUALIFIED_RELEASE_BLOCKED", "B1: hex case is not identity: a memberSha256 in upper case still names this candidate's member");
	});

	it("B1: every entry the decision did not use is listed with its reason, and does not block when it is not about this file or approves it", (t) => {
		const rule = "B1: an entry the decision did not use must be listed with the reason";
		const f = fixture(t, { approvals: (list, { approval, memberSha }) => {
			list.push(approval("defender-scan"));
			list.push(approval("virustotal-package", { sha256: "b".repeat(64), disposition: "malicious" }));
			list.push(approval("virustotal-member", { sha256: "c".repeat(64), member: "bin/hwsm.node", memberSha256: memberSha("bin/hwsm.node") }));
			list.push(approval("virustotal-member", { member: "bin/plugin.js", memberSha256: memberSha("bin/plugin.js") }));
			list.push("not an entry");
		} });
		const result = f.check();
		assert.equal(result.outcome, "RELEASE_ELIGIBLE", JSON.stringify(result, null, 1));
		assert.ok(Array.isArray(result.unused), rule);
		const line = (n) => result.unused.find((text) => new RegExp(`^entry ${n}[ :]`).test(text)) ?? "";
		assert.match(line(4), /^entry 4 \(defender-scan\): approves this file, and this check does not require defender-scan \(--require defender-scan adds it\)$/, rule);
		assert.match(line(5), /^entry 5 \(virustotal-package\): names another file bbbbbbbbbbbb, not this candidate [0-9a-f]{12}$/, rule);
		assert.match(line(6), /^entry 6 \(virustotal-member bin\/hwsm\.node\): names another file cccccccccccc, not this candidate [0-9a-f]{12}$/, rule);
		assert.match(line(7), /^entry 7 \(virustotal-member bin\/plugin\.js\): approves this file, and this check does not require virustotal-member bin\/plugin\.js$/, rule);
		assert.match(line(8), /^entry 8: not an approval entry \(an object\)$/, rule);
		assert.equal(result.unused.length, 5, rule);
		assert.match(renderReport(result), /approval entries this check did not use:\n {4}entry 4 \(defender-scan\)/);
	});

	it("B2: an entry for this file that is not a complete approval blocks beside an approving one, and is named", (t) => {
		const rule = "B2: an entry for this file that is not a complete approval must block and be named";
		for (const [label, edit, pattern] of [
			["virustotal-package", (list, { approval }) => list.push(approval("virustotal-package", { disposition: "malicious", identifier: "" })), /entry 4 for this file is not a complete approval: no identifier/],
			["owner-validation", (list, { approval }) => list.push(approval("owner-validation", { disposition: "rejected", status: "final" })), /entry 4 for this file is not a complete approval: status "final", not completed/],
			["virustotal-package", (list, { approval }) => { const entry = approval("virustotal-package", { disposition: "malicious" }); delete entry.completedAt; list.push(entry); }, /entry 4 for this file is not a complete approval: undated/],
			["virustotal-package", (list, { approval }) => list.push(approval("virustotal-package", { status: "pending" })), /entry 4 for this file is not a complete approval: status "pending", not completed/]
		]) {
			const result = fixture(t, { approvals: edit }).check();
			assert.equal(result.outcome, "SOFTWARE_QUALIFIED_RELEASE_BLOCKED", `${rule}\n${JSON.stringify(result, null, 1)}`);
			blocks(result, label, pattern);
		}
	});

	it("B7: an approval dated after the moment of the check is refused; one dated at that moment holds", (t) => {
		const rule = "B7: an approval dated after the moment of the check must be refused";
		const later = new Date(Date.parse(NOW) + 1000).toISOString();
		const future = fixture(t, { approvals: (list) => { list[0].completedAt = later; } }).check();
		assert.equal(future.outcome, "SOFTWARE_QUALIFIED_RELEASE_BLOCKED", rule);
		blocks(future, "owner-validation", new RegExp(`dated ${later.replaceAll(".", "\\.")}, after the moment of this check \\(${NOW.replaceAll(".", "\\.")}\\)`));
		const atNow = fixture(t, { approvals: (list) => { list[0].completedAt = NOW; } }).check();
		assert.equal(atNow.outcome, "RELEASE_ELIGIBLE", JSON.stringify(atNow, null, 1));
	});

	it("F5: refuses a moment of the check that is not a finite number", (t) => {
		const f = fixture(t);
		for (const now of ["2099-06-01T00:00:00Z", Number.NaN, Number.POSITIVE_INFINITY, null]) {
			assert.throws(() => f.check({ now }), { name: "TypeError", message: /now must be a finite number of milliseconds since the epoch/ }, `F5: a now of ${String(now)} must be refused, not used`);
		}
	});

	it("F1: an entry whose sha256 is the own hash of a member of this file blocks unless it is a complete approval, and an approving one fills no slot", (t) => {
		const rule = "F1: an entry naming a member of this file by its own sha256 that is not a complete approval must block";
		const bareHwsm = fixture(t, { approvals: (list, { approval, memberSha }) => { list.push(approval("virustotal-member", { sha256: memberSha("bin/hwsm.node"), member: "bin/hwsm.node", disposition: "malicious" })); } }).check();
		assert.equal(bareHwsm.outcome, "SOFTWARE_QUALIFIED_RELEASE_BLOCKED", `${rule}\n${JSON.stringify(bareHwsm, null, 1)}`);
		blocks(bareHwsm, "virustotal-member bin/hwsm.node", /entry 4 names bin\/hwsm\.node of this file by its own sha256 [0-9a-f]{12} and is not a complete approval: disposition "malicious"/);
		const barePlugin = fixture(t, { approvals: (list, { approval, memberSha }) => { list.push(approval("virustotal-file", { sha256: memberSha("bin/plugin.js"), disposition: "malicious" })); } }).check();
		assert.equal(barePlugin.outcome, "SOFTWARE_QUALIFIED_RELEASE_BLOCKED", `${rule} (any id, any member)`);
		blocks(barePlugin, "virustotal-file", /entry 4 names bin\/plugin\.js of this file by its own sha256 [0-9a-f]{12} and is not a complete approval: disposition "malicious"/);
		const pending = fixture(t, { approvals: (list, { approval, memberSha }) => { list.push(approval("virustotal-file", { sha256: memberSha("bin/plugin.js"), status: "pending" })); } }).check();
		assert.equal(pending.outcome, "SOFTWARE_QUALIFIED_RELEASE_BLOCKED", `${rule} (an unfinished one)`);
		blocks(pending, "virustotal-file", /entry 4 names bin\/plugin\.js .* not a complete approval: status "pending", not completed/);
		// Complete means what it means for this file's own entries: dated after the record too.
		const stale = fixture(t, { approvals: (list, { approval, memberSha }) => { list.push(approval("virustotal-file", { sha256: memberSha("bin/plugin.js"), completedAt: BEFORE })); } }).check();
		assert.equal(stale.outcome, "SOFTWARE_QUALIFIED_RELEASE_BLOCKED", `${rule} (one dated before the record finished)`);
		blocks(stale, "virustotal-file", /entry 4 names bin\/plugin\.js .* not a complete approval: dated .*, not after the record finished/);
		// A complete approval of that shape is listed, does not block, and fills no slot.
		const clean = fixture(t, { approvals: (list, { approval, memberSha }) => { list.push(approval("virustotal-file", { sha256: memberSha("bin/plugin.js") })); } }).check();
		assert.equal(clean.outcome, "RELEASE_ELIGIBLE", `F1: a complete approval naming a member by its own sha256 must not block an eligible release\n${JSON.stringify(clean, null, 1)}`);
		assert.match(clean.unused.join("\n"), /^entry 4 \(virustotal-file\): approves bin\/plugin\.js of this file by its own sha256 [0-9a-f]{12}, which fills no slot/m, "F1: a complete approval naming a member by its own sha256 must be listed as unused");
		const instead = fixture(t, { approvals: (list, { approval, memberSha }) => { list[2] = approval("virustotal-member", { sha256: memberSha("bin/hwsm.node"), member: "bin/hwsm.node" }); } }).check();
		assert.equal(instead.outcome, "SOFTWARE_QUALIFIED_RELEASE_BLOCKED", "F1: an entry naming a member by its own sha256 must not fill the member scan's slot");
		blocks(instead, "virustotal-member bin/hwsm.node", /entry 3 names bin\/hwsm\.node of this file by its own sha256 [0-9a-f]{12}, not this candidate's [0-9a-f]{12}/);
	});

	it("F2: an entry whose sha256 cannot be read as a hash is not another file: it blocks and is named, whatever its disposition", (t) => {
		const rule = "F2: an entry whose sha256 is not 64 hex digits must block and be named as unreadable, never listed as another file";
		for (const [shape, edit] of [
			["a trailing space", (entry, file) => { entry.sha256 = `${file} `; }],
			["a sha256: prefix", (entry, file) => { entry.sha256 = `sha256:${file}`; }],
			["an array", (entry, file) => { entry.sha256 = [file]; }],
			["the key spelled SHA256", (entry, file) => { delete entry.sha256; entry.SHA256 = file; }],
			["no hash at all", (entry) => { delete entry.sha256; }]
		]) {
			const result = fixture(t, { approvals: (list, { approval, candidateSha }) => { const entry = approval("defender-scan", { disposition: "detected" }); edit(entry, candidateSha); list.push(entry); } }).check();
			assert.equal(result.outcome, "SOFTWARE_QUALIFIED_RELEASE_BLOCKED", `${rule}: ${shape}\n${JSON.stringify(result, null, 1)}`);
			blocks(result, "defender-scan", /entry 4 has a sha256 that cannot be read as a hash/);
			assert.ok(!result.unused.some((line) => line.startsWith("entry 4 ")), `${rule}: ${shape} is listed as unused`);
		}
		// The approving direction: an approval with an unreadable hash fills nothing, and blocks.
		const approving = fixture(t, { approvals: (list) => { list[0].sha256 = `${list[0].sha256} `; } }).check();
		blocks(approving, "owner-validation", /entry 1 has a sha256 that cannot be read as a hash/);
		const unrequired = fixture(t, { approvals: (list, { approval, candidateSha }) => { list.push(approval("defender-scan", { sha256: candidateSha.slice(0, 12) })); } }).check();
		assert.equal(unrequired.outcome, "SOFTWARE_QUALIFIED_RELEASE_BLOCKED", `${rule} (an approving entry under an id nobody required)`);
	});

	it("accepts hashes as Get-FileHash prints them (upper case)", (t) => {
		const f = fixture(t, { approvals: (list) => { for (const entry of list) { entry.sha256 = entry.sha256.toUpperCase(); if (entry.memberSha256) entry.memberSha256 = entry.memberSha256.toUpperCase(); } } });
		assert.equal(f.check().outcome, "RELEASE_ELIGIBLE");
	});

	it("rejects an approvals file that is not one", (t) => {
		rejects(fixture(t, { files: () => {} }).check({ approvals: path.join(os.tmpdir(), "hwinfo-no-such-approvals.json") }), "approvals", /cannot be read as JSON/);
		const f = fixture(t);
		fs.writeFileSync(f.approvalsPath, JSON.stringify([{ id: "owner-validation" }]));
		rejects(f.check(), "approvals", /is not an approvals file/);
	});
});

describe("the command", () => {
	const cli = (...args) => spawnSync(process.execPath, [SCRIPT, ...args], { cwd: ROOT, encoding: "utf8" });

	it("exits 0, 2 and 1 for eligible, blocked and rejected, and always says what it cannot prove", (t) => {
		const f = fixture(t);
		const base = ["--record", f.recordDir, "--candidate", f.candidate, "--sha", SHA];
		const eligible = cli(...base, "--approvals", f.approvalsPath);
		assert.equal(eligible.status, 0, eligible.stdout + eligible.stderr);
		assert.match(eligible.stdout, /^QUALIFICATION CHECK: RELEASE_ELIGIBLE$/m);
		assert.match(eligible.stdout, /cannot prove that the logged commands ran, or ran honestly/);
		assert.match(eligible.stdout, /It reads an archive by its central directory: bytes that no directory entry points to are not examined/, "B8: the printed limit must say the archive is read by its central directory");
		const blocked = cli(...base);
		assert.equal(blocked.status, 2, blocked.stdout + blocked.stderr);
		assert.match(blocked.stdout, /^QUALIFICATION CHECK: SOFTWARE_QUALIFIED_RELEASE_BLOCKED$/m);
		assert.match(blocked.stdout, /owner-validation: no entry/);
		const rejected = cli("--record", f.recordDir, "--candidate", f.candidate, "--sha", OTHER_SHA);
		assert.equal(rejected.status, 1, rejected.stdout + rejected.stderr);
		assert.match(rejected.stdout, /^QUALIFICATION CHECK: REJECTED$/m);
		assert.match(rejected.stdout, /\[source\]/);
		assert.match(rejected.stdout, /cannot prove/);
	});

	it("B7: refuses approvals dated in a later year than the real moment of the check", (t) => {
		const f = fixture(t, { approvals: (list) => { for (const entry of list) entry.completedAt = "2099-01-01T00:00:00Z"; } });
		const r = cli("--record", f.recordDir, "--candidate", f.candidate, "--sha", SHA, "--approvals", f.approvalsPath);
		assert.equal(r.status, 2, `B7: an approval dated after the moment of the check must be refused\n${r.stdout}${r.stderr}`);
		assert.match(r.stdout, /owner-validation: .*dated 2099-01-01T00:00:00Z, after the moment of this check/);
	});

	it("refuses a malformed command line, including any way to drop a default approval", (t) => {
		const f = fixture(t);
		for (const args of [
			["--record", f.recordDir, "--candidate", f.candidate],
			["--record", f.recordDir, "--candidate", f.candidate, "--sha", SHA.slice(0, 8)],
			["--record", f.recordDir, "--candidate", f.candidate, "--sha", SHA, "--skip", "owner-validation"],
			["--record", f.recordDir, "--candidate", f.candidate, "--sha", SHA, "--require", "virustotal-member"],
			["--record", f.recordDir, "--candidate", f.candidate, "--sha", SHA, "--require", "Owner Validation"]
		]) {
			const r = cli(...args);
			assert.equal(r.status, 3, `${args.join(" ")}\n${r.stdout}${r.stderr}`);
			assert.match(r.stderr, /usage: node scripts\/check-qualification\.mjs/);
		}
	});
});
