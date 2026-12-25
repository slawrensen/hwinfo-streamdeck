/**
 * Release copy + packaging validator. Part of `npm run release:validate`.
 *
 * Checks the things a human forgets at 11pm before a Marketplace upload:
 * banned copy patterns in user-facing text, manifest sanity, asset presence
 * and dimensions, version agreement across the repo. Read-only; exits 1 on
 * any failure with a file:line list. See docs/release/COPY_RULES.md for the
 * writing rules this enforces.
 */
import { readFileSync, readdirSync, existsSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const SD = "com.lawrensen.hwinfo.sdPlugin";

const failures = [];
const warnings = [];
let checkedFiles = 0;
const fail = (file, line, msg) => failures.push(`${file}${line ? `:${line}` : ""}  ${msg}`);
const warn = (file, msg) => warnings.push(`${file}  ${msg}`);

const read = (rel) => readFileSync(join(ROOT, rel), "utf8");
const exists = (rel) => existsSync(join(ROOT, rel));

function mdFilesUnder(rel) {
	const out = [];
	for (const entry of readdirSync(join(ROOT, rel), { withFileTypes: true })) {
		const p = join(rel, entry.name);
		if (entry.isDirectory()) out.push(...mdFilesUnder(p));
		else if (entry.name.endsWith(".md")) out.push(p);
	}
	return out;
}

// ---------------------------------------------------------------------------
// 1. Copy rules: no em dash, no slop phrases, in everything a user can read.
// ---------------------------------------------------------------------------

// A lone em dash rendered as a "no value yet" glyph is typography, not prose.
// Only these exact shapes are allowed; an em dash inside a sentence never is.
const GLYPH_ALLOW = [/"—"/g, /'—'/g, />—</g];

const BANNED = [
	{ re: /—/, why: "em dash (use a period, comma, colon or parentheses)" },
	{ re: /\bnot just\b/i, why: '"not just X" construction' },
	{ re: /whether you.re/i, why: '"whether you\'re"' },
	{ re: /in today.s world/i, why: '"in today\'s world"' },
	{ re: /let.s dive in/i, why: '"let\'s dive in"' },
	{ re: /\bgame-?chang/i, why: '"game-changing"' },
	{ re: /\brevolutionary\b/i, why: '"revolutionary"' },
	{ re: /\bseamless/i, why: '"seamless"' },
	{ re: /\brobust\b/i, why: '"robust"' },
	{ re: /\bcomprehensive\b/i, why: '"comprehensive"' },
	{ re: /\bempower/i, why: '"empower"' },
	{ re: /\bunlock\b/i, why: '"unlock"' },
	{ re: /\bdelve\b/i, why: '"delve"' },
	{ re: /\bleverag(e|es|ed|ing)\b/i, why: '"leverage"' },
	{ re: /\butiliz/i, why: '"utilize"' },
	{ re: /(?<![\w-])elevate\b/i, why: '"elevate" (marketing sense; "elevated"/"un-elevate" are fine)' },
	{ re: /\bstreamline\b/i, why: '"streamline"' },
	{ re: /boost your productivity/i, why: '"boost your productivity"' },
	{ re: /it(?:.s| is) worth noting/i, why: '"it is worth noting" filler' },
	{ re: /at the end of the day/i, why: '"at the end of the day" filler' },
	{ re: /\bin conclusion\b/i, why: '"in conclusion" filler' },
	{ re: /^\s*(?:>\s*)?(?:\*\*)?bottom line\s*:/i, why: '"bottom line:" filler heading' },
	{ re: /\beffortless(?:ly)?\b/i, why: '"effortless" claim' },
	{ re: /\bunparalleled\b/i, why: '"unparalleled" claim' },
	{ re: /\b(?:take|takes|taking)\b[^.!?\n]{0,80}\bto the next level\b/i, why: '"take it to the next level" claim' },
	{ re: /\b(?:takes?|taking|took)\s+(?:just\s+|only\s+|mere\s+|a\s+few\s+|a\s+matter\s+of\s+)?seconds\b|\b(?:ready|done|set\s*up|running|installed|configured)\s+(?:in|within)\s+(?:just\s+|only\s+|mere\s+|a\s+few\s+|a\s+matter\s+of\s+)?seconds\b|\bmatter\s+of\s+seconds\b/i, why: '"takes seconds" claim with no measurement behind it' },
];

function checkCopy(rel, { emDashOnly = false } = {}) {
	if (!exists(rel)) return fail(rel, 0, "file missing");
	checkedFiles++;
	const lines = read(rel).split(/\r?\n/);
	lines.forEach((raw, i) => {
		let line = raw;
		for (const allow of GLYPH_ALLOW) line = line.replace(allow, "");
		const rules = emDashOnly ? BANNED.slice(0, 1) : BANNED;
		for (const { re, why } of rules) {
			if (re.test(line)) fail(rel, i + 1, why);
		}
	});
}

// COPY_RULES.md names the banned words in order to ban them; it gets the
// em-dash check only, like the runtime-string files below.
const RULES_DOC = "docs/release/COPY_RULES.md";
const PROSE_FILES = [
	"README.md",
	"AGENTS.md",
	"CHANGELOG.md",
	"MARKETPLACE.md",
	"NOTICE.md",
	"PERF.md",
	"SECURITY.md",
	"native/hwsm/TESTING.md",
	// External review reports quote the copy they flag; they are records,
	// not release copy.
	...mdFilesUnder("docs").filter((f) => !f.replaceAll("\\", "/").endsWith(RULES_DOC.slice(5)) && !f.replaceAll("\\", "/").includes("docs/release/external-review")),
	"docs/_config.yml",
	`${SD}/manifest.json`,
	`${SD}/ui/sensor-reading.html`,
	`${SD}/ui/sensor-dial.html`,
	`${SD}/ui/control.html`,
	`${SD}/ui/detail-slot.html`,
];
for (const f of PROSE_FILES) checkCopy(f);
checkCopy(RULES_DOC, { emDashOnly: true });

// Text the Marketplace images carry: a PNG cannot be read here, so the
// generator that bakes in their headlines and captions is checked as copy,
// whole (external review AX55).
checkCopy("scripts/marketplace-shots.mjs");

// Runtime strings users see on keys, dials and the settings panel. Em-dash
// check only: identifiers like unlock() would false-positive the word list.
for (const f of ["src/ui/state-screens.ts", "src/i18n-catalog.ts", "src/probe.ts", `${SD}/ui/pi-strings.js`, `${SD}/ui/pi-strip.js`, `${SD}/ui/pi-strip-model.js`, `${SD}/ui/pi-common.js`, `${SD}/ui/pi-control.js`, `${SD}/ui/pi-shell.js`, `${SD}/ui/pi-model.js`, `${SD}/ui/pi-command.js`, `${SD}/ui/pi-slot.js`, `${SD}/ui/pi-guide.js`, `${SD}/ui/pi-links.js`, `${SD}/ui/pi-calc.js`]) {
	checkCopy(f, { emDashOnly: true });
}

// ---------------------------------------------------------------------------
// 1b. Stale guidance: instructions that point at a UI that does not exist.
// ---------------------------------------------------------------------------

// HWiNFO's "Report value in Gadget" tick lives in the sensor window's
// Configure Sensors dialog (HWiNFO Gadget tab); there is no right-click
// route to it (issue #21, PR #23). Current guidance must not send anyone to
// a menu that does not carry the setting. Release history (CHANGELOG.md and
// the generated docs page) stays as written.
const STALE_GUIDANCE = [
	{ re: /(right-?click[^\n]*gadget)|(gadget[^\n]*right-?click)/i, why: "Gadget reporting is ticked under Configure Sensors -> HWiNFO Gadget, not by right-click" },
];
const HISTORY_FILES = new Set(["CHANGELOG.md", "docs/changelog.md"]);
const GUIDANCE_FILES = [
	...PROSE_FILES.filter((f) => !HISTORY_FILES.has(f.replaceAll("\\", "/"))),
	"src/ui/state-screens.ts",
	"src/i18n-catalog.ts",
	"src/probe.ts",
	`${SD}/ui/pi-common.js`,
	`${SD}/ui/pi-shell.js`,
	`${SD}/ui/pi-model.js`,
	`${SD}/ui/pi-guide.js`,
	`${SD}/ui/pi-links.js`,
	`${SD}/ui/pi-calc.js`,
];
for (const rel of GUIDANCE_FILES) {
	if (!exists(rel)) continue;
	read(rel).split(/\r?\n/).forEach((line, i) => {
		for (const { re, why } of STALE_GUIDANCE) {
			if (re.test(line)) fail(rel, i + 1, why);
		}
	});
}

// ---------------------------------------------------------------------------
// 1c. One name per concept: a label the panels retired stays out of the
// current guidance.
// ---------------------------------------------------------------------------

// The 1.8 rows of the naming table (cohesion rule 1): a concept has one name
// in the panels, the docs, the README and the newest CHANGELOG entry. Older
// entries and the generated changelog page stay as they were released. A
// "(was ...)" note may name the old label. Each pattern spans line breaks,
// because the CHANGELOG wraps inside a label.
const RETIRED_NAMES = [
	{ re: /\bTrend\s+windows?\b/gi, now: "Time window" },
	{ re: /\bClear\s+after\s+it\s+comes\s+back\s+by\b/gi, now: "Clear by" },
	{ re: /\bclears?\s+once\s+back\s+by\b/gi, now: "Clear by (Its clear by for a reading's separate limits)" },
	{ re: /\bA\s+press\s+while\s+alerting\s+snoozes\s+it\s+for\b/gi, now: "Snooze lasts" },
	{ re: /\bA\s+snooze\s+lasts\b/gi, now: "Snooze lasts" },
	{ re: /\*\*Machine\*\*|\bMachine\s+selector\b|\bAll\s+machines\b/g, now: "the PC selector and All PCs" },
	{ re: /\*\*Target\*\*|\b(?:the|an?|empty)\s+Target\b/g, now: "Link ID on the HWiNFO Control key" },
	{ re: /\bA\s+reset\s+clears\b/g, now: "A stats reset clears" },
	{ re: /\brecipes?\b/gi, now: "Build screens (recipe stays a code and file-format word)" },
	{ re: /\bQuick\s+setup\b/g, now: "Build screens" },
];
function newestEntry(text) {
	const start = text.search(/^## /m);
	if (start < 0) return { text: "", offset: 0 };
	const next = text.slice(start + 3).search(/^## /m);
	return { text: next < 0 ? text.slice(start) : text.slice(start, start + 3 + next), offset: start };
}
const NAMING_FILES = [
	"README.md",
	...mdFilesUnder("docs").map((f) => f.replaceAll("\\", "/")).filter((f) => f !== "docs/changelog.md" && !f.startsWith("docs/release/")),
];
// A missing file is already a failure of the copy check above.
const namingTexts = NAMING_FILES.filter(exists).map((rel) => ({ rel, text: read(rel), offset: 0 }));
if (exists("CHANGELOG.md")) namingTexts.push({ rel: "CHANGELOG.md", ...newestEntry(read("CHANGELOG.md")) });
for (const { rel, text, offset } of namingTexts) {
	const whole = offset === 0 ? text : read(rel);
	// A "(was ...)" note keeps its length, so line numbers still hold.
	const masked = text.replace(/\(was\b[^)]*\)/g, (note) => note.replace(/[^\n]/g, " "));
	for (const { re, now } of RETIRED_NAMES) {
		for (const m of masked.matchAll(re)) {
			const line = whole.slice(0, offset + m.index).split("\n").length;
			fail(rel, line, `"${m[0].replace(/\s+/g, " ")}" is a retired name; the panels say ${now}`);
		}
	}
}

// ---------------------------------------------------------------------------
// 2. Manifest sanity + referenced assets.
// ---------------------------------------------------------------------------

let manifest;
try {
	manifest = JSON.parse(read(`${SD}/manifest.json`));
} catch (err) {
	fail(`${SD}/manifest.json`, 0, `does not parse: ${err.message}`);
}

if (manifest) {
	if (manifest.UUID !== "com.lawrensen.hwinfo") fail(`${SD}/manifest.json`, 0, `unexpected UUID ${manifest.UUID}`);
	if (!manifest.Description || manifest.Description.length < 250) {
		fail(`${SD}/manifest.json`, 0, `Description under the 250-char Marketplace minimum (${manifest.Description?.length ?? 0})`);
	}
	const imageRef = (ref, where) => {
		const ok = [".svg", ".png", "@2x.png"].some((ext) => exists(`${SD}/${ref}${ext}`)) || exists(`${SD}/${ref}`);
		if (!ok) fail(`${SD}/manifest.json`, 0, `${where} "${ref}" resolves to no file`);
	};
	imageRef(manifest.Icon, "Icon");
	imageRef(manifest.CategoryIcon, "CategoryIcon");
	for (const action of manifest.Actions ?? []) {
		imageRef(action.Icon, `${action.UUID} Icon`);
		if (!action.UUID?.startsWith(manifest.UUID)) fail(`${SD}/manifest.json`, 0, `action UUID ${action.UUID} not under plugin UUID`);
		if (!action.Tooltip) fail(`${SD}/manifest.json`, 0, `${action.UUID} has no Tooltip`);
		if (!exists(`${SD}/${action.PropertyInspectorPath}`)) fail(`${SD}/manifest.json`, 0, `PI ${action.PropertyInspectorPath} missing`);
		for (const state of action.States ?? []) imageRef(state.Image, `${action.UUID} state Image`);
		if (action.Encoder?.layout && !exists(`${SD}/${action.Encoder.layout}`)) {
			fail(`${SD}/manifest.json`, 0, `Encoder layout ${action.Encoder.layout} missing`);
		}
	}
	if (!exists(`${SD}/${manifest.CodePath}`)) {
		warn(`${SD}/manifest.json`, `CodePath ${manifest.CodePath} missing (run \`npm run build\` before packing)`);
	}
}

// ---------------------------------------------------------------------------
// 2b. Language files: every <code>.json beside the manifest (en.json today).
// A language file replaces the manifest's text in its language, so each one
// is release copy: it parses, names only the Stream Deck app's languages,
// keeps the Marketplace's 250-character Description, carries every manifest
// string and every Localization key en.json carries (and no others), and
// follows the copy rules. en.json must repeat the manifest word for word
// (npm run l10n writes it). The REALiX non-affiliation line follows the
// manifest: a language Description names REALiX exactly when the English
// manifest Description does (today it does: the manifest Description
// ends with it, and the README and the Marketplace listing carry it too,
// checked below).
// ---------------------------------------------------------------------------

const LANGUAGES = ["de", "en", "es", "fr", "ja", "ko", "zh_CN", "zh_TW"];
const NOT_LANGUAGE = new Set(["manifest.json", "themes.json"]);
const languageFiles = exists(SD) ? readdirSync(join(ROOT, SD)).filter((name) => name.endsWith(".json") && !NOT_LANGUAGE.has(name)) : [];
const leafKeys = (node, prefix = "") =>
	node !== null && typeof node === "object" && !Array.isArray(node)
		? Object.entries(node).flatMap(([k, v]) => (typeof v === "string" ? [`${prefix}${k}`] : leafKeys(v, `${prefix}${k}.`)))
		: [];
let enLocalization = null;
if (!languageFiles.includes("en.json")) fail(`${SD}/en.json`, 0, "missing (run npm run l10n)");
for (const name of ["en.json", ...languageFiles.filter((n) => n !== "en.json").sort()]) {
	const rel = `${SD}/${name}`;
	if (!exists(rel)) continue;
	const code = name.slice(0, -".json".length);
	if (!LANGUAGES.includes(code)) {
		fail(rel, 0, `"${code}" is not a Stream Deck app language (${LANGUAGES.join(", ")})`);
		continue;
	}
	// Copy rules: the English word list only reads English.
	checkCopy(rel, { emDashOnly: code !== "en" });
	let doc;
	try {
		doc = JSON.parse(read(rel));
	} catch (err) {
		fail(rel, 0, `does not parse: ${err.message}`);
		continue;
	}
	for (const field of ["Name", "Description"]) {
		if (typeof doc[field] !== "string" || doc[field].trim() === "") fail(rel, 0, `no ${field}`);
	}
	if (typeof doc.Description === "string" && doc.Description.length < 250) fail(rel, 0, `Description under the 250-char Marketplace minimum (${doc.Description.length})`);
	if (manifest && typeof doc.Description === "string" && /not affiliated|REALiX/i.test(manifest.Description) && !/REALiX/.test(doc.Description)) {
		fail(rel, 0, "Description drops the REALiX non-affiliation line the manifest Description carries");
	}
	const known = new Set(["Name", "Description", "Localization", ...(manifest?.Actions ?? []).map((a) => a.UUID)]);
	for (const key of Object.keys(doc)) if (!known.has(key)) fail(rel, 0, `unknown top-level key ${key}`);
	for (const action of manifest?.Actions ?? []) {
		const entry = doc[action.UUID];
		if (entry === null || typeof entry !== "object") {
			fail(rel, 0, `no strings for ${action.UUID}`);
			continue;
		}
		for (const field of ["Name", "Tooltip"]) if (typeof entry[field] !== "string" || entry[field].trim() === "") fail(rel, 0, `${action.UUID} has no ${field}`);
		const want = Object.keys(action.Encoder?.TriggerDescription ?? {}).sort().join(",");
		const have = Object.keys(entry.Encoder?.TriggerDescription ?? {}).sort().join(",");
		if (want !== have) fail(rel, 0, `${action.UUID} TriggerDescription has [${have}], the manifest [${want}]`);
		if (code === "en") {
			if (entry.Name !== action.Name || entry.Tooltip !== action.Tooltip) fail(rel, 0, `${action.UUID} Name or Tooltip differs from the manifest (run npm run l10n)`);
			for (const [gesture, text] of Object.entries(action.Encoder?.TriggerDescription ?? {})) {
				if (entry.Encoder?.TriggerDescription?.[gesture] !== text) fail(rel, 0, `${action.UUID} TriggerDescription.${gesture} differs from the manifest (run npm run l10n)`);
			}
		}
	}
	if (code === "en" && manifest && (doc.Name !== manifest.Name || doc.Description !== manifest.Description)) fail(rel, 0, "Name or Description differs from the manifest (run npm run l10n)");
	const keys = leafKeys(doc.Localization);
	if (code === "en") {
		if (keys.length === 0) fail(rel, 0, "no Localization strings");
		enLocalization = new Set(keys);
	} else if (enLocalization !== null) {
		const have = new Set(keys);
		const missing = [...enLocalization].filter((k) => !have.has(k));
		const unknown = keys.filter((k) => !enLocalization.has(k));
		if (missing.length > 0) fail(rel, 0, `Localization lacks ${missing.length} key(s) en.json has, e.g. ${missing.slice(0, 3).join(", ")}`);
		if (unknown.length > 0) fail(rel, 0, `Localization has ${unknown.length} key(s) en.json lacks, e.g. ${unknown.slice(0, 3).join(", ")}`);
	}
}

// ---------------------------------------------------------------------------
// 3. Version agreement: package.json, manifest, CHANGELOG, submission log.
// ---------------------------------------------------------------------------

const pkg = JSON.parse(read("package.json"));
// A release is X.Y.Z.0. A preview of the next hotfix takes the fourth
// segment above the stable it branched from (1.7.0.1 previews 1.7.1), so
// package.json keeps X.Y.Z; the release workflow's tag gate holds releases
// to .0.
if (manifest && manifest.Version.split(".").slice(0, 3).join(".") !== pkg.version) {
	fail("package.json", 0, `version ${pkg.version} does not match manifest Version ${manifest.Version}`);
}
if (manifest && !new RegExp(`^## ${manifest.Version.replaceAll(".", "\\.")}\\b`, "m").test(read("CHANGELOG.md"))) {
	fail("CHANGELOG.md", 0, `no entry for ${manifest.Version}`);
}
if (manifest && exists("MARKETPLACE.md") && !read("MARKETPLACE.md").includes(manifest.Version)) {
	warn("MARKETPLACE.md", `submission log has no row for ${manifest.Version} yet (added at pack time)`);
}
// package-lock.json carries the version twice (the root record and the ""
// package entry); `npm ci` hard-fails when either drifts from package.json,
// which is how 1.1.11.0 broke CI. Refuse the drift here, before the tag.
if (exists("package-lock.json")) {
	let lock;
	try {
		lock = JSON.parse(read("package-lock.json"));
	} catch (err) {
		fail("package-lock.json", 0, `does not parse: ${err.message}`);
	}
	if (lock) {
		const rootEntry = lock.packages?.[""]?.version;
		if (lock.version !== pkg.version || rootEntry !== pkg.version) {
			fail("package-lock.json", 0, `lock version ${lock.version} / root entry ${rootEntry} do not match package.json ${pkg.version} (run npm install --package-lock-only)`);
		}
	}
}

// ---------------------------------------------------------------------------
// 4. Release collateral: legal files, docs, marketing assets at portal specs.
// ---------------------------------------------------------------------------

for (const f of ["LICENSE", "NOTICE.md", "README.md", "CHANGELOG.md", "SECURITY.md",
	"docs/release/RELEASE_RUNBOOK.md", "docs/release/STREAM_DECK_MARKETPLACE.md", "docs/release/COPY_RULES.md"]) {
	if (!exists(f)) fail(f, 0, "required release file missing");
}

// Trademark hygiene: public-facing copy keeps the REALiX non-affiliation line.
for (const f of ["README.md", "docs/release/STREAM_DECK_MARKETPLACE.md"]) {
	if (exists(f) && !/not affiliated/i.test(read(f))) {
		fail(f, 0, "missing the REALiX non-affiliation line");
	}
}

function pngSize(rel) {
	const buf = readFileSync(join(ROOT, rel));
	return { w: buf.readUInt32BE(16), h: buf.readUInt32BE(20) };
}
const MARKETING = [
	["marketing/app-icon-288.png", 288, 288],
	["marketing/thumbnail.png", 1920, 960],
	["marketing/shot-1-hero.png", 1920, 960],
	["marketing/shot-2-hardware.png", 1920, 960],
	["marketing/shot-3-themes.png", 1920, 960],
	["marketing/shot-4-settings.png", 1920, 960],
	["marketing/shot-5-dials.png", 1920, 960],
	["marketing/shot-6-multi.png", 1920, 960],
	["marketing/shot-7-dial-views.png", 1920, 960],
	["marketing/shot-8-drilldown.png", 1920, 960],
	["marketing/shot-9-backgrounds.png", 1920, 960],
	["marketing/shot-10-strip.png", 1920, 960],
	["marketing/shot-11-deck-backgrounds.png", 1920, 960],
	["marketing/shot-12-key-backgrounds.png", 1920, 960],
	["marketing/shot-13-fill.png", 1920, 960],
];
for (const [rel, w, h] of MARKETING) {
	if (!exists(rel)) { fail(rel, 0, "marketing asset missing"); continue; }
	const size = pngSize(rel);
	if (size.w !== w || size.h !== h) fail(rel, 0, `is ${size.w}x${size.h}, portal spec is ${w}x${h}`);
}

// ---------------------------------------------------------------------------
// 5. Cheap secret scan over files that ship or get pasted into the portal.
// ---------------------------------------------------------------------------

const SECRET = /(api[_-]?key|secret|token|passw(or)?d)["']?\s*[:=]\s*["'][^"']{12,}["']/i;
for (const f of PROSE_FILES) {
	if (!exists(f)) continue;
	read(f).split(/\r?\n/).forEach((line, i) => {
		if (SECRET.test(line)) fail(f, i + 1, "looks like a credential");
	});
}

// ---------------------------------------------------------------------------

for (const w of warnings) console.error(`warn  ${w}`);
if (failures.length) {
	for (const f of failures) console.error(`FAIL  ${f}`);
	console.error(`\n${failures.length} release-copy failure(s).`);
	process.exit(1);
}
console.error(`release copy OK: ${checkedFiles} files checked, ${warnings.length} warning(s).`);
