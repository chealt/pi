import { describe, expect, test } from "vitest";
import { renderMarkdown } from "../src/markdown.js";
import { parse } from "./dom.js";

const dom = (text) => parse(renderMarkdown(text));

describe("renderMarkdown", () => {
  test("renders formatting, lists, tables and highlighted code", () => {
    const html = dom(
      "It's **done**:\n\n- one\n- two\n\n| a | b |\n|---|---|\n| 1 | 2 |\n\n```js\nconst a = 1;\n```"
    );
    expect(html.querySelector("strong").textContent).toBe("done");
    expect(html.querySelectorAll("li")).toHaveLength(2);
    expect(html.querySelectorAll("td")).toHaveLength(2);
    expect(html.querySelector("pre").getAttribute("aria-label")).toBe("js");
    expect(html.querySelector("pre .hljs-keyword").textContent).toBe("const");
    expect(html.querySelector("pre code").textContent).toBe("const a = 1;\n");
  });

  test("starts headings below the page's own", () => {
    const html = dom("# One\n\n###### Six");
    expect([...html.querySelectorAll("h3, h6")].map((h) => h.textContent)).toEqual(["One", "Six"]);
    expect(html.querySelector("h1")).toBeNull();
  });

  test("escapes HTML, in text, code and a code block's language", () => {
    const attack = "<img src=x onerror=alert(1)><script>alert(1)</script>";
    const html = dom(`${attack}\n\n\`${attack}\`\n\n\`\`\`"><img/src=x\n${attack}\n\`\`\``);
    expect(html.querySelector("img, script")).toBeNull();
    expect(html.textContent).toContain("<script>alert(1)</script>");
  });

  test("links only to safe URLs, and never loads images", () => {
    const hrefs = (text) => [...dom(text).querySelectorAll("a")].map((a) => a.getAttribute("href"));
    expect(hrefs("[a](https://x.test/a) https://x.test/b [c](/sessions) [d](#tool-1)")).toEqual([
      "https://x.test/a",
      "https://x.test/b",
      "/sessions",
      "#tool-1",
    ]);
    for (const url of [
      "javascript:alert(1)",
      " JaVaScRiPt:alert(1)",
      "data:text/html,x",
      "vbscript:x",
      "file:///etc",
    ]) {
      expect(hrefs(`[a](${url})`)).toEqual([]);
      expect(hrefs(`[a](<${url}>)`)).toEqual([]);
    }
    expect(hrefs("[a](javascript&colon;alert(1))")).toEqual([]);
    const image = dom("![tracker](https://x.test/pixel.png)");
    expect(image.querySelector("img")).toBeNull();
    expect(image.querySelector("a").rel).toBe("noreferrer");
  });

  test("renders nothing for no text", () => {
    expect(renderMarkdown(undefined)).toBe("");
  });
});
