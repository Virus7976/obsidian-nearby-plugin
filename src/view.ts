// The side pane: cards for the notes that fit the paragraph you write, and your words that fit it.
// It updates when you stop typing, and holds still while your mouse or keys are in it.
import { ItemView, Menu, Platform, SearchComponent, setIcon, setTooltip, TFile, type WorkspaceLeaf } from "obsidian";
import type { Block } from "./core/blocks";
import type { Hit } from "./core/index";
import { KIND_ICON, KIND_NAME, KINDS, pictureTarget, type Kind } from "./core/media";
import { clip } from "./core/text";
import type { RankedWord } from "./core/words";
import type NearbyPlugin from "./main";
import type { Results } from "./main";

export const VIEW_TYPE = "nearby";

export class NearbyView extends ItemView {
	private searchBox!: SearchComponent;
	private forEl!: HTMLElement;
	private listEl!: HTMLElement;
	private filterEl: HTMLElement | null = null;
	/** Results that came while you were in the pane, drawn when you leave it. */
	private waiting: Results | null | undefined = undefined;
	private shown: Results | null = null;
	private inside = false;
	private open = new Set<string>();
	private folded = new Set<string>();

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

		this.filterEl = this.addAction("filter", "Show only", (e) => this.filterMenu(e));
		this.drawFilter();

		const top = root.createDiv({ cls: "nearby-top" });
		this.searchBox = new SearchComponent(top).setPlaceholder("Search notes and words");
		this.searchBox.onChange((v) => this.searchSoon(v));
		this.searchBox.inputEl.addEventListener("keydown", (e) => {
			if (e.key === "Escape" && this.searchBox.getValue()) {
				e.preventDefault();
				e.stopPropagation();
				this.searchBox.setValue("");
				this.plugin.search("");
			}
		});
		this.forEl = top.createDiv({ cls: "nearby-for" });
		this.listEl = root.createDiv({ cls: "nearby-list" });
		this.listEl.setAttr("data-sidebar-jump-scroll", "");

		// Hold still while you use the pane: a card does not move away under your mouse or your keys.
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
		this.registerDomEvent(root, "focusout", (e) => {
			const to = e.relatedTarget as Node | null;
			if (!to || !root.contains(to)) hold(root.matches(":hover"));
		});
		this.registerDomEvent(root, "focusin", () => hold(true));

