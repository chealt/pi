// Builds the mockups: `bun build.js`, then open home.html, sessions.html, session.html.
// Add ?theme=dark or ?theme=light to force a theme.
import { join } from "node:path";
const I = {
  home: '<path d="M3 10.5 12 3l9 7.5V20a1 1 0 0 1-1 1h-5v-6H9v6H4a1 1 0 0 1-1-1z"/>',
  issue: '<circle cx="12" cy="12" r="9"/><circle cx="12" cy="12" r="1.5" fill="currentColor"/>',
  progress:
    '<circle cx="12" cy="12" r="9"/><path d="M12 7.5a4.5 4.5 0 0 1 0 9z" fill="currentColor"/>',
  pr: '<circle cx="6" cy="6" r="2.5"/><circle cx="6" cy="18" r="2.5"/><circle cx="18" cy="18" r="2.5"/><path d="M6 8.5v7M18 15.5V9a3 3 0 0 0-3-3h-3"/>',
  chat: '<path d="M4 5h16v11H9l-5 4z"/>',
  server:
    '<rect x="3" y="4" width="18" height="7" rx="1.5"/><rect x="3" y="13" width="18" height="7" rx="1.5"/><path d="M7 7.5h.01M7 16.5h.01"/>',
  gear: '<path d="M4 7h10M18 7h2M4 17h2M10 17h10"/><circle cx="16" cy="7" r="2"/><circle cx="8" cy="17" r="2"/>',
  search: '<circle cx="11" cy="11" r="6.5"/><path d="m20 20-4.2-4.2"/>',
  x: '<circle cx="12" cy="12" r="9"/><path d="m9 9 6 6M15 9l-6 6"/>',
  ask: '<circle cx="12" cy="12" r="9"/><path d="M9.5 9.5a2.5 2.5 0 1 1 3.6 2.2c-.8.4-1.1.9-1.1 1.8M12 16.8h.01"/>',
  check: '<path d="m5 12.5 4.5 4.5L19 7.5"/>',
  down: '<path d="m7 10 5 5 5-5"/>',
  right: '<path d="m10 7 5 5-5 5"/>',
  up: '<path d="M12 19V5M6 11l6-6 6 6"/>',
  menu: '<path d="M4 7h16M4 12h16M4 17h16"/>',
  branch:
    '<circle cx="6" cy="5" r="2"/><circle cx="6" cy="19" r="2"/><circle cx="18" cy="8" r="2"/><path d="M6 7v10M18 10c0 4-12 2-12 7"/>',
  commit: '<circle cx="12" cy="12" r="3.5"/><path d="M3 12h5.5M15.5 12H21"/>',
  laptop: '<rect x="5" y="5" width="14" height="10" rx="1.5"/><path d="M3 19h18"/>',
  cloud: '<path d="M17.5 19H8a6 6 0 1 1 5.7-8h1.8a4 4 0 0 1 2 8z"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  panel: '<rect x="3" y="5" width="18" height="14" rx="2"/><path d="M15 5v14"/>',
  copy: '<rect x="8" y="8" width="12" height="12" rx="2"/><path d="M4 16V5a1 1 0 0 1 1-1h11"/>',
};
const i = (n) => `<svg viewBox="0 0 24 24" aria-hidden="true">${I[n]}</svg>`;
const nav = (href, icon, label, now, n = "", sub = "") =>
  `<a href="${href}" class="${sub}"${now === label ? ' aria-current="page"' : ""}>${icon ? i(icon) : ""}<span>${label}</span>${n}</a>`;
const page = (
  title,
  now,
  head,
  body
) => `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>${title}</title><link rel="stylesheet" href="mock.css"><script>const t=new URLSearchParams(location.search).get("theme");if(t)document.documentElement.dataset.theme=t</script>
<div class="app"><aside class="side"><div class="brand row"><span class="mark">π</span>Harness</div>
<nav class="nav">${nav("home.html", "home", "Home", now, '<span class="n num tag tinted bad">3</span>')}${nav("#", "issue", "Issues", now)}${nav("#", "pr", "Pull requests", now)}${nav("sessions.html", "chat", "Sessions", now)}${nav("#", "", "Running", now, '<span class="n num row run"><i class="dot live"></i>2</span>', "sub")}${nav("#", "", "Waiting for you", now, '<span class="n num row wait"><i class="dot"></i>1</span>', "sub")}${nav("#", "server", "Runners", now)}</nav>
<nav class="nav foot">${nav("#", "gear", "Settings", now)}<a href="#"><span class="avatar">AB</span><span>atikenny</span></a></nav></aside>
<main class="main"><header class="head"><button class="btn quiet icon menu" aria-label="Menu">${i("menu")}</button>${head}</header>${body}</main></div></html>`;

const alert = (tone, icon, kind, title, sub, age) =>
  `<li><a class="alert ${tone}" href="#"><span class="row kind">${i(icon)}${kind}<span class="num muted" style="margin-inline-start:auto;font-weight:500">${age}</span></span><span class="title cut">${title}</span><span class="muted cut">${sub}</span></a></li>`;
