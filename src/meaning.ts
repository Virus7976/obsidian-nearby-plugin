// Match by meaning, on this device: a small model (Model2Vec potion-base-4M, MIT) gives each piece of text 128
// numbers, and pieces close in meaning get close numbers. No AI service, no key, nothing sent anywhere.
// The model is downloaded only when you press Get it in Settings. When the Clips plugin already has it, Nearby
// reads that copy and downloads nothing.
import { Events, normalizePath, requestUrl, type App } from "obsidian";
import { pack, readSafetensors, StaticModel, unpack, WordPiece } from "./core/embed";

// One fixed version of the model, so every device gets the same bytes (the same one Clips uses).
const REV = "9b3cff412d30be9ae8603fe10224c224f3401869";
const BASE = `https://huggingface.co/minishlab/potion-base-4M/resolve/${REV}/`;
const MODEL = { url: BASE + "model.safetensors", sha: "8a7140edd17ffab30ddcff1135eda127df57abfae856203dbd7b3d061295c31a", size: 15118424 };
const VOCAB = { url: BASE + "vocab.txt", sha: "1394523a67ddd404a825428018c0582a6998bcfa044ecbcbf1f4d71adb94c61c" };
const KEPT = "potion-base-4M.bin";
const KEPT_VOCAB = "vocab.txt";

export const GET_MB = 15;
export const KEEP_MB = 4;

/** off: turned off. missing: on, but no model on this device. */
export type ModelState = "off" | "missing" | "loading" | "ready" | "getting" | "failed";

export class Meaning extends Events {
	state: ModelState = "off";
	error = "";
	/** Where the model was found: Nearby's own folder or Clips'. */
	from: "own" | "clips" | "" = "";
	private model: StaticModel | null = null;
	private job: Promise<void> | null = null;

	constructor(
		private app: App,
		private dir: string,
		private turnedOn: () => boolean,
	) {
		super();
	}

	private get own() {
		return normalizePath(this.dir + "/meaning");
	}

	private get clips() {
		return normalizePath(this.app.vault.configDir + "/plugins/clips/meaning");
	}

	get ready(): boolean {
		return this.state === "ready" && !!this.model;
	}

	private set(state: ModelState, error = "") {
		this.state = state;
		this.error = error;
		this.trigger("state");
	}

	private async findFolder(): Promise<{ folder: string; from: "own" | "clips" } | null> {
		const a = this.app.vault.adapter;
		for (const [folder, from] of [
			[this.own, "own"],
			[this.clips, "clips"],
		] as const) {
			if ((await a.exists(folder + "/" + KEPT)) && (await a.exists(folder + "/" + KEPT_VOCAB))) return { folder, from };
		}
		return null;
	}

	/** Loads the model when it is on this device. Never downloads. */
	start(): Promise<void> {
		if (this.job) return this.job;
		if (!this.turnedOn()) {
			this.unload();
			this.set("off");
			return Promise.resolve();
		}
		if (this.model) return Promise.resolve();
		this.job = (async () => {
			const found = await this.findFolder();
			if (!found) {
				this.set("missing");
				return;
			}
			this.set("loading");
			try {
				const a = this.app.vault.adapter;
				const packed = unpack(await a.readBinary(found.folder + "/" + KEPT));
				const vocab = (await a.read(found.folder + "/" + KEPT_VOCAB)).split(/\r?\n/);
				this.model = new StaticModel(packed, new WordPiece(vocab));
				this.from = found.from;
				this.set("ready");
			} catch (e) {
				this.model = null;
				this.set("failed", e instanceof Error ? e.message : String(e));
			}
		})().finally(() => (this.job = null));
		return this.job;
	}

	/** Downloads the model once (15 MB), checks it, keeps a small copy (4 MB) in Nearby's folder, and loads it. */
	get(): Promise<void> {
		if (this.job) return this.job;
		this.job = (async () => {
			this.set("getting");
			try {
				const [m, v] = await Promise.all([requestUrl({ url: MODEL.url }), requestUrl({ url: VOCAB.url })]);
				const model = m.arrayBuffer;
				const vocab = v.arrayBuffer;
				if (model.byteLength !== MODEL.size) throw new Error("The download was cut short. Try again.");
				if (!(await sameHash(model, MODEL.sha)) || !(await sameHash(vocab, VOCAB.sha))) throw new Error("The download is not the right file.");
				const t = readSafetensors(model);
				const a = this.app.vault.adapter;
				if (!(await a.exists(this.own))) await a.mkdir(this.own);
				await a.writeBinary(this.own + "/" + KEPT, pack(t.rows, t.dim, t.data));
				await a.writeBinary(this.own + "/" + KEPT_VOCAB, vocab);
			} catch (e) {
				this.set("failed", e instanceof Error ? e.message : String(e));
				return;
			}
		})().finally(() => (this.job = null));
		return this.job.then(() => (this.state === "failed" ? undefined : this.start()));
	}

	/** Deletes Nearby's own copy. A copy Clips keeps is Clips', and stays. */
	async remove(): Promise<void> {
		this.unload();
		const a = this.app.vault.adapter;
		if (await a.exists(this.own)) await a.rmdir(this.own, true);
		this.from = "";
		await this.start();
	}

	unload(): void {
		this.model = null;
		this.from = "";
	}

	/** The text's meaning, unit length. Null when the model is not loaded or knows no word of it. */
	embed(text: string, maxPieces = 512): Float32Array | null {
		return this.model?.embed(text, maxPieces) ?? null;
	}
}

/** A unit vector as 8-bit numbers: a quarter of the memory, the same order of results. */
export function toBytes(f: Float32Array): Int8Array {
	const b = new Int8Array(f.length);
	for (let i = 0; i < f.length; i++) b[i] = Math.round(f[i] * 127);
	return b;
}

async function sameHash(buf: ArrayBuffer, sha: string): Promise<boolean> {
	const subtle = window.crypto?.subtle;
	if (!subtle) return true;
	const d = new Uint8Array(await subtle.digest("SHA-256", buf));
	return [...d].map((b) => b.toString(16).padStart(2, "0")).join("") === sha;
}
