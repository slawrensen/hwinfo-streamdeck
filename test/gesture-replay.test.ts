/**
 * Replays every checked-in event trace (test/traces/*.json) through the
 * shipped SensorDialAction, the way the app drives it: events in, and out
 * come the commands it ran, the document it stored and the hints it sent.
 * Stood in for are only its edges: the app's dial handles, the readings and
 * the clock. The traces are synthetic and use the recorder's field names
 * (src/recorder.ts), so a capture from real hardware can replace any of
 * them without changing this file.
 */
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { afterEach, describe, it, mock } from "node:test";

import { SensorDialAction, type DialSettings, type InstanceState } from "../src/actions/sensor-dial";
import type { Reading, SensorSnapshot } from "../src/hwinfo/types";
import { poller, type PollerStatus } from "../src/poller";

type Hints = { rotate?: string; push?: string; touch?: string; longTouch?: string };

type TraceEvent = {
	context: string;
	event: "dialDown" | "dialUp" | "dialRotate" | "touchTap" | "willAppear" | "willDisappear" | "deviceDisconnect" | "deviceReconnect";
	mono: number;
	ticks?: number;
	pressed?: boolean;
	hold?: boolean;
	tapX?: number;
};

/** What a dial has done by the end of its trace. A trace names the fields it
 * holds; one this file does not know fails it. */
type Outcome = {
	/** Every command its gestures ran, in order, with the ticks of a turn. */
	commands?: string[];
	/** The reading in the settings the app has stored for it. */
	selection?: string;
	statMode?: string;
	paused?: boolean;
	pinned?: boolean;
	/** The gesture hints it last sent for the app to show; null asks the app
	 * for the manifest's own words. */
	hints?: Hints | null;
};

type TraceFixture = {
	name: string;
	description?: string;
	contexts: Record<string, { settings: DialSettings; device: string }>;
	events: TraceEvent[];
	expect: Record<string, Outcome>;
};

/** Two sensors with two readings each, and one with a single reading. */
function standardSnapshot(): SensorSnapshot {
	const reading = (key: string, sensorIndex: number): Reading => ({ key, type: 1, sensorIndex, id: 0, label: key, unit: "°C", value: 50, valueMin: 40, valueMax: 60, valueAvg: 50 });
	const readings = [reading("a:0:1", 0), reading("a:0:2", 0), reading("b:0:1", 1), reading("b:0:2", 1), reading("c:0:1", 2)];
	return { pollTime: 0, version: 1, revision: 1, sensors: [], readings, byKey: new Map(readings.map((r) => [r.key, r])) };
}

/** The action's own members the rig reads: its dials on and off screen, and
 * the one method every gesture's command goes through. */
type Seam = {
	instances: Map<string, InstanceState>;
	hidden: Map<string, { state: InstanceState }>;
	executeCommand(dial: { id: string }, state: InstanceState, command: string, ticks: number): Promise<void>;
};

/** Runs the trace and answers with what each dial did, in the fields the
 * trace holds it to. */
