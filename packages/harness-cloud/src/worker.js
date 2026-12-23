import { AccountObject } from "./account-object.js";
import { createCloudHandler } from "./handler.js";
import { createProviders } from "./providers.js";
import { SessionObject } from "./session-object.js";

// One handler per isolate and env, so its state survives requests.
const handlers = new WeakMap();

/** The Worker entry point: see `wrangler.jsonc`. */
const worker = {
  fetch: (request, env) => {
    let handler = handlers.get(env);
    if (handler === undefined) {
      handler = createCloudHandler(env, {
        ...createProviders(),
        onError: (error) => console.error(error),
      });
      handlers.set(env, handler);
    }
    return handler(request);
  },
};

export { AccountObject, SessionObject, createCloudHandler };
export default worker;
