// The qualification entrypoint's contract that other things depend on: the
// stage order is the documented one (a clean clone must be able to run it
// top to bottom), an unknown stage is refused before anything runs, and a
// stage that does not pass stops the stages after it (a later PASS must
// never be read over an earlier FAIL).
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { PLUGIN_ROOT } from "../scripts/lib/pack-contract.mjs";
import { archiveEntries, FIXTURE_VERSION, makeStaging } from "../scripts/lib/pack-fixture.mjs";
import { buildPe } from "../scripts/lib/pe-fixture.mjs";
import { writeZip } from "../scripts/lib/zip.mjs";

const ROOT = fileURLToPath(new URL("../", import.meta.url));
const script = path.join(ROOT, "scripts", "qualify.mjs");
const run = (...args) => spawnSync(process.execPath, [script, ...args], { cwd: ROOT, encoding: "utf8" });

describe("qualification entrypoint", () => {
	it("lists the stages in the clean-clone order", () => {
		const r = run("--list");
		assert.equal(r.status, 0);
		assert.deepEqual(r.stdout.trim().split(/\r?\n/), ["prerequisites", "lint", "typecheck", "build:native", "toolchain", "build", "native-identity", "bundle", "unit", "native", "pack", "archive", "abi", "recovery", "native-gate", "cli-validate", "copy", "tree"]);
	});

	it("refuses an unknown stage before running anything", () => {
		const r = run("--stages", "prerequisites,nope");
		assert.equal(r.status, 3);
		assert.match(r.stderr, /unknown stage "nope"/);
	});

	it("a stage that cannot pass fails the run and skips the stages after it", (t) => {
		// The archive stage over a release directory that holds no archive:
		// the missing artifact is rejected there, with the remedy, and the
		// ABI and recovery stages that would consume it are skipped, never
		// run over an older extraction.
		// The record directory sits INSIDE the checkout here, as CI keeps it:
		// it is the run's own output, and the unchanged-tree stage must not
		// count it as a changed input.
		const out = fs.mkdtempSync(path.join(ROOT, "qualification-test-"));
		t.after(() => fs.rmSync(out, { recursive: true, force: true }));
		const archive = path.join(ROOT, "release", "com.lawrensen.hwinfo.streamDeckPlugin");
		const packed = fs.existsSync(archive);
		const r = run("--stages", packed ? "tree" : "archive,abi,recovery", "--out", out);
		if (packed) {
			// With a real archive present the negative path is proven by the
			// validator's own fixtures; here only the runner's bookkeeping.
			assert.equal(r.status, 0, r.stdout + r.stderr);
			const record = JSON.parse(fs.readFileSync(path.join(out, "record.json"), "utf8"));
			assert.equal(record.verdict, "PASS");
			assert.equal(record.stages.find((s) => s.id === "archive").status, "SKIPPED");
			return;
		}
		assert.equal(r.status, 1, r.stdout + r.stderr);
		const record = JSON.parse(fs.readFileSync(path.join(out, "record.json"), "utf8"));
		assert.equal(record.verdict, "FAIL");
		assert.equal(record.stages.find((s) => s.id === "archive").status, "FAIL");
		assert.equal(record.stages.find((s) => s.id === "abi").status, "SKIPPED");
		assert.equal(record.stages.find((s) => s.id === "recovery").status, "SKIPPED");
		assert.match(fs.readFileSync(path.join(out, "12-archive.log"), "utf8"), /not found; run `npm run pack` first/);
	});
});

