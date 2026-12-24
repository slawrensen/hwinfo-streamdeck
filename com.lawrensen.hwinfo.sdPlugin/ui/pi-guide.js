/* What helps next, right under the status box. An empty key gets this PC's
   readings by role, one press each, and one press for the page's empty
   keys. A key, dial or strip that lacks a reading gets up to two others to
   show in its place, on every page. A row takes the last press back.
   pi-model.js says what this key or dial needs (statusOf) and which
   readings to offer (offersOf, standInsFor); the plugin does the writing. A
   reading set here saves what a pick in the reading list saves
   (src/page-fill.ts); one shown in place of another is a row of a shared
   list, and no key or dial is written (src/hwinfo/stand-ins.ts). Opening,
   pointing, focusing, trying a reading and choosing a GPU write nothing.

   Everything is built inside #guide, beside the status box's live region
   and never in it, so a rebuild there cannot take a row from under the
   pointer. The row that undoes a fill comes from the plugin's record on each
   preview, never from this panel's memory: it is there after a reload, on
   the other filled keys, and while HWiNFO is stopped. A reading shown in
   place of another is undone from the open panel that pressed it, and at
   any time from the line under Reading and from the list under Reading
   links. */
/* global SDPIComponents, hwShell, hwT */
(() => {
	"use strict";

	const root = document.getElementById("guide");
	const served = document.getElementById("reading-standin");
	if (root === null || served === null) return;
	const hw = hwShell;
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
	// What can show in place of a missing reading.
	const offer = add(root, "div", "hw-guide-card");
	offer.setAttribute("role", "group");
	offer.setAttribute("aria-labelledby", "offer-title");
	const offerTitle = add(offer, "p", "hw-guide-title");
	offerTitle.id = "offer-title";
	// Each sentence keeps to its own line where both do not fit one.
	const offerNotes = add(offer, "p", "hw-guide-notes");
	const offerNote = [add(offerNotes, "span", ""), (offerNotes.append(" "), add(offerNotes, "span", ""))];
	const picks = add(offer, "div", "");
	const pickOther = add(offer, "button", "hw-link");
	pickOther.dataset.statusAction = "pick";
	// The line under Reading, while another reading shows in place of one.
	const servedWords = add(served, "span", "");
	served.append(" ");
	const servedAct = add(served, "button", "hw-link");
	const servedHome = served.previousElementSibling;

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
	const newId = (kind) => `${kind}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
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
		if (asking !== null || placing) return;
		hw.flushPending(); // typed text goes out first, and is kept
		said = "";
		requestAnimationFrame(() => {
			if (asking !== null) return;
			const opId = newId("guide");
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
		focusOn = answer === null ? null : answer.op === "undo" ? "rows" : answer.written > 0 ? "undo" : null;
		if (focusOn !== null) said = focusOn === "rows" ? undoneWords(answer) : "";
		else if (answer === null) said = noAnswer();
		else {
			said = T("pi.guide.notSet", "Nothing was set. The list is loaded again: press once more.");
			client.send("sendToPlugin", { event: "getSensorTree" });
		}
		unsaid = true;
		hw.scheduleRender();
	}

	const noAnswer = () => T("pi.guide.noAnswer", "No answer from the plugin.");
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
	undo.addEventListener("click", () => {
		if (inPlace()) void place("remove", placed, "rows");
		else ask({ event: "undoFill" });
	});
	// A pick in the reading list is the newer word.
	hw.on("settings", (ev) => {
		if (ev.origin === "local") said = "";
	});

	// --- another reading in place of a missing one ---------------------------------
	let basis = ""; // the shared list's, from the newest message that has it
	let placing = false; // a press the plugin has not answered: the card keeps still
	let placed = null; // the pair this panel set last, which Undo takes out
	/** The pair is in force for a reading of this key or dial. */
	const inPlace = () => (state.preview?.standIn ?? []).some((pair) => pair.from === placed?.from && pair.to === placed.to);
	/** One edit of the shared list, once the shared settings are here; focus
	 * goes to `then` after it, to Undo after a set. */
	async function place(op, { from, to }, then) {
		if (placing || asking !== null) return;
		placing = true;
		said = "";
		const heard = await Promise.race([hw.globalsReady.then(() => true), new Promise((done) => setTimeout(done, ANSWER_MS, false))]);
		const answer = heard ? await hw.applyGlobalField({ event: "editStandIn", opId: newId("place"), op, from, to, baseSignature: basis }) : null;
		placing = false;
		if (answer?.signature) basis = answer.signature;
		if (answer?.ok === true) {
			placed = op === "set" ? { from, to } : null;
			// The plugin draws it before it answers, so the preview has it.
			focusOn = inPlace() ? "undo" : then;
		} else said = answer?.reasonText || noAnswer();
		unsaid = true;
		hw.scheduleRender();
	}
	let lists = null; // what is missing and what shows in place of it
	hw.on("preview", (p) => {
		basis = p.standInBasis ?? basis;
		if (p.state !== "ok") return;
		// Either changed, so the reading list in hand is an old one.
		const now = JSON.stringify([p.missingKeys, p.standIn]);
		if (lists !== null && lists !== now) client.send("sendToPlugin", { event: "getSensorTree" });
		lists = now;
	});
	servedAct.addEventListener("click", () => {
		const pairs = state.preview?.standIn ?? [];
		if (pairs.length === 1) void place("remove", pairs[0], "section");
		else hw.reveal("sec-links");
	});

	// --- trying a reading: the header's picture ----------------------------------
	// The header shows this key with the pointed or focused row's reading, as
	// the deck would draw it. One request at a time; the last row aimed at
	// is the one that counts. A dial has no such picture.
	let trying = null; // { opId, at }
	let valuesAt = 0; // when the rows' values were last asked for
	let aimed = null; // the row aimed at: { key, from }, from only in place of one
	function aim() {
		const row = root.querySelector("[data-key]:hover") ?? root.querySelector("[data-key]:is(:focus-visible, :has(:focus-visible))");
		const now = row === null || hw.kind !== "key" ? null : { key: row.dataset.key, from: row.dataset.from };
		if (row !== null) {
			// Only a name the row cuts needs its whole text shown over the card.
			const name = row.querySelector(".hw-guide-label");
			if (name !== null && name.scrollWidth > name.clientWidth) row.dataset.whole = row.title;
			else delete row.dataset.whole;
			if (performance.now() - Math.max(valuesAt, state.treeAt) > VALUES_MS) {
				valuesAt = performance.now();
				client.send("sendToPlugin", { event: "getSensorTree" });
			}
		}
		if (now?.key === aimed?.key && now?.from === aimed?.from) return;
		aimed = now;
		if (aimed === null) show("");
		else if (trying === null || performance.now() - trying.at > ANSWER_MS) send();
	}
	function send() {
		trying = { opId: newId("try"), at: performance.now(), row: aimed };
		client.send("sendToPlugin", { event: "tryReading", opId: trying.opId, ...aimed });
	}
	function tried({ face }) {
		const { row } = trying;
		trying = null;
		if (row === aimed) show(face);
		else if (aimed !== null) send();
	}
	function show(face) {
		if (state.tried === face) return;
		state.tried = face;
		hw.scheduleRender();
	}
	for (const event of ["pointerover", "pointerleave", "focusin", "focusout"]) root.addEventListener(event, aim);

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
		const row = add(document.createDocumentFragment(), "button", "hw-guide-row");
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
		if (JSON.stringify(rows) !== JSON.stringify(offered)) {
			offered = rows;
			hw.replaceKeepingFocus(list, rows.map(rowOf), foot.lastChild);
			const stop = list.contains(document.activeElement) ? document.activeElement : list.firstChild;
			if (stop !== null) stop.tabIndex = 0;
		}
		head.hidden = rows.length === 0;
		const uses = Math.min(page.empty, rows.length);
		fill.hidden = uses < 2;
		fill.textContent = T("pi.guide.fillKeys", "Fill {count} empty keys on this page", { count: uses });
		for (const [i, row] of [...list.children].entries()) row.toggleAttribute("data-uses", i < uses);
	}

	const setText = (el, text) => {
		if (el.textContent !== text) el.textContent = text;
	};
	/** A reading to show in place of the missing one: its name and value,
	 * its whole source under them, and the press. */
	function pickOf(from, { key, label, source }) {
		const row = add(document.createDocumentFragment(), "div", "hw-guide-pick");
		row.dataset.key = key;
		row.dataset.from = from;
		add(row, "p", "", `${label} `).appendChild(document.createElement("span")).className = "hw-guide-value";
		const show = add(row, "button", "hw-btn", T("pi.guide.showThis", "Show this instead"));
		show.setAttribute("aria-label", `${show.textContent}: ${label}, ${source}`);
		show.addEventListener("click", () => void place("set", { from, to: key }, "rows"));
		add(row, "p", "hw-guide-source", source);
		return row;
	}
	let offeredNow = "";
	function renderOffer({ from, rows, title, notes, pick }) {
		setText(offerTitle, title);
		for (const [i, note] of offerNote.entries()) setText(note, notes[i]);
		setText(pickOther, pick);
		const now = JSON.stringify([from, rows]);
		if (now === offeredNow) return;
		offeredNow = now;
		hw.replaceKeepingFocus(picks, rows.map((row) => pickOf(from, row)), pickOther);
	}

	/** The line under Reading while another reading shows in place of one of
	 * this action's; in the strip's section for a dial in a strip, whose
	 * Reading section steps aside. */
	function renderServed() {
		const pairs = state.preview?.standIn ?? [];
		served.hidden = pairs.length === 0;
		if (served.hidden) return;
		const name = model.lostName(state.settings, pairs[0].from);
		const more = pairs.length - 1;
		setText(servedWords, more === 0 ? T("pi.guide.inPlaceOf", "In place of {name}, which HWiNFO no longer lists.", { name }) : T("pi.guide.inPlaceOfMore", "In place of {name} and {count} more, which HWiNFO no longer lists.", { name, count: more }));
		setText(servedAct, more === 0 ? T("pi.links.remove", "Remove") : T("pi.guide.seeLinks", "Reading links"));
		const home = model.stripJoined(hw.kind, state.preview) ? document.getElementById("strip-note") : servedHome;
		if (served.previousElementSibling !== home) home.after(served);
	}
	const placedWords = (lacking) => [T("pi.guide.shownInPlace", "Shown in its place on every page."), lacking === 0 ? "" : count(lacking, T("pi.guide.stillMissingOne", "1 key or dial here still misses a reading."), T("pi.guide.stillMissing", "{count} keys and dials here still miss a reading."))].join(" ").trim();

	const onScreen = (el) => el !== null && el.getClientRects().length > 0;
	const focused = () => root.contains(document.activeElement) || served.contains(document.activeElement);
	/** The section under the card: Reading, or Strip for a dial in one. */
	const section = () => ["sec-reading", "sec-strip"].map((id) => document.querySelector(`#${id} > summary`)).find(onScreen);

	card.hidden = offer.hidden = done.hidden = root.hidden = true;
	hw.on("render", () => {
		if (placing) return;
		const had = focused();
		const filled = state.preview?.undo;
		const words = [inPlace() ? placedWords(state.preview.lacking ?? 0) : filled === undefined ? "" : filledWords(filled), said].join(" ").trim();
		const was = [card.hidden, offer.hidden, done.hidden, offeredNow].join();
		card.hidden = state.status.id !== "empty";
		offer.hidden = state.status.offer === undefined;
		done.hidden = words === "";
		root.hidden = card.hidden && offer.hidden && done.hidden;
		if (!card.hidden) renderCard();
		if (!offer.hidden) renderOffer(state.status.offer);
		renderServed();
		for (const row of root.querySelectorAll("[data-key]")) setText(row.querySelector(".hw-guide-value"), hw.pickers.treeEntryOf(row.dataset.key)?.reading.display ?? "");
		setText(doneText, words);
		undo.hidden = filled === undefined && !inPlace();
		// The card keeps the height it opened with, whatever its rows become.
		if (!card.hidden && card.style.minHeight === "") card.style.minHeight = `${card.offsetHeight}px`;
		// What slides under a resting pointer takes no press of the last gesture.
		if (was !== [card.hidden, offer.hidden, done.hidden, offeredNow].join()) {
			hw.markPanelScroll();
			aim();
		}
		// A fill's undo comes with the preview, a moment after the answer.
		if (focusOn === "undo" && undo.hidden) return;
		if (unsaid) hw.announce("guide", words, { repeat: true });
		// A press further down is answered up here.
		if (unsaid && said !== "") done.scrollIntoView({ block: "nearest" });
		unsaid = false;
		// A control that went while it held focus hands it on, never to the page.
		if (focusOn === null && had && !(focused() && onScreen(document.activeElement))) focusOn = "section";
		if (focusOn !== null) (focusOn === "undo" ? undo : ((focusOn === "rows" && [list.querySelector('[tabindex="0"]'), picks.querySelector("button")].find(onScreen)) || section()))?.focus({ preventScroll: true });
		focusOn = null;
	});
})();
