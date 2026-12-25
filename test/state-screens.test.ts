// Status-screen copy: the recovery hint must match the source actually in use.
// Regression guard for v1.1.5 — the dial's stale text used to say "check
// sharing" for every source, wrongly pointing gadget-source dials at Shared
// Memory. statusScreen and statusSentence already branch on source; this locks
// statusDialText to the same behavior.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it, mock } from "node:test";
import { fileURLToPath } from "node:url";

import { composeDialSvg } from "../src/actions/sensor-dial";
import { compose, type ReadingSettings } from "../src/actions/sensor-reading";
import type { HwinfoUnavailableReason, SensorSnapshot } from "../src/hwinfo/types";
import { EN } from "../src/i18n-catalog";
import { poller, type PollerStatus } from "../src/poller";
import { SessionStatsStore } from "../src/stats";
import { setFaceFont } from "../src/ui/face-font";
import { keyLabel, noSelectionScreen, statusDialText, statusScreen, statusSentence } from "../src/ui/state-screens";

const EMPTY_SNAPSHOT: SensorSnapshot = {
	pollTime: 1,
	version: 1,
	revision: 0,
	sensors: [],
	readings: [],
	byKey: new Map()
};

function stale(source: "shared-memory" | "gadget"): PollerStatus {
	return { state: "stale", snapshot: EMPTY_SNAPSHOT, source, staleForMs: 20_000 };
}

describe("state-screens: stale recovery hint follows the source", () => {
	it("dial stale on gadget points at Gadget, not Shared Memory", () => {
		const text = statusDialText(stale("gadget"));
		assert.equal(text?.title, "Age unknown");
		assert.equal(text?.value, "check Gadget");
		assert.doesNotMatch(text?.value ?? "", /sharing/i);
	});

	it("dial stale on shared memory still points at sharing", () => {
		const text = statusDialText(stale("shared-memory"));
		assert.equal(text?.value, "check sharing");
	});

	it("key stale screen branches on source", () => {
		assert.deepEqual(statusScreen(stale("gadget"))?.lines, ["Age unknown", "check Gadget"]);
		assert.deepEqual(statusScreen(stale("shared-memory"))?.lines, ["Not updating", "check sharing"]);
	});

	it("PI sentence already branches on source", () => {
		assert.match(statusSentence(stale("gadget")), /Gadget/);
		assert.match(statusSentence(stale("shared-memory")), /Shared Memory/);
	});

	it("withheld Gadget names explain an incomplete name as well as a shared one, and promise nothing permanent", () => {
		const snapshot: SensorSnapshot = { ...EMPTY_SNAPSHOT, blockedReadingCount: 2 };
		const statuses: PollerStatus[] = [
			{ state: "ok", source: "gadget", snapshot },
			{ state: "stale", source: "gadget", snapshot, staleForMs: 20_000 }
		];
		for (const status of statuses) {
			const sentence = statusSentence(status);
			assert.match(sentence, /Gadget rows with an incomplete name are withheld/);
			assert.match(sentence, /two ticked readings that share a source name and label/);
			// Two ticked readings that share a name are withheld only while
			// both are ticked: acting on ONE of them is the whole remedy.
			assert.doesNotMatch(sentence, /BOTH/);
			assert.doesNotMatch(sentence, /stays withheld/);
			assert.match(sentence, /untick or relabel one of the two in HWiNFO/i);
			assert.match(sentence, /the other comes back on its own/);
		}
	});

	it("a withheld contradictory Gadget row is named as its own condition", () => {
		const snapshot: SensorSnapshot = { ...EMPTY_SNAPSHOT, contradictoryReadingCount: 1 };
		const sentence = statusSentence({ state: "ok", source: "gadget", snapshot });
		assert.match(sentence, /formatted value contradicts its raw value is withheld; the plugin log names the slot/);
		assert.doesNotMatch(sentence, /incomplete name|share a source name/);
	});
});

