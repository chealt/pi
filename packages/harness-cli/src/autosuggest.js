import { CustomEditor } from "@earendil-works/pi-coding-agent";
import {
  getKeybindings,
  renderFakeCursor,
  truncateToWidth,
  visibleWidth,
} from "@earendil-works/pi-tui";

/** Most prompts the history keeps. */
const MAX_HISTORY = 1000;
/** How often the history reads the store again (ms). */
const REFRESH_MS = 30_000;
/** Prompts the editor's up/down history gets from the store. */
const EDITOR_HISTORY = 100;

/** A user message entry's prompt text, or undefined. */
const promptText = (entry) => {
  const message = entry?.type === "message" ? entry.message : undefined;
  if (message?.role !== "user") {
    return undefined;
  }
  const text =
    typeof message.content === "string"
      ? message.content
      : (Array.isArray(message.content) ? message.content : [])
          .filter((part) => part?.type === "text")
          .map((part) => part.text)
          .join("");
  return text.trim() === "" ? undefined : text.trim();
};

/** An entry's time in ms, or 0. */
const entryTime = (entry) => {
  const timestamp = entry?.timestamp ?? entry?.message?.timestamp;
  const ms = typeof timestamp === "number" ? timestamp : Date.parse(timestamp);
  return Number.isFinite(ms) ? ms : 0;
};

/**
 * Prompts (`{ text, time }`) newest first, each once (at its newest), at
 * most `max`.
 */
const newestFirst = (prompts, max = MAX_HISTORY) => {
  const seen = new Set();
  const result = [];
  for (const { text } of [...prompts].sort((a, b) => b.time - a.time)) {
    if (!seen.has(text)) {
      seen.add(text);
      result.push(text);
      if (result.length === max) {
        break;
      }
    }
  }
  return result;
};

/** The rest of the newest `history` entry that starts with `text` and is longer, or "". */
const suggestion = (history, text) => {
  if (text.trim() === "") {
    return "";
  }
  const match = history.find((entry) => entry.length > text.length && entry.startsWith(text));
  return match === undefined ? "" : match.slice(text.length);
};

/** The start of `rest` through its next word (and the spaces before it), as zsh's forward-word. */
const nextWord = (rest) => /^\s*\S+/.exec(rest)?.[0] ?? rest;

/** Yields to the event loop, so a refresh never blocks input or rendering. */
const tick = () => new Promise((resolve) => setImmediate(resolve));

/**
 * The user prompts of every session in `store`, newest first, kept up to
 * date in the background: `refresh()` reads one session per event loop
 * tick and only the entries added since it last read that session, and
 * swaps the list in when it's done. A refresh while one runs is skipped.
 * `start()` refreshes now and every `interval` ms; `stop()` ends that.
 */
const createPromptHistory = (store, { interval = REFRESH_MS, max = MAX_HISTORY } = {}) => {
  const sessions = new Map();
  let prompts = [];
  let running;
  let timer;
  const readSession = (id) => {
    const entries = store.read(id) ?? [];
    const known = sessions.get(id) ?? { scanned: 0, prompts: [] };
    if (entries.length < known.scanned) {
      // Rewritten: read it again from the start.
      known.scanned = 0;
      known.prompts = [];
    }
    for (const entry of entries.slice(known.scanned)) {
      const text = promptText(entry);
      if (text !== undefined) {
        known.prompts.push({ text, time: entryTime(entry) });
      }
    }
    known.scanned = entries.length;
    sessions.set(id, known);
  };
  const refresh = () => {
    running ??= (async () => {
      // Settles after `running` is set, even when there is nothing to read.
      await tick();
      try {
        const ids = store.list();
        for (const id of ids) {
          await tick();
          try {
            readSession(id);
          } catch {
            // A session that can't be read now is read on the next refresh.
          }
        }
        const current = new Set(ids);
        for (const id of sessions.keys()) {
          if (!current.has(id)) {
            sessions.delete(id);
          }
        }
        prompts = newestFirst(
          [...sessions.values()].flatMap((session) => session.prompts),
          max
        );
      } catch {
        // The store is unavailable: keep the prompts we have.
      } finally {
        running = undefined;
      }
    })();
    return running;
  };
  return {
    prompts: () => prompts,
    refresh,
    start() {
      refresh();
      timer ??= setInterval(refresh, interval);
      timer.unref?.();
    },
    stop() {
      clearInterval(timer);
      timer = undefined;
    },
  };
};

/**
 * pi's editor with suggestions as you type, like zsh-autosuggestions: while
 * the cursor is at the end, the rest of the newest prompt that starts with
 * the text shows dimmed after it. The editor's cursor right and line end
 * keys (Right arrow, End, Ctrl+F, Ctrl+E) accept it, and its word right keys
 * (Alt/Ctrl + Right arrow, Alt+F) accept its next word. `history()` gives
 * the store's prompts, newest first; the prompts sent here come first.
 */
