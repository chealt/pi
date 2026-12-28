import { finishGithub } from "../../../lib/github-callback.js";

/**
 * Where GitHub sends the user back after they authorized the GitHub App of
 * the issue trackers (harness-cloud's README: Connecting GitHub). Its setup
 * URL is the settings page.
 */
const GET = (context) =>
  finishGithub(context, {
    path: "/v1/issue-sources/github/callback",
    page: "/settings",
    hash: "#issue-trackers",
  });

export { GET };
