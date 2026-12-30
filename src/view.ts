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
	private twins = new Set<string>();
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

		const notes = this.section("notes", r?.mode === "search" ? "Notes" : "Fits this paragraph", pinned.length + hits.length);
		if (notes) {
			// Two notes with one name: each says its folder.
			const names = new Map<string, number>();
			for (const h of [...pinned, ...hits]) names.set(h.note.title, (names.get(h.note.title) ?? 0) + 1);
			this.twins = new Set([...names].filter(([, n]) => n > 1).map(([t]) => t));
			for (const h of pinned) this.card(notes, h, true);
			for (const h of hits) this.card(notes, h, false);
			if (!hits.length && !pinned.length) this.note(notes, r?.mode === "search" ? "No note has these words." : "Nothing close to this paragraph yet. Keep writing.");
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

	private card(box: HTMLElement, h: Hit, pinned: boolean) {
		const path = h.note.path;
		const isOpen = this.open.has(path);
		const card = box.createDiv({ cls: "nearby-card" });
		card.toggleClass("is-pinned", pinned);
		card.setAttrs({
			"data-sidebar-jump-row": "",
			"data-sidebar-jump-label": h.note.title,
			"aria-expanded": String(isOpen),
			draggable: "true",
			role: "listitem",
		});

		this.picture(card, h);
		const body = card.createDiv({ cls: "nearby-body" });
		const title = body.createDiv({ cls: "nearby-title", text: h.note.title });
		title.setAttr("data-sidebar-jump-open", "");
		const folder = this.twins.has(h.note.title) ? h.note.path.split("/").slice(0, -1).join("/") || "/" : "";
		const meta = [folder ? `${KIND_NAME[h.note.kind]} in ${folder}` : KIND_NAME[h.note.kind], ...h.why].filter(Boolean);
		body.createDiv({ cls: "nearby-meta", text: meta.length > 1 ? `${meta[0]} · ${meta.slice(1).join(", ")}` : meta[0] });
		if (h.block) this.snippet(body, h.block, isOpen ? 600 : 180);

		const acts = card.createDiv({ cls: "nearby-actions" });
		this.button(acts, "link", "Insert link", () => this.plugin.insertLink(h, h.block?.blockId ? h.block : null));
		if (h.block) this.button(acts, "text-quote", "Insert quote", () => this.plugin.insertQuote(h, h.block));
		const pin = this.button(acts, pinned ? "pin-off" : "pin", pinned ? "Unpin" : "Pin to the top", () => this.plugin.togglePin(h));
		pin.setAttr("aria-pressed", String(pinned));
		pin.toggleClass("is-active", pinned);

		// Open: the full piece and up to three more from the same note, each ready to quote.
		if (isOpen) {
			const more = body.createDiv({ cls: "nearby-more" });
			for (const b of h.more) {
				const row = more.createDiv({ cls: "nearby-piece" });
				this.snippet(row, b, 400);
				const a = row.createDiv({ cls: "nearby-actions" });
				this.button(a, "text-quote", "Insert quote", () => this.plugin.insertQuote(h, b));
			}
			const go = more.createEl("button", { cls: "nearby-open", text: "Open note" });
			go.addEventListener("click", (e) => {
				e.stopPropagation();
				void this.plugin.openNote(h, h.block, true);
			});
		}

		card.addEventListener("click", (e) => {
			if ((e.target as HTMLElement).closest(".nearby-actions, .nearby-open")) return;
			if (e.ctrlKey || e.metaKey) {
				void this.plugin.openNote(h, h.block, true);
				return;
			}
			if (this.open.has(path)) this.open.delete(path);
			else this.open.add(path);
			this.draw();
		});
		card.addEventListener("auxclick", (e) => {
			if (e.button === 1) void this.plugin.openNote(h, h.block, true);
		});
		// Hover with Ctrl (Cmd) held: Obsidian's own page preview, at the piece.
		card.addEventListener("mouseover", (e) => {
			this.app.workspace.trigger("hover-link", { event: e, source: VIEW_TYPE, hoverParent: this, targetEl: card, linktext: path, state: h.block ? { scroll: h.block.line } : undefined });
		});
		// Drag into the note: a quote when you drag its words, else a link.
		card.addEventListener("dragstart", (e) => {
			const from = this.plugin.editorView()?.file?.path ?? "";
			const onText = (e.target as HTMLElement).closest?.(".nearby-snippet");
			const text = this.plugin.markdownFor(h, h.block, !!onText, from);
			e.dataTransfer?.setData("text/plain", onText ? "\n" + text + "\n" : text);
			if (e.dataTransfer) e.dataTransfer.effectAllowed = "copy";
		});
	}

	private snippet(box: HTMLElement, b: Block, n: number) {
		const s = box.createDiv({ cls: "nearby-snippet" });
		s.toggleClass("is-quote", b.kind === "quote");
		if (b.heading) s.createSpan({ cls: "nearby-where", text: b.heading + ": " });
		s.appendText(clip(b.text, n));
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
