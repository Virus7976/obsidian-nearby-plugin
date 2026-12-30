import { PluginSettingTab, type App, type SettingDefinitionItem } from "obsidian";
import type NearbyPlugin from "./main";
import { GET_MB, KEEP_MB } from "./meaning";
import { cleanSettings, type NearbySettings } from "./settings";

/** Settings that change what is read: the notes again, or the words again. */
const REBUILD = new Set<keyof NearbySettings>(["skip"]);
const REWORD = new Set<keyof NearbySettings>(["words", "wordTag", "obsiWords", "knownWords"]);

export class NearbySettingTab extends PluginSettingTab {
	private off: (() => void) | null = null;
	private timer = 0;

	constructor(
		app: App,
		private plugin: NearbyPlugin,
	) {
		super(app, plugin);
		const onState = () => {
			if (this.containerEl.isShown()) this.update();
		};
		plugin.meaning.on("state", onState);
		this.off = () => plugin.meaning.off("state", onState);
		plugin.register(() => this.off?.());
	}

	getControlValue(key: string): unknown {
		const s = this.plugin.settings;
		if (key === "skip") return s.skip.join("\n");
		return s[key as keyof NearbySettings];
	}

	async setControlValue(key: string, value: unknown): Promise<void> {
		const p = this.plugin;
		const k = key as keyof NearbySettings;
		const next = cleanSettings({ ...p.settings, [k]: k === "skip" ? String(value).split(/\r?\n/) : value });
		p.settings = next;
		await p.saveSettings();
		window.clearTimeout(this.timer);
		if (REBUILD.has(k)) {
			// Wait until you stop typing folder names.
			this.timer = window.setTimeout(() => void p.rebuild(), 1200);
			return;
		}
		if (REWORD.has(k)) {
			this.timer = window.setTimeout(() => void p.loadWords().then(() => p.refresh(true)), k === "wordTag" ? 1200 : 0);
			return;
		}
		if (k === "meaning") {
			if (!next.meaning) p.index.clearMeaning();
			await p.meaning.start();
			this.update();
		}
		p.refresh(true);
	}

	private modelDesc(): string {
		const m = this.plugin.meaning;
		switch (m.state) {
			case "off":
				return "Off. Cards match by shared words only.";
			case "missing":
				return `Finds notes that say the same thing in other words. It runs on this device, and nothing is sent anywhere. Get it once: ${GET_MB} MB to download, ${KEEP_MB} MB kept.`;
			case "loading":
				return "Loading…";
			case "getting":
				return `Downloading ${GET_MB} MB…`;
			case "ready":
				return m.from === "clips" ? "On. It uses the copy the Clips plugin keeps, so nothing more was downloaded." : "On. It runs on this device.";
			case "failed":
				return `Could not get it: ${m.error}`;
		}
	}

	getSettingDefinitions(): SettingDefinitionItem[] {
		const m = this.plugin.meaning;
		return [
			{
				type: "group",
				items: [
					{ name: "Cards", desc: "How many notes show for a paragraph.", control: { type: "slider", key: "cards", min: 3, max: 12, step: 1 } },
					{ name: "Wait after typing", desc: "Seconds to wait after you stop typing before the cards change.", control: { type: "slider", key: "wait", min: 0.5, max: 5, step: 0.5 } },
					{ name: "Folders to leave out", desc: "One folder per line. Notes in them never show, for example your templates.", control: { type: "textarea", key: "skip", placeholder: "Templates", rows: 3 } },
				],
			},
			{
				type: "group",
				heading: "Words",
				items: [
					{ name: "Show words", desc: "Your saved words that fit the paragraph, under the notes. Click one to put it in.", control: { type: "toggle", key: "words" } },
					{ name: "Word tags", desc: "Notes with one of these tags, or a word property, are words. The note name is the word. Its first lines are the meaning.", control: { type: "text", key: "wordTag", placeholder: "word, vocab" } },
					{ name: "Words from the Obsi apps", desc: "Also the words you saved in ObsiTube, ObsiRead and ObsiLearn, when they are in this vault.", control: { type: "toggle", key: "obsiWords" } },
					{ name: "Known words too", desc: "Also the words you marked Known in the Obsi apps.", control: { type: "toggle", key: "knownWords" } },
				],
			},
			{
				type: "group",
				heading: "Match by meaning",
				items: [
					{ name: "Use the meaning model", desc: "Notes and words that say the same thing in other words. Only when the model is on this device.", control: { type: "toggle", key: "meaning" } },
					{
						name: "Meaning model",
						desc: this.modelDesc(),
						visible: () => this.plugin.settings.meaning,
						render: (setting) => {
							if (m.state === "missing" || m.state === "failed")
								setting.addButton((b) =>
									b
										.setButtonText(`Get it (${GET_MB} MB)`)
										.setCta()
										.onClick(() => void m.get()),
								);
							if (m.state === "ready" && m.from === "own") setting.addButton((b) => b.setButtonText("Remove").onClick(() => void m.remove()));
						},
					},
					{
						name: "How close in meaning",
						desc: "Close shows fewer notes that fit well. Loose shows more.",
						visible: () => this.plugin.settings.meaning,
						control: { type: "dropdown", key: "near", options: { close: "Close", some: "Some", loose: "Loose" } },
					},
				],
			},
		];
	}
}