const work = ([tone, icon, title, id, tags, age]) =>
  `<li><a class="work" href="#"><span class="tone ${tone}" style="display:grid">${i(icon)}</span><span class="title cut">${title}</span><span class="muted num">${age}</span><span class="sub"><span class="cut">${id}</span>${tags}</span></a></li>`;
const group = (name, n) => `<h3 class="group"><b>${name}</b><span class="num">${n}</span></h3>`;
const tag = (t, tone = "") => `<span class="tag ${tone ? `tinted ${tone}` : ""}">${t}</span>`;
const home = page(
  "Home",
  "Home",
  `<h1 class="grow">Home</h1>`,
  `
<section class="urgent"><div class="row"><h2>Needs attention</h2>${tag("3", "bad")}</div><ul class="alerts">
${alert("bad", "x", "Build failing on main", "Release harness-ui", "chealt/pi", "12m")}
${alert("bad", "pr", "Failing pull request", "Redesign the issue tracker docs page", "chealt/pi#529", "41m")}
${alert("wait", "ask", "Waiting for your answer", "Fix the conflicts on the runners stack", "local · chealt/pi", "2h")}</ul></section>
<div class="cols"><section><header class="col-head"><h2 class="grow">Issues</h2><a class="btn quiet" href="#">View all${i("right")}</a></header>
${group("In progress", 2)}<ul>${[
    [
      "run",
      "progress",
      "Save issue tracker tokens in the harness UI",
      "chealt/pi#536",
      tag("1 session"),
      "3h",
    ],
    ["run", "progress", "Rotate the staging API keys", "OPS-7", tag("security"), "1d"],
  ]
    .map(work)
    .join("")}</ul>
${group("For your review", 1)}<ul>${work(["wait", "issue", "Show tokens and cost for every session", "chealt/pi#524", tag("2 sessions"), "5h"])}</ul>
${group("Assigned to you", 6)}<ul>${[
    ["idle", "issue", "Modernize the harness app's UI", "chealt/pi#540", tag("UX"), "9m"],
    ["idle", "issue", "Tidy the onboarding docs", "ENG-43", "", "2d"],
    [
      "idle",
      "issue",
      "Visual comparison after the PR review",
      "chealt/pi#538",
      tag("devops"),
      "2d",
    ],
  ]
    .map(work)
    .join("")}</ul></section>
<section><header class="col-head"><h2 class="grow">Pull requests</h2><a class="btn quiet" href="#">View all${i("right")}</a></header>
${group("Yours, failing", 1)}<ul>${work(["bad", "pr", "Redesign the issue tracker docs page", "chealt/pi#529", tag("Checks failing", "bad"), "41m"])}</ul>
${group("Waiting for your review", 1)}<ul>${work(["wait", "pr", "Bump the Astro toolchain", "chealt/pi#541", tag("Checks passing", "ok"), "4h"])}</ul>
${group("Yours, open", 4)}<ul>${[
    [
      "ok",
      "pr",
      "Show tokens in, tokens out and cost",
      "chealt/pi#525",
      tag("Manual step", "wait"),
      "1h",
    ],
    ["run", "pr", "Read-only Runners page", "chealt/pi#530", tag("Checks pending", "run"), "2h"],
    ["ok", "pr", "Keep the dashboard current", "chealt/pi#521", tag("Approved", "ok"), "3h"],
  ]
    .map(work)
    .join("")}</ul></section></div>`
);

const S = (tone, title, repo, where, cost, age, c = "") =>
  `<li><a class="session ${c}" href="session.html"><span class="${tone} dot ${tone === "run" ? "live" : ""}"></span><span class="title cut">${title}</span><span class="muted cut repo">${repo}</span><span class="muted row where">${i(where === "local" ? "laptop" : "cloud")}<span class="cut">${where}</span></span><span class="muted num end cost">${cost}</span><span class="muted num end age">${age}</span></a></li>`;
const sessions = page(
  "Sessions",
  "Sessions",
  `<h1>Sessions</h1><span class="muted num grow">48</span><span class="muted num hide-s">2.4M in · 61k out · $18.20</span>`,
  `
<form class="tools"><span class="search">${i("search")}Search sessions</span><span class="seg"><span class="on">All</span><span><i class="dot run"></i>Running <b class="num">2</b></span><span><i class="dot wait"></i>Waiting <b class="num">1</b></span><span><i class="dot bad"></i>Interrupted <b class="num">1</b></span></span><span class="grow hide-s"></span><button class="btn hide-s" type="button">Source${i("down")}</button><button class="btn hide-s" type="button">Repository${i("down")}</button></form>
${group("Today", 7)}<ul>${S("run", "Create an issue to modernize the UI and start the mockups", "chealt/pi", "local", "$1.84", "now")}${S("run", "Restack the dashboard branches on main", "chealt/pi", "local", "$3.12", "4m")}${S("wait", "Fix the conflicts on the runners stack", "chealt/pi", "local", "$0.96", "2h", "hover")}${S("idle", "Address the review of pull request 525", "chealt/pi", "github-actions", "$0.31", "2h")}${S("idle", "Save issue tracker tokens in the settings", "chealt/pi", "local", "$2.47", "3h")}${S("bad", "Check the CSS sustainability of the docs redesign", "chealt/pi", "github-actions", "$0.02", "4h")}${S("idle", "Show tokens in, tokens out and cost for every session", "chealt/pi", "local", "$2.05", "5h")}</ul>
${group("Yesterday", 5)}<ul>${S("idle", "Plan the offline map downloads", "acme/atlas", "local", "$1.10", "1d")}${S("idle", "Detect sessions that wait for the user's answer", "chealt/pi", "github-actions", "$0.78", "1d")}${S("idle", "Proofread the README", "chealt/pi", "local", "$0.04", "1d")}${S("idle", "Add a test for the date parser", "chealt/pi", "bitbucket-pipelines", "$0.09", "1d")}${S("idle", "Why does the marker layer flicker when zooming?", "acme/atlas", "local", "$0.42", "1d")}</ul>
${group("Last week", 36)}<ul>${S("idle", "Upgrade the map renderer", "acme/atlas", "local", "$1.66", "5d")}${S("idle", "Rename the session status labels", "chealt/pi", "local", "$0.12", "6d")}</ul>`
);

