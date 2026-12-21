import { reportsBucket } from "#upstream";
import { cloud } from "../../lib/account.js";

/**
 * CI's Playwright reports (scripts/publish-test-report.js), from the
 * REPORTS R2 bucket's reports/{run}-{attempt}/, for signed-in users only:
 * harness-cloud's 401 sends anyone else to sign in (see `middleware.js`).
 * Except a report's ui/ folder: the visual review's images
 * (scripts/visual-review.js), which its pull request comment shows to
 * everyone, as in chealt/ev-maps.
 * The Node build has no bucket, so it answers 404.
 */
const REPORT_ID = /^\d+-\d+$/;
/** A report's public ui/ folder's images and videos. */
const PUBLIC_FILE = /^reports\/\d+-\d+\/ui\/[\w-]+\.(png|webm)$/;

/** By extension, for objects uploaded without a content type. */
const TYPES = {
  html: "text/html; charset=utf-8",
  js: "text/javascript",
  css: "text/css",
  json: "application/json",
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  webm: "video/webm",
  zip: "application/zip",
  svg: "image/svg+xml",
  txt: "text/plain; charset=utf-8",
};

const notFound = () => new Response("Not found", { status: 404 });

/** The key under reports/ for the path after /reports/, or null. */
const reportKey = (rest) => {
  const segments = rest.split("/");
  const [id, ...file] = segments;
  if (!REPORT_ID.test(id)) {
    return null;
  }
  let names;
  try {
    names = file.map((segment) => decodeURIComponent(segment));
  } catch {
    return null;
  }
  if (!names.length || names.at(-1) === "") {
    names = [...names.filter(Boolean), "index.html"];
  }
  if (names.some((name) => name === "" || name === "." || name === ".." || name.includes("/"))) {
    return null;
  }
  return `reports/${id}/${names.join("/")}`;
};

const GET = async ({ request, url, redirect }) => {
  const bucket = reportsBucket();
  if (bucket === undefined) {
    return notFound();
  }
  const rest = url.pathname.replace(/^\/reports\//, "");
  // The report's files are relative to its folder: it needs the slash.
  if (REPORT_ID.test(rest)) {
    return redirect(`/reports/${rest}/${url.search}`, 301);
  }
  const key = reportKey(rest);
  if (key === null) {
    return notFound();
  }
  const open = PUBLIC_FILE.test(key);
  if (!open) {
    await cloud(request, "/v1/accounts/me");
  }
  const object = await bucket.get(key);
  if (object === null) {
    return notFound();
  }
  const headers = new Headers({ "x-content-type-options": "nosniff" });
  object.writeHttpMetadata(headers);
  // A public ui/ file's key says what it is: never let an object's metadata
  // make a .png or .webm a document that runs script on this origin.
  const type = TYPES[key.split(".").at(-1)];
  if (open) {
    headers.set("content-type", type ?? "application/octet-stream");
  } else if (!headers.has("content-type")) {
    headers.set("content-type", type ?? "application/octet-stream");
  }
  headers.set("cache-control", open ? "public, max-age=86400" : "private, max-age=3600");
  headers.set("etag", object.httpEtag);
  return new Response(object.body, { headers });
};

export { GET };
