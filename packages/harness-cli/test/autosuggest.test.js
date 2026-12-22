import { describe, expect, test } from "bun:test";
import { MemorySessionStore } from "@chealt/harness-store";
import {
  AutosuggestEditor,
  createPromptHistory,
  newestFirst,
  nextWord,
  promptText,
  suggestion,
} from "../src/autosuggest.js";

const prompt = (text, timestamp) => ({
  type: "message",
  timestamp,
  message: { role: "user", content: [{ type: "text", text }] },
});

describe("suggestion", () => {
  const history = ["git push --force-with-lease", "git status", "git push"];

  test("completes the newest prompt that starts with the text", () => {
    expect(suggestion(history, "git p")).toBe("ush --force-with-lease");
    expect(suggestion(history, "git s")).toBe("tatus");
  });

  test("suggests nothing for empty text, no match or a whole match", () => {
    expect(suggestion(history, "")).toBe("");
    expect(suggestion(history, "  ")).toBe("");
    expect(suggestion(history, "npm")).toBe("");
    expect(suggestion(["git status"], "git status")).toBe("");
  });

  test("accepts a word at a time, as forward-word", () => {
    expect(nextWord("ush --force-with-lease")).toBe("ush");
    expect(nextWord(" --force-with-lease")).toBe(" --force-with-lease");
    expect(nextWord("")).toBe("");
  });
});

describe("prompt history", () => {
  test("reads user prompts, as text", () => {
    expect(promptText(prompt(" fix it ", "t"))).toBe("fix it");
    expect(promptText({ type: "message", message: { role: "user", content: "hi" } })).toBe("hi");
    expect(promptText({ type: "message", message: { role: "assistant", content: "x" } })).toBe(
      undefined
    );
    expect(promptText(prompt("  ", "t"))).toBe(undefined);
  });

  test("keeps each prompt once, newest first, up to a limit", () => {
    const prompts = [
      { text: "a", time: 1 },
      { text: "b", time: 3 },
      { text: "a", time: 4 },
      { text: "c", time: 2 },
    ];
    expect(newestFirst(prompts)).toEqual(["a", "b", "c"]);
    expect(newestFirst(prompts, 2)).toEqual(["a", "b"]);
  });

  test("reads every session in the store, and only what's new on a refresh", async () => {
    const store = new MemorySessionStore();
    store.write("s1", [{ type: "session" }, prompt("first", "2026-01-01T00:00:01Z")]);
    store.write("s2", [prompt("second", "2026-01-01T00:00:02Z")]);
    let reads = 0;
    const counting = {
      list: () => store.list(),
      read: (id) => {
        reads += 1;
        return store.read(id);
      },
    };
    const history = createPromptHistory(counting);
    expect(history.prompts()).toEqual([]);
    await history.refresh();
    expect(history.prompts()).toEqual(["second", "first"]);

    store.append("s1", prompt("third", "2026-01-01T00:00:03Z"));
    await history.refresh();
    expect(history.prompts()).toEqual(["third", "second", "first"]);
    expect(reads).toBe(4);
  });

  test("orders prompts by numeric or ISO timestamps", async () => {
    const store = new MemorySessionStore();
    store.write("s1", [
      prompt("older", 1000),
      prompt("newest", "2026-01-01T00:00:02Z"),
      prompt("middle", 2000),
    ]);
    const history = createPromptHistory(store);
    await history.refresh();
    expect(history.prompts()).toEqual(["newest", "middle", "older"]);
  });

  test("runs one refresh at a time, without blocking the event loop", async () => {
    const store = new MemorySessionStore();
    for (let index = 0; index < 5; index += 1) {
      store.write(`s${index}`, [prompt(`p${index}`, `2026-01-01T00:00:0${index}Z`)]);
    }
    const history = createPromptHistory(store);
    const first = history.refresh();
    expect(history.refresh()).toBe(first);
    let ticked = false;
    setImmediate(() => {
      ticked = true;
    });
    await first;
    expect(ticked).toBe(true);
    expect(history.prompts()).toHaveLength(5);
  });

  test("keeps its prompts when the store fails, and forgets deleted sessions", async () => {
    const store = new MemorySessionStore();
    store.write("s1", [prompt("kept", "2026-01-01T00:00:01Z")]);
    let ids = ["s1"];
    const flaky = { list: () => ids, read: (id) => store.read(id) };
    const history = createPromptHistory(flaky);
    await history.refresh();
    flaky.list = () => {
      throw new Error("locked");
    };
    await history.refresh();
    expect(history.prompts()).toEqual(["kept"]);
    ids = [];
    flaky.list = () => ids;
    await history.refresh();
    expect(history.prompts()).toEqual([]);
  });
});

