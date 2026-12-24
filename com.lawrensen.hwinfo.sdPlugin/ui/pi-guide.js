/* What an empty key offers, right under the status box: this PC's readings by
   role, one press each, one press for the page's empty keys, and the row
   that takes a press back. pi-model.js says when a key is empty (statusOf)
   and which readings to offer (offersOf); the plugin does the writing
   (src/page-fill.ts), so a press here saves what a pick in the reading list
   saves. Opening, pointing, focusing, trying a reading and choosing a GPU
   write nothing.

   Everything is built inside #guide, beside the status box's live region
   and never in it, so a rebuild there cannot take a row from under the
   pointer. The row that undoes a press comes from the plugin's record on
   each preview, never from this panel's memory: it is there after a reload,
   on the other filled keys, and while HWiNFO is stopped. */
/* global SDPIComponents, hwShell, hwT */
(() => {
	"use strict";

	const root = document.getElementById("guide");
	const hw = hwShell;
	// A dial shows a reading as soon as it is turned; it has no card.
	if (root === null || hw.kind !== "key") return;
	const client = SDPIComponents.streamDeckClient;
	const { model, state } = hw;
	const T = hwT;
	const ANSWER_MS = 3000;
	/** Values older than this are asked for again when a row is aimed at. */
	const VALUES_MS = 10_000;

	const add = (parent, tag, className, text = "") => {
		const el = parent.appendChild(document.createElement(tag));
		el.className = className;
		el.textContent = text;
		if (tag === "button") el.type = "button";
		return el;
	};
	const done = add(root, "div", "hw-guide-done");
	const doneText = add(done, "p", "");
	const undo = add(done, "button", "hw-link", T("pi.guide.undo", "Undo"));
	const card = add(root, "div", "hw-guide-card");
	const head = add(card, "div", "hw-guide-head");
	add(head, "p", "hw-guide-title", T("pi.guide.pressAReading", "Press a reading for this key")).id = "guide-title";
	const gpuEl = add(head, "select", "hw-guide-gpu");
	gpuEl.setAttribute("aria-label", T("pi.guide.gpuOfTheRows", "GPU the GPU rows read"));
	// One Tab stop; arrow keys move between the rows (APG toolbar).
	const list = add(card, "div", "hw-guide-rows");
	list.setAttribute("role", "toolbar");
	list.setAttribute("aria-orientation", "vertical");
	list.setAttribute("aria-labelledby", "guide-title");
	const foot = add(card, "div", "hw-guide-foot");
	const fill = add(foot, "button", "hw-btn hw-guide-fill");
	add(foot, "button", "hw-link", T("pi.guide.searchAll", "Search all readings")).dataset.reveal = "picker-search";

	let gpu; // the GPU chosen here; the model's own until then
	let offered = []; // the rows on screen
	let gpuNames = [];

	// --- a press ---------------------------------------------------------------
	let asking = null; // { opId, timer, held }: the request the plugin has not answered
	let said = ""; // what came of the last press, when no undo row says it
	// After an answer: where focus goes once it shows, as the pressed control
	// goes away. "undo" after a press that wrote, "rows" after an undo.
	let focusOn = null;
	let unsaid = false; // the outcome is still to be said
	hw.announce("guide", ""); // primed: the first outcome is said

	// The plugin writes this key's settings while it fills: a whole-document
	// save made here from the copy before that would put the reading back
	// out. So the panel's own saves wait for the answer.
	const save = client.setSettings;
	client.setSettings = (doc) => {
		if (asking === null) return save(doc);
		asking.held = doc;
		return Promise.resolve();
	};

	function ask(message) {
		if (asking !== null) return;
		hw.flushPending(); // typed text goes out first, and is kept
		said = "";
		requestAnimationFrame(() => {
			if (asking !== null) return;
			const opId = `guide-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
			asking = { opId, held: null, timer: setTimeout(() => settle(null), ANSWER_MS) };
			client.send("sendToPlugin", { ...message, opId });
		});
	}

	function settle(answer) {
		const { held, timer } = asking;
		clearTimeout(timer);
		asking = null;
		const wrote = answer?.settings ?? null;
		if (wrote !== null) {
			// The plugin wrote two fields; whatever else was saved here since
			// is newer than its copy.
			const doc = held === null ? wrote : { ...held, readingKey: wrote.readingKey, savedAs: wrote.savedAs };
			client.didReceiveSettings.dispatch({ payload: { settings: doc } });
		}
		if (held !== null) client.setSettings(wrote === null ? held : state.settings);
		said = answer === null ? T("pi.guide.noAnswer", "No answer from the plugin.") : answer.op === "undo" ? undoneWords(answer) : answer.ok ? "" : T("pi.guide.notSet", "Nothing was set. The list is loaded again: press once more.");
		if (answer?.ok === false) client.send("sendToPlugin", { event: "getSensorTree" });
		focusOn = answer?.ok !== true ? null : answer.op === "undo" ? "rows" : "undo";
		unsaid = true;
		hw.scheduleRender();
	}

	const count = (n, one, many) => (n === 1 ? one : many.replace("{count}", String(n)));
	const undoneWords = ({ written, changed }) =>
		[
			written === 0 ? "" : count(written, T("pi.guide.emptyAgainOne", "This key is empty again."), T("pi.guide.emptyAgain", "{count} keys are empty again.")),
			changed === 0 ? "" : count(changed, T("pi.guide.changedSinceOne", "1 changed since and stays."), T("pi.guide.changedSince", "{count} changed since and stay."))
		].join(" ").trim();
	const filledWords = (offer) =>
		[
			count(offer.count, state.settings.readingKey ? T("pi.guide.keySet", "This key is set.") : T("pi.guide.filledOne", "1 key filled."), T("pi.guide.filled", "{count} keys filled.")),
			offer.left === 0 ? "" : T("pi.guide.stillEmpty", "{count} still empty.", { count: offer.left })
		].join(" ").trim();

	client.sendToPropertyInspector.subscribe((ev) => {
		const p = ev?.payload;
		if (p?.context !== state.context) return;
		if (p.event === "fillResult" && p.opId === asking?.opId) settle(p);
		else if (p.event === "triedReading" && p.opId === trying?.opId) tried(p);
	});
	list.addEventListener("click", (ev) => {
		const row = ev.target.closest(".hw-guide-row");
		if (row !== null) ask({ event: "fillKeys", scope: "key", readings: [row.dataset.key] });
	});
	fill.addEventListener("click", () => ask({ event: "fillKeys", scope: "page", readings: offered.map((row) => row.key) }));
	undo.addEventListener("click", () => ask({ event: "undoFill" }));
	// A pick in the reading list is the newer word.
	hw.on("settings", (ev) => {
		if (ev.origin === "local") said = "";
	});

	// --- trying a reading: the header's picture ----------------------------------
	// The header shows this key with the pointed or focused row's reading, as
	// the deck would draw it. One request at a time; the last row aimed at
	// is the one that counts.
	let trying = null; // { opId, at }
	let valuesAt = 0; // when the rows' values were last asked for
	let aimed = null; // the reading aimed at
	function aim() {
		const row = card.hidden ? null : (list.querySelector(".hw-guide-row:hover") ?? list.querySelector(".hw-guide-row:focus-visible"));
		const key = row?.dataset.key ?? null;
		if (row !== null) {
			// Only a name the row cuts needs its whole text shown over the card.
			const name = row.querySelector(".hw-guide-label");
			if (name.scrollWidth > name.clientWidth) row.dataset.whole = row.title;
			else delete row.dataset.whole;
			if (performance.now() - Math.max(valuesAt, state.treeAt) > VALUES_MS) {
				valuesAt = performance.now();
				client.send("sendToPlugin", { event: "getSensorTree" });
			}
		}
		if (key === aimed) return;
		aimed = key;
		if (key === null) show("");
		else if (trying === null || performance.now() - trying.at > ANSWER_MS) send(key);
	}
	function send(key) {
		trying = { opId: `try-${Math.random().toString(36).slice(2, 10)}`, at: performance.now() };
		client.send("sendToPlugin", { event: "tryReading", opId: trying.opId, key });
	}
	function tried({ key, face }) {
		trying = null;
		if (key === aimed) show(face);
		else if (aimed !== null) send(aimed);
	}
	function show(face) {
		if (state.tried === face) return;
		state.tried = face;
		hw.scheduleRender();
	}
	for (const event of ["pointerover", "pointerleave", "focusin", "focusout"]) list.addEventListener(event, aim);

	list.addEventListener("keydown", (ev) => {
		const rows = [...list.children];
		const at = rows.indexOf(document.activeElement);
		const to = { ArrowUp: at - 1, ArrowDown: at + 1, Home: 0, End: rows.length - 1 }[ev.key];
		if (at < 0 || to === undefined) return;
		ev.preventDefault();
		const next = rows[(to + rows.length) % rows.length];
		for (const row of rows) row.tabIndex = row === next ? 0 : -1;
		next.focus();
	});

	// --- drawing -----------------------------------------------------------------
	gpuEl.addEventListener("change", () => {
		gpu = Number(gpuEl.value);
		hw.scheduleRender();
	});

	function rowOf({ key, words, label, source }) {
		const row = document.createElement("button");
		row.type = "button";
		row.className = "hw-guide-row";
		row.dataset.key = key;
		row.tabIndex = -1;
		row.title = `${label} · ${source}`;
		add(row, "span", "hw-guide-name", words);
		add(row, "span", "hw-guide-label", ` · ${label}`);
		add(row, "span", "hw-guide-value");
		return row;
	}

	function renderCard() {
		const groups = state.tree.groups;
		const roles = model.rolesOf(groups);
		const names = roles.gpus.map((g) => g.name);
		if (JSON.stringify(names) !== JSON.stringify(gpuNames)) {
			gpuNames = names;
			gpu = undefined;
			const short = names.map(model.gpuName);
			gpuEl.replaceChildren(...short.map((name, i) => new Option(short.indexOf(name) === short.lastIndexOf(name) ? name : `${name} (${i + 1})`, String(i))));
		}
		gpuEl.hidden = names.length < 2;
		gpuEl.value = String(gpu ?? roles.gpu);
		gpuEl.title = names[gpu ?? roles.gpu];

		const page = state.preview.page ?? { empty: 0, shown: [] };
		const rows = model.offersOf(groups, { gpu, shown: page.shown });
		if (JSON.stringify(rows.map((row) => row.key)) !== JSON.stringify(offered.map((row) => row.key))) {
			offered = rows;
			hw.replaceKeepingFocus(list, rows.map(rowOf), foot.lastChild);
			const stop = list.contains(document.activeElement) ? document.activeElement : list.firstChild;
			if (stop !== null) stop.tabIndex = 0;
		}
		head.hidden = rows.length === 0;
		const uses = Math.min(page.empty, rows.length);
		fill.hidden = uses < 2;
		fill.textContent = T("pi.guide.fillKeys", "Fill {count} empty keys on this page", { count: uses });
		for (const [i, row] of [...list.children].entries()) {
			row.toggleAttribute("data-uses", i < uses);
			const value = hw.pickers.treeEntryOf(row.dataset.key)?.reading.display ?? "";
			if (row.lastChild.textContent !== value) row.lastChild.textContent = value;
		}
	}

	card.hidden = done.hidden = root.hidden = true;
	hw.on("render", () => {
		const offer = state.preview?.undo;
		const words = [offer === undefined ? "" : filledWords(offer), said].join(" ").trim();
		const was = [card.hidden, done.hidden].join();
		card.hidden = state.status.id !== "empty";
		done.hidden = words === "";
		root.hidden = card.hidden && done.hidden;
		if (!card.hidden) renderCard();
		if (doneText.textContent !== words) doneText.textContent = words;
		undo.hidden = offer === undefined;
		// The card keeps the height it opened with, whatever its rows become.
		if (!card.hidden && card.style.minHeight === "") card.style.minHeight = `${card.offsetHeight}px`;
		// What slides under a resting pointer takes no press of the last gesture.
		if (was !== [card.hidden, done.hidden].join()) hw.markPanelScroll();
		if (card.hidden) aim();
		// The undo comes with the preview, a moment after the answer.
		if (focusOn === "undo" && offer === undefined) return;
		if (unsaid) hw.announce("guide", words, { repeat: true });
		unsaid = false;
		if (focusOn === "undo") undo.focus({ preventScroll: true });
		else if (focusOn === "rows") (card.hidden ? document.querySelector("#sec-reading > summary") : list.querySelector('[tabindex="0"]'))?.focus({ preventScroll: true });
		focusOn = null;
	});
})();
