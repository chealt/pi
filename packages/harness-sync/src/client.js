import { assertSessionId } from "@chealt/harness-store/interface";
import {
  ACCESS_PREFIX,
  KEY_ID_PATTERN,
  PREKEY_PREFIX,
  READER_KEY_PREFIX,
  SYNC_PREFIX,
  sameEntry,
  sessionMetadata,
  validateFetchedPrekeyBundle,
  validatePrekeyBundle,
} from "./protocol.js";

const DEFAULT_BATCH_SIZE = 200;

/** A sync request the server rejected. `code` is `conflict`, `gap`, `auth` or `http`. */
class SyncError extends Error {
  constructor(message, { code, status, retryable = false } = {}) {
    super(message);
    this.name = "SyncError";
    this.code = code;
    this.status = status;
    this.retryable = retryable;
  }
}

const trimSlash = (url) => String(url).replace(/\/+$/, "");

/**
 * A sync client for one server. Uses only `fetch`, so it runs under Bun,
 * Node and Workers. `token` is a string or a (possibly async) function that
 * returns one, so short-lived tokens (GitHub Actions OIDC) can be refreshed.
 * Pass a service binding's `fetch` as `fetch` on Cloudflare. `userId` is the
 * owner whose prekeys `uploadPrekeys` and `fetchPrekeyBundles` use by default.
 */