async function replay(fixture: TraceFixture): Promise<Record<string, Outcome>> {
	let mono = 0;
	const status: PollerStatus = { state: "ok", snapshot: standardSnapshot(), source: "shared-memory" };
	mock.method(performance, "now", () => mono);
	mock.method(poller, "onTick", () => {});
	mock.method(poller, "retain", () => {});
	mock.method(poller, "release", () => {});
	mock.method(poller, "getStatus", () => status);

	const action = new SensorDialAction();
	const seam = action as unknown as Seam;
	const run = seam.executeCommand.bind(action);
	const commands = new Map<string, string[]>();
	seam.executeCommand = (dial, state, command, ticks) => {
		if (command !== "none") commands.get(dial.id)?.push(ticks === 0 ? command : `${command}:${ticks}`);
		return run(dial, state, command, ticks);
	};

	const dials = new Map(
		Object.entries(fixture.contexts).map(([id, { settings, device }], column) => {
			const dial = {
				id,
				device: { id: device, name: "fixture" },
				coordinates: { column, row: 0 },
				/** The document as the app keeps it: JSON, replaced by each write. */
				stored: settings,
				hints: undefined as Hints | null | undefined,
				isDial: () => true,
				isKey: () => false,
				setFeedback: () => Promise.resolve(),
				setTriggerDescription: (hints?: Hints) => {
					dial.hints = hints ?? null;
					return Promise.resolve();
				},
				setSettings: (next: DialSettings) => {
					dial.stored = JSON.parse(JSON.stringify(next)) as DialSettings;
					return Promise.resolve();
				}
			};
			return [id, dial] as const;
		})
	);
	Object.defineProperty(action, "actions", { get: () => [...dials.values()].filter((dial) => seam.instances.has(dial.id)) });
	const dialOf = (id: string) => {
		const dial = dials.get(id);
		assert.ok(dial !== undefined, `the trace names no context ${id}`);
		return dial;
	};
	const sent = (id: string, payload: object = {}) => {
		const dial = dialOf(id);
		return { action: dial, payload: { settings: dial.stored, coordinates: dial.coordinates, ...payload } } as never;
	};

	for (const id of dials.keys()) {
		commands.set(id, []);
		action.onWillAppear(sent(id));
	}
	for (const e of fixture.events) {
		mono = e.mono;
		switch (e.event) {
			case "willAppear":
				action.onWillAppear(sent(e.context));
				break;
			case "willDisappear":
				action.onWillDisappear(sent(e.context));
				break;
			case "deviceDisconnect":
				action.deviceDisconnected(dialOf(e.context).device.id);
				break;
			case "deviceReconnect":
				action.deviceConnected(dialOf(e.context).device.id);
				break;
			case "dialDown":
				await action.onDialDown(sent(e.context));
				break;
			case "dialUp":
				await action.onDialUp(sent(e.context));
				break;
			case "dialRotate":
				await action.onDialRotate(sent(e.context, { ticks: e.ticks ?? 1, pressed: e.pressed === true }));
				break;
			case "touchTap":
				await action.onTouchTap(sent(e.context, { hold: e.hold === true, tapPos: [e.tapX ?? 100, 50] }));
				break;
			default:
				assert.fail(`no such event: ${JSON.stringify(e)}`);
		}
	}
	for (const { overlayTimer } of seam.instances.values()) if (overlayTimer !== null) clearTimeout(overlayTimer);

	const outcomeOf = (id: string, expected: Outcome): Outcome => {
		const state = seam.instances.get(id) ?? seam.hidden.get(id)?.state;
		assert.ok(state !== undefined, `${id} is neither on screen nor parked`);
		const dial = dialOf(id);
		const all: Outcome = {
			commands: commands.get(id),
			selection: dial.stored.readingKey,
			statMode: state.statMode,
			paused: state.cyclePaused,
			pinned: state.pinned,
			hints: dial.hints
		};
		return Object.fromEntries(Object.keys(expected).map((field) => [field, all[field as keyof Outcome]]));
	};
	return Object.fromEntries(Object.entries(fixture.expect).map(([id, expected]) => [id, outcomeOf(id, expected)]));
}

describe("event traces through the shipped dial action", () => {
	afterEach(() => mock.restoreAll());

	const dir = new URL("./traces/", import.meta.url);
	const files = readdirSync(dir).filter((file) => file.endsWith(".json")).sort();
	assert.ok(files.length >= 11, `expected the full synthetic trace set, found ${files.length}`);

	for (const file of files) {
		const fixture = JSON.parse(readFileSync(new URL(file, dir), "utf8")) as TraceFixture;
		it(`${file}: ${fixture.name}`, async () => {
			assert.deepEqual(await replay(fixture), fixture.expect);
		});
	}
});