describe("state-screens: every unavailable reason has its own guidance", () => {
	const unavailable = (reason: HwinfoUnavailableReason): PollerStatus => ({ state: "unavailable", reason, message: "" });
	const REASONS: readonly HwinfoUnavailableReason[] = ["unsupported-platform", "not-running", "busy", "gadget-empty", "access-denied", "disabled", "invalid", "bridge-failed"];

	it("key, dial and PI sentence cover all reasons", () => {
		for (const reason of REASONS) {
			const status = unavailable(reason);
			assert.equal(statusScreen(status)?.lines.length, 2, reason);
			assert.ok((statusDialText(status)?.title ?? "") !== "", reason);
			assert.ok(statusSentence(status).length > 20, reason);
		}
	});

	it("open-time contention never claims HWiNFO is not running", () => {
		// Contention alone does not prove the producer's process state or
		// justify asking the user to restart it.
		const status = unavailable("busy");
		assert.deepEqual(statusScreen(status)?.lines, ["Source busy", "retrying"]);
		assert.equal(statusDialText(status)?.title, "Source busy");
		assert.doesNotMatch(statusScreen(status)?.lines.join(" ") ?? "", /Start HWiNFO/);
		assert.doesNotMatch(statusSentence(status), /not running|Start HWiNFO|restart HWiNFO/);
		assert.doesNotMatch(statusSentence(status), /HWiNFO is running/);
		assert.match(statusSentence(status), /busy|retr/i);
	});

	it("a bridge load failure says reinstall, never restart HWiNFO", () => {
		// An AV-quarantined or missing bin/hwsm.node cannot be fixed by
		// restarting HWiNFO; the screens must not borrow "invalid"'s advice.
		const status = unavailable("bridge-failed");
		assert.deepEqual(statusScreen(status)?.lines, ["Bridge failed", "reinstall"]);
		assert.equal(statusDialText(status)?.value, "reinstall it");
		assert.match(statusSentence(status), /[Rr]einstall/);
		assert.match(statusSentence(status), /security.*report|report.*security/);
		assert.doesNotMatch(statusSentence(status), /restore or allow|allow.*antivirus|often.*quarantine/);
		assert.doesNotMatch(statusSentence(status), /restart HWiNFO/);
	});

	it("access denial and persistent empty storage do not claim a particular cause", () => {
		const denied = unavailable("access-denied");
		assert.deepEqual(statusScreen(denied)?.lines, ["Access denied", "open settings"]);
		assert.doesNotMatch(statusSentence(denied), /Usually|run both elevated|works across privilege/);
		assert.match(statusSentence(denied), /does not identify/);
		assert.doesNotMatch(statusSentence(unavailable("gadget-empty")), /registry is enabled/);
	});

	it("missing update evidence is not diagnosed as a stalled process", () => {
		assert.equal(statusDialText(stale("shared-memory"))?.title, "Not updating");
		assert.match(statusSentence(stale("shared-memory")), /No new Shared Memory.*20s/);
		assert.doesNotMatch(statusSentence(stale("shared-memory")), /HWiNFO stopped updating/);
	});
});

describe("state-screens: failure reasons shared by both providers", () => {
	it("a changing Gadget scan gets retry guidance without a mutex diagnosis", () => {
		const status: PollerStatus = {
			state: "unavailable", reason: "busy",
			message: "Gadget readings changed during the scan. Retrying automatically."
		};
		assert.deepEqual(statusScreen(status)?.lines, ["Source busy", "retrying"]);
		assert.deepEqual(statusDialText(status), { title: "Source busy", value: "retrying" });
		assert.match(statusSentence(status), /retr/i);
		assert.match(statusSentence(status), /Copy support report/);
		assert.doesNotMatch(statusSentence(status), /mutex|shared.memory|HWiNFO is running|restart/i);
	});

	it("Gadget registry access denial routes to settings without naming a shared-memory object", () => {
		const status: PollerStatus = {
			state: "unavailable", reason: "access-denied",
			message: "Reading the Gadget registry was denied."
		};
		assert.deepEqual(statusScreen(status)?.lines, ["Access denied", "open settings"]);
		assert.deepEqual(statusDialText(status), { title: "Access denied", value: "open settings" });
		assert.match(statusSentence(status), /Windows denied access/);
		assert.match(statusSentence(status), /Copy support report/);
		assert.doesNotMatch(statusSentence(status), /shared.memory object|elevat|restart/i);
	});

	it("an invalid source on either provider never promises that a producer restart repairs it", () => {
		for (const message of ["HWSM_REGISTRY_WRONG_TYPE: RegQueryValueExW: the value is not REG_SZ", "Shared memory header did not validate."]) {
			const status: PollerStatus = { state: "unavailable", reason: "invalid", message };
			assert.deepEqual(statusScreen(status)?.lines, ["Source error", "open settings"]);
			assert.deepEqual(statusDialText(status), { title: "Source error", value: "open settings" });
			assert.match(statusSentence(status), /Copy support report/);
			assert.doesNotMatch(statusSentence(status), /restart HWiNFO|usually clears|shared memory did not validate/i);
			// Keep the existing two-line geometry with short recovery wording.
			assert.ok(statusScreen(status)?.lines.every((line) => line.length <= 13));
		}
	});
});

