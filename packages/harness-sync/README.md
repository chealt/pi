# @chealt/harness-sync

Pushes the [pi durable harness](https://www.npmjs.com/package/@chealt/harness)'s
sessions to a cloud sync server and pulls them back, from macOS, GitHub
Actions and Cloudflare. It uses only `fetch`, so it runs under Bun, Node and Workers.
Local durability never depends on the network: sync runs after entries are
committed and never blocks the agent loop.

## Install

```sh
npm install @chealt/harness-sync
```

## Protocol

A session is an append-only log: the header at sequence 0, then one entry
per sequence (its index in the log). The server acknowledges a prefix of the
log; `sequence` is that prefix's length. All requests are JSON and carry
`Authorization: Bearer <token>`.

| Request                                          | Response                                                |
| ------------------------------------------------ | ------------------------------------------------------- |
| `GET /v1/sync/sessions/:id`                      | `{ sequence, lastEntryId, metadata }`, `404` if new     |
| `POST /v1/sync/sessions/:id/entries`             | `{ sequence }`                                          |
| `GET /v1/sync/sessions/:id/entries?from=<n>`     | `{ from, entries, sequence, metadata }` (a page)        |
| `POST /v1/sync/sessions/:id/agent-events`        | `{ forwarded }`                                         |
| `POST /v1/auth/device` with `{label}`            | `{ deviceCode, userCode, verificationUri, … }`          |
| `POST /v1/auth/device/token` with `{deviceCode}` | `{ token }`, or `400 { code: "authorization_pending" }` |

A push sends `{ from, entries, metadata }`; `entries[i]` has sequence
`from + i`. Entries the server already has must match (same `type` and
`id`) and are ignored, so replays are no-ops. A different entry at the same
sequence is `409 { code: "conflict" }`; a `from` past the server's sequence
is `409 { code: "gap", sequence }`.

`metadata` is `{ cwd, origin, model, thinkingLevel, tools, status }`, where
`origin` is `{ runtime: "local" | "github-actions" |
"bitbucket-pipelines" | "cloudflare", host, repo?, runId? }`. On Bitbucket
Pipelines, `repo` is `$BITBUCKET_REPO_FULL_NAME` (`workspace/repo`) and
`runId` is `$BITBUCKET_BUILD_NUMBER`. `status` is `idle` once the last
message is a final assistant reply, or after a push with `ended: true` (a
session shutting down mid-turn), and `active` otherwise. `artifacts` is optional:
`{ commits, issues, prs }`, collected from the session's
`session_artifacts` entries (see `appendArtifacts` in
`@chealt/harness-store`). It's left out when the session has none, and a
missing field means no artifacts, so older clients and servers keep
working. `toolCalls` (`[{ name, toolCallId, startedAt?, endedAt? }]`, the
`toolCall` parts of the session's assistant messages in log order, timed in
ms by that message and by the call's `toolResult` entry; not `tools`, the
tools config)
and `artifactEvents` (the session's `session_artifact_events` entries, see
`artifactEventsFromEntries` in `@chealt/harness-store`) are optional too,
each left out when empty. So is `git`, `{ remote, branch, head,
uncommitted }` from the session's last `chealt-harness-git-state` custom
entry (`HARNESS_GIT_STATE_ENTRY`): the working tree's origin remote, branch
(both `null` when there is none), HEAD and number of uncommitted files at
the end of a turn. `uncommittedCodeWarning(metadata)` turns it into the
warning to show before continuing the session elsewhere, since code isn't
carried over: `{ source: "git", uncommitted, message }` when files are
uncommitted, or, without a recorded git state, an estimate from the
transcript, `{ source: "transcript", edits, message }` when it made file
edits (`edit` or `write` tool calls); `undefined` otherwise.
`waitingForUser: true` is optional too: the session's last reply asks its
user something and no later entry replaced or dismissed it (`waitsForUser`
in `@chealt/harness-store`: a final assistant reply whose text ends with a
question, until a replacement or dismissal custom entry), so the UI can
show it waits for an answer. `status` stays `idle` or `active`.
`usage` is optional too, `{ input, output, cacheRead, cacheWrite, cost }`:
the session's token use and cost (USD), summed over its assistant messages
(`usageFromEntries` in `@chealt/harness-store`).

`agent-events` sends `{ events: [{ type, … }] }`: live agent events (the
reply as it's written, tool calls and their results), which the server
forwards to the session's open event streams without storing them. They
are transient: the pushed entries stay the record. `agentEventForSync`
trims a pi agent event to what the UI renders (or `undefined` to skip it),
and `createAgentEventStreamer({ send })` batches them, one request at a
time, dropping events rather than queueing more than 500 while the server
is slow. `client.pushAgentEvents(id, events)` sends a batch.

`createMemorySyncServer()` is an in-memory reference implementation of the
server, useful as a fake in your tests. It keeps the agent events it got
per session in `agentEvents`.

## Runner templates

`@chealt/harness-sync/protocol` exports the workflow and pipeline that an
on-demand runner's repository needs, written by `chealt-harness runner add`
and shown on the UI's Runners page: `runnerTemplate(kind, { workflow,
pipeline })` returns `{ path, content }` for a `github` or `bitbucket`
runner. For `github`, `workflow` must be a `.yml` or `.yaml` filename without
a directory. The workflow uses the public
[`chealt/pi/actions/continue`](../../actions/continue/README.md) action.
`githubWorkflow()`, `bitbucketPipeline(name)`, `GITHUB_WORKFLOW_PATH`,
`BITBUCKET_PIPELINE_PATH`, `DEFAULT_WORKFLOW` and `DEFAULT_PIPELINE` are
exported too.

## Use it

```js
import { createSyncClient, detectOrigin, startContinuousSync } from "@chealt/harness-sync";

