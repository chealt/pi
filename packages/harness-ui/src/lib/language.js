/**
 * The interface language. The choice is saved in the `harness-lang` cookie,
 * so the server renders `<html lang>` with it. English is the only
 * translation so far; add more to LANGUAGES as they come.
 */
const LANGUAGE_COOKIE = "harness-lang";

const LANGUAGES = [{ code: "en", name: "English" }];

const DEFAULT_LANGUAGE = "en";

/** The language for a saved choice: a known code, else the default. */
const languageOf = (choice) =>
  LANGUAGES.some(({ code }) => code === choice) ? choice : DEFAULT_LANGUAGE;

export { DEFAULT_LANGUAGE, LANGUAGE_COOKIE, LANGUAGES, languageOf };
