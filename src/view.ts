// The side pane, built from Obsidian's own Search and Backlinks parts: the nav buttons, the search box, a
// "results" line, and folding results with their matches under them, the matched words in Obsidian's highlight.
// It updates when you stop typing, and holds still while your mouse or keys are in it.
import { ItemView, Menu, setIcon, setTooltip, type WorkspaceLeaf } from "obsidian";
import type { Block } from "./core/blocks";
import type { Hit } from "./core/index";
import { KIND_ICON, KIND_NAME, KINDS, type Kind } from "./core/media";
import { clip, counts, stem } from "./core/text";
import type { RankedWord } from "./core/words";
import type NearbyPlugin from "./main";
import type { Results } from "./main";

export const VIEW_TYPE = "nearby";

export class NearbyView extends ItemView {
	private searchEl!: HTMLInputElement;
	private infoEl!: HTMLElement;
	private listEl!: HTMLElement;
	private filterBtn!: HTMLElement;
	/** Results that came while you were in the pane, drawn when you leave it. */
	private waiting: Results | null | undefined = undefined;
	private shown: Results | null = null;
	private inside = false;
	/** Results you opened, by path. All start folded. */
	private opened = new Set<string>();
	private folded = new Set<string>();
	/** The paragraph's word keys, for the highlight. */
	private keys = new Set<string>();

	constructor(
		leaf: WorkspaceLeaf,
		private plugin: NearbyPlugin,
	) {
		super(leaf);
	}

	getViewType() {
		return VIEW_TYPE;
	}

	getDisplayText() {
		return "Nearby";
	}

	getIcon() {
		return "radar";
	}

	async onOpen() {
		const root = this.contentEl;
		root.empty();
		root.addClass("nearby-view");
		root.setAttr("data-sidebar-jump", "");

		// The row of icon buttons at the top, the same as above the file list.
		const bar = root.createDiv({ cls: "nav-header" }).createDiv({ cls: "nav-buttons-container" });
		this.filterBtn = this.navButton(bar, "list-filter", "Show only", (e) => this.filterMenu(e));
		this.navButton(bar, "chevrons-down-up", "Fold all", () => {
			this.opened.clear();
			this.draw();
		});

		// Obsidian's own search box, under the buttons, as in the Search pane.
		const search = root.createDiv({ cls: "nearby-search" }).createDiv({ cls: "search-input-container" });
		this.searchEl = search.createEl("input", { attr: { type: "search", placeholder: "Search notes and words", "aria-label": "Search notes and words", enterkeyhint: "search", spellcheck: "false" } });
		let timer = 0;
		this.searchEl.addEventListener("input", () => {
			window.clearTimeout(timer);
			timer = window.setTimeout(() => this.plugin.search(this.searchEl.value), 200);
		});
		this.searchEl.addEventListener("keydown", (e) => {
			if (e.key === "Escape" && this.searchEl.value) {
				e.preventDefault();
				e.stopPropagation();
				this.clearSearch();
			}
		});
		search.createDiv({ cls: "search-input-clear-button", attr: { "aria-label": "Clear search", role: "button" } }).addEventListener("click", () => {
			this.clearSearch();
			this.searchEl.focus();
		});

		// "For: …" under the search box, where the Search pane says "265 results".
		this.infoEl = root.createDiv({ cls: "search-results-info" });
		this.listEl = root.createDiv({ cls: "search-results-children nearby-list" });
		this.listEl.setAttr("data-sidebar-jump-scroll", "");

		// Hold still while you use the pane: a result does not move away under your mouse or your keys.
		const hold = (on: boolean) => {
			this.inside = on;
			if (!on && this.waiting !== undefined) {
				const r = this.waiting;
				this.waiting = undefined;
				this.show(r);
			}
		};
		this.registerDomEvent(root, "pointerenter", () => hold(true));
		this.registerDomEvent(root, "pointerleave", () => hold(root.contains(root.doc.activeElement) && root.doc.activeElement !== root));
		this.registerDomEvent(root, "focusin", () => hold(true));
		this.registerDomEvent(root, "focusout", (e) => {
			const to = e.relatedTarget as Node | null;
			if (!to || !root.contains(to)) hold(root.matches(":hover"));
		});

		this.shown = this.plugin.results;
		this.draw();
	}

	async onClose() {
		this.contentEl.empty();
	}

	focusSearch() {
		this.searchEl?.focus();
		this.searchEl?.select();
	}

	private clearSearch() {
		this.searchEl.value = "";
		this.plugin.search("");
	}

