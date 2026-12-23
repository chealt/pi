/**
 * Renders an assistant's reply, untrusted Markdown, as HTML. Raw HTML in it
 * is escaped, links only go to http(s), mailto or relative URLs, and images
 * stay links, so a reply can't run script or make the browser load anything.
 * The server render and the streamed one (`<pi-transcript>`) both use it, so
 * they look the same.
 */
import hljs from "highlight.js/lib/core";
import bash from "highlight.js/lib/languages/bash";
import css from "highlight.js/lib/languages/css";
import diff from "highlight.js/lib/languages/diff";
import go from "highlight.js/lib/languages/go";
import javascript from "highlight.js/lib/languages/javascript";
import json from "highlight.js/lib/languages/json";
import python from "highlight.js/lib/languages/python";
import rust from "highlight.js/lib/languages/rust";
import sql from "highlight.js/lib/languages/sql";
import typescript from "highlight.js/lib/languages/typescript";
import xml from "highlight.js/lib/languages/xml";
import yaml from "highlight.js/lib/languages/yaml";
import MarkdownIt from "markdown-it";

// Each registers its aliases too: js, ts, sh, html, yml, …
const LANGUAGES = {
  bash,
  css,
  diff,
  go,
  javascript,
  json,
  python,
  rust,
  sql,
  typescript,
  xml,
  yaml,
};
for (const [name, language] of Object.entries(LANGUAGES)) {
  hljs.registerLanguage(name, language);
}

const SAFE_LINK = /^(?:https?:|mailto:|[/#?.]|[^:]*$)/i;

/** A page has its own h1 and h2: a reply's headings start below them. */
const HEADING_SHIFT = 2;
const LOWEST_HEADING = 6;

const markdown = new MarkdownIt({ html: false, linkify: true });
markdown.linkify.set({ fuzzyLink: false, fuzzyEmail: false });
markdown.disable("image");
markdown.validateLink = (url) => SAFE_LINK.test(url.trim());

const { rules } = markdown.renderer;

rules.link_open = (tokens, index, options, _env, renderer) => {
  tokens[index].attrSet("rel", "noreferrer");
  tokens[index].attrSet("class", "underlined");
  return renderer.renderToken(tokens, index, options);
};

const shiftHeading = (tokens, index, options, _env, renderer) => {
  const level = Math.min(Number(tokens[index].tag.slice(1)) + HEADING_SHIFT, LOWEST_HEADING);
  tokens[index].tag = `h${level}`;
  return renderer.renderToken(tokens, index, options);
};
rules.heading_open = shiftHeading;
rules.heading_close = shiftHeading;

/** Code in a box that scrolls sideways, by keyboard too, with its language. */
rules.fence = (tokens, index) => {
  const { content, info } = tokens[index];
  const name = info.trim().split(/\s+/)[0].toLowerCase();
  const code = hljs.getLanguage(name)
    ? hljs.highlight(content, { language: name, ignoreIllegals: true }).value
    : markdown.utils.escapeHtml(content);
  const label = markdown.utils.escapeHtml(name || "code");
  return `<pre class="code-block" tabindex="0" role="group" aria-label="${label}"><code>${code}</code></pre>\n`;
};
rules.code_block = (tokens, index) =>
  `<pre class="code-block" tabindex="0" role="group" aria-label="code"><code>${markdown.utils.escapeHtml(tokens[index].content)}</code></pre>\n`;

rules.table_open = () =>
  '<div class="table-box" tabindex="0" role="group" aria-label="Table"><table>\n';
rules.table_close = () => "</table></div>\n";

/** `text` as safe HTML. */
const renderMarkdown = (text) => markdown.render(String(text ?? ""));

export { renderMarkdown };