// --native <dir> --native-manifest <json> qualifies a release's exact native
// binaries. Run over a staged tree (the qualification script, its libraries,
// synthetic PE32+ addons in bin/ and a package.json whose build script only
// reports the vendor variables), so no native build or pack is needed.
describe("qualification of a release's native binaries", () => {
	const STAGED = ["scripts/qualify.mjs", "scripts/lib/elgato-cli.mjs", "scripts/lib/pack-contract.mjs", "scripts/lib/qualification.mjs", "scripts/lib/zip.mjs", "scripts/lib/authenticode.mjs", "scripts/lib/native-binaries.mjs"];
	const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");
	function stage(t) {
		const root = fs.mkdtempSync(path.join(os.tmpdir(), "hwinfo-qualify-native-"));
		t.after(() => fs.rmSync(root, { recursive: true, force: true }));
		for (const rel of STAGED) {
			fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
			fs.copyFileSync(path.join(ROOT, rel), path.join(root, rel));
		}
		// The build stage runs `npm run -s build`; here it only writes what
		// the vendor step would have been told.
		fs.writeFileSync(path.join(root, "package.json"), JSON.stringify({ version: "1.8.0", scripts: { build: "node -e \"require('fs').writeFileSync('vendor-env.json', JSON.stringify(Object.fromEntries(Object.entries(process.env).filter(([k]) => /_VENDOR(_SHA256)?$|^HWSM_NATIVE_MANIFEST$/.test(k)))))\"" } }));
		const bin = path.join(root, "com.lawrensen.hwinfo.sdPlugin", "bin");
		const release = path.join(root, "release-files");
		fs.mkdirSync(bin, { recursive: true });
		fs.mkdirSync(release);
		const files = { "hwsm.node": buildPe({ code: Buffer.from("release hwsm"), pdb: "hwsm.pdb" }) };
		for (const [file, bytes] of Object.entries(files)) {
			fs.writeFileSync(path.join(bin, file), bytes);
			fs.writeFileSync(path.join(release, file), bytes);
		}
		const manifest = { manifestVersion: 2, binaries: Object.entries(files).map(([file, bytes]) => ({ file, sha256: sha256(bytes), unsignedSha256: sha256(bytes), signature: null })) };
		const manifestPath = path.join(root, "published-manifest.json");
		fs.writeFileSync(manifestPath, JSON.stringify(manifest));
		return { root, bin, release, files, manifest, manifestPath, out: path.join(root, "record") };
	}
	const run = (root, ...args) => spawnSync(process.execPath, [path.join(root, "scripts", "qualify.mjs"), ...args], { cwd: root, encoding: "utf8", env: Object.fromEntries(Object.entries(process.env).filter(([k]) => !/_VENDOR(_SHA256)?$|^HWSM_NATIVE_MANIFEST$/.test(k))) });

	it("records the release's files as vendored, held to their manifest", (t) => {
		const { root, release, files, manifestPath, out } = stage(t);
		const r = run(root, "--stages", "native-identity", "--native", release, "--native-manifest", manifestPath, "--out", out);
		assert.equal(r.status, 0, r.stdout + r.stderr);
		const record = JSON.parse(fs.readFileSync(path.join(out, "record.json"), "utf8"));
		assert.equal(record.native.source, "vendored");
		assert.equal(record.native.manifest, "published-manifest.json");
		assert.deepEqual(record.native.binaries["hwsm.node"], { sha256: sha256(files["hwsm.node"]), unsignedSha256: sha256(files["hwsm.node"]), signed: false, signer: null });
		assert.match(fs.readdirSync(out).filter((f) => f.startsWith("QUALIFICATION-")).map((f) => fs.readFileSync(path.join(out, f), "utf8")).join(""), /Native binaries: the release's files, held to `published-manifest\.json`/);
	});

	it("without --native, records a local build and says it is not a release's files", (t) => {
		const { root, out } = stage(t);
		const r = run(root, "--stages", "native-identity", "--out", out);
		assert.equal(r.status, 0, r.stdout + r.stderr);
		assert.equal(JSON.parse(fs.readFileSync(path.join(out, "record.json"), "utf8")).native.source, "local-build");
		assert.match(fs.readFileSync(path.join(out, "07-native-identity.log"), "utf8"), /These are local native bytes, not a release's files/);
	});

	it("fails when bin/ does not hold the release's file", (t) => {
		const { root, bin, release, manifestPath, out } = stage(t);
		fs.writeFileSync(path.join(bin, "hwsm.node"), buildPe({ code: Buffer.from("a local hwsm") }));
		const r = run(root, "--stages", "native-identity", "--native", release, "--native-manifest", manifestPath, "--out", out);
		assert.equal(r.status, 1);
		assert.match(fs.readFileSync(path.join(out, "07-native-identity.log"), "utf8"), /bin\/hwsm\.node is [0-9a-f]{12}…, not the release's [0-9a-f]{12}…: the build stage did not vendor the release's file/);
	});

	it("hands the build stage the release's files and hashes, and the gates the manifest", (t) => {
		const { root, release, manifest, manifestPath, out } = stage(t);
		const r = run(root, "--stages", "build", "--native", release, "--native-manifest", manifestPath, "--out", out);
		assert.equal(r.status, 0, r.stdout + r.stderr);
		assert.deepEqual(JSON.parse(fs.readFileSync(path.join(root, "vendor-env.json"), "utf8")), {
			HWSM_VENDOR: path.join(release, "hwsm.node"),
			HWSM_VENDOR_SHA256: manifest.binaries[0].sha256,
			HWSM_NATIVE_MANIFEST: manifestPath
		});
	});

	it("names the release's manifest to the gates that read it, and not to the unit and native suites", (t) => {
		// The suites build their own fixtures and must run in the environment
		// of an ordinary run: the native suite's packaging-gate tests read
		// HWSM_NATIVE_MANIFEST, so a run that leaked it there could not pass.
		const { root, release, manifestPath, out } = stage(t);
		fs.writeFileSync(path.join(root, "scripts", "record-env.mjs"), "import fs from \"node:fs\";\nfs.writeFileSync(process.argv[2], JSON.stringify(Object.fromEntries(Object.entries(process.env).filter(([k]) => k.startsWith(\"HWSM_\")))));\n");
		fs.writeFileSync(path.join(root, "scripts", "validate-native.mjs"), fs.readFileSync(path.join(root, "scripts", "record-env.mjs"), "utf8").replace("process.argv[2]", "\"gate-env.json\""));
		fs.writeFileSync(path.join(root, "package.json"), JSON.stringify({ version: "1.8.0", scripts: { test: "node scripts/record-env.mjs unit-env.json", "test:native": "node scripts/record-env.mjs native-env.json" } }));
		const r = run(root, "--stages", "unit,native,native-gate", "--native", release, "--native-manifest", manifestPath, "--out", out);
		assert.equal(r.status, 0, r.stdout + r.stderr);
		const seen = (file) => JSON.parse(fs.readFileSync(path.join(root, file), "utf8"));
		assert.equal(seen("unit-env.json").HWSM_NATIVE_MANIFEST, undefined, "npm test ran with the release's manifest named");
		assert.equal(seen("native-env.json").HWSM_NATIVE_MANIFEST, undefined, "npm run test:native ran with the release's manifest named");
		assert.equal(seen("gate-env.json").HWSM_NATIVE_MANIFEST, manifestPath);
	});

	it("records the selection, the arguments, each log's hash and the native manifest; a subset is never a complete software qualification", (t) => {
		const { root, release, manifestPath, out } = stage(t);
		const argv = ["--stages", "native-identity", "--native", release, "--native-manifest", manifestPath, "--out", out];
		const r = run(root, ...argv);
		assert.equal(r.status, 0, r.stdout + r.stderr);
		const record = JSON.parse(fs.readFileSync(path.join(out, "record.json"), "utf8"));
		assert.equal(record.schema, 2);
		assert.deepEqual(record.selected, ["native-identity"]);
		assert.equal(record.complete, false);
		assert.deepEqual(record.argv, argv);
		assert.equal(record.verdict, "PASS", "the subset's verdict and exit code stay what CI gates on");
		assert.equal(record.softwareQualified, false);
		assert.equal("releaseEligible" in record, false, "the record must not call a qualification release eligible");
		const ran = record.stages.find((s) => s.id === "native-identity");
		assert.equal(ran.logSha256, sha256(fs.readFileSync(path.join(out, ran.log))));
		assert.equal(record.stages.filter((s) => s.logSha256 !== undefined).length, 1, "a skipped stage has no log to hash");
		const manifestBytes = fs.readFileSync(manifestPath);
		assert.equal(record.native.manifestCopy, "release-native-manifest.json");
		assert.equal(record.native.manifestSha256, sha256(manifestBytes));
		assert.ok(fs.readFileSync(path.join(out, "release-native-manifest.json")).equals(manifestBytes));
		const page = fs.readFileSync(path.join(out, fs.readdirSync(out).find((f) => f.startsWith("QUALIFICATION-"))), "utf8");
		assert.match(page, /^Software qualification complete: \*\*no\*\* \(a subset: 1 of 18 stages selected[;)]/m);
		assert.doesNotMatch(page, /release eligible/i, "the page must not call a qualification release eligible");
		assert.match(page, /Release eligibility is not decided by this record: `scripts\/check-qualification\.mjs` holds the file that ships to it/, "the page must say the record does not decide release eligibility");
		assert.match(page, /It guards against mistakes/, "the page must carry the checker's limit");
	});

	it("a complete qualification is called that, never release eligible, and the page names the checker, the manual steps and its limit", async () => {
		const rule = "the page must call a complete run a software qualification and say release eligibility is not decided by it";
		const lib = await import("../scripts/lib/qualification.mjs");
		assert.equal(typeof lib.qualificationStatement, "function", rule);
		const yes = lib.qualificationStatement(true, []).join("\n");
		assert.match(yes, /^Software qualification complete: \*\*yes\*\* \(every stage, in order, passed on a clean tree\)\.$/m, rule);
		assert.doesNotMatch(yes, /release eligible: \*\*yes\*\*/i, rule);
		assert.match(yes, /^Release eligibility is not decided by this record: `scripts\/check-qualification\.mjs` holds the file that ships to it\.$/m, rule);
		assert.equal(yes.split("done by hand").length - 1, 1, `${rule}: the manual steps are named once`);
		for (const line of lib.CANNOT_PROVE) assert.ok(yes.includes(line), `${rule}: the checker's limit line is missing: ${line}`);
		const no = lib.qualificationStatement(false, ["verdict FAIL"]).join("\n");
		assert.match(no, /^Software qualification complete: \*\*no\*\* \(verdict FAIL\)\./m, rule);
	});

	it("a run of every stage is complete, and still not a software qualification when a stage fails", (t) => {
		// The staged tree is no npm install and no git checkout, so the first
		// stage fails and the rest are skipped; the selection was complete.
		const { root, out } = stage(t);
		const r = run(root, "--out", out);
		assert.equal(r.status, 1, r.stdout + r.stderr);
		const record = JSON.parse(fs.readFileSync(path.join(out, "record.json"), "utf8"));
		assert.equal(record.complete, true);
		assert.equal(record.selected.length, 18);
		assert.deepEqual(record.argv, ["--out", out]);
		assert.equal(record.verdict, "FAIL");
		assert.equal(record.softwareQualified, false);
		const failed = record.stages.find((s) => s.id === "prerequisites");
		assert.equal(failed.status, "FAIL");
		assert.equal(failed.logSha256, sha256(fs.readFileSync(path.join(out, failed.log))));
		assert.match(fs.readFileSync(path.join(out, fs.readdirSync(out).find((f) => f.startsWith("QUALIFICATION-"))), "utf8"), /^Software qualification complete: \*\*no\*\* \(verdict FAIL[;)]/m);
	});

	it("an empty stage selection, an unknown flag or a repeated one is a usage error, with no PASS line and no record", (t) => {
		const rule = "an empty or unknown selection or flag must be a usage error";
		const { root, out } = stage(t);
		for (const args of [["--stages", ""], ["--stages", ",,"], ["--stages"], ["--skip", "copy"], ["--stages=pack"], ["tree"], ["--stages", "tree", "--stages", "lint"], ["--note"]]) {
			const r = run(root, ...args, "--out", out);
			assert.equal(r.status, 3, `${rule}: ${JSON.stringify(args)}\n${r.stdout}${r.stderr}`);
			assert.doesNotMatch(r.stdout, /QUALIFICATION/, `${rule}: ${JSON.stringify(args)} printed a verdict`);
			assert.match(r.stderr, /usage: node scripts\/qualify\.mjs/);
			assert.equal(fs.existsSync(path.join(out, "record.json")), false, `${rule}: ${JSON.stringify(args)} wrote a record`);
		}
		// A flag given last, with nothing at all after it.
		for (const args of [["--out", out, "--stages"], ["--out", out, "--note"]]) {
			const r = run(root, ...args);
			assert.equal(r.status, 3, `a flag without its value must be a usage error: ${JSON.stringify(args)}\n${r.stdout}${r.stderr}`);
			assert.match(r.stderr, /needs a value/);
			assert.equal(fs.existsSync(path.join(out, "record.json")), false, `a flag without its value must write no record: ${JSON.stringify(args)}`);
		}
		// The forms the workflows and the runbook use still run.
		const listed = run(root, "--list");
		assert.equal(listed.status, 0, listed.stderr);
		const noted = run(root, "--stages", "native-identity", "--note", "a note", "--out", out);
		assert.equal(noted.status, 0, noted.stdout + noted.stderr);
		assert.equal(JSON.parse(fs.readFileSync(path.join(out, "record.json"), "utf8")).note, "a note");
	});

	it("the tree stage fails when HEAD moved during the run, and passes when it did not", (t) => {
		const rule = "a HEAD move during the run must fail the tree stage";
		const { root } = stage(t);
		const out = fs.mkdtempSync(path.join(os.tmpdir(), "hwinfo-qualify-head-"));
		t.after(() => fs.rmSync(out, { recursive: true, force: true }));
		const git = (...args) => {
			const r = spawnSync("git", ["-c", "user.name=fixture", "-c", "user.email=fixture@example.invalid", "-c", "commit.gpgsign=false", ...args], { cwd: root, encoding: "utf8" });
			assert.equal(r.status, 0, r.stderr);
			return r.stdout.trim();
		};
		// The build stage commits, as another session in the same worktree might.
		fs.writeFileSync(path.join(root, "package.json"), JSON.stringify({ version: "1.8.0", scripts: { build: "git -c user.name=fixture -c user.email=fixture@example.invalid -c commit.gpgsign=false commit -q --allow-empty -m moved" } }));
		git("init", "-q");
		git("add", "-A");
		git("commit", "-q", "-m", "fixture");
		const started = git("rev-parse", "HEAD");
		const still = run(root, "--stages", "tree", "--out", path.join(out, "still"));
		assert.equal(still.status, 0, still.stdout + still.stderr);
		const moved = run(root, "--stages", "build,tree", "--out", path.join(out, "moved"));
		const now = git("rev-parse", "HEAD");
		assert.notEqual(now, started, "the fixture's build stage did not commit");
		assert.equal(moved.status, 1, `${rule}\n${moved.stdout}${moved.stderr}`);
		const record = JSON.parse(fs.readFileSync(path.join(out, "moved", "record.json"), "utf8"));
		assert.equal(record.stages.find((s) => s.id === "tree").status, "FAIL", rule);
		assert.match(fs.readFileSync(path.join(out, "moved", "18-tree.log"), "utf8"), new RegExp(`HEAD moved during the run: it started at ${started}, it is now ${now}`));
		// A HEAD that cannot be read at the end is not the commit the run started on.
		fs.writeFileSync(path.join(root, "package.json"), JSON.stringify({ version: "1.8.0", scripts: { build: "git symbolic-ref HEAD refs/heads/unborn" } }));
		git("commit", "-q", "-am", "unborn");
		const last = git("rev-parse", "HEAD");
		run(root, "--stages", "build,tree", "--out", path.join(out, "unreadable"));
		assert.match(fs.readFileSync(path.join(out, "unreadable", "18-tree.log"), "utf8"), new RegExp(`HEAD moved during the run: it started at ${last}, it is now unreadable`), `${rule} (a HEAD that cannot be read at the tree stage)`);
	});

	it("refuses a half-given or unusable release before running anything", (t) => {
		const { root, release, manifest, manifestPath, out } = stage(t);
		const alone = run(root, "--stages", "native-identity", "--native", release, "--out", out);
		assert.equal(alone.status, 3);
		assert.match(alone.stderr, /--native and --native-manifest go together/);
		fs.writeFileSync(manifestPath, JSON.stringify({ ...manifest, binaries: [] }));
		const partial = run(root, "--stages", "native-identity", "--native", release, "--native-manifest", manifestPath, "--out", out);
		assert.equal(partial.status, 3);
		assert.match(partial.stderr, /--native-manifest records no sha256 for hwsm\.node/);
		fs.writeFileSync(manifestPath, JSON.stringify(manifest));
		fs.rmSync(path.join(release, "hwsm.node"));
		const missing = run(root, "--stages", "native-identity", "--native", release, "--native-manifest", manifestPath, "--out", out);
		assert.equal(missing.status, 3);
		assert.match(missing.stderr, /holds no hwsm\.node/);
		assert.equal(fs.existsSync(path.join(out, "record.json")), false, "nothing ran");
	});
});

// The archive stage's member list is what scripts/check-qualification.mjs
// holds a candidate to. Run over a staged tree holding the packaging
// fixture and an archive of it, packed the way the CLI packs (manifest
// re-serialized without its trailing newline).
describe("the archive stage's member record", () => {
	const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");
	const sortedJson = (value) => (Array.isArray(value) ? `[${value.map(sortedJson).join(",")}]` : value !== null && typeof value === "object" ? `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${sortedJson(value[key])}`).join(",")}}` : JSON.stringify(value));

	it("records every member's sha256, and manifest.json's canonical hash beside its own", (t) => {
		const root = fs.mkdtempSync(path.join(os.tmpdir(), "hwinfo-qualify-archive-"));
		t.after(() => fs.rmSync(root, { recursive: true, force: true }));
		const libs = fs.readdirSync(path.join(ROOT, "scripts", "lib")).filter((name) => name.endsWith(".mjs")).map((name) => `scripts/lib/${name}`);
		for (const rel of ["scripts/qualify.mjs", "scripts/validate-pack.mjs", ...libs]) {
			fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
			fs.copyFileSync(path.join(ROOT, rel), path.join(root, rel));
		}
		fs.writeFileSync(path.join(root, "package.json"), JSON.stringify({ version: FIXTURE_VERSION }));
		const fixture = makeStaging("hwinfo-qualify-archive-staging-");
		t.after(() => fs.rmSync(fixture, { recursive: true, force: true }));
		fs.cpSync(fixture, path.join(root, PLUGIN_ROOT), { recursive: true });
		const entries = archiveEntries(path.join(root, PLUGIN_ROOT));
		fs.mkdirSync(path.join(root, "release"));
		fs.writeFileSync(path.join(root, "release", "com.lawrensen.hwinfo.streamDeckPlugin"), writeZip(entries));
		const out = path.join(root, "record");
		const r = spawnSync(process.execPath, [path.join(root, "scripts", "qualify.mjs"), "--stages", "archive", "--out", out], { cwd: root, encoding: "utf8", env: Object.fromEntries(Object.entries(process.env).filter(([k]) => k !== "HWSM_NATIVE_MANIFEST")) });
		assert.equal(r.status, 0, r.stdout + r.stderr);
		const record = JSON.parse(fs.readFileSync(path.join(out, "record.json"), "utf8"));
		assert.deepEqual(Object.fromEntries(record.members.map((m) => [m.name, m.sha256])), Object.fromEntries(entries.map((e) => [e.name, sha256(e.data)])));
		const manifest = entries.find((e) => e.name === `${PLUGIN_ROOT}/manifest.json`);
		const recorded = record.members.filter((m) => m.canonicalSha256 !== undefined);
		assert.deepEqual(recorded.map((m) => m.name), [`${PLUGIN_ROOT}/manifest.json`]);
		assert.equal(recorded[0].canonicalSha256, sha256(sortedJson(JSON.parse(manifest.data.toString("utf8")))));
		assert.notEqual(recorded[0].canonicalSha256, recorded[0].sha256);
	});
});
