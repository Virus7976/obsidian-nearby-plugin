import { EditorView, type ViewUpdate } from "@codemirror/view";
import { MarkdownView, Notice, Plugin, TFile, debounce, getAllTags, type CachedMetadata, type WorkspaceLeaf } from "obsidian";
import { headingAbove, paragraphAt, splitBlocks, type Block } from "./core/blocks";
import { NearIndex, type Hit, type NoteInfo } from "./core/index";
import { displayName, firstPicture, isMedia, kindOf, pictureOf } from "./core/media";
import { clip, plain, terms } from "./core/text";
import { WordIndex, parseObsiVocabulary, wordFromNote, type RankedWord, type Word } from "./core/words";
import { Meaning, toBytes } from "./meaning";
import { NEAR_NOTE, NEAR_WORD, cleanSettings, type NearbySettings } from "./settings";
import { NearbySettingTab } from "./settingsTab";

/** "word, vocab" to ["word", "vocab"]. */
export function wordTags(s: string): string[] {
	return s
		.split(/[,\s]+/)
		.map((t) => t.trim().replace(/^#/, "").toLowerCase())
		.filter(Boolean);
}
import { NearbyView, VIEW_TYPE } from "./view";

/** What you write now: the paragraph at the cursor in the note you write in. */
export interface WriteContext {
	path: string;
	text: string;
	heading: string;
	linked: string[];
}

export interface Results {
	/** "paragraph": what you write. "search": what you typed in the search box. */
	mode: "paragraph" | "search";
	/** What the results are for, in a few words. */
	label: string;
	/** Films, books, videos… that fit. */
	hits: Hit[];
	/** Your own notes that fit. */
	notes: Hit[];
	words: RankedWord[];
	/** The word keys of the paragraph or search, for the highlight. */
	keys: string[];
}

/** A word list file of the Obsi apps. */
const OBSI_VOCAB = /(^|\/)Sync\/vocabulary-[^/]+\.json$/;
/** Notes bigger than this are skipped: a whole book in one note is read by ObsiRead, not here. */
const MAX_BYTES = 3_000_000;

export default class NearbyPlugin extends Plugin {
	settings!: NearbySettings;
	index = new NearIndex();
	words = new WordIndex();
	meaning!: Meaning;
	/** Notes read so far, and all there are to read, while the index is built. */
	progress = { done: 0, total: 0, ready: false };
	/** Notes kept at the top, by path, with the card they had when pinned. */
	pins = new Map<string, Hit>();
	context: WriteContext | null = null;
	results: Results | null = null;
	private searchText = "";
	private lastLeaf: WorkspaceLeaf | null = null;
	private timer = 0;
	private warmTimer = 0;
	private wordJob = 0;

	async onload() {
		this.settings = cleanSettings(await this.loadData());
		// Nearby moved into Clips. Said once on each device, after Obsidian has started.
		if (!this.app.loadLocalStorage("nearby-moved-to-clips")) {
			this.app.workspace.onLayoutReady(() => {
				new Notice("Nearby is now part of Clips. Install Clips from Community plugins and turn on Follow the paragraph (the radar button in its side bar). Your Nearby settings come over. Nearby gets no more updates.", 0);
				this.app.saveLocalStorage("nearby-moved-to-clips", "1");
			});
		}
		const dir = this.manifest.dir ?? `${this.app.vault.configDir}/plugins/${this.manifest.id}`;
		this.meaning = new Meaning(this.app, dir, () => this.settings.meaning);
		this.register(() => this.meaning.unload());
		this.meaning.on("state", () => {
			if (this.meaning.ready) this.warm();
			this.views().forEach((v) => v.drawStatus());
		});

		this.registerView(VIEW_TYPE, (leaf) => new NearbyView(leaf, this));
		this.registerHoverLinkSource(VIEW_TYPE, { display: "Nearby", defaultMod: true });
		this.addRibbonIcon("radar", "Open Nearby", () => void this.openView());
		this.addCommand({ id: "open", name: "Open", callback: () => void this.openView() });
		this.addCommand({
			id: "search",
			name: "Search",
			callback: async () => (await this.openView(true))?.focusSearch(),
		});
		this.addCommand({
			id: "insert-top-link",
			name: "Insert a link to the top card",
			editorCheckCallback: (checking) => {
				const top = this.results?.hits[0];
				if (!top) return false;
				if (!checking) this.insertLink(top);
				return true;
			},
		});
		this.addSettingTab(new NearbySettingTab(this.app, this));

		// The paragraph you write: read again when you stop typing, or soon after the cursor moves to another one.
		this.registerEditorExtension(
			EditorView.updateListener.of((u: ViewUpdate) => {
				if (u.docChanged) this.soon(this.settings.wait * 1000);
				else if (u.selectionSet || u.focusChanged) this.soon(350);
			}),
		);
		this.registerEvent(
			this.app.workspace.on("active-leaf-change", (leaf) => {
				if (leaf?.view instanceof MarkdownView) {
					this.lastLeaf = leaf;
					this.soon(200);
				}
			}),
		);

		this.app.workspace.onLayoutReady(() => void this.build());
	}

	onunload() {
		window.clearTimeout(this.timer);
		window.clearTimeout(this.warmTimer);
		window.clearTimeout(this.wordJob);
	}

	async saveSettings() {
		await this.saveData(this.settings);
	}

	views(): NearbyView[] {
		return this.app.workspace.getLeavesOfType(VIEW_TYPE).map((l) => l.view).filter((v): v is NearbyView => v instanceof NearbyView);
	}

	async openView(focus = false): Promise<NearbyView | null> {
		const ws = this.app.workspace;
		let leaf = ws.getLeavesOfType(VIEW_TYPE)[0];
		if (!leaf) {
			const right = ws.getRightLeaf(false);
			if (!right) return null;
			await right.setViewState({ type: VIEW_TYPE, active: true });
			leaf = right;
		}
		await ws.revealLeaf(leaf);
		if (focus) ws.setActiveLeaf(leaf, { focus: true });
		return leaf.view instanceof NearbyView ? leaf.view : null;
	}

	// ---- The index

	/** The folder Obsidian's Templates plugin uses: templates are never cards. */
	private templates = "";

	private skip(path: string): boolean {
		if (path.startsWith(this.app.vault.configDir + "/")) return true;
		// Drawings keep their picture as text: nothing to read.
		if (path.endsWith(".excalidraw.md")) return true;
		const under = (f: string) => !!f && (path === f || path.startsWith(f + "/"));
		return under(this.templates) || this.settings.skip.some(under);
	}

	private async readTemplatesFolder() {
		try {
			const raw = await this.app.vault.adapter.read(`${this.app.vault.configDir}/templates.json`);
			const folder = (JSON.parse(raw) as { folder?: unknown }).folder;
			this.templates = typeof folder === "string" ? folder.trim().replace(/^\/+|\/+$/g, "") : "";
		} catch {
			this.templates = "";
		}
	}

	private noteInfo(f: TFile, cache: CachedMetadata | null, text: string): NoteInfo {
		const fm = cache?.frontmatter;
		const tags = cache ? (getAllTags(cache) ?? []) : [];
		const al: unknown = fm?.aliases ?? fm?.alias;
		const aliases = (Array.isArray(al) ? al : typeof al === "string" ? [al] : []).filter((x): x is string => typeof x === "string");
		return { path: f.path, title: f.basename, name: displayName(f.basename, fm), kind: kindOf(fm, tags, f.path), picture: pictureOf(fm) || firstPicture(text), aliases, tags, word: this.isWordNote(cache) };
	}

	/** A word kept as a note: it has one of the word tags, or a "word" property. */
	private isWordNote(cache: CachedMetadata | null): boolean {
		if (!cache) return false;
		if (typeof cache.frontmatter?.word === "string") return true;
		const want = wordTags(this.settings.wordTag);
		return want.length > 0 && (getAllTags(cache) ?? []).some((t) => want.includes(t.toLowerCase().replace(/^#/, "")));
	}

	private indexFile(f: TFile, text: string, cache: CachedMetadata | null) {
		if (this.skip(f.path) || text.length > MAX_BYTES) {
			this.index.remove(f.path);
			return;
		}
		this.index.set(this.noteInfo(f, cache, text), splitBlocks(text));
	}

	/** Reads every note once, in small steps so Obsidian stays quick, then keeps up with each change. */
	async build() {
		await this.readTemplatesFolder();
		this.index.clear();
		const files = this.app.vault.getMarkdownFiles().filter((f) => !this.skip(f.path) && f.stat.size <= MAX_BYTES);
		this.progress = { done: 0, total: files.length, ready: false };
		this.views().forEach((v) => v.draw());
		for (let i = 0; i < files.length; i += 40) {
			for (const f of files.slice(i, i + 40)) {
				try {
					this.indexFile(f, await this.app.vault.cachedRead(f), this.app.metadataCache.getFileCache(f));
				} catch {
					// A note that cannot be read is left out.
				}
				this.progress.done++;
			}
			if (i % 400 === 0) this.views().forEach((v) => v.drawStatus());
			await new Promise((r) => window.setTimeout(r, 0));
		}
		this.progress.ready = true;
		if (!this.listening) this.listen();
		await this.loadWords();
		await this.meaning.start();
		this.refresh(true);
	}

	private listening = false;

	private listen() {
		this.listening = true;
		const later = debounce(() => this.refresh(true), 800, true);
		this.registerEvent(
			this.app.metadataCache.on("changed", (f, data, cache) => {
				if (f.extension !== "md") return;
				this.indexFile(f, data, cache);
				this.warmSoon();
				if (this.isWordNote(cache) || this.words.all.some((w) => w.path === f.path)) this.wordsSoon();
				// The note you write changes on every key: no need to read the paragraph twice.
				if (f.path !== this.context?.path) later();
			}),
		);
		this.registerEvent(
			this.app.vault.on("delete", (f) => {
				if (!(f instanceof TFile)) return;
				this.index.remove(f.path);
				this.pins.delete(f.path);
				if (OBSI_VOCAB.test(f.path) || this.words.all.some((w) => w.path === f.path)) this.wordsSoon();
				later();
			}),
		);
		this.registerEvent(
			this.app.vault.on("rename", (f, old) => {
				if (!(f instanceof TFile)) return;
				this.index.remove(old);
				this.pins.delete(old);
				if (f.extension === "md") void this.app.vault.cachedRead(f).then((t) => this.indexFile(f, t, this.app.metadataCache.getFileCache(f)));
				later();
			}),
		);
		const vocab = (f: unknown) => {
			if (f instanceof TFile && OBSI_VOCAB.test(f.path)) this.wordsSoon();
		};
		this.registerEvent(this.app.vault.on("modify", vocab));
		this.registerEvent(this.app.vault.on("create", vocab));
	}

	/** After a change to the settings that decide what is read. */
	async rebuild() {
		this.pins.clear();
		await this.build();
	}

	// ---- Words

	private wordsSoon() {
		window.clearTimeout(this.wordJob);
		this.wordJob = window.setTimeout(() => void this.loadWords().then(() => this.refresh(true)), 1500);
	}

	async loadWords() {
		const list: Word[] = [];
		if (this.settings.words) {
			{
				for (const f of this.app.vault.getMarkdownFiles()) {
					const cache = this.app.metadataCache.getFileCache(f);
					if (!this.isWordNote(cache)) continue;
					try {
						list.push(wordFromNote(f.path, f.basename, await this.app.vault.cachedRead(f), cache?.frontmatter));
					} catch {
						// Left out.
					}
				}
			}
			if (this.settings.obsiWords) {
				const texts: string[] = [];
				for (const f of this.app.vault.getFiles()) {
					if (!OBSI_VOCAB.test(f.path)) continue;
					try {
						texts.push(await this.app.vault.cachedRead(f));
					} catch {
						// Left out.
					}
				}
				list.push(...parseObsiVocabulary(texts, this.settings.knownWords));
			}
		}
		this.words.set(list);
		this.warmSoon();
	}

	// ---- Meaning

	private warmSoon() {
		if (!this.meaning.ready) return;
		window.clearTimeout(this.warmTimer);
		this.warmTimer = window.setTimeout(() => this.warm(), 1000);
	}

	/** Gives each piece and word its meaning, 300 at a time, so Obsidian never stalls. */
	private warm() {
		window.clearTimeout(this.warmTimer);
		if (!this.meaning.ready) return;
		for (let i = 0; i < this.words.size; i++) {
			if (this.words.hasMeaning(i)) continue;
			const v = this.meaning.embed(this.words.textFor(i));
			this.words.setMeaning(i, v ? toBytes(v) : null);
		}
		const it = this.index.missingMeaning();
		let total = 0;
		const step = () => {
			if (!this.meaning.ready) return;
			let n = 0;
			for (let r = it.next(); !r.done; r = it.next()) {
				const v = this.meaning.embed(r.value.text);
				if (v) this.index.setMeaning(r.value.key, toBytes(v));
				if (++n >= 300) break;
			}
			total += n;
			if (n >= 300) this.warmTimer = window.setTimeout(step, 20);
			// After a big pass (the first one after loading): the cards can use meaning now. A note you saved
			// does not redraw the cards while you write.
			else if (total >= 300) this.refresh(true);
		};
		this.warmTimer = window.setTimeout(step, 50);
	}

	// ---- What you write, and what fits it

	private soon(ms: number) {
		window.clearTimeout(this.timer);
		this.timer = window.setTimeout(() => this.refresh(), ms);
	}

	/** The Markdown editor you write in: the active one, else the last one you used. */
	editorView(): MarkdownView | null {
		const active = this.app.workspace.getActiveViewOfType(MarkdownView);
		if (active) {
			this.lastLeaf = active.leaf;
			return active;
		}
		const v = this.lastLeaf?.view;
		// A leaf that was closed has no parent any more.
		return v instanceof MarkdownView && this.lastLeaf?.parent ? v : null;
	}

	private readContext(): WriteContext | null {
		const view = this.editorView();
		const file = view?.file;
		if (!view || !file || view.getMode() !== "source") return this.context;
		const ed = view.editor;
		const lines = ed.getValue().split("\n");
		const at = ed.getCursor().line;
		const p = paragraphAt(lines, at);
		const heading = headingAbove(lines, p.from);
		const linked: string[] = [];
		for (const m of p.text.matchAll(/\[\[([^\]|#]+)(?:[#|][^\]]*)?\]\]/g)) {
			const dest = this.app.metadataCache.getFirstLinkpathDest(m[1].trim(), file.path);
			if (dest) linked.push(dest.path);
		}
		for (const m of p.text.matchAll(/\]\(([^)\s]+\.md)\)/g)) {
			const dest = this.app.metadataCache.getFirstLinkpathDest(decodeURIComponent(m[1]), file.path);
			if (dest) linked.push(dest.path);
		}
		return { path: file.path, text: p.text, heading, linked };
	}

	/** Reads the paragraph again and finds what fits. [force]: even when the paragraph did not change. */
	refresh(force = false) {
		if (!this.progress.ready) return;
		if (this.searchText) {
			if (force) this.runSearch();
			return;
		}
		const c = this.readContext();
		const same = c && this.context && c.path === this.context.path && c.text === this.context.text && c.linked.join() === this.context.linked.join();
		this.context = c;
		if (same && !force) return;
		if (!c || !c.text.trim()) {
			this.results = null;
			this.views().forEach((v) => v.show(null));
			return;
		}
		const q = c.heading ? c.heading + "\n" + c.text : c.text;
		const meaning = this.settings.meaning && this.meaning.ready ? this.meaning.embed(q) : null;
		const found = this.index.query({
			text: q,
			from: c.path,
			linked: c.linked,
			limit: this.settings.cards * 3,
			kinds: new Set(this.settings.kinds),
			meaning,
			near: NEAR_NOTE[this.settings.near],
		});
		const words = this.settings.words ? this.words.rank(c.text, meaning, 12, NEAR_WORD[this.settings.near]) : [];
		const { hits, notes } = this.split(found, this.settings.cards);
		this.results = { mode: "paragraph", label: clip(c.text.replace(/\s+/g, " "), 60), hits, notes, words, keys: terms(plain(q)) };
		this.views().forEach((v) => v.show(this.results));
	}

	/** The search box: notes and words for what you typed, instead of the paragraph. Empty goes back. */
	search(text: string) {
		this.searchText = text.trim();
		if (!this.searchText) {
			this.context = null;
			this.refresh(true);
			return;
		}
		this.runSearch();
	}

	private runSearch() {
		const t = this.searchText;
		const meaning = this.settings.meaning && this.meaning.ready ? this.meaning.embed(t) : null;
		const found = this.index.query({ text: t, limit: 40, kinds: new Set(this.settings.kinds), meaning, near: NEAR_NOTE[this.settings.near], search: true });
		const lower = t.toLowerCase();
		const ranked = this.words.rank(t, meaning, 20, NEAR_WORD[this.settings.near]).map((r) => ({ ...r, used: false }));
		const byName = this.words.all.filter((w) => w.word.toLowerCase().includes(lower) && !ranked.some((r) => r.word.id === w.id)).map((w) => ({ word: w, score: 99, used: false }));
		const words = this.settings.words ? [...byName, ...ranked].slice(0, 20) : [];
		const { hits, notes } = this.split(found, 20);
		this.results = { mode: "search", label: t, hits, notes, words, keys: terms(plain(t)) };
		this.views().forEach((v) => v.show(this.results));
	}

	/** Media first, up to [n]; your own notes in their own list, up to 4 (more for a search). */
	private split(found: Hit[], n: number): { hits: Hit[]; notes: Hit[] } {
		return { hits: found.filter((h) => isMedia(h.note.kind)).slice(0, n), notes: found.filter((h) => !isMedia(h.note.kind)).slice(0, Math.max(4, n / 2)) };
	}

	// ---- Using a card

	togglePin(hit: Hit) {
		if (this.pins.has(hit.note.path)) this.pins.delete(hit.note.path);
		else this.pins.set(hit.note.path, hit);
		this.views().forEach((v) => v.show(this.results));
	}

	private fileOf(path: string): TFile | null {
		const f = this.app.vault.getAbstractFileByPath(path);
		return f instanceof TFile ? f : null;
	}

	/** A link to the note, or to the piece when it has a block id, the way your settings write links. */
	linkTo(path: string, block: Block | null, from: string): string {
		const f = this.fileOf(path);
		if (!f) return "";
		const sub = block?.blockId ? "#^" + block.blockId : "";
		return this.app.fileManager.generateMarkdownLink(f, from, sub, sub ? f.basename : undefined);
	}

	/** The text as dragged or put in: a link, or a quote on lines of its own with its link under it. */
	markdownFor(hit: Hit, block: Block | null, asQuote: boolean, from: string): string {
		const link = this.linkTo(hit.note.path, block, from);
		if (!asQuote || !block) return link;
		const body = block.text.split(/\n+/).map((l) => "> " + l.trim()).join("\n");
		return `${body}\n>\n> ${link}`;
	}

	private put(text: string, ownLines: boolean): boolean {
		const view = this.editorView();
		if (!view || !text) {
			new Notice("Click in the note you write first.");
			return false;
		}
		const ed = view.editor;
		const cur = ed.getCursor("from");
		const line = ed.getLine(cur.line);
		let out = text;
		if (ownLines) {
			const before = line.slice(0, cur.ch).trim() ? "\n\n" : "";
			out = before + text + "\n";
		} else {
			const prev = line.charAt(cur.ch - 1);
			if (prev && !/[\s([{"'“]/.test(prev)) out = " " + out;
		}
		ed.replaceSelection(out);
		this.app.workspace.setActiveLeaf(view.leaf, { focus: true });
		ed.focus();
		return true;
	}

	insertLink(hit: Hit, block: Block | null = null) {
		const view = this.editorView();
		this.put(this.markdownFor(hit, block, false, view?.file?.path ?? ""), false);
	}

	insertQuote(hit: Hit, block: Block | null) {
		const view = this.editorView();
		this.put(this.markdownFor(hit, block, true, view?.file?.path ?? ""), true);
	}

	insertWord(w: Word) {
		this.put(w.word, false);
	}

	async openNote(hit: Hit, block: Block | null, newTab: boolean) {
		const f = this.fileOf(hit.note.path);
		if (!f) return;
		const leaf = this.app.workspace.getLeaf(newTab ? "tab" : false);
		await leaf.openFile(f, { eState: block ? { line: block.line } : undefined, active: true });
	}
}