	private navButton(bar: HTMLElement, icon: string, label: string, click: (e: MouseEvent) => void): HTMLElement {
		const b = bar.createDiv({ cls: "clickable-icon nav-action-button", attr: { "aria-label": label, role: "button", tabindex: "0" } });
		setIcon(b, icon);
		b.addEventListener("click", click);
		b.addEventListener("keydown", (e) => {
			if (e.key !== "Enter" && e.key !== " ") return;
			e.preventDefault();
			const r = b.getBoundingClientRect();
			click(new MouseEvent("click", { clientX: r.left, clientY: r.bottom, view: b.win }));
		});
		return b;
	}

	/** New results: drawn now, or when you leave the pane. A search you typed always draws at once. */
	show(r: Results | null) {
		if (this.inside && r?.mode !== "search" && this.shown?.mode !== "search") {
			this.waiting = r;
			return;
		}
		this.shown = r;
		this.draw();
	}

	// ---- Filter: its state is on its own button, as in the file list

	private drawFilter() {
		const k = this.plugin.settings.kinds;
		if (!this.filterBtn) return;
		this.filterBtn.toggleClass("is-active", k.length > 0);
		this.filterBtn.setAttr("aria-label", k.length ? "Show only: " + k.map((x) => KIND_NAME[x]).join(", ") : "Show only");
	}

	private filterMenu(e: MouseEvent) {
		const m = new Menu();
		const kinds = this.plugin.settings.kinds;
		m.addItem((i) =>
			i
				.setTitle("Everything")
				.setChecked(kinds.length === 0)
				.onClick(() => void this.setKinds([])),
		);
		m.addSeparator();
		for (const k of KINDS) {
			m.addItem((i) =>
				i
					.setTitle(KIND_NAME[k])
					.setIcon(KIND_ICON[k])
					.setChecked(kinds.includes(k))
					.onClick(() => void this.setKinds(kinds.includes(k) ? kinds.filter((x) => x !== k) : [...kinds, k])),
			);
		}
		m.showAtMouseEvent(e);
	}

	private async setKinds(k: Kind[]) {
		this.plugin.settings.kinds = k;
		await this.plugin.saveSettings();
		this.drawFilter();
		this.plugin.refresh(true);
	}

	// ---- Drawing

	drawStatus() {
		if (!this.infoEl) return;
		const p = this.plugin.progress;
		const r = this.shown;
		this.infoEl.empty();
		const text = !p.ready
			? `Reading your notes: ${p.done.toLocaleString()} of ${p.total.toLocaleString()}`
			: r?.mode === "search"
				? `Search: ${r.label}`
				: r
					? `For: ${r.label}`
					: "";
		this.infoEl.createDiv({ cls: "search-results-result-count", text });
		this.infoEl.toggleClass("is-hidden", !text);
	}

	draw() {
		if (!this.listEl) return;
		this.drawFilter();
		this.listEl.empty();
		this.drawStatus();
		if (!this.plugin.progress.ready) return this.empty("Reading your notes. Results show here when it is done.");
		const r = this.shown;
		this.keys = new Set(r?.keys ?? []);
		const pinned = [...this.plugin.pins.values()];
		const hits = (r?.hits ?? []).filter((h) => !this.plugin.pins.has(h.note.path));
		const own = (r?.notes ?? []).filter((h) => !this.plugin.pins.has(h.note.path));
		if (!r && !pinned.length) return this.empty("Write in a note. The films, books, notes and words that fit your paragraph show here.");

		const media = this.section("media", "Films, books and videos", pinned.length + hits.length);
		if (media) {
			for (const h of pinned) this.result(media, h, true);
			for (const h of hits) this.result(media, h, false);
			if (!hits.length && !pinned.length) this.note(media, r?.mode === "search" ? "No film, book or video has these words." : "Nothing close to this paragraph yet. Keep writing.");
		}
		if (own.length) {
			const box = this.section("notes", "Your notes", own.length);
			if (box) for (const h of own) this.result(box, h, false);
		}
		if (this.plugin.settings.words && this.plugin.words.size) {
			const list = r?.words ?? [];
			const box = this.section("words", "Words", list.filter((w) => !w.used).length);
			if (box) {
				for (const w of list) this.word(box, w);
				if (!list.length) this.note(box, "None of your words fits this paragraph yet.");
			}
		}
	}

	private empty(text: string) {
		this.listEl.empty();
		this.listEl.createDiv({ cls: "search-empty-state", text });
	}

	private note(box: HTMLElement, text: string) {
		box.createDiv({ cls: "search-empty-state", text });
	}

