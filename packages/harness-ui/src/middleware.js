import { defineMiddleware } from "astro:middleware";
import { viaBinding } from "./lib/harness.js";

/**
 * On the Worker, a page that harness-cloud refuses (`401`: nobody signed
 * in, or the session expired) sends the user to sign in with a passkey,
 * and back.
 */
const onRequest = defineMiddleware(async (context, next) => {
  try {
    return await next();
  } catch (error) {
    if (error?.status === 401 && viaBinding()) {
      const back = context.url.pathname + context.url.search;
      return context.redirect(`/login?return=${encodeURIComponent(back)}`, 302);
    }
    throw error;
  }
});

export { onRequest };