class AutosuggestEditor extends CustomEditor {
  #history;
  #dim;
  #localHistory = [];
  #suggestions = [];
  #syncedHistory;
  #syncedLocalHistory;

  constructor(tui, theme, keybindings, { history, dim = (text) => `\x1b[2m${text}\x1b[22m` }) {
    super(tui, theme, keybindings);
    this.#history = history;
    this.#dim = dim;
    this.#syncHistory();
  }

  /** Builds the suggestion history and fills pi's up/down history, local prompts first. */
  #syncHistory() {
    const stored = this.#history();
    if (stored === this.#syncedHistory && this.#localHistory === this.#syncedLocalHistory) {
      return;
    }
    this.#syncedHistory = stored;
    this.#syncedLocalHistory = this.#localHistory;
    const suggestions = [];
    const seen = new Set();
    for (const text of [...this.#localHistory, ...stored]) {
      const trimmed = text.trim();
      if (trimmed === "" || seen.has(trimmed)) {
        continue;
      }
      seen.add(trimmed);
      suggestions.push(trimmed);
      if (suggestions.length === MAX_HISTORY) {
        break;
      }
    }
    this.#suggestions = suggestions;
    this.history = suggestions.slice(0, EDITOR_HISTORY);
  }

  addToHistory(text) {
    const trimmed = text.trim();
    if (trimmed !== "") {
      this.#localHistory = [
        trimmed,
        ...this.#localHistory.filter((entry) => entry !== trimmed),
      ].slice(0, EDITOR_HISTORY);
    }
    super.addToHistory(text);
    this.#syncHistory();
  }

  /** The suggestion for the text, or "" when there is none to show. */
  suggestion() {
    this.#syncHistory();
    if (this.isShowingAutocomplete() || (this.historyIndex ?? -1) !== -1) {
      return "";
    }
    const lines = this.getLines();
    const { line, col } = this.getCursor();
    if (line !== lines.length - 1 || col !== lines[line].length) {
      return "";
    }
    return suggestion(this.#suggestions, this.getText());
  }

  handleInput(data) {
    this.#syncHistory();
    const rest = this.suggestion();
    if (rest !== "") {
      // The editor's own bindings, so every key that moves the cursor
      // accepts: terminals send Option+Right as Alt+Right or as Alt+F.
      const keys = getKeybindings();
      if (
        keys.matches(data, "tui.editor.cursorRight") ||
        keys.matches(data, "tui.editor.cursorLineEnd")
      ) {
        this.insertTextAtCursor(rest);
        return;
      }
      if (keys.matches(data, "tui.editor.cursorWordRight")) {
        this.insertTextAtCursor(nextWord(rest));
        return;
      }
    }
    super.handleInput(data);
  }

  render(width) {
    this.#syncHistory();
    const lines = super.render(width);
    const rest = this.suggestion();
    if (rest === "") {
      return lines;
    }
    // The cursor at the end is an inverse space: put it on the suggestion's
    // first character and the rest of its first line after it, in the
    // padding the line has left.
    const cursor = renderFakeCursor(" ");
    const index = lines.findIndex((line) => line.includes(cursor));
    if (index === -1) {
      return lines;
    }
    const line = lines[index];
    const at = line.indexOf(cursor);
    const after = line.slice(at + cursor.length);
    // After the cursor: the line's padding, then the editor's right padding.
    const padding = Math.max(0, visibleWidth(after) - this.getPaddingX());
    const [first] = rest.split("\n");
    const [head] = [...first];
    if (head === undefined) {
      return lines;
    }
    const more = rest.includes("\n") ? "…" : "";
    const room = Math.max(0, padding - (visibleWidth(head) - 1));
    const ghost = truncateToWidth(first.slice(head.length) + more, room, "…");
    lines[index] =
      line.slice(0, at) +
      renderFakeCursor(head) +
      this.#dim(ghost) +
      " ".repeat(Math.max(0, visibleWidth(after) + 1 - visibleWidth(head) - visibleWidth(ghost)));
    return lines;
  }
}

/**
 * The editor with suggestions from `history` (a `createPromptHistory`),
 * which it keeps refreshing while the TUI runs, and right after each run.
 */
const createAutosuggestExtension = (history) => (pi) => {
  pi.on("session_start", (_event, ctx) => {
    if (!ctx.hasUI) {
      return;
    }
    history.start();
    ctx.ui.setEditorComponent(
      (tui, theme, keybindings) =>
        new AutosuggestEditor(tui, theme, keybindings, {
          history: history.prompts,
          dim: (text) => ctx.ui.theme.fg("dim", text),
        })
    );
  });
  pi.on("agent_end", () => {
    history.refresh();
  });
  pi.on("session_shutdown", () => {
    history.stop();
  });
};

export {
  AutosuggestEditor,
  createAutosuggestExtension,
  createPromptHistory,
  newestFirst,
  nextWord,
  promptText,
  suggestion,
};