	/** A heading that folds, as "Linked mentions" in Backlinks. Returns the box for its results, or null when folded. */
	private section(id: string, title: string, count: number): HTMLElement | null {
		const folded = this.folded.has(id);
		const wrap = this.listEl.createDiv({ cls: "tree-item nearby-section" + (folded ? " is-collapsed" : "") });
		wrap.setAttr("data-sidebar-jump-group-box", "");
		const head = wrap.createDiv({ cls: "tree-item-self is-clickable nearby-section-title", attr: { role: "button", tabindex: "0", "aria-expanded": String(!folded) } });
		head.setAttrs({ "data-sidebar-jump-row": "", "data-sidebar-jump-group": "", "data-sidebar-jump-label": title });
		const icon = head.createDiv({ cls: "tree-item-icon collapse-icon" + (folded ? " is-collapsed" : "") });
		setIcon(icon, "right-triangle");
		head.createDiv({ cls: "tree-item-inner", text: title });
		if (count) head.createDiv({ cls: "tree-item-flair-outer" }).createSpan({ cls: "tree-item-flair", text: String(count) });
		const toggle = () => {
			if (this.folded.has(id)) this.folded.delete(id);
			else this.folded.add(id);
			this.draw();
		};
		head.addEventListener("click", toggle);
		head.addEventListener("keydown", (e) => {
			if (e.key === "Enter" || e.key === " ") {
				e.preventDefault();
				toggle();
			}
		});
		return folded ? null : wrap.createDiv({ cls: "tree-item-children search-result-container" });
	}

	/**
	 * One film, book, video or note, as one result in the Search pane: its name with the count of matches, folded.
	 * Open, it shows the pieces that fit, the shared words highlighted; Insert puts one in as a quote.
	 */
	private result(box: HTMLElement, h: Hit, pinned: boolean) {
		const path = h.note.path;
		const isOpen = this.opened.has(path);
		const name = h.note.name ?? h.note.title;
		const pieces = [h.block, ...h.more].filter((b): b is Block => !!b);
		const group = box.createDiv({ cls: "search-result tree-item" + (isOpen ? "" : " is-collapsed") });
		const title = group.createDiv({ cls: "search-result-file-title tree-item-self is-clickable", attr: { role: "button", tabindex: "0", "aria-expanded": String(isOpen), draggable: "true" } });
		title.setAttrs({ "data-sidebar-jump-row": "", "data-sidebar-jump-label": name });
		if (pinned) title.setAttr("data-sidebar-jump-current", "");
		const arrow = title.createDiv({ cls: "tree-item-icon collapse-icon" + (isOpen ? "" : " is-collapsed") });
		setIcon(arrow, "right-triangle");
		const inner = title.createDiv({ cls: "tree-item-inner" });
		if (pinned) setIcon(inner.createSpan({ cls: "nearby-pin" }), "pin");
		inner.createSpan({ text: name });
		// The kind and why, quiet after the name.
		const why = h.why.filter(Boolean).slice(0, 2);
		inner.createSpan({ cls: "nearby-why", text: `${KIND_NAME[h.note.kind]}${why.length ? " · " + why.join(", ") : ""}` });
		setTooltip(title, h.why.length ? `Why: ${h.why.join(", ")}` : KIND_NAME[h.note.kind], { placement: "left" });
		if (pieces.length) title.createDiv({ cls: "tree-item-flair-outer" }).createSpan({ cls: "tree-item-flair", text: String(pieces.length) });

		if (isOpen) {
			const matches = group.createDiv({ cls: "search-result-file-matches" });
			for (const b of pieces) {
				const m = matches.createDiv({ cls: "search-result-file-match tappable", attr: { draggable: "true" } });
				m.setAttr("data-sidebar-jump-row", "");
				this.highlight(m, b, 220);
				const insert = m.createEl("button", { cls: "search-result-hover-button", text: "Insert" });
				setTooltip(insert, "Insert as a quote");
				insert.addEventListener("click", (e) => {
					e.stopPropagation();
					this.plugin.insertQuote(h, b);
				});
				// Click a match: the note opens at it, in a new tab, as in Search.
				m.addEventListener("click", () => void this.plugin.openNote(h, b, true));
				m.addEventListener("dragstart", (e) => {
					const from = this.plugin.editorView()?.file?.path ?? "";
					e.dataTransfer?.setData("text/plain", "\n" + this.plugin.markdownFor(h, b, true, from) + "\n");
				});
			}
			if (!pieces.length) matches.createDiv({ cls: "search-empty-state", text: "You named it. Nothing in it fits the paragraph." });
		}

		const toggle = () => {
			if (this.opened.has(path)) this.opened.delete(path);
			else this.opened.add(path);
			this.draw();
		};
		title.addEventListener("click", (e) => {
			if (e.ctrlKey || e.metaKey) return void this.plugin.openNote(h, h.block, true);
			toggle();
		});
		title.addEventListener("keydown", (e) => {
			if (e.key === "Enter" || e.key === " " || (e.key === "ArrowLeft" && isOpen) || (e.key === "ArrowRight" && !isOpen)) {
				e.preventDefault();
				toggle();
			}
		});
		title.addEventListener("auxclick", (e) => {
			if (e.button === 1) void this.plugin.openNote(h, h.block, true);
		});
		// Right-click: the note's own actions, as a file's menu.
		title.addEventListener("contextmenu", (e) => {
			e.preventDefault();
			const menu = new Menu();
			menu.addItem((i) => i.setTitle("Insert link").setIcon("link").onClick(() => this.plugin.insertLink(h)));
			if (h.block) menu.addItem((i) => i.setTitle("Insert quote").setIcon("text-quote").onClick(() => this.plugin.insertQuote(h, h.block)));
			menu.addItem((i) =>
				i
					.setTitle(pinned ? "Unpin" : "Pin to the top")
					.setIcon(pinned ? "pin-off" : "pin")
					.onClick(() => this.plugin.togglePin(h)),
			);
			menu.addSeparator();
			menu.addItem((i) => i.setTitle("Open in new tab").setIcon("file-plus").onClick(() => void this.plugin.openNote(h, h.block, true)));
			menu.showAtMouseEvent(e);
		});
		// Hover with Ctrl (Cmd) held: Obsidian's own page preview.
		title.addEventListener("mouseover", (e) => {
			this.app.workspace.trigger("hover-link", { event: e, source: VIEW_TYPE, hoverParent: this, targetEl: title, linktext: path, state: h.block ? { scroll: h.block.line } : undefined });
		});
		// Drag the name into the note: a link, as dragging a file from the file list.
		title.addEventListener("dragstart", (e) => {
			const from = this.plugin.editorView()?.file?.path ?? "";
			e.dataTransfer?.setData("text/plain", this.plugin.markdownFor(h, null, false, from));
			if (e.dataTransfer) e.dataTransfer.effectAllowed = "copy";
		});
	}

