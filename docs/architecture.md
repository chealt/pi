# Architecture and roadmap

The goal is a durable harness built on pi that runs locally on macOS, in
GitHub Actions and on Cloudflare, syncs its durable sessions to a server on
Cloudflare, and has a UI that runs locally and on Cloudflare.

## Packages

| Package                         | Runs on                        | Role                                                                            | Issue |
| ------------------------------- | ------------------------------ | ------------------------------------------------------------------------------- | ----- |
| `@chealt/harness-store`         | Bun, Node                      | `SessionStore` interface, SQLite and JSONL stores                               | #16   |
| `@chealt/harness-core`          | Bun, Node, Workers             | `DurableSessionManager`, repair, `openDurableHarness`; no runtime-specific APIs | #16   |
| `@chealt/harness-cli`           | Bun, Node                      | `chealt-harness` CLI and activity log                                           | #16   |
| `@chealt/harness`               | Bun, Node                      | Published umbrella package; re-exports the above                                | #16   |
| `@chealt/harness-server`        | Bun, Workers                   | HTTP + SSE API as a `fetch(Request) => Response` handler                        | #18   |
| `@chealt/harness-sync`          | Bun, Node, Workers             | Pushes and pulls sessions to and from the cloud                                 | #23   |
| `@chealt/harness-cloud`         | Cloudflare                     | Sync server: auth, one Durable Object per session, read API                     | #24   |
| `@chealt/harness-store-do`      | Cloudflare                     | `SessionStore` on Durable Object SQLite, for running the harness on Cloudflare  | #25   |
| `@chealt/harness-ui-components` | Browser, SSR                   | Web components with server render functions, plus an API client                 | #19   |
| `@chealt/harness-ui`            | Bun (Node adapter), Cloudflare | Astro SSR app built on the components; deployed as a Worker on harness-cloud    | #96   |

## Principles

- **Durable first.** Every entry is committed to the local store before the
  agent continues. Sync never blocks the agent loop and never replaces local
  durability.
- **Runtime-agnostic core.** `harness-core`, `harness-server` and
  `harness-sync` use only `fetch` and injected stores, so the same code runs
  under Bun, Node and Workers.
- **Configurable per session.** Model, thinking level and tools come from
  options or a config file, are persisted with the session, and can change
  between turns (#17). The writing style (`simplifiedEnglish`) comes from
  the config file or `config` option when a session opens. It is not
  persisted, and `configure()` refuses it.
- **One API.** The local `harness-server` and `harness-cloud` expose the same
  session API, so the UI works against either.
- **Modular UI.** Reusable pieces live in `harness-ui-components`; the Astro app
  composes them and renders on the server.

## Sync

Sessions are append-only logs of entries with a per-session sequence number.
`harness-sync` asks the cloud for the last acknowledged sequence and pushes
the rest in batches; replays are no-ops, and an interrupted sync resumes on
the next run. Each session records its origin (`local`, `github-actions`,
`bitbucket-pipelines`, `cloudflare`). A session can be pulled from the
cloud into a local store and resumed elsewhere.

Authentication:

- macOS: device-code login (`chealt-harness login`, or `/sync login` in
  the TUI), approved in the
  browser on the UI's `/device` by a user signed in with a passkey; token
  stored in the agent directory.
- CI (GitHub Actions, Bitbucket Pipelines): a `CHEALT_SYNC_TOKEN` secret
  signs in as its owner: either a sync token from the UI's `/tokens` (push
  only) or an on-demand runner's own token from `POST /v1/runners`, which
  also pulls sessions and claims, renews and finishes its runner's jobs.
  The harness takes it out of the environment its tools get, so the agent
  and the commands it runs can't use it.
- Machines without a browser: a signed-in user creates a sync token at the
  UI's `/tokens`; it pushes sessions as that user but cannot pull their
  entries or use the read API.
- Cloudflare: a service binding in harness-cloud's own account, or
  `HARNESS_CLOUD_URL` with a sync or runner token in any other.
