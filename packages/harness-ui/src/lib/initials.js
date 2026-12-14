/**
 * Up to two initials for an avatar, from a username or name: the first
 * letters of its first two words (split on spaces, dots, dashes and
 * underscores), or its first two letters when it is one word.
 *
 * @param {string | undefined} name
 * @returns {string}
 */
const initials = (name) => {
  const words = (name ?? "").split(/[\s._-]+/u).filter(Boolean);
  const letters =
    words.length > 1
      ? words.slice(0, 2).map((word) => [...word][0])
      : [...(words[0] ?? "")].slice(0, 2);
  return letters.join("").toUpperCase() || "?";
};

export { initials };
