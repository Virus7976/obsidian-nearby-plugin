// A pane's own fields must never take the name of a method Obsidian calls on every view. A field named "open"
// (1.1.0 and 1.2.0) replaced View.open, so the pane never drew: an empty sidebar and "e.open is not a function".
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const OBSIDIAN_VIEW_METHODS = [
	"open", "close", "load", "unload", "onload", "onunload", "onOpen", "onClose", "setState", "getState",
	"setEphemeralState", "getEphemeralState", "onResize", "onPaneMenu", "onTabMenu", "getViewType", "getDisplayText",
	"getIcon", "addChild", "removeChild", "register", "registerEvent", "registerDomEvent", "registerInterval",
	"addAction", "app", "leaf", "containerEl", "contentEl", "icon", "navigation", "scope",
];

test("the Nearby pane's fields never hide a method of Obsidian's View", () => {
	const src = readFileSync("src/view.ts", "utf8");
	const fields = [...src.matchAll(/^\t(?:private |protected |public )?(?:readonly )?(\w+)\s*[!?]?\s*[:=]/gm)].map((m) => m[1]);
	assert.ok(fields.length > 3, "fields were found");
	const clash = fields.filter((f) => OBSIDIAN_VIEW_METHODS.includes(f));
	assert.deepEqual(clash, []);
});
