/**
 * A session's `detail` ("github-actions · chealt/pi · /work") as its tags,
 * each `{ kind, text }`: `local` or `runner` (where it ran), `repo`
 * ("owner/name") or `path` (its working directory).
 */
const detailTags = (detail) =>
  typeof detail !== "string"
    ? []
    : detail
        .split(" · ")
        .map((text) => text.trim())
        .filter(Boolean)
        .map((text) => ({ kind: tagKind(text), text }));

const tagKind = (text) =>
  /^(\/|~|[A-Za-z]:[\\/])/.test(text)
    ? "path"
    : text.includes("/")
      ? "repo"
      : text === "local"
        ? "local"
        : "runner";

export { detailTags };
