import { describe, expect, test } from "bun:test";
import {
  chooseTheme,
  clearTheme,
  currentTheme,
  savedTheme,
  setTheme,
  THEME_KEY,
  themeChoice,
  toggleTheme,
} from "../src/scripts/theme.js";

const memoryStorage = (initial = {}) => {
  const items = new Map(Object.entries(initial));
  return {
    getItem: (key) => items.get(key) ?? null,
    setItem: (key, value) => items.set(key, String(value)),
    removeItem: (key) => items.delete(key),
  };
};
const fakeRoot = (theme) => ({ dataset: theme ? { theme } : {} });
const prefers = (dark) => () => ({ matches: dark });

describe("theme", () => {
  test("reads only a valid saved theme", () => {
    expect(savedTheme(memoryStorage({ [THEME_KEY]: "dark" }))).toBe("dark");
    expect(savedTheme(memoryStorage({ [THEME_KEY]: "blue" }))).toBeUndefined();
    expect(savedTheme(memoryStorage())).toBeUndefined();
    const broken = {
      getItem: () => {
        throw new Error("denied");
      },
    };
    expect(savedTheme(broken)).toBeUndefined();
  });

  test("the forced theme wins over the system's", () => {
    expect(currentTheme(fakeRoot("light"), prefers(true))).toBe("light");
    expect(currentTheme(fakeRoot(), prefers(true))).toBe("dark");
    expect(currentTheme(fakeRoot(), prefers(false))).toBe("light");
  });

  test("toggling switches the theme and saves it", () => {
    const root = fakeRoot("light");
    const storage = memoryStorage();
    expect(toggleTheme(root, storage)).toBe("dark");
    expect(root.dataset.theme).toBe("dark");
    expect(storage.getItem(THEME_KEY)).toBe("dark");
    expect(toggleTheme(root, storage)).toBe("light");
    expect(storage.getItem(THEME_KEY)).toBe("light");
  });

  test("setting a theme survives storage being off", () => {
    const root = fakeRoot();
    const broken = {
      setItem: () => {
        throw new Error("denied");
      },
    };
    expect(setTheme("dark", root, broken)).toBe("dark");
    expect(root.dataset.theme).toBe("dark");
  });

  test("clearing removes the forced and saved theme", () => {
    const root = fakeRoot("dark");
    const storage = memoryStorage({ [THEME_KEY]: "dark" });
    clearTheme(root, storage);
    expect(root.dataset.theme).toBeUndefined();
    expect(savedTheme(storage)).toBeUndefined();
  });

  test("choosing system drops the forced and saved theme", () => {
    const root = fakeRoot();
    const storage = memoryStorage();
    chooseTheme("dark", root, storage);
    expect(root.dataset.theme).toBe("dark");
    expect(themeChoice(storage)).toBe("dark");
    chooseTheme("system", root, storage);
    expect(root.dataset.theme).toBeUndefined();
    expect(themeChoice(storage)).toBe("system");
  });
});