describe("state-screens: one state, one name", () => {
	// A source or selection state has the same first line on a key and on a
	// dial; only the second line may differ, to fit or to name a dial step.
	// Two states keep the key's words but split them differently: the dial
	// has room for "Shared Memory off" and "Needs x64 Windows" on one line.
	const SPLIT_DIFFERENTLY = new Set(["disabled", "unsupported"]);
	const titleOf = (entry: object): string | undefined => ("title" in entry && typeof entry.title === "string" ? entry.title : undefined);
	const shared = Object.keys(EN.face).filter((k) => Object.hasOwn(EN.dial, k));

	it("covers every state a key and a dial both show", () => {
		assert.deepEqual(shared, ["staleGadget", "staleShared", "notRunning", "busy", "gadgetEmpty", "disabled", "accessDenied", "unsupported", "bridgeFailed", "sourceError", "noSelection", "missing"]);
	});

	for (const k of shared) {
		it(`${k}: the dial's title is the key's title`, () => {
			const face = titleOf(EN.face[k as keyof typeof EN.face]);
			const dial = titleOf(EN.dial[k as keyof typeof EN.dial]);
			assert.ok(face !== undefined && dial !== undefined, `${k} has a title on both`);
			if (SPLIT_DIFFERENTLY.has(k)) assert.ok(dial.startsWith(`${face} `), `${k}: "${dial}" starts with the key's "${face}"`);
			else assert.equal(dial, face, k);
		});
	}

	it("the drawn faces agree for every source state, and for a dial with no reading picked", () => {
		const unavailable = (reason: HwinfoUnavailableReason): PollerStatus => ({ state: "unavailable", reason, message: "" });
		const statuses: PollerStatus[] = [stale("shared-memory"), stale("gadget"), ...(["not-running", "busy", "gadget-empty", "access-denied", "invalid", "bridge-failed"] as const).map(unavailable)];
		for (const status of statuses) assert.equal(statusDialText(status)?.title, statusScreen(status)?.lines[0], JSON.stringify(status));
		assert.equal(EN.dial.noSelection.title, noSelectionScreen().lines[0]);
		assert.equal(EN.dial.noSelection.value, "rotate to pick");
	});
});

describe("state-screens: docs/status-screens.md lists every face", () => {
	const page = readFileSync(fileURLToPath(new URL("../docs/status-screens.md", import.meta.url)), "utf8");
	/** Every string leaf of a catalog branch, with its dotted path. */
	const leaves = (node: object, prefix: string): Array<[string, string]> =>
		Object.entries(node).flatMap(([name, value]): Array<[string, string]> => (typeof value === "string" ? [[`${prefix}.${name}`, value]] : leaves(value as object, `${prefix}.${name}`)));

	it("names every key and dial face line", () => {
		const strings = [...leaves(EN.face, "face"), ...leaves(EN.dial, "dial")];
		assert.ok(strings.length >= 45, `expected the face and dial strings, found ${strings.length}`);
		const absent = strings.filter(([, text]) => !page.includes(text)).map(([key, text]) => `${key} "${text}"`);
		assert.deepEqual(absent, [], "docs/status-screens.md lacks these face strings");
	});

	it("describes the current release, not 1.7", () => {
		assert.doesNotMatch(page, /This page describes 1\.7/);
	});
});

