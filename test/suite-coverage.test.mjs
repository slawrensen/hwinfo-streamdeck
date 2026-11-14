// suite:full (scripts/hygiene.mjs) is documented as running every suite
// (AGENTS.md). Every e2e npm script must therefore be one of its steps,
// running the same script file the npm script names, so a new suite cannot
// ship outside the release gate. Likewise every unit test file must be named
// by an npm script that something runs (CI, or a command a doc tells you to
// run), so a new test file cannot sit in test/ without ever running.
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { basename } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";

const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
const hygiene = readFileSync(new URL("../scripts/hygiene.mjs", import.meta.url), "utf8");
const agents = readFileSync(new URL("../AGENTS.md", import.meta.url), "utf8");
const ci = readFileSync(new URL("../.github/workflows/ci.yml", import.meta.url), "utf8");
const docsReadme = readFileSync(new URL("../docs/README.md", import.meta.url), "utf8");

test("every e2e npm script is a suite:full step running the same file", () => {
	const suites = Object.entries(pkg.scripts).filter(([name]) => name === "e2e" || name.startsWith("e2e:"));
	assert.ok(suites.length > 0);
	for (const [name, command] of suites) {
		const file = command.split(/\s+/).find((part) => part.endsWith(".mjs"));
		assert.ok(file !== undefined, `${name}: no script file in ${JSON.stringify(command)}`);
		const step = hygiene.split("\n").find((line) => line.trimStart().startsWith(`[${JSON.stringify(name)}, `));
		assert.ok(step !== undefined, `${name} is not a suite:full step in scripts/hygiene.mjs`);
		assert.ok(step.includes(JSON.stringify(file)), `${name}: the suite:full step does not run ${file}: ${step.trim()}`);
	}
});

test("AGENTS.md's command table lists every e2e npm script on a line of its own", () => {
	const suites = Object.keys(pkg.scripts).filter((name) => name === "e2e" || name.startsWith("e2e:"));
	const rows = agents.split(/\r?\n/).filter((line) => line.startsWith("| `npm run e2e"));
	for (const name of suites) {
		const own = rows.filter((line) => line.startsWith(`| \`npm run ${name}\` |`));
		assert.equal(own.length, 1, `${name} has no row of its own in AGENTS.md`);
	}
	assert.equal(rows.length, suites.length, "no row names a script that does not exist");
});

// The test files each npm script names, as whole command tokens (a
// substring match would let test/a.test.ts stand in for test/xa.test.ts).
const TEST_TOKEN = /^test\/[^/]+\.test\.(ts|mjs)$/;
const registered = new Map(Object.entries(pkg.scripts).map(([name, command]) => [name, command.split(/\s+/).filter((part) => TEST_TOKEN.test(part))]));

/** npm scripts something actually runs: a CI step (`npm test`, `npm run
 * <name>`), or a command docs/README.md tells a maintainer to run. A
 * script only package.json names is not on that list. */
function runScripts() {
	const named = (text) => [...text.matchAll(/npm (?:run ([\w:-]+)|(test)\b)/g)].map((m) => m[1] ?? m[2]);
	return new Set([...named(ci), ...named(docsReadme)]);
}

test("every unit test file in test/ is run by an npm script that CI or the docs run", () => {
	const run = runScripts();
	const covered = new Set([...registered].filter(([name]) => run.has(name)).flatMap(([, files]) => files));
	const files = readdirSync(new URL(".", import.meta.url)).filter((name) => /\.test\.(ts|mjs)$/.test(name));
	// Discovery is not vacuous: it lists the directory npm test runs from,
	// because it finds this very file, and npm test names it.
	const self = basename(fileURLToPath(import.meta.url));
	assert.ok(files.includes(self), `discovery did not list ${self}`);
	assert.ok(registered.get("test")?.includes(`test/${self}`), `npm test does not run test/${self}`);
	assert.deepEqual(files.filter((name) => !covered.has(`test/${name}`)), [], "test files no CI step or documented command runs");
});

test("every test file a script names exists, and no command names one twice", () => {
	for (const [name, files] of registered) {
		assert.deepEqual(files.filter((file) => !existsSync(fileURLToPath(new URL(`../${file}`, import.meta.url)))), [], `${name} names test files that are not on disk`);
		assert.deepEqual(files.filter((file, i) => files.indexOf(file) !== i), [], `${name} runs these test files twice`);
	}
});
