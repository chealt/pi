import { cloud } from "./account.js";

/**
 * Finish connecting a GitHub App: harness-cloud exchanges the code at `path`,
 * and an app not installed anywhere yet continues to GitHub's repository
 * picker. Otherwise the user returns to `page`, with `connected=github` or
 * `github=cancelled|expired|failed`, at its `hash`.
 *
 * @param {{ request: Request, url: URL, redirect: (to: string, status: number) => Response }} context
 * @param {{ path: string, page: string, hash: string }} target
 * @returns {Promise<Response>}
 */
const finishGithub = async ({ request, url, redirect }, { path, page, hash }) => {
  const back = (query) => redirect(`${page}?${query}${hash}`, 303);
  const code = url.searchParams.get("code");
  if (code === null) {
    const cancelled = url.searchParams.get("error") === "access_denied";
    return back(`github=${cancelled ? "cancelled" : "failed"}`);
  }
  try {
    const { installUrl } = await cloud(request, path, {
      method: "POST",
      body: { code, state: url.searchParams.get("state") ?? "" },
    });
    return installUrl === undefined ? back("connected=github") : redirect(installUrl, 303);
  } catch (error) {
    // Signed out meanwhile: the middleware asks to sign in, then comes back.
    if (error.status === 401) {
      throw error;
    }
    return back(`github=${error.status === 400 ? "expired" : "failed"}`);
  }
};

export { finishGithub };
