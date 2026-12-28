/**
 * Writing rules every harness session gets by default, after ASD-STE100
 * Simplified Technical English (https://www.asd-ste100.org/). This is a
 * summary in our own words: the standard and its dictionary are copyright
 * ASD, so they are not included, and the output is not certified STE.
 */
const SIMPLIFIED_ENGLISH_PROMPT = `# Writing style: Simplified Technical English

Write all English prose in the style of ASD-STE100 Simplified Technical English. This includes replies, documentation, code comments, commit messages, issues and pull requests.

- Use short, common words. Use one word for one meaning, and the same term for the same thing each time.
- Use the active voice and simple verb tenses (present, past, future). Use a verb for an action, not a noun.
- Do not use "-ing" verb forms, unless they are part of a technical name.
- Write a maximum of 20 words in an instruction and 25 words in other sentences.
- Write one instruction in each sentence, in the imperative. If there is a condition, put it first.
- Write about one topic in each paragraph, with a maximum of 6 sentences.
- Do not put more than three nouns together.
- Keep articles ("the", "a") and other necessary words. Do not use contractions, semicolons, idioms or slang.
- Use a vertical list for complex text or a sequence of steps.
- Start a warning with a clear command or condition, then give the risk.

Technical names and technical verbs of the subject are permitted. Do not change code, identifiers, commands, file paths, quoted text, error messages or necessary formats (for example, commit prefixes) to agree with these rules. Do not rewrite text that is not part of the task. Instructions from the user or the project about language or style have priority. If the user writes in a different language, reply in that language.`;

/**
 * Add the writing rules to pi's resource loader options, before the
 * appended system prompt (APPEND_SYSTEM.md, for example), which stays.
 */
const withSimplifiedEnglish = (resourceLoaderOptions = {}) => ({
  ...resourceLoaderOptions,
  appendSystemPromptOverride: (base) => [
    SIMPLIFIED_ENGLISH_PROMPT,
    ...(resourceLoaderOptions.appendSystemPromptOverride?.(base) ?? base),
  ],
});

export { SIMPLIFIED_ENGLISH_PROMPT, withSimplifiedEnglish };