	/** The piece, with the words it shares with the paragraph in Obsidian's search highlight. */
	private highlight(box: HTMLElement, b: Block, n: number) {
		const text = clip(b.text, n);
		let last = 0;
		for (const m of text.matchAll(/[\p{L}\p{N}]+(?:['’][\p{L}]+)*/gu)) {
			const w = m[0];
			if (!counts(w) || !this.keys.has(stem(w))) continue;
			const at = m.index ?? 0;
			if (at > last) box.appendText(text.slice(last, at));
			box.createSpan({ cls: "search-result-file-matched-text", text: w });
			last = at + w.length;
		}
		if (last < text.length) box.appendText(text.slice(last));
	}

	/** A word: one tree row, its meaning quiet after it. A check when it is in the paragraph. Click puts it in. */
	private word(box: HTMLElement, r: RankedWord) {
		const w = r.word;
		const row = box.createDiv({ cls: "tree-item-self is-clickable nearby-word", attr: { role: "button", tabindex: "0" } });
		row.toggleClass("is-used", r.used);
		row.setAttrs({ "data-sidebar-jump-row": "", "data-sidebar-jump-label": w.word });
		const inner = row.createDiv({ cls: "tree-item-inner" });
		inner.createSpan({ text: w.word });
		if (w.meaning) inner.createSpan({ cls: "nearby-why", text: w.meaning });
		const tip = [w.meaning, w.context ? `“${w.context}”` : "", w.source ? `From ${w.source}` : ""].filter(Boolean).join("\n\n");
		if (tip) setTooltip(row, tip, { placement: "left" });
		if (r.used) {
			const flair = row.createDiv({ cls: "tree-item-flair-outer" });
			setIcon(flair.createSpan({ cls: "tree-item-flair nearby-used", attr: { "aria-label": "In this paragraph" } }), "check");
		}
		const put = () => this.plugin.insertWord(w);
		row.addEventListener("click", put);
		row.addEventListener("keydown", (e) => {
			if (e.key === "Enter" || e.key === " ") {
				e.preventDefault();
				put();
			}
		});
	}
}