		this.shown = this.plugin.results;
		this.draw();
	}

	async onClose() {
		this.contentEl.empty();
	}

	focusSearch() {
		this.searchBox?.inputEl.focus();
		this.searchBox?.inputEl.select();
	}

	private searchTimer = 0;
	private searchSoon(v: string) {
		window.clearTimeout(this.searchTimer);
		this.searchTimer = window.setTimeout(() => this.plugin.search(v), 200);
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

	// ---- The filter button: its own state, no extra row

	private drawFilter() {
		const k = this.plugin.settings.kinds;
		if (!this.filterEl) return;
		this.filterEl.toggleClass("is-active", k.length > 0);
		setTooltip(this.filterEl, k.length ? "Show only: " + k.map((x) => KIND_NAME[x]).join(", ") : "Show only");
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

	/** The line under the search box: what the cards are for, or how far reading has come. */
	drawStatus() {
		if (!this.forEl) return;
		const p = this.plugin.progress;
		const r = this.shown;
		this.forEl.empty();
		if (!p.ready) this.forEl.setText(`Reading your notes: ${p.done.toLocaleString()} of ${p.total.toLocaleString()}`);
		else if (r?.mode === "search") this.forEl.setText(`Search: ${r.label}`);
		else if (r) this.forEl.setText(`For: ${r.label}`);
		this.forEl.toggleClass("is-hidden", !this.forEl.getText());
		if (!p.ready && !this.listEl.childElementCount) this.drawEmpty("Reading your notes. Cards show here when it is done.");
	}

	draw() {
		if (!this.listEl) return;
		this.drawFilter();
		this.listEl.empty();
		this.drawStatus();
		if (!this.plugin.progress.ready) return;
		const r = this.shown;
		const pinned = [...this.plugin.pins.values()];
		const hits = (r?.hits ?? []).filter((h) => !this.plugin.pins.has(h.note.path));
		if (!r && !pinned.length) {
			this.drawEmpty("Write in a note. The notes, quotes and words that fit your paragraph show here.");
			return;
		}

		const media = this.section("media", "Films, books and videos", pinned.length + hits.length);
		if (media) {
			for (const h of pinned) this.row(media, h, true);
			for (const h of hits) this.row(media, h, false);
			if (!hits.length && !pinned.length) this.note(media, r?.mode === "search" ? "No film, book or video has these words." : "Nothing close to this paragraph yet. Keep writing.");
		}

		const own = (r?.notes ?? []).filter((h) => !this.plugin.pins.has(h.note.path));
		if (own.length) {
			const box = this.section("notes", "Your notes", own.length);
			if (box) for (const h of own) this.row(box, h, false);
		}

		if (this.plugin.settings.words && this.plugin.words.size) {
			const words = r?.words ?? [];
			const box = this.section("words", "Words", words.filter((w) => !w.used).length);
			if (box) {
				for (const w of words) this.word(box, w);
				if (!words.length) this.note(box, "None of your words fits this paragraph yet.");
			}
		}
	}

	private drawEmpty(text: string) {
		this.listEl.empty();
		this.listEl.createDiv({ cls: "nearby-empty", text });
	}

	private note(box: HTMLElement, text: string) {
		box.createDiv({ cls: "nearby-note", text });
	}

	/** A heading that folds, like Obsidian's own panes. Returns the box for its rows, or null when folded. */
	private section(id: string, title: string, count: number): HTMLElement | null {
		const wrap = this.listEl.createDiv({ cls: "nearby-section" });
		wrap.setAttr("data-sidebar-jump-group-box", "");
		const folded = this.folded.has(id);
		const head = wrap.createDiv({ cls: "nearby-head tree-item-self is-clickable" });
		head.setAttrs({ "data-sidebar-jump-row": "", "data-sidebar-jump-group": "", "data-sidebar-jump-label": title, role: "button", tabindex: "0", "aria-expanded": String(!folded) });
		const icon = head.createDiv({ cls: "tree-item-icon collapse-icon" });
		setIcon(icon, "right-triangle");
		icon.toggleClass("is-collapsed", folded);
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
		return folded ? null : wrap.createDiv({ cls: "nearby-rows" });
	}

	private picture(box: HTMLElement, h: Hit) {
		const pic = box.createDiv({ cls: "nearby-pic" });
		const t = pictureTarget(h.note.picture);
		let src = "";
		if (t && "url" in t) src = t.url;
		else if (t) {
			const f = this.app.metadataCache.getFirstLinkpathDest(t.link, h.note.path) ?? this.app.vault.getAbstractFileByPath(t.link);
			if (f instanceof TFile) src = this.app.vault.getResourcePath(f);
		}
		const icon = () => {
			pic.empty();
			pic.addClass("is-icon");
			setIcon(pic, KIND_ICON[h.note.kind]);
		};
		if (!src) return icon();
		const img = pic.createEl("img", { attr: { src, alt: "", loading: "lazy", referrerpolicy: "no-referrer" } });
		img.addEventListener("error", icon, { once: true });
	}

	/**
	 * One film, book, video or note: a short row with its picture, name, kind and why. Click it to open it: the
	 * pieces that fit, each with Insert quote, and Open note.
	 */
	private row(box: HTMLElement, h: Hit, pinned: boolean) {
		const path = h.note.path;
		const isOpen = this.open.has(path);
		const name = h.note.name ?? h.note.title;
		const pieces = [h.block, ...h.more].filter((b): b is Block => !!b);
		const wrap = box.createDiv({ cls: "nearby-item" });
		wrap.toggleClass("is-open", isOpen);
		const row = wrap.createDiv({ cls: "nearby-row" });
		row.toggleClass("is-pinned", pinned);
		row.setAttrs({ "data-sidebar-jump-row": "", "data-sidebar-jump-label": name, "aria-expanded": String(isOpen), draggable: "true", role: "button", tabindex: "0" });
		row.setAttr("data-sidebar-jump-open", "");

		this.picture(row, h);
		const body = row.createDiv({ cls: "nearby-body" });
		body.createDiv({ cls: "nearby-title", text: name });
		// The kind and the two strongest reasons: the row stays one glance long.
		const why = h.why.filter(Boolean).slice(0, 2);
		body.createDiv({ cls: "nearby-meta", text: `${KIND_NAME[h.note.kind]}${why.length ? " · " + why.join(", ") : ""}` });

		const acts = row.createDiv({ cls: "nearby-actions" });
		this.button(acts, "link", "Insert link", () => this.plugin.insertLink(h));
		const pin = this.button(acts, pinned ? "pin-off" : "pin", pinned ? "Unpin" : "Pin to the top", () => this.plugin.togglePin(h));
		pin.setAttr("aria-pressed", String(pinned));
		pin.toggleClass("is-active", pinned);
		const chev = row.createDiv({ cls: "nearby-chevron" });
		setIcon(chev, "chevron-right");

		if (isOpen) {
			const more = wrap.createDiv({ cls: "nearby-more" });
			for (const b of pieces) {
				const piece = more.createDiv({ cls: "nearby-piece" });
				const text = this.snippet(piece, b, 1200);
				text.addEventListener("click", () => text.toggleClass("is-full", !text.hasClass("is-full")));
				const a = piece.createDiv({ cls: "nearby-actions" });
				this.button(a, "text-quote", "Insert quote", () => this.plugin.insertQuote(h, b));
				// Drag a piece: the quote with its link.
				piece.setAttr("draggable", "true");
				piece.addEventListener("dragstart", (e) => {
					const from = this.plugin.editorView()?.file?.path ?? "";
					e.dataTransfer?.setData("text/plain", "\n" + this.plugin.markdownFor(h, b, true, from) + "\n");
				});
			}
			if (!pieces.length) more.createDiv({ cls: "nearby-note", text: "Nothing in this note fits the paragraph. Its name does." });
			const go = more.createEl("button", { cls: "nearby-open", text: h.also.length ? `Open note (${h.also.length + 1})` : "Open note" });
			go.addEventListener("click", (e) => {
				e.stopPropagation();
				void this.plugin.openNote(h, h.block, true);
			});
		}

		const toggle = () => {
			if (this.open.has(path)) this.open.delete(path);
			else this.open.add(path);
			this.draw();
		};
		row.addEventListener("click", (e) => {
			if ((e.target as HTMLElement).closest(".nearby-actions")) return;
			if (e.ctrlKey || e.metaKey) {
				void this.plugin.openNote(h, h.block, true);
				return;
			}
			toggle();
		});
		row.addEventListener("keydown", (e) => {
			if ((e.key === "Enter" || e.key === " ") && e.target === row) {
				e.preventDefault();
				toggle();
			}
		});
		row.addEventListener("auxclick", (e) => {
			if (e.button === 1) void this.plugin.openNote(h, h.block, true);
		});
		// Hover with Ctrl (Cmd) held: Obsidian's own page preview, at the piece.
		row.addEventListener("mouseover", (e) => {
			this.app.workspace.trigger("hover-link", { event: e, source: VIEW_TYPE, hoverParent: this, targetEl: row, linktext: path, state: h.block ? { scroll: h.block.line } : undefined });
		});
		// Drag the row into the note: a link.
		row.addEventListener("dragstart", (e) => {
			const from = this.plugin.editorView()?.file?.path ?? "";
			e.dataTransfer?.setData("text/plain", this.plugin.markdownFor(h, null, false, from));
			if (e.dataTransfer) e.dataTransfer.effectAllowed = "copy";
		});
	}

	private snippet(box: HTMLElement, b: Block, n: number): HTMLElement {
		const s = box.createDiv({ cls: "nearby-snippet" });
		s.toggleClass("is-quote", b.kind === "quote");
		if (b.heading) s.createSpan({ cls: "nearby-where", text: b.heading + ": " });
		s.appendText(clip(b.text, n));
		return s;
	}

	private word(box: HTMLElement, r: RankedWord) {
		const w = r.word;
		const row = box.createDiv({ cls: "nearby-word" });
		row.toggleClass("is-used", r.used);
		row.setAttrs({ "data-sidebar-jump-row": "", "data-sidebar-jump-label": w.word, role: "listitem" });
		const text = row.createDiv({ cls: "nearby-word-text" });
		text.createSpan({ cls: "nearby-word-name", text: w.word });
		if (w.meaning) text.createSpan({ cls: "nearby-word-meaning", text: w.meaning });
		const tip = [w.meaning, w.context ? `“${w.context}”` : "", w.source ? `From ${w.source}` : ""].filter(Boolean).join("\n\n");
		if (tip) setTooltip(text, tip, { placement: "left" });
		const acts = row.createDiv({ cls: "nearby-actions" });
		if (r.used) {
			const used = acts.createDiv({ cls: "nearby-used", attr: { "aria-label": "In this paragraph" } });
			setIcon(used, "check");
		}
		this.button(acts, "plus", r.used ? "Insert it again" : "Insert word", () => this.plugin.insertWord(w));
		row.addEventListener("click", (e) => {
			if ((e.target as HTMLElement).closest(".nearby-actions")) return;
			this.plugin.insertWord(w);
		});
	}

	private button(box: HTMLElement, icon: string, label: string, run: () => void): HTMLElement {
		const b = box.createEl("button", { cls: "clickable-icon nearby-btn", attr: { "aria-label": label } });
		setIcon(b, icon);
		if (!Platform.isMobile) setTooltip(b, label);
		b.addEventListener("click", (e) => {
			e.stopPropagation();
			run();
		});
		return b;
	}
}
