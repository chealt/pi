import { artifactLinks } from "@chealt/harness-ui-components";
import { artifactsFromEntries, mergeArtifacts } from "@chealt/harness-store/interface";

/**
 * The artifacts of a decrypted end-to-end encrypted session (#344): its
 * metadata's `artifacts` merged with those recorded in its entries, as
 * markup matching SessionArtifacts.astro (same classes, so its styles
 * apply). Empty when there are none.
 */

const ESCAPES = {
  "&": "&amp;",
  "<": "&lt;",
  ">": "&gt;",
  '"': "&quot;",
  "'": "&#39;",
};
const escape = (value) => String(value).replace(/[&<>"']/g, (char) => ESCAPES[char]);

/** The merged artifacts of a decrypted `{ entries, metadata }`. */
const sessionArtifacts = ({ entries = [], metadata } = {}) =>
  mergeArtifacts(metadata?.artifacts, artifactsFromEntries(entries));

/** The HTML of a decrypted session's artifacts section, or "" when it has none. */
const sessionArtifactsHtml = (session = {}) => {
  const groups = artifactLinks(sessionArtifacts(session), {
    repo: session.metadata?.origin?.repo,
  });
  if (groups.length === 0) {
    return "";
  }
  const items = (links) =>
    links
      .map(
        (link) =>
          `<li class="mono">${
            link.href === undefined
              ? escape(link.label)
              : `<a href="${escape(link.href)}" rel="noreferrer">${escape(link.label)}</a>`
          }</li>`
      )
      .join("");
  const body = groups
    .map(
      (group) =>
        `<div class="group row wrap" data-kind="${escape(group.kind)}">` +
        `<h2 class="kind caption">${escape(group.label)}</h2>` +
        `<ul class="unstyled-list row wrap">${items(group.links)}</ul></div>`
    )
    .join("");
  return `<section class="session-artifacts card stack tight" aria-label="Artifacts">${body}</section>`;
};

export { sessionArtifacts, sessionArtifactsHtml };