const client = createSyncClient({
  url: "https://sync.example.com",
  token: () => getToken(),
  origin: detectOrigin(process.env, { host: "my-mac" }),
});

// One-shot: push what the server has not acknowledged.
await client.pushStore(store);

// Continuous: push after commits, debounced, with backoff on failures.
// `store` is an `ObservableSessionStore` from @chealt/harness-server.
const sync = startContinuousSync({ client, store, onError: console.error });
await sync.stop();

// Pull a session to resume it here.
await client.pull("session-id", localStore);
```

The push is resumable: it asks the server for its sequence and sends the
rest in batches, so a push interrupted mid-way picks up on the next run. A
session that diverged from the server's copy (another harness wrote a
session with the same id) is rejected with a `SyncError` whose `code` is
`conflict`, and nothing is overwritten.

## CLI

```sh
export CHEALT_SYNC_URL=https://sync.example.com
chealt-harness-sync login          # same as `chealt-harness login`
chealt-harness-sync push
chealt-harness-sync pull <session-id>
chealt-harness-sync logout

# Sharing (sessions pushed with CHEALT_HARNESS_SYNC_E2E=1)
chealt-harness-sync share <session-id> <user-id>
chealt-harness-sync unshare <session-id> <user-id>
chealt-harness-sync group create <group-id> [user-id...]
chealt-harness-sync group add <group-id> <user-id>
chealt-harness-sync group remove <group-id> <user-id>  # rotates the sender key
chealt-harness-sync group members <group-id>
chealt-harness-sync share <session-id> --group <group-id>
```

The sharing commands use this device's Signal keys and the `userId` and
`deviceId` from `login`. Groups this device owns are kept in
`<agentDir>/harness/groups.json`. `unshare` and `group remove` stop future
access; keys already received stay readable to the recipient.

`login` prints a URL on the UI and a code. Open it in any browser (this
machine's or your phone's), sign in with your passkey (or register), and
approve the code. It then stores the API token, the server URL, your account
id (`userId`) and this machine's Signal device id (`deviceId`, 1–127, assigned
by the server) in `<agentDir>/harness/sync.json` (mode `600`); later commands
use them when
`CHEALT_SYNC_URL` is unset or the same. Revoke a token with
`DELETE /v1/tokens/:id` on the server. A token created at the UI's
`/tokens` works as `CHEALT_SYNC_TOKEN` on a machine that never logs in;
it pushes sessions but cannot pull their entries or use the read API.
`CHEALT_SYNC_TOKEN` overrides the stored token.
`deviceLogin()` is the same flow as a library function, and
`loginToSync()` from `@chealt/harness-sync/login` also stores the token and
this device's keys (Node and Bun only: it needs `@signalapp/libsignal-client`,
so Workers never import it).

In CI (GitHub Actions, Bitbucket Pipelines), set `CHEALT_SYNC_TOKEN` to a
sync token created on the UI's `/tokens`, stored as a secret.

## Automatic sync

`chealt-harness` (and `openDurableHarness` from `@chealt/harness-cli`)
pushes its session during every turn (before each model request), after
every prompt and before closing, and streams the run's agent events,
whenever `resolveSyncClient()` finds a server: `CHEALT_SYNC_URL` or the URL
`login` stored, with `CHEALT_SYNC_TOKEN` or the stored token.
`CHEALT_SYNC=off` (or `chealt-harness --no-sync`) turns it off.

`CHEALT_HARNESS_SYNC_E2E=1` (or
`resolveEncryptedSyncClient({ encrypt: true })` from
`@chealt/harness-sync/signal`, which Workers can't load) encrypts end to
end with `createEncryptedSyncClient`: the device's Signal keys, session
state and session keys live in `<agentDir>/harness/`, and the `userId` and
`deviceId` come from `login` (log in again if they are missing).
It is off by default until the web UI can decrypt. Encrypted, the agent
events are sealed with the session key too (`chealt-agent:v1:<sessionId>`
as associated data), as `{ type: "encrypted", ciphertext }`, and dropped
until the session's first push has made the key.

On Cloudflare, pass a service binding's `fetch` to `createSyncClient`.

The server is
[`@chealt/harness-cloud`](https://github.com/chealt/pi/blob/main/packages/harness-cloud/README.md).

## Signal sessions

End-to-end encryption (in progress, see
[the design](https://github.com/chealt/pi/blob/main/docs/architecture.md#end-to-end-encryption-and-sharing-design))
uses [`@signalapp/libsignal-client`](https://www.npmjs.com/package/@signalapp/libsignal-client).
`@chealt/harness-sync/signal` exports the building blocks:

```js
import { createSignalDevice, loadOrCreateDeviceKeys } from "@chealt/harness-sync/signal";

