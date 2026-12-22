/**
 * A session's `detail` ("github-actions · chealt/pi · /work") as its tags,
 * each `{ kind, text, className }`: `local` or `runner` (where it ran), `repo`
 * ("owner/name") or `path` (its working directory).
 */
const detailTags = (detail) =>
  typeof detail !== "string"
    ? []
    : detail
        .split(" · ")
        .map((text) => text.trim())
        .filter(Boolean)
        .map((text) => {
          const kind = tagKind(text);
          return {
            kind,
            text,
            className: `tag soft-label row shrink${kind === "path" ? " mono" : ""}`,
          };
        });

const tagKind = (text) =>
  /^(\/|~|[A-Za-z]:[\\/])/.test(text)
    ? "path"
    : text.includes("/")
      ? "repo"
      : text === "local"
        ? "local"
        : "runner";

export { detailTags };