const lane = (n, bars) =>
  `<div class="lane"><span class="mono">${n}</span><span class="track">${bars.map(([a, b]) => `<i style="--a:${a};--b:${b}"></i>`).join("")}</span><span class="muted num" style="text-align:end">${bars.length}</span></div>`;
const step = (v, t, e) =>
  `<div><span class="tone ok" style="display:grid">${i("check")}</span><span class="verb">${v}</span><span class="mono muted cut grow">${t}</span><span class="muted num">${e}</span></div>`;
const session = page(
  "Session",
  "Sessions",
  `<a class="muted hide-s" href="sessions.html">Sessions</a><span class="muted hide-s">/</span><h1 class="cut">Fix the failing Astro check on 525</h1>${tag('<i class="dot"></i>Waiting for you', "wait")}<span class="grow"></span><button class="btn hide-s">Continue on…${i("down")}</button><button class="btn quiet icon menu" aria-label="Session details">${i("panel")}</button>`,
  `
<div class="session-page"><div class="log"><div class="turns">
<div class="ask">The Astro check fails on pull request 525. Can you fix it?</div>
<article class="reply"><div class="steps"><div class="sum">${i("down")}<span class="grow">4 tool calls</span><span class="muted num">38 s</span></div>${step("bash", "gh run view --log-failed", "2.1 s")}${step("read", "src/session-view.js", "0.1 s")}${step("edit", "src/session-view.js", "0.1 s")}${step("bash", "bun run check", "35 s")}</div>
<p>The check failed because <code>messagesFromEntries</code> documented <code>usage</code> as a plain object, while <code>Transcript.astro</code> expects its exact fields. I typed it precisely:</p>
<div class="code"><header><span class="mono">src/session-view.js</span><span class="row">${i("copy")}Copy</span></header><pre><span class="del">-  usage?: <span class="k">object</span></span><span class="add">+  usage?: { input: <span class="k">number</span>, output: <span class="k">number</span>, cost: <span class="k">number</span> }</span></pre></div>
<ul class="md"><li>Astro check now reports <strong>0 errors</strong>.</li><li>All 12 end-to-end tests pass.</li></ul>
<p>Shall I push it to the pull request?</p><p class="cost num">37k in · 1.4k out · $0.04</p></article></div>
<div class="compose"><div class="box"><div class="ph">Reply to pi…</div><div class="row"><button class="btn quiet">claude-opus${i("down")}</button><button class="btn quiet">Thinking: low${i("down")}</button><button class="btn quiet hide-s">8 of 9 tools${i("down")}</button><span class="grow"></span><button class="btn primary icon" aria-label="Send">${i("up")}</button></div></div></div></div>
<aside class="info"><section><h2>Usage</h2><dl class="stats num"><div><dt>Tokens in</dt><dd>37k</dd></div><div><dt>Tokens out</dt><dd>1.4k</dd></div><div><dt>Cost</dt><dd>$0.04</dd></div></dl><span class="cost">32k of the tokens in were cached</span></section>
<section><h2>Artifacts</h2><a class="link" href="#">${i("pr")}<span class="grow cut">chealt/pi#525</span><span class="muted">commented</span></a><a class="link" href="#">${i("commit")}<span class="grow mono">52e2b9f</span><span class="muted">created</span></a></section>
<section><div class="row"><h2 class="grow">Tools used</h2><span class="muted num">38 s</span></div>${lane(
    "bash",
    [
      [0, 6],
      [8, 92],
    ]
  )}${lane("read", [[6, 1]])}${lane("edit", [[7, 1]])}</section>
<section><h2>Details</h2><span class="link muted">${i("laptop")}local</span><span class="link muted">${i("branch")}session-usage-524</span><span class="link muted mono cut">~/Code/pi</span></section></aside></div>`
);
for (const [n, html] of Object.entries({ home, sessions, session }))
  await Bun.write(join(import.meta.dir, `${n}.html`), html);
