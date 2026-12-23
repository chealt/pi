/**
 * The environment variable that signs sync in: the sync token. The harness takes it out
 * of `process.env` the first time it opens, so the agent's tools, and
 * everything they run (tests, a pull request's scripts), can't act as the
 * token's user; only the harness's own sync reads it.
 */
const SYNC_SECRETS = ["CHEALT_SYNC_TOKEN"];

let taken;

/**
 * `env` (`process.env`) as sync sees it: its live values, with the secrets
 * as they were when first taken out of it.
 */
const takeSyncEnv = (env = process.env) => {
  if (taken === undefined) {
    taken = {};
    for (const name of SYNC_SECRETS) {
      if (env[name] !== undefined) {
        taken[name] = env[name];
        delete env[name];
      }
    }
  }
  const secrets = taken;
  return new Proxy(env, {
    get: (target, name) => (Object.hasOwn(secrets, name) ? secrets[name] : target[name]),
  });
};

export { SYNC_SECRETS, takeSyncEnv };
