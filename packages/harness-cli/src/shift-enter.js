import { getNativeClipboard, ProcessTerminal } from "@earendil-works/pi-tui";

const SHIFT_ENTER = "\x1b[13;2u";
// Enter without a Shift modifier: plain, legacy Alt+Enter, kitty Alt+Enter and
// xterm modifyOtherKeys Alt+Enter. Some terminals send one of these for
// Shift+Enter, losing the modifier.
const ENTER_WITHOUT_SHIFT = new Set(["\r", "\x1b\r", "\x1b[13u", "\x1b[13;3u", "\x1b[27;3;13~"]);

/**
 * Turn an Enter sequence without Shift into Shift+Enter when the local Shift
 * key is held (and Option is not), for terminals that drop the modifier.
 */
const normalizeShiftEnter = (data, shiftPressed, altPressed) =>
  shiftPressed && !altPressed && ENTER_WITHOUT_SHIFT.has(data) ? SHIFT_ENTER : data;

/**
 * pi-tui's terminal plus the local Shift+Enter fallback on macOS, for
 * terminals that send a plain Return (or Alt+Enter) for Shift+Enter, such as
 * iTerm without the Kitty keyboard protocol, also inside herdr.
 */
class ShiftEnterTerminal extends ProcessTerminal {
  #modifier;
  #enabled;

  constructor({ platform = process.platform, modifier = getNativeClipboard() } = {}) {
    super();
    this.#enabled = platform === "darwin" && typeof modifier?.isModifierPressed === "function";
    this.#modifier = modifier;
  }

  start(onInput, onResize) {
    if (!this.#enabled) {
      super.start(onInput, onResize);
      return;
    }
    super.start((data) => {
      const pressed = (key) => {
        try {
          return this.#modifier.isModifierPressed(key) === true;
        } catch {
          return false;
        }
      };
      onInput(normalizeShiftEnter(data, pressed("shift"), pressed("option")));
    }, onResize);
  }
}

export { ShiftEnterTerminal, normalizeShiftEnter };
