import { cloud } from "../../../lib/account.js";

/**
 * Where GitHub sends the user back after they authorized the GitHub App
 * (harness-cloud's README: Connecting GitHub). harness-cloud exchanges the
 * code; an app not installed anywhere yet continues to GitHub's repository
 * picker, whose setup URL is the settings page.
 */
const GET = async ({ request, url, redirect }) => {
  const settings = (query) => redirect(`/settings?${query}#issue-trackers`, 303);
  const code = url.searchParams.get("code");
  if (code === null) {
    const cancelled = url.searchParams.get("error") === "access_denied";
    return settings(`github=${cancelled ? "cancelled" : "failed"}`);
  }
  try {
    const { installUrl } = await cloud(request, "/v1/issue-sources/github/callback", {
      method: "POST",
      body: { code, state: url.searchParams.get("state") ?? "" },
    });
    return installUrl === undefined ? settings("connected=github") : redirect(installUrl, 303);
  } catch (error) {
    // Signed out meanwhile: the middleware asks to sign in, then comes back.
    if (error.status === 401) {
      throw error;
    }
    return settings(`github=${error.status === 400 ? "expired" : "failed"}`);
  }
};

export { GET };
