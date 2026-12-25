/**
 * The bytes every settings panel shares (ui/pi-client.js, pi-model.js and
 * pi-shell.js) in a node vm, over a page that holds only the elements a
 * suite gives it, with the Stream Deck app's end of the socket in the
 * suite's hands: the order in which documents and plugin messages reach the
 * panel is the suite's to choose. Not a browser: no layout, no timer runs.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";

const ui = (name: string): string => readFileSync(new URL(`../com.lawrensen.hwinfo.sdPlugin/ui/${name}`, import.meta.url), "utf8");

export type PanelPage = {
	/** The page's globals: SDPIComponents, hwModel, hwShell. */
	readonly globals: Record<string, unknown>;
	/** Runs more shipped code on the page. */
	run(source: string): void;
	/** The app hands over the action and its settings; the socket opens. */
	connect(settings: Record<string, unknown>): Promise<void>;
	/** One message from the app, handled before this settles. */
	deliver(event: string, payload: unknown): Promise<void>;
};

export function panelPage(options: {
	readonly kind: "key" | "dial";
	readonly context: string;
	readonly now: () => number;
	readonly elements?: ReadonlyMap<string, unknown>;
	/** What the panel sends the app, as parsed from the socket. */
	readonly sent: (event: string, payload: Record<string, unknown>) => void;
}): PanelPage {
	const settled = async (): Promise<void> => {
		for (let i = 0; i < 4; i++) await new Promise((resolve) => setImmediate(resolve));
	};
	const element = (): Record<string, unknown> => ({ dataset: {}, style: {}, setAttribute() {}, removeAttribute() {}, hasAttribute: () => false, addEventListener() {}, appendChild() {} });
	// What the panel's client sets on its socket, and the send it calls.
	const socket: { onopen?: () => void; onmessage?: (ev: { data: string }) => void; send(text: string): void } = {
		send: (text) => {
			const { event, payload } = JSON.parse(text) as { event: string; payload: Record<string, unknown> };
			options.sent(event, payload);
		}
	};
	const page: Record<string, unknown> = {
		document: {
			body: { ...element(), dataset: { kind: options.kind } },
			head: element(),
			documentElement: element(),
			addEventListener() {},
			createElement: element,
			getElementById: (id: string) => options.elements?.get(id) ?? null,
			querySelector: () => null,
			querySelectorAll: () => []
		},
		console: { error: (...a: unknown[]) => assert.fail(`the panel logged an error: ${a.join(" ")}`) },
		performance: { now: options.now, mark() {} },
		setTimeout: () => 0,
		clearTimeout() {},
		requestAnimationFrame: () => 0,
		addEventListener() {},
		// new WebSocket() answers with the one socket above.
		WebSocket: function WebSocket() {
			return socket;
		}
	};
	page.window = page;
	page.self = page;
	vm.createContext(page);
	for (const name of ["pi-client.js", "pi-model.js", "pi-shell.js"]) vm.runInContext(ui(name), page, { filename: name });
	return {
		globals: page,
		run: (source) => void vm.runInContext(source, page),
		connect: async (settings) => {
			(page.connectElgatoStreamDeckSocket as (...args: string[]) => void)("1", "pi", "registerPropertyInspector", "{}", JSON.stringify({ action: "action", context: options.context, payload: { settings } }));
			socket.onopen?.();
			await settled();
		},
		deliver: async (event, payload) => {
			socket.onmessage?.({ data: JSON.stringify({ event, context: options.context, payload }) });
			await settled();
		}
	};
}