describe("AutosuggestEditor", () => {
  const tui = { requestRender: () => {}, terminal: { rows: 40, columns: 80 } };
  const theme = {
    borderColor: (text) => text,
    selectList: {
      selectedPrefix: (text) => text,
      selectedText: (text) => text,
      description: (text) => text,
      scrollInfo: (text) => text,
      noMatch: (text) => text,
    },
  };
  const keybindings = { matches: () => false };
  const editor = (history) => {
    const created = new AutosuggestEditor(tui, theme, keybindings, {
      history: typeof history === "function" ? history : () => history,
      dim: (text) => `<${text}>`,
    });
    created.focused = true;
    return created;
  };
  const type = (target, text) => {
    for (const character of text) {
      target.handleInput(character);
    }
  };
  // oxlint-disable-next-line no-control-regex
  const plain = (line) => line.replaceAll(/\u001B\[[0-9;]*m|\u001B_[^\u0007]*\u0007/g, "");

  test("shows the rest of the newest match dimmed, the cursor on its first character", () => {
    const target = editor(["git push origin main", "git pull"]);
    type(target, "git p");
    expect(target.suggestion()).toBe("ush origin main");
    const line = target.render(60).find((candidate) => candidate.includes("<"));
    expect(plain(line).trimEnd()).toBe("git pu<sh origin main>");
  });

  test("Right arrow accepts it, Alt+Right one word", () => {
    const target = editor(["git push origin main"]);
    type(target, "git p");
    target.handleInput("\u001B[1;3C");
    expect(target.getText()).toBe("git push");
    target.handleInput("\u001B[C");
    expect(target.getText()).toBe("git push origin main");
    expect(target.suggestion()).toBe("");
  });

  test("accepts a word with every word right key, as Option+Right sends", () => {
    // Alt+F as ESC f, and as a kitty keyboard report (what herdr sends).
    for (const key of ["\u001Bf", "\u001B[102;3u", "\u001B[1;5C"]) {
      const target = editor(["git push origin main"]);
      type(target, "git p");
      target.handleInput(key);
      expect(target.getText()).toBe("git push");
    }
  });

  test("suggests only with the cursor at the end, and from the prompts sent here first", () => {
    const target = editor(["deploy staging"]);
    target.addToHistory("deploy production");
    type(target, "deploy ");
    expect(target.suggestion()).toBe("production");
    target.handleInput("\u001B[D");
    expect(target.suggestion()).toBe("");
    expect(target.getText()).toBe("deploy ");
  });

  test("fills the up/down history from the store's prompts", () => {
    const target = editor(["newest", "older"]);
    expect(target.history.slice(0, 2)).toEqual(["newest", "older"]);
  });

  test("adds the store's prompts to up/down history when they finish loading", () => {
    let prompts = [];
    const target = editor(() => prompts);
    expect(target.history).toEqual([]);
    target.addToHistory("sent here");
    prompts = ["newest", "older"];
    target.handleInput("\u001B[A");
    expect(target.getText()).toBe("sent here");
    target.handleInput("\u001B[A");
    expect(target.getText()).toBe("newest");
  });

  test("suggests from more prompts than the up/down history keeps", () => {
    const stored = [
      ...Array.from({ length: 120 }, (_, index) => `other ${index}`),
      "zebra crossing",
    ];
    const target = editor(stored);
    expect(target.history.includes("zebra crossing")).toBe(false);
    type(target, "zeb");
    expect(target.suggestion()).toBe("ra crossing");
  });

  test("keeps the newest store prompts first after they change", () => {
    let prompts = ["older"];
    const target = editor(() => prompts);
    target.addToHistory("sent here");
    prompts = ["newest", "older"];
    target.render(60);
    expect(target.history.slice(0, 3)).toEqual(["sent here", "newest", "older"]);
    type(target, "n");
    expect(target.suggestion()).toBe("ewest");
  });
});