const keys = loadOrCreateDeviceKeys(agentDir); // <agentDir>/harness/device-keys.json
const device = createSignalDevice({ keys, userId, deviceId: 1, statePath });
const bundle = device.bundle(); // public keys only, to publish
await device.startSession(otherBundle); // X3DH/PQXDH with another device
const message = await device.encrypt(other.address, bytes);
const plaintext = await other.decrypt(device.address, message);
```

Device keys include a last-resort Kyber prekey, which libsignal bundles
require; keys saved without one get one on load. Identity keys are pinned
on first use: a different key for a known device is refused. `statePath`
(a JSON file, mode 0600) keeps sessions, pinned identities and used
one-time prekeys across restarts.

`login` publishes this device's prekey bundle, and `push`/`pull` keep its
one-time prekeys topped up: `publishDevicePrekeys` (in
`@chealt/harness-sync/signal` and `/login`) asks the server which one-time
prekeys it still holds and, when there's no bundle yet or fewer than 20 are
left, generates new ones up to 100 and publishes them. Prekeys the server
handed out are never published again.

```js
await publishDevicePrekeys({ agentDir, client, userId, deviceId });
```

`createEncryptedSyncClient` wraps a sync client so the server stores only
ciphertext. It's opt-in: nothing turns it on yet, since the web UI can't
decrypt ([#143](https://github.com/chealt/pi/issues/143),
[#144](https://github.com/chealt/pi/issues/144)).

```js
import { createEncryptedSyncClient } from "@chealt/harness-sync/signal";

const sync = createEncryptedSyncClient({ client, device, userId, keysPath });
await sync.publish(); // this device's prekey bundle
// Encrypted; the session key goes to the owner's other devices.
await sync.push(sessionId, entries);
await sync.pull(sessionId, store); // decrypted into the store
```

Each session gets a random AES-256-GCM key. Every entry is encrypted with
it, bound to the session id and its sequence; only `type` and `id` stay
readable, for the server's conflict checks. The metadata is encrypted too,
except the origin (`openMetadata` decrypts it). The session key goes to
each of the owner's other devices as a Signal message in the session's
access list (recipient `<userId>-device-<deviceId>`), sent on the first
push after the device published its bundle. A device keeps the keys it
receives in `keysPath` (mode 0600), since a Signal message decrypts once.

Once the account has a reader key (`GET /v1/reader-key/:userId`, created
by the web UI), `push` also seals the session key to it as a
`<userId>-reader` entry, so the browser can decrypt. The first push of a
client seals every key in `keysPath` that has no reader entry yet
(`sync.sealReaderEntries()` does it on demand). Each key is sealed once per
reader public key. The entry format (X25519, HKDF-SHA256, AES-GCM) is in
`src/reader-key.js` and `docs/architecture.md`.

To share a pushed session with another user, send its key to each of their
devices that published a bundle:

```js
await sync.share(sessionId, "bob"); // one access-list entry per bob device
await bobSync.openShared(sessionId); // on bob's device: keeps the key
await bobSync.pull(sessionId, store); // decrypted
await sync.unshare(sessionId, "bob"); // removes bob's entries
```

Unsharing removes the entries, so bob can no longer fetch the key; a key
bob already opened stays readable to him. `createSnapshotSharing` (in
`@chealt/harness-sync/signal`) does the same with any `sessionKey` source.

To share with a group, `createGroupSharing` uses Signal sender keys: the
owner device sends its sender key's distribution message to every member
device once, over 1:1 sessions (access-list entries under the group id),
then encrypts each session key once for the whole group (one `groups/<id>`
entry per session):

```js
const groups = createGroupSharing({ client, device, sessionKey, statePath });
await groups.createGroup("team", ["bob", "carol"]);
await groups.shareWithGroup(sessionId, "team"); // one ciphertext for all
await groups.addMember("team", "dave"); // re-encrypts earlier sessions too
await bobGroups.openGroupShared(sessionId, "team"); // on bob's device
```

Membership is kept by the owner in `statePath` (mode 0600); the server only
sees ciphertext. Removing members and rotating keys aren't supported yet.

## Contributing

See [DEVELOPMENT.md](https://github.com/chealt/pi/blob/main/packages/harness-sync/DEVELOPMENT.md).