const createSyncClient = ({
  url,
  token,
  origin,
  userId: ownerId,
  fetch: fetchImpl = globalThis.fetch,
  batchSize = DEFAULT_BATCH_SIZE,
}) => {
  if (url === undefined) {
    throw new Error("createSyncClient needs a url");
  }
  const base = trimSlash(url);

  const request = async (path, init = {}) => {
    const headers = { accept: "application/json", ...init.headers };
    const value = typeof token === "function" ? await token() : token;
    if (value) {
      headers.authorization = `Bearer ${value}`;
    }
    if (init.body !== undefined) {
      headers["content-type"] = "application/json";
    }
    let response;
    try {
      response = await fetchImpl(`${base}${path}`, {
        ...init,
        headers,
        body: init.body === undefined ? undefined : JSON.stringify(init.body),
      });
    } catch (error) {
      throw new SyncError(`Sync request failed: ${error.message}`, {
        code: "network",
        retryable: true,
      });
    }
    const body = await response.json().catch(() => ({}));
    return { response, body };
  };

  const fail = (id, response, body) => {
    const { status } = response;
    if (status === 401 || status === 403) {
      return new SyncError(`Sync server refused the token (${status})`, { code: "auth", status });
    }
    if (status === 409) {
      const code = body.code === "gap" ? "gap" : "conflict";
      return new SyncError(
        code === "gap"
          ? `Session ${id}: the server has ${body.sequence} entries, the push started later`
          : `Session ${id} diverged: the server has different entries at the same sequence. ` +
              "Another harness wrote a session with the same id; it was not overwritten.",
        { code, status }
      );
    }
    return new SyncError(`Sync server answered ${status}: ${body.error ?? "unknown error"}`, {
      code: "http",
      status,
      retryable: status === 429 || status >= 500,
    });
  };

  const path = (id) => `${SYNC_PREFIX}/${encodeURIComponent(id)}`;

  /** The server's state of a session, or `undefined` when it has none. */
  const status = async (id) => {
    assertSessionId(id);
    const { response, body } = await request(path(id));
    if (response.status === 404) {
      return undefined;
    }
    if (!response.ok) {
      throw fail(id, response, body);
    }
    return body;
  };

  /**
   * Push the entries the server has not acknowledged. Idempotent: entries
   * the server already has are not resent, and a push interrupted between
   * batches resumes from the server's sequence on the next call. Rejects
   * with a `conflict` `SyncError` when the server's log diverged.
   * `metadata` replaces the metadata derived from the entries. `ended`
   * marks the session idle and sends its metadata even when there are no
   * new entries, so a session that stopped mid-turn does not stay running.
   */
  const push = async (id, entries, { metadata: givenMetadata, ended = false } = {}) => {
    assertSessionId(id);
    const remote = await status(id);
    let sequence = remote?.sequence ?? 0;
    if (sequence > entries.length) {
      throw new SyncError(
        `Session ${id} diverged: the server has ${sequence} entries, this store ${entries.length}`,
        { code: "conflict" }
      );
    }
    if (sequence > 0 && entries[sequence - 1]?.id !== remote.lastEntryId) {
      throw new SyncError(
        `Session ${id} diverged: the server has different entries at the same sequence. ` +
          "Another harness wrote a session with the same id; it was not overwritten.",
        { code: "conflict" }
      );
    }
    const metadata = givenMetadata ?? sessionMetadata(entries, origin, { ended });
    const pushed = sequence;
    if (sequence === entries.length && remote !== undefined && !ended) {
      return { sequence, pushed: 0 };
    }
    do {
      const batch = entries.slice(sequence, sequence + batchSize);
      const { response, body } = await request(`${path(id)}/entries`, {
        method: "POST",
        body: { from: sequence, entries: batch, metadata },
      });
      if (!response.ok) {
        throw fail(id, response, body);
      }
      sequence = body.sequence;
    } while (sequence < entries.length);
    return { sequence, pushed: sequence - pushed };
  };

  /**
   * Send live agent events (agent-events.js) to the session's open streams:
   * forwarded, never stored. Resolves to how many the server forwarded.
   */
  const pushAgentEvents = async (id, events) => {
    assertSessionId(id);
    const { response, body } = await request(`${path(id)}/agent-events`, {
      method: "POST",
      body: { events },
    });
    if (!response.ok) {
      throw fail(id, response, body);
    }
    return body.forwarded ?? events.length;
  };

  /** Push every session in `store`. Collects per-session errors instead of stopping. */
  const pushStore = async (store, ids = store.list(), options = {}) => {
    const results = [];
    for (const id of ids) {
      const entries = store.read(id);
      if (entries === undefined || entries.length === 0) {
        continue;
      }
      try {
        results.push({ id, ...(await push(id, entries, options)) });
      } catch (error) {
        results.push({ id, error });
      }
    }
    return results;
  };

  /**
   * Download a session into `store` so it can be resumed here. Appends to a
   * local copy that is a prefix of the remote log, and refuses to overwrite
   * one that diverged.
   */
  const pull = async (id, store) => {
    assertSessionId(id);
    const local = store.read(id) ?? [];
    const remote = [];
    for (;;) {
      const { response, body } = await request(`${path(id)}/entries?from=${remote.length}`);
      if (!response.ok) {
        throw fail(id, response, body);
      }
      remote.push(...body.entries);
      if (body.entries.length === 0 || remote.length >= body.sequence) {
        break;
      }
    }
    if (local.length > remote.length || local.some((entry, i) => !sameEntry(entry, remote[i]))) {
      throw new SyncError(`Session ${id} diverged: the local copy differs from the server's`, {
        code: "conflict",
      });
    }
    if (local.length === 0) {
      store.write(id, remote);
    } else {
      for (const entry of remote.slice(local.length)) {
        store.append(id, entry);
      }
    }
    return { sequence: remote.length, pulled: remote.length - local.length };
  };

  const accessPath = (snapshotId) => `${ACCESS_PREFIX}/${encodeURIComponent(snapshotId)}`;

  /** The `recipients/<id>` or `groups/<id>` path of an access-list target. */
  const targetPath = (snapshotId, { recipientId, groupId }) => {
    assertSessionId(snapshotId);
    if ((recipientId === undefined) === (groupId === undefined)) {
      throw new TypeError("An access entry needs exactly one of recipientId or groupId");
    }
    const kind = recipientId === undefined ? "groups" : "recipients";
    const id = recipientId ?? groupId;
    assertSessionId(id);
    return `${accessPath(snapshotId)}/${kind}/${encodeURIComponent(id)}`;
  };

  /**
   * Store an access-list entry: `ciphertext` is the snapshot key already
   * wrapped for `recipientId` or `groupId`. Only the ciphertext is sent.
   */
  const putAccessEntry = async ({ snapshotId, recipientId, groupId, ciphertext }) => {
    if (typeof ciphertext !== "string" || ciphertext.length === 0) {
      throw new TypeError("putAccessEntry needs a non-empty ciphertext string");
    }
    const { response, body } = await request(targetPath(snapshotId, { recipientId, groupId }), {
      method: "PUT",
      body: { ciphertext },
    });
    if (!response.ok) {
      throw fail(snapshotId, response, body);
    }
    return body;
  };

  /** The access-list entries of a snapshot. */
  const listAccessEntries = async (snapshotId) => {
    assertSessionId(snapshotId);
    const { response, body } = await request(accessPath(snapshotId));
    if (!response.ok) {
      throw fail(snapshotId, response, body);
    }
    return body.entries ?? [];
  };

  /** Remove an access-list entry. Resolves to whether one was removed. */
  const deleteAccessEntry = async ({ snapshotId, recipientId, groupId }) => {
    const { response, body } = await request(targetPath(snapshotId, { recipientId, groupId }), {
      method: "DELETE",
    });
    if (!response.ok) {
      throw fail(snapshotId, response, body);
    }
    return body.deleted === true;
  };

  const prekeyUser = (userId) => {
    const id = userId ?? ownerId;
    if (typeof id !== "string" || !KEY_ID_PATTERN.test(id)) {
      throw new TypeError("Prekey requests need a valid userId (pass one to createSyncClient)");
    }
    return encodeURIComponent(id);
  };

  /**
   * Publish a device's prekey bundle (public keys only), replacing the
   * device's previous one. Resolves to `{ deviceId, oneTimePrekeys }`, the
   * number of one-time prekeys stored.
   */
  const uploadPrekeys = async ({
    userId,
    deviceId,
    identityKey,
    signedPrekey,
    oneTimePrekeys = [],
    registrationId,
    kyberPrekey,
  }) => {
    const bundle = {
      deviceId,
      identityKey,
      signedPrekey,
      oneTimePrekeys,
      ...(registrationId === undefined ? {} : { registrationId }),
      ...(kyberPrekey === undefined ? {} : { kyberPrekey }),
    };
    const error = validatePrekeyBundle(bundle);
    if (error !== undefined) {
      throw new TypeError(`uploadPrekeys: ${error}`);
    }
    const target = `${PREKEY_PREFIX}/${prekeyUser(userId)}/devices/${encodeURIComponent(deviceId)}`;
    const { response, body } = await request(target, { method: "PUT", body: bundle });
    if (!response.ok) {
      throw fail(deviceId, response, body);
    }
    return body;
  };

  /**
   * The ids of the one-time prekeys a device of `userId` (the owner by
   * default) still has on the server, or `undefined` when it published no
   * bundle.
   */
  const prekeyStatus = async ({ userId, deviceId }) => {
    const target = `${PREKEY_PREFIX}/${prekeyUser(userId)}/devices/${encodeURIComponent(deviceId)}`;
    const { response, body } = await request(target);
    if (response.status === 404) {
      return undefined;
    }
    if (!response.ok) {
      throw fail(String(deviceId), response, body);
    }
    const ids = body?.oneTimePrekeyIds;
    if (!Array.isArray(ids) || !ids.every((id) => typeof id === "string")) {
      throw new SyncError("Sync server sent an invalid prekey status", {
        code: "http",
        status: response.status,
      });
    }
    return { deviceId: String(deviceId), oneTimePrekeyIds: ids };
  };

  /**
   * The prekey bundles of every device of `userId` (the owner by default):
   * `[{ deviceId, identityKey, signedPrekey, oneTimePrekey? }]`. Each fetch
   * uses up one one-time prekey per device; once they run out a bundle has
   * only the signed prekey. Resolves to `[]` when the user published none.
   */
  const fetchPrekeyBundles = async (userId) => {
    const { response, body } = await request(`${PREKEY_PREFIX}/${prekeyUser(userId)}`);
    if (response.status === 404) {
      return [];
    }
    if (!response.ok) {
      throw fail(userId ?? ownerId, response, body);
    }
    const bundles = Array.isArray(body.bundles) ? body.bundles : [];
    for (const bundle of bundles) {
      const error = validateFetchedPrekeyBundle(bundle);
      if (error !== undefined) {
        throw new SyncError(`Sync server sent an invalid prekey bundle: ${error}`, {
          code: "http",
          status: response.status,
        });
      }
    }
    return bundles;
  };

  /**
   * The account reader key of `userId` (the owner by default):
   * `{ publicKey, wrappedKey? }`, the base64 raw X25519 public key and, for
   * the owner signed in with a passkey, that passkey's wrapped private key.
   * Resolves to `undefined` when the user has none yet.
   */
  const fetchReaderKey = async (userId) => {
    const { response, body } = await request(`${READER_KEY_PREFIX}/${prekeyUser(userId)}`);
    if (response.status === 404) {
      return undefined;
    }
    if (!response.ok) {
      throw fail(userId ?? ownerId, response, body);
    }
    if (typeof body?.publicKey !== "string" || body.publicKey === "") {
      throw new SyncError("Sync server sent an invalid reader key", {
        code: "http",
        status: response.status,
      });
    }
    return {
      publicKey: body.publicKey,
      ...(typeof body.wrappedKey === "string" ? { wrappedKey: body.wrappedKey } : {}),
    };
  };

  return {
    origin,
    status,
    push,
    pushAgentEvents,
    pushStore,
    pull,
    putAccessEntry,
    listAccessEntries,
    deleteAccessEntry,
    uploadPrekeys,
    prekeyStatus,
    fetchPrekeyBundles,
    fetchReaderKey,
  };
};

export { SyncError, createSyncClient };
