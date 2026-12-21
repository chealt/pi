import { AccountObject } from "./account-object.js";
import { createCloudHandler } from "./handler.js";
import { SessionObject } from "./session-object.js";

// One handler per isolate and env, so caches (GitHub's JWKS) survive requests.
const handlers = new WeakMap();

/** The Worker entry point: see `wrangler.jsonc`. */
const worker = {
  fetch: (request, env) => {
    let handler = handlers.get(env);
    if (handler === undefined) {
      handler = createCloudHandler(env, { onError: (error) => console.error(error) });
      handlers.set(env, handler);
    }
    return handler(request);
  },
};

export { AccountObject, SessionObject, createCloudHandler };
export default worker;