describe("a saved reading HWiNFO does not list", () => {
	const GONE = "e0002000:0:1000000";
	const words = (svg: string): string[] => [...svg.matchAll(/<text[^>]*>([^<]*)<\/text>/g)].map((m) => m[1] as string);
	const on = (source: "shared-memory" | "gadget"): PollerStatus => ({ state: "ok", snapshot: EMPTY_SNAPSHOT, source });
	const key = (settings: ReadingSettings, source: "shared-memory" | "gadget" = "shared-memory"): string[] => words(compose({ readingKey: GONE, ...settings }, on(source)));
	const savedAs = { [GONE]: { label: "GPU Temperature", unit: "°C" } };

	it("is named on the key by the key's own label, else by the label it was picked under, else the key says pick again", () => {
		assert.deepEqual(key({}), ["Sensor missing", "pick again"]);
		assert.deepEqual(key({ savedAs }), ["Sensor missing", "GPU Temperature"]);
		assert.deepEqual(key({ savedAs, label: " Card " }), ["Sensor missing", "Card"]);
		for (const junk of [[], "x", { [GONE]: "GPU" }, { [GONE]: { label: 5 } }, { other: { label: "Fan" } }]) assert.deepEqual(key({ savedAs: junk }), ["Sensor missing", "pick again"], JSON.stringify(junk));
	});

	it("says so once for a layout none of whose readings is listed", () => {
		for (const keyLayout of ["dual", "triple", "quad"]) assert.deepEqual(key({ keyLayout, secondaryReadingKey: "e0002000:0:5000000", savedAs }), ["Sensor missing", "GPU Temperature"], keyLayout);
	});

	it("a name longer than the key is cut inside it on either font", () => {
		const long = "GPU Memory Junction Temperature of the second card";
		for (const id of ["tahoma", "segoe-ui"] as const) {
			setFaceFont(id);
			try {
				assert.match(key({ label: long })[1] ?? "", /^GPU Memory J?.*…$/, id);
				assert.deepEqual(key({}), ["Sensor missing", "pick again"], id);
			} finally {
				setFaceFont("tahoma");
			}
		}
	});

	it("reads as Shared Memory off, on a key and a dial, while the plugin reads Gadget; a Gadget reading missing there stays missing", () => {
		assert.deepEqual(key({ savedAs }, "gadget"), ["Shared Memory", "is off"]);
		assert.deepEqual(key({ readingKey: "g:Board:Fan" }, "gadget"), ["Sensor missing", "Fan"], "its key holds its name");
		const dial = (readingKey: string, source: "shared-memory" | "gadget"): string => words(composeDialSvg({ settings: { readingKey }, stats: new SessionStatsStore(), statMode: "current", overlay: null, pinned: false, cyclePaused: false }, on(source), () => [])).join(" / ");
		assert.match(dial(GONE, "gadget"), /^Shared Memory off \/ enable in HWiNFO/);
		assert.match(dial(GONE, "shared-memory"), /^Sensor missing \/ waiting/);
		// Data source set to Gadget only: HWiNFO may well share, so no face says it does not.
		const forced = mock.method(poller, "getSourceMode", () => "gadget");
		try {
			assert.deepEqual(key({ savedAs }, "gadget"), ["Sensor missing", "GPU Temperature"]);
			assert.match(dial(GONE, "gadget"), /^Sensor missing \/ waiting/);
		} finally {
			forced.mock.restore();
		}
	});
});

describe("keyLabel salvage", () => {
	it("uses a trimmed custom label, falls back on blank or non-string junk", () => {
		assert.equal(keyLabel(" CCD1 ", "fallback"), "CCD1");
		assert.equal(keyLabel("", "fallback"), "fallback");
		assert.equal(keyLabel("   ", "fallback"), "fallback");
		assert.equal(keyLabel(undefined, "fallback"), "fallback");
		// Settings are untyped JSON at runtime: junk shapes degrade, never throw.
		assert.equal(keyLabel(42, "fallback"), "fallback");
		assert.equal(keyLabel({ junk: true }, "fallback"), "fallback");
		assert.equal(keyLabel(null, "fallback"), "fallback");
	});
});
