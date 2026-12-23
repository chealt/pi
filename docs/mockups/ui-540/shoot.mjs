// Screenshots the mockups: run from packages/harness-ui (it has Playwright).
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
const require = createRequire(`${process.cwd()}/package.json`);
const { chromium } = require("@playwright/test");
const axePath = createRequire(require.resolve("@axe-core/playwright")).resolve("axe-core");
const dir = new URL(".", import.meta.url);
const browser = await chromium.launch();
let bad = 0;
for (const [size, width, height] of [
  ["desktop", 1280, 720],
  ["phone", 390, 844],
])
  for (const theme of ["light", "dark"])
    for (const name of ["home", "sessions", "session"]) {
      const page = await browser.newPage({ viewport: { width, height }, deviceScaleFactor: 2 });
      await page.goto(`${new URL(`${name}.html`, dir)}?theme=${theme}`);
      const over = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
      if (over > 0) console.log("OVERFLOW", name, size, over);
      await page.addScriptTag({ path: axePath });
      const axe = await page.evaluate(() =>
        globalThis.axe.run(document, { runOnly: ["color-contrast"] })
      );
      for (const v of axe.violations)
        for (const n of v.nodes) {
          bad++;
          console.log(
            "CONTRAST",
            name,
            size,
            theme,
            n.target.join(" "),
            n.any[0]?.data?.contrastRatio
          );
        }
      await page.screenshot({ path: new URL(`${name}-${size}-${theme}.png`, dir).pathname });
      await page.close();
    }
await browser.close();
console.log("contrast failures", bad);