- UI users: WebAuthn passkeys on the UI's origin, verified by harness-cloud
  (#101). Anyone registers after confirming an email address by a
  single-use link.

## Continuing sessions on runners

A session continues on a **runner**: a device running `chealt-harness
daemon`, a GitHub Actions workflow, a Bitbucket custom pipeline, or a
self-hosted `harness-store-do` Worker. harness-cloud keeps each user's
runners, with their provider tokens encrypted, and says which can take a
session now and why the others can't.

Continuing creates a **job**. A device's daemon picks it up with its
15-second presence report; harness-cloud starts the other kinds itself. Each
runner does the same: claim the job, pull the session, resume it with the
job's prompt, push it and finish the job. The CLI kinds do it with
`chealt-harness continue --job <id>`, the Worker in the session's Durable
Object.

Claiming takes the session's **lease**, which the runner renews while it
works. Until it ends or lapses, nobody else can write to the session, so two
runners never diverge its log. Code isn't part of a session: it has to be
committed and pushed, and the UI warns about what isn't.

The API is in the [harness-cloud
README](../packages/harness-cloud/README.md#runners-and-jobs), and the setup
at <https://harness.chealt.com/docs/runners>.

## End-to-end encryption and sharing (design)

Status: in progress (parent #41). Implemented so far: device identity keys
with a Kyber prekey (`device-keys.js`), prekey bundle endpoints (#145), and 1:1
libsignal sessions between devices (`signal-session.js`, #61), and opt-in
snapshot encryption for the owner's own devices
(`snapshot-encryption.js`, #55). Not yet: turning it on in the CLI (#143),
decrypting in the web UI with the account reader key (#144), sharing
with other accounts (#46), and the mailbox below. Until the mailbox exists,
session keys reach the owner's devices through the access list.

Goal: the snapshots that `harness-sync` pushes to `harness-cloud` are
end-to-end encrypted with the Signal protocol
(`@signalapp/libsignal-client`). The server stores and relays ciphertext,
public keys and routing metadata only. It never sees plaintext entries or
private keys, and it cannot decrypt anything it stores.

### Identities

- **Account.** An account is the principal that cloud auth already
  establishes (`packages/harness-cloud/src/auth.js` and `accounts.js`): a
  passkey account (session cookie, device-code login or a sync token). The
  account id is stable; it becomes the Signal _service id_.
- **Device.** Each place that runs the harness (a Mac, a Cloudflare
  deployment, a CI runner) is a Signal device with its own device id under
  its account. On first login the device generates a Curve25519 identity key
  pair and a registration id with libsignal, and keeps the private half
  locally: in the agent directory on macOS, in Durable Object storage on
  Cloudflare, and in a repository secret for GitHub Actions (CI runners are
  short-lived, so one long-lived device per repository is restored from the
  secret instead of minting a new identity each run).
- **Binding auth to identity.** Cloud auth proves who uploads a key; it does
  not vouch for the key's contents. A device registers with
  `PUT /v1/keys/devices/:deviceId` under its bearer token; the server records
  `(accountId, deviceId) → identity public key` and refuses to change an
  identity key for an existing device without a re-registration that the
  account's other devices are told about. Peers pin identity keys on first
  use and show a safety number (libsignal fingerprint) for out-of-band
  verification; a changed key blocks sharing until it is accepted.

### Prekey bundles

Each device publishes a signed prekey, a Kyber (PQXDH) last-resort prekey
and a batch of one-time prekeys, all signed by its identity key:

- `PUT  /v1/keys/devices/:deviceId/prekeys` uploads or tops up the batch.
- `GET  /v1/keys/accounts/:accountId` returns one bundle per device of that
  account and consumes one one-time prekey from each.

The server only stores these public keys. Devices rotate the signed prekey
periodically and refill one-time prekeys when the server reports a low
count.

### Encrypting snapshots

Entries stay plaintext in the local store; encryption happens in
`harness-sync` just before upload and decryption just after pull.

- Each session has a random symmetric **session key** (AES-256-GCM). Every
  entry is encrypted with it, with the session id and sequence as associated
  data, so the server cannot reorder or move entries between sessions.
- The sync protocol is unchanged in shape: the server still sees the
  sequence number and entry `id`/`type` needed for replay and conflict
  checks, plus an opaque `ciphertext` field. `metadata` that the UI needs
  for listing (title, timestamps) is encrypted the same way; only the origin
  and sequence stay in the clear.
- Live **agent events** (text and thinking deltas, tool calls and their
  results) are sealed with the same session key and
  `chealt-agent:v1:<sessionId>` associated data before upload. The server
  relays them to open streams and never stores them; a device drops them
  until it holds the session key.
- The session key itself is never uploaded in the clear. It is distributed to
  readers through Signal, as below, and wrapped for the owner's own devices
  the same way.

### 1:1 sharing

To share a session with one account, the owner's device fetches the
recipient's bundles, runs X3DH/PQXDH with libsignal to start a Signal
session with each recipient device (and each of the owner's other devices),
and sends the session key as a Signal message. Messages go through a mailbox
on the server, `POST /v1/messages/:accountId/:deviceId`, which stores the
ciphertext until the device fetches and deletes it. Later key rotations
reuse the established Double Ratchet sessions.

### Group sharing

For a session shared with many readers (a team, or every device of an
account), the owner uses Signal **sender keys**: it creates a
`SenderKeyDistributionMessage` for the group, delivers it to every member
device over their 1:1 Signal sessions, and then encrypts session-key
updates once with the sender key instead of once per device. The group
membership list is kept by the clients; the server stores only the group id
and the set of mailboxes to fan out to.

Removing a member rotates the session key and the sender key and
redistributes both to the remaining members. Entries written after the
rotation are unreadable to the removed member; entries they already pulled
cannot be revoked.

### What the server stores

| Stored                                  | Form                                |
| --------------------------------------- | ----------------------------------- |
| Accounts and devices                    | ids, from cloud auth                |
| Identity keys, signed and one-time keys | public keys only                    |
| Session entries and metadata            | ciphertext, sequence, id, type      |
| Mailbox messages (key distribution)     | Signal ciphertext, deleted on fetch |
| Group fan-out lists                     | group id → device mailboxes         |
| Account reader key                      | public key, private half wrapped    |
| Reader entries                          | session keys sealed to reader key   |

Private keys, session keys and plaintext entries never leave devices in the
clear. The browser UI reads sessions with the account reader key below.

### Reading in the browser (reader key)

The browser is not a Signal device: `@signalapp/libsignal-client` is a
native Node addon with no browser build, and per-browser ratchet state would
leave a new browser (or cleared storage) blind to sessions created before it
joined until another device came online to resend keys. Instead (#144):

- **Reader key.** Each account has one X25519 key pair used only for reading.
  Its public key is published on the cloud next to the prekeys
  (`PUT/GET /v1/reader-key/:userId`).
- **Wrapped per passkey.** The private half is stored on the cloud only
  wrapped (AES-GCM) under a key derived with HKDF from that passkey's
  WebAuthn PRF output, one wrapped copy per credential. The server never
  sees it unwrapped. The first PRF-capable passkey sign-in creates the key;
  adding a passkey while unlocked wraps it for the new credential too and
  uploads that one copy (`PUT /v1/reader-key/:userId/wraps/:credentialId`
  with `{ wrappedKey }`), leaving the other copies in place.
- **Reader entries.** When a device sends a session key to the owner's
  devices, it also writes an access-list entry `<userId>-reader`: the session
  key sealed to the reader public key (ephemeral X25519 ECDH, HKDF, AES-GCM,
  all available in WebCrypto). Device-to-device Signal messages are
  unchanged. A one-time sweep in `harness-sync` adds reader entries for every
  session key a device already holds, not only the ones it pushes.
- **Reader entry format.** The reader public key is the raw 32-byte X25519
  key, base64. An entry's ciphertext is base64 of the JSON
  `{ v: 1, epk, iv, ct }`: the raw ephemeral public key, the 12-byte nonce,
  and the AES-256-GCM ciphertext of the session key with its 16-byte tag
  appended, each base64. The AES key is HKDF-SHA256 over the X25519 shared
  secret, with salt `epk || readerPublicKey` and info
  `chealt-reader:v1:<sessionId>`; the info is also the associated data
  (`harness-sync/src/reader-key.js`).
- **Wrapped key format.** A wrapped copy is base64 of the JSON
  `{ v: 1, iv, ct }`: the 12-byte nonce and the AES-256-GCM ciphertext of
  the PKCS #8 private key with its tag appended, each base64. The AES key is
  HKDF-SHA256 over the 32-byte PRF output, with an empty salt and info
  `chealt-reader:v1:wrap`; the info is also the associated data
  (`harness-ui/src/scripts/reader-wrap.js`).
- **New browsers.** Any browser that signs in with a passkey of the account
  gets the PRF secret, unwraps the reader key and can read every session with
  a reader entry, with no other device online and no Signal state stored.
- **Decrypting.** Server rendering sends ciphertext only. Right after the
  passkey ceremony, before navigating, a client script unwraps the reader key
  into a non-extractable WebCrypto key and keeps it in IndexedDB (pages are
  full loads; the stored key stays non-extractable) until sign-out
  (`harness-ui/src/scripts/reader-key.js`). Session pages open the reader
  entry and decrypt entries, live agent events and metadata with the same
  associated data as `snapshot-encryption.js`. Without a PRF-capable passkey
  the UI shows the session as encrypted.
- **Adding a passkey.** WebCrypto can't wrap a non-extractable key, so
  IndexedDB also keeps the unlocking passkey's wrapped copy and its
  non-extractable wrapping key. Registering a passkey while the key is
  unlocked unwraps it extractable only transiently, wraps it under the new
  passkey's PRF output and uploads that one copy
  (`PUT /v1/reader-key/:userId/wraps/:credentialId`). A same-origin script
  can take that same path to the raw key bytes, though it could already use
  the key to read sessions.
- **Trade-offs.** Anyone holding a PRF-capable passkey of the account can read
  all its sessions, the same as signing in to the UI. Rotating the reader
  key means resealing every reader entry from a device that holds the
  session keys.

## Order of work

1. #16 Split the harness into runtime-agnostic packages.
2. #17 Configurable model, thinking level and tools.
3. #18 Harness server.
4. #23 Sync protocol and client.
5. #24 Cloud sync server.
6. #25 Run the harness on Cloudflare.
7. #19 UI components, then #21 the Astro app (can run alongside 3–6).
8. #22 CI, publishing and Cloudflare deploys.
