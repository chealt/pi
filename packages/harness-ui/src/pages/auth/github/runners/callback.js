import { finishGithub } from "../../../../lib/github-callback.js";

/**
 * Where GitHub sends the user back after they authorized the GitHub App that
 * starts runners (harness-cloud's README: Connecting GitHub for runners).
 * Its setup URL is the runners page.
 */
const GET = (context) =>
  finishGithub(context, {
    path: "/v1/runners/github/callback",
    page: "/runners",
    hash: "",
  });

export { GET };
