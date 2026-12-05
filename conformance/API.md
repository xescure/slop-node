# The node HTTP API

`api/openapi.json` describes the HTTP API a KeetaNet node serves, as an OpenAPI 3.1 document. It is the contract the node's server follows, and the reference that live representatives are compared against.

## Sources

The document describes version 0.19.7 of `@keetanetwork/keetanet-client`:

- **Routes** come from the package's API typings. `api/index.d.ts` declares the route tree `rootTree`: each key is a path segment, `_root` stands for the subtree's own path, a `:name` key is a path parameter, and the methods are the leaves. Every route is served below `/api` [Keeta TS] index.js:63941. `api/node.d.ts`, `api/vote.d.ts` and `api/p2p.d.ts` type the handlers' arguments and results.
- **Shapes** come from the package's bundle, `client/index.js`. A response body is the handler's result passed through the package's JSON conversion: integers become `0x` and uppercase hexadecimal [Keeta TS] index.js:85538-85551, dates ISO 8601 strings [Keeta TS] index.js:85554-85555, bytes uppercase hexadecimal [Keeta TS] index.js:85557-85561, and library values their own `toJSON` [Keeta TS] index.js:85572-85575. Blocks, votes, quotes and staples at the top of a response also carry their binary encoding in `$binary`, which the client decodes [Keeta TS] index.js:60993, 61040, 61137, 61218, 61439, 61496, 61540, 61731, 62006, 62011, 62119. The document cites the bundle by line wherever it states behavior, and the typings by file where a shape is known only from them.
- **Request parameters** come from the client's own calls: the query parameters it sends, and how it encodes path parameters and bodies.

`src/conformance/api/routes.test.ts: "the document covers exactly the routes of the typings"` reads the route tree from the typings with the TypeScript compiler API and requires the document's operations to be exactly those routes.

## Closed and open objects

Every object in a response is closed (`"additionalProperties": false`) and lists every field the package writes into it, so a field the document does not name is an error in the response. That includes the two objects whose fields the package writes in several places:

- **`Certificate`**, the certificate an operation carries, lists the fields a certificate writes [Keeta TS] index.js:85259-85285, down to each base extension the package parses [Keeta TS] index.js:85354-85393. An operation always includes the PEM text in `$binary` [Keeta TS] index.js:68311-68318.
- **`Error`** is closed in each of its two forms. A refusal lists every field a KeetaNet error writes or the client reads back [Keeta TS] index.js:68618-68624, 69138-69145, 69180-69195, 68936-69012, and an internal failure is exactly `error` and `message`.

The request bodies of `POST /api/vote`, `POST /api/vote/quote`, `POST /api/node/publish` and `POST /api/p2p/message` are the only open objects. The client sends exactly the fields each lists [Keeta TS] index.js:62040-62045, 62048-62062, 60722-60724, 75467-75471; the node reads those and ignores any other, so a client of another version that sends one more field is still served.

The vote request's lists have a lower bound where something enforces one: `blocks` holds at least one block, because the ledger issues no vote for none [Keeta TS] index.js:71877-71880, and `votes`, when present, at least one vote, because the client refuses to ask with an empty list [Keeta TS] index.js:62057-62059. The quote request's `blocks` has none: the client sends the list it is given [Keeta TS] index.js:62040-62045, and the ledger's quote, unlike its vote, makes no such check [Keeta TS] index.js:72221-72225.

## Validation against real responses

`src/conformance/api/responses.test.ts` validates real responses against the document with Ajv in the JSON Schema 2020-12 dialect, each against the schema the document gives for its route and status:

- **Mainnet captures** (`api/mainnet/`): every captured body validates; together the captures cover every GET route but one (see below); every capture is JSON; and every status a representative answered with is one the operation documents.
- **Capture parameters:** every capture's path parameters, decoded, and query parameters are parameters of its operation and validate against their schemas, apart from the captures that send a malformed value on purpose (see the table below), each of which breaks exactly the one parameter it is meant to.
- **One page, two routes:** a page of an account's history is the same whether the staple it continues after is named in the path or in `start`.
- **Fixtures** (`api/fixtures/`): every fixture validates against its route's 200 schema.
- **Library serialization:** every block, vote and staple in a captured body or a fixture is exactly what the package's JSON conversion with `addBinary` makes of the value its `$binary` encodes [Keeta TS] index.js:85598-85603, 66461-66490, 88122-88146, 88623-88636.
- **Votes and quotes:** a quote is told from a vote by `quote`, which is true for a quote and false or absent for a vote, and a quote always carries its fee [Keeta TS] index.js:87729-87734, 88176-88178, 88212-88214; the local quote and vote each validate only as their own kind.
- **Certificates:** every certificate and intermediate a representative served is PEM text, and parses into exactly the fields `Certificate` lists; a block adding a certificate authority's certificate, made locally, validates as a block.
- **History pages:** the `$id` of each entry is the hash of its staple's blocks [Keeta TS] index.js:88579-88588, and `nextKey` is the `$id` of the page's last entry or, for a page without entries, the `start` it was asked for.
- **POST routes**, which the capture never sends: request bodies are built locally the way the client builds them, from blocks, votes, quotes and staples made by the package on a local test network, and validate against the request schemas: `POST /api/vote/quote` [Keeta TS] index.js:62040-62045, `POST /api/vote` with another representative's vote and a quote [Keeta TS] index.js:62048-62062, 61973, `POST /api/node/publish` [Keeta TS] index.js:60722-60724 and `POST /api/p2p/message` with an `add` message and a representative's greeting [Keeta TS] index.js:74699-74704, 80332-80370, 75467-75471. The quote and the vote the local ledger returns validate against the response schemas once serialized as above, and the error the ledger refuses a vote with, `LEDGER_NOT_SUCCESSOR`, validates as a refusal in the envelope every captured failure has.

### Mainnet captures

`api/mainnet/` holds one file per request, named after it. A file is a JSON object with sorted keys, indented by two spaces and ending in a line feed:

| Field | Holds |
|---|---|
| `request` | `method` (always `GET`), `path` as sent, with each path parameter percent-encoded as the client encodes it [Keeta TS] index.js:61915-61923, and `query`, the query parameters |
| `status` | the HTTP status |
| `headers` | `content-type` |
| `body` | the body, parsed as JSON |

The capture was made on 2026-10-07 between 08:44:15 and 08:44:54 UTC from `https://rep1.main.network.api.keeta.com/api`, a representative of the Keeta mainnet, network `0x5382` [Keeta TS] index.js:63844-63849. `GET /api/node/version` reported the version `0.18.4+gbd3f30c7e7903e4990e5a283f15c23d0df18bbb4`. The three pages of the account's history were captured again from the same representative on 2026-10-07 between 09:16:09 and 09:16:12 UTC, with one staple to a page rather than two, since a single staple of this account can hold a block of several hundred operations.

A third run, on 2026-10-07 between 10:36:51 and 10:39:24 UTC, captured the requests that probe how the representative reads limits, sides, starts and ends, and where paging stops (the rows of the table below from the bootstrap with a `start` that is no date up to the ledger's history after its oldest staple). It made 26 requests in three passes while their list was settled; each file holds the answer to the last request of its name.

A fourth run, on 2026-10-09 at 07:34:10 UTC, captured the state of a storage account, an answer about a kind of account the earlier runs held none of. A fifth, on 2026-10-09 between 08:47:15 and 08:47:17 UTC, captured a page of an account's history from a start that is no entry of it, which the parity tools had seen a representative refuse, with the bootstrap it takes that start from. A sixth, on 2026-10-09 between 15:18:20 and 15:18:24 UTC, captured which accounts' history lists a staple: a page of an account's history from one of the network's first staples, for an account the staple names only through a permission requirement and for one that signs it, with the bootstrap it takes those staples from (`schema/CONTRACT.md`, D18). A seventh, on 2026-10-11 at 15:18:24 UTC, captured the state of the ED25519 account whose public key is all zeros, which signs blocks of the edge-case staples (`MAINNET.md`, section 7), an answer about a kind of account the earlier runs held none of.

The capture made 50 HTTP GET requests, the second run 3, the third 26, the fourth 1, the fifth 3, the sixth 5 and the seventh 1, its bootstrap twice while its rules were settled, one at a time with half a second between them, and nothing else: it published nothing, asked for no vote or quote and sent no peer message. `GET /api/node/ledger/clearstats` was not requested: it clears the representative's statistics, so it changes the representative's state although it is a GET.

The requests name accounts, blocks and a token that `mainnet/head.state.jsonl` lists, chosen by fixed rules:

- the base token, which most accounts hold
- the first account with a secp256k1 key, a chain, a representative and at least two balances, and the head block the dump gives it, which has since gained a successor
- the network address
- the multisig account, which is also the principal for the permission routes, with the base token as entity
- the storage account with a chain
- the representative with the most weight

The seventh run names an account the head state does not list: the ED25519 account whose public key is all zeros, `keeta_aeaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaazpi2nodu`.

Where a request needs a value only an earlier response holds, it takes it from there: the `start` of a second history page is the `nextKey` of the first, as the client pages [Keeta TS] index.js:61226-61235; the `end` of a range of the chain is the `nextKey` of the chain page that starts at the account's head block in the head; and the `start` of the last pages of the ledger's history is the hash of the blocks of the second staple a bootstrap from the epoch returns, the SHA3-256 of its blocks' hashes [Keeta TS] index.js:87642-87651, 86107. The pages of the sixth run start from the first staple, among the first 25 a bootstrap from the epoch returns, that names the base token only as what its blocks send to accounts that are not storage; that creates an identifier and names the network address nowhere; and that a multisig signs, the page being that of the multisig's first signer.

Some requests name values that do not exist or are malformed, or probe where pages stop. The representative answered them as follows:

| Request | Status | Answer |
|---|---|---|
| a block, its successor or its votes, by a well-formed hash no block has | 200 | `block`, `successorBlock` or `votes` null |
| a block or its votes on the side ledger, for a confirmed block | 200 | `block` or `votes` null |
| an account no block has touched, its state or its head | 200 | a state with null head, no balances and empty info; a head with null block and height |
| a malformed account, alone or in a list | 200 | `{"account", "error"}` in place of that account's state |
| a certificate by a hash the account does not hold | 200 | `certificate` and `intermediates` null |
| a block by an idempotent key no block has | 200 | `block` null |
| bootstrap votes without `start` | 500 | `API_START_MISSING` |
| history, of the ledger or of an account, with `limit=0` | 500 | `API_LIMIT_NOT_GREATER_THAN_ZERO` |
| a block with `side=neither` | 500 | `API_INVALID_SIDE` |
| a block or its votes by a malformed hash | 500 | only `error` and a message naming an error ID |
| bootstrap votes with a `start` that is no date (`yesterday`) | 500 | only `error` and a message naming an error ID |
| a block with an empty `side` | 500 | `API_INVALID_SIDE` |
| history with `limit=-1`, or with an empty `limit` | 500 | `API_LIMIT_NOT_GREATER_THAN_ZERO` |
| history with `limit=abc` | 500 | `API_LIMIT_NOT_NUMBER` |
| history with `limit=1.5`, or with `limit=0.5` | 200 | one staple, or none |
| the chain, or bootstrap votes, with `limit=1.5` | 200 | two blocks, or two staples |
| the chain from a block to an `end` two blocks older | 200 | three blocks, `end` the last, and `nextKey` null |
| the same range with `limit=2` | 200 | two blocks, and `nextKey` the `end` |
| the ledger's history after its third-oldest staple, with no `limit`, and with `limit=2` | 200 | the two oldest staples, and `nextKey` the last of them |
| the ledger's history after its oldest staple | 200 | no staples, and `nextKey` the `start` |
| an account's history from a `start` that is no entry of it: a well-formed hash no staple has, or a staple of which the account is no part | 500 | only `error` and a message naming an error ID |
| the base token's history from a staple that only sends it, and the network address's from a staple that creates an identifier | 500 | only `error` and a message naming an error ID: neither staple is an entry of that history |
| a multisig signer's history from a staple the multisig signs | 200 | the signer's entry before it, the staple that made it a signer |

A representative lists an account's balances by token, the permissions a principal holds by entity, the permissions on an entity by principal, and the votes for a block by `$id`, each in the order of the strings' character codes.

A block's votes are listed by `$id`, the hash of the vote's issuer and serial [Keeta TS] index.js:88085-88086, not in the order of the staple that holds them. A staple orders its own votes by vote hash [Keeta TS] index.js:88268-88279, as every one of the 140 staples of the first page a representative served from the beginning of time does, so the representative sorts them again when it answers. On 2026-10-08 it listed the four votes of each of the blocks `D6650E58AA2442F22E4A90020DA8BF829BC7787099F7B65741CE5E2162B4B53B` and `AC0C463CF31C0B70E85890E902A271178BCE1568906C1EA5DC4EE87C4A585A75` by `$id`, where the votes of each order differently by `$id`, by signature, by vote hash and by `$uid`.

A failure of the whole request may have any non-2xx status: the client reads the error from the body of any response that is not ok [Keeta TS] index.js:61818-61850, and returns the body of a 200 as data [Keeta TS] index.js:61871-61883. Representatives use 500: every failure the representative reported had status 500, whether it refused the request or failed to serve it, so the document gives each operation a 200 and a 500 response. The body of a failure has `"error": true` and one of two forms: a refusal names the KeetaNet error's `type`, `code` and `message`, and an internal failure has nothing but a `message` naming an error ID, `Internal error occurred (error ID: <UUID>)`. A malformed account is not a failure of the whole request: it is answered with a 200 (see Differences).

A path that names no route is outside the API, and the document does not describe it: the HTTP server answers it with status 404 and an HTML page, `Cannot GET <path>`, not with the `Error` envelope.

The capture sends no POST, so the 500 of the four POST routes is inferred from the GET routes rather than observed, and the document says so on each.

To capture again, run:

```
utils/capture-api-responses conformance/mainnet/head.state.jsonl conformance/api/mainnet
```

It needs only Python's standard library. It writes into a directory beside the output and replaces the output only once every request has been answered, so a request that fails to connect or times out (after 60 seconds) leaves the previous capture in place. A later capture differs in its bodies, because the ledger keeps moving, and the test then checks the new bodies.

`--only`, followed by file names without `.json` separated by commas, sends only those requests and replaces only their files, once all of them have been answered. A request that pages from one left out is refused, and then no file is replaced. The second run was:

```
utils/capture-api-responses --only ledger-account-history,ledger-account-history-from-start,ledger-account-history-start conformance/mainnet/head.state.jsonl conformance/api/mainnet
```

The fourth run was:

```
utils/capture-api-responses --only ledger-account-storage conformance/mainnet/head.state.jsonl conformance/api/mainnet
```

The fifth run was:

```
utils/capture-api-responses --only node-bootstrap-votes-fractional-limit,ledger-account-history-unknown-start,ledger-account-history-start-elsewhere conformance/mainnet/head.state.jsonl conformance/api/mainnet
```

The sixth run was:

```
utils/capture-api-responses --only node-bootstrap-votes-early,ledger-account-history-start-token-moved,ledger-account-history-start-network-required,ledger-account-history-start-multisig-member conformance/mainnet/head.state.jsonl conformance/api/mainnet
```

The seventh run was:

```
utils/capture-api-responses --only ledger-account-ed25519 conformance/mainnet/head.state.jsonl conformance/api/mainnet
```

The third run's requests, with the two they page from, are sent again by:

```
utils/capture-api-responses --only node-bootstrap-votes-malformed-start,node-bootstrap-votes-fractional-limit,ledger-block-empty-side,ledger-account-chain-from-start,ledger-account-chain-fractional-limit,ledger-account-chain-to-end,ledger-account-chain-full-page-at-end,ledger-history-final-page,ledger-history-full-final-page,ledger-history-after-final-page,ledger-account-history-limit-fractional,ledger-account-history-limit-below-one,ledger-account-history-limit-negative,ledger-account-history-limit-empty,ledger-account-history-limit-not-a-number conformance/mainnet/head.state.jsonl conformance/api/mainnet
```

### Fixtures

`api/fixtures/` holds eight responses that mainnet representatives served, as recorded in the test suite of an independent node implementation and copied here byte for byte:

| File | Route |
|---|---|
| `account_base_token.json`, `account_storage.json`, `account_with_representative.json` | `GET /api/node/ledger/account/{account}` |
| `acl_granted_base_token.json` | `GET /api/node/ledger/account/{account}/acl/granted` |
| `balance.json` | `GET /api/node/ledger/account/{account}/balance` |
| `head_base_token.json`, `head_no_chain.json` | `GET /api/node/ledger/account/{account}/head` |
| `representatives.json` | `GET /api/node/ledger/representatives` |

They cover a storage account, which the capture requests only once, in the fourth run.

## Differences

Places where the document deliberately differs from what a live representative returns, and places where the typings and live responses disagree.

- **Malformed parameters.** The document's parameter schemas describe the values the client sends: well-formed accounts, hashes and dates, positive integer limits, and `main` or `side`, or for a block also `both`, which the client asks for when it recovers an account [Keeta TS] index.js:61628-61630. A representative also answers requests outside them, as the table above shows: a malformed account with a 200 and an `{"account", "error"}` object, and a malformed hash, a start that is no date, a limit that is no number or not above zero, or an empty or another side with a 500. It reads a limit as a number, fraction and all, so an empty limit is zero, and a fractional limit is answered with a 200: the chain and a bootstrap hold entries until their count reaches the limit, as the ledger's own bootstrap loop does [Keeta TS] index.js:72509, and history holds the whole staples it allows. These answers validate against the documented 200 and 500 responses.

No captured response or fixture disagrees with the typings. Where the typings give only `string`, the document states the form every captured response has, which is narrower:

- **History entries.** `$id` is the hash of the staple's blocks in uppercase hexadecimal, and `$timestamp` an ISO 8601 date (api/node.d.ts, GetAccountHistoryResponse). `$timestamp` is not the staple's own timestamp, the average of its votes' validity [Keeta TS] index.js:88596-88622.
- **Statistics.** `ledger.moment` of `GET /api/node/stats` is an ISO 8601 date (lib/ledger/types.d.ts, LedgerStatistics).

Some answers describe the node that serves them rather than the ledger, so two nodes holding the same ledger may answer them differently:

- **Checksum and block count.** The `checksum` of `GET /api/node/ledger/checksum` is, on a representative, a statistic of the node's own: the XOR of the hash of every block it applied, folded in as each staple is added, merged into the node's statistics after the commit, and written to its store apart from the ledger [Keeta TS] index.js:72276-72281, 71866-71871, 81172-81196. On 2026-10-09 at 06:27 UTC the four main network representatives served four different checksums, and `ledger.blockCount` of `GET /api/node/stats` of 935,674, 935,694, 935,682 and 935,686; each representative served the same checksum and count in two readings 10 s apart, and the same count again a minute later. Two nodes' checksums are therefore no evidence about each other's ledgers. A representative's statistics are written whenever its API answers and when it stops [Keeta TS] index.js:74479-74489, so one that stops without writing them loses the blocks of the staples it committed since, and its checksum differs from the XOR of its blocks by those blocks for good. This node keeps the checksum with its ledger instead, each staple's part folded in by the transaction that writes the staple (`schema/CONTRACT.md`, D19), so its checksum always equals the XOR of the hashes of the blocks of its main ledger, and it is read from one view of the ledger, in as many rows whatever the ledger holds. The block counts of nodes holding the same ledger agree within what they add while they are read and what they count apart.
- **Balances on one representative.** On 2026-10-11 at 12:34 UTC, and again at 12:47 UTC, rep3 served for `keeta_aab46yycot2zp7xyiqmg4bwr56fdwdjvisbcqbfkmqlwukfx4z4frfp43x77usa` and `keeta_aabn2qiuzrl4tdeytbqq4vghgomf7tpinclymtc4drhcd24abjksz76fyoogrpy` a balance of the base token `keeta_anqdilpazdekdu4acw65fj7smltcp26wbrildkqtszqvverljpwpezmd44ssg` lower by `0x39696F3392000` than rep1, rep2 and rep4 served, and than this node serves. Neither account has a chain, rep2 lists the same 365 and 367 staples in their histories as this node, and each balance this node serves is the sum of the base-token sends to the account in those staples. One representative's state of an account can therefore differ from the state the others hold, so a difference from one representative alone is no evidence about another node's ledger until the others are read (`DEPLOY.md`, Parity).
- **Balances while history is read in ranges.** A node that reads its history in ranges (`DEPLOY.md`, section 8) adds it in the order of its votes, so it holds a prefix of the history; a debit voted within the slop before the credit that funds it may still be added first, and the balance it stores is negative until the credit is (`schema/CONTRACT.md`, D9), during which the account's routes answer with an internal failure, since the ledger refuses to read a negative balance [Keeta TS] index.js:72285-72302.
- **Bytes of a staple fetched for a lacked block.** A node that finds a block deferred staples await missing after a pass completed asks the representatives for the staple holding it, which it builds from the block's votes and blocks as the client does [Keeta TS] index.js:61049-61089, 62083-62128. It then reads pages from that staple's earliest vote, and adds the staple as the representative's pages carry it. Only when no such page lists it does it add the staple as built, another zlib stream of the same encoding than the representatives hold (`schema/CONTRACT.md`, section 1, "Staple bytes"); the staple routes then serve those bytes for it, and the node's filters name them, so passes over the moment send it again, to be found held.

## Peer-to-peer messages over HTTP

The package publishes the side that posts a peer-to-peer message, not the handler that receives it: `api/p2p.d.ts` declares only the handler's arguments and result, which names the key the node holds and may list peers. Representatives reach each other over HTTP alone [Keeta TS] index.js:76280-76311: each message is posted as `POST /api/p2p/message`, with the message as JSON text and the sender's own advertisement as `greeting`, within a deadline of 10 seconds [Keeta TS] index.js:75467-75473, 75167. The sender takes an answer as reaching the node only if it is JSON naming the key it dialed [Keeta TS] index.js:80142-80158. Of a staple it asks nothing more [Keeta TS] index.js:76673-76680; a greeting, which it posts both as it dials the node and as its peer monitor probes it, it takes as answered only with `"success": true`, and then learns the peers the answer lists [Keeta TS] index.js:80163-80167, 76118-76143, 78559-78575. The node's handler is derived from that and from the switch the package publishes:

- A node whose network is closed to its peer-to-peer surface takes no peers there: one in `read-write` mode on `dev` or `staging`, where it votes only alone (on `main` the node refuses to start in that mode, and `test` is open to it), or one following `main` or `test` in `read-only` or `bootstrap-only` mode. It answers `{"success": false}` with its key without reading the body, so nothing reaches the switch, and serves no `/p2p` WebSocket: a greeting would make the sender a potential peer, which the switch keeps in its store and dials [Keeta TS] index.js:76190, 79365, 78464-78480. A node in `no-voting` mode is open on every network, `main` and `test` included, as it neither votes nor quotes [Keeta TS] index.js:71887-71889, 73072-73074.
- The greeting must be a representative's advertisement that its signature covers, as the switch's peer parser checks [Keeta TS] index.js:78735-78784, 78817-78922, naming the node's own network, as the switch requires of a greeting and of any message from a representative [Keeta TS] index.js:76155-76159, 76387-76391. An advertisement signed before keetanet-client 0.19.6 names no network, and is refused. Otherwise the answer is `{"success": false}`, and nothing reaches the switch.
- The message must be one the switch reads [Keeta TS] index.js:80332-80370, of a type a representative posts over HTTP. Otherwise the answer is `{"success": false}`, and only the greeting reaches the switch. By the type the switch reads:
  - `add`, a staple, is taken as it is. Representatives broadcast staples with a TTL, and pass on those they apply [Keeta TS] index.js:74699-74704, 74587-74600; the ledger checks the staple [Keeta TS] index.js:74516-74560. The switch keeps nothing of it under the connection's name.
  - `peer`, a representative another node passes on, is taken with a TTL of 0 or none, and with only what the signature covers, rebuilt as for the greeting. The switch keeps a peer it may use, written again from what it parsed, as a potential peer under the representative's key, and answers it without passing it on [Keeta TS] index.js:76466-76478, 79365; its peer monitor dials it, and the switch keeps it as a known peer once it is reached [Keeta TS] index.js:78464-78480, 79417-79449. A node passes peers on with a TTL of 0 [Keeta TS] index.js:75957, so one asking to be passed on is refused. The advertisement of a node that is no representative is refused, as the switch refuses to keep one [Keeta TS] index.js:79806-79809. A representative of keetanet-client 0.19.5 or later passes peers on only on a WebSocket, and to another representative only in its answer to a greeting [Keeta TS] index.js:75943-75958, so none posts one here; the route takes one as the switch takes one from any connection it has identified.
  - `greeting`, the sender's greeting as the message, is how a representative greets the node when it dials it and when its peer monitor probes it [Keeta TS] index.js:76110-76118, 78558-78559. It is taken, and the answer is `{"success": true}`, listing the peers the switch names in answer to a greeting, highest voting weight first and at most 100 [Keeta TS] index.js:75236-75242, 79498-79512, 78662. The message itself never reaches the switch, which handles a greeting on an HTTP connection as it comes, even from a peer it knows [Keeta TS] index.js:76431-76455, and keeps any `filter` beside it under the name of that peer's connection [Keeta TS] index.js:76164-76168, 76199-76202, whatever the greeting field holds; the greeting field carries the same advertisement.
  - `test` is refused. The switch only answers it [Keeta TS] index.js:76485-76488, and no node sends one.
  - Any other type is refused. The node acts on no other [Keeta TS] index.js:74510-74606.
- Only what the signature covers is taken from the greeting: the kind, the key, the `p2p` and `api` endpoints, `preferUpdates` and the network [Keeta TS] index.js:78718-78734, with the signature, serialized as the switch serializes a peer [Keeta TS] index.js:78923-78954. Any other field is dropped, both beside the advertisement and inside its endpoints, which the parser passes on as they are [Keeta TS] index.js:78859. In particular `filter`, which the switch keeps under the connection's name [Keeta TS] index.js:76164-76168, 76199-76202: for an HTTP connection that name is the representative and its `api` endpoint [Keeta TS] index.js:80089-80100, which is also the name of the node's own connection to that representative, so a filter replayed beside a representative's advertisement would hold back from it every staple outside the filter. A node that filters does so on its own WebSocket, whose name is its socket's [Keeta TS] index.js:80282-80289.
- When both are taken, the answer is `{"success": true}` with the node's key, and the message then reaches the switch on an HTTP connection to the sender: the greeting, as a `greeting` message, which the switch handles on an HTTP connection even from a peer it knows [Keeta TS] index.js:76431-76455, and the message. The greeting's message ID is the SHA3-256 of the JSON text of what the signature covers. The switch drops a message whose ID it has seen within its `seenMessageTTL` [Keeta TS] index.js:76403-76423, so it handles a sender's greeting once in that period rather than with every message, however the greeting is encoded, and reads the sender's voting weight to decide whether to keep it once rather than with every post [Keeta TS] index.js:76190, 79311-79313.
- The message does not wait for the greeting to be handled, since the connection already carries the sender's advertisement [Keeta TS] index.js:80079-80088. The messages one sender posts reach the switch in the order they arrive.
- The switch handles the message after the answer, as it handles a message on a WebSocket without the sender waiting [Keeta TS] index.js:80222-80229, and the node is not synced before answering. Handling a staple syncs the node [Keeta TS] index.js:74578, and syncing waits for the node's own pending posts to peers [Keeta TS] index.js:74483-74489, 75642-75645, which may be waiting for the sender's answer, so two nodes posting to each other would each wait for the other.
- A node that stops waits for the messages posted to it to be handled for 5 seconds at most, since handling one can wait on the node's own posts to peers, each of which may take 10 seconds over HTTP [Keeta TS] index.js:75473, 75167, and its sends to a listener's WebSocket have no time limit [Keeta TS] index.js:80294-80313.
- While the switch is handling 256 messages posted over HTTP, a post is answered `{"success": false}` with the node's key, and nothing of it reaches the switch. A representative posts each staple it adds or passes on to each peer once, and takes an answer naming the key as delivered [Keeta TS] index.js:74587-74600, 76673-76680, so a node that keeps up handles a few at a time, and a staple refused reaches the node by bootstrap. A greeting refused so is a probe the sender counts as failed [Keeta TS] index.js:78565.
- An advertisement is signed by the key it names [Keeta TS] index.js:78718-78734, so any key can advertise any `api` endpoint. The switch sends nothing on the connection a post arrived on [Keeta TS] index.js:80126-80129, 75943-75950. It keeps the advertisement of a greeting it receives, and of a peer another peer passes on, as a potential peer if it may use it [Keeta TS] index.js:76190, 76466-76478, 79365. Its broadcasts post only to the peers it has reached [Keeta TS] index.js:77139-77239, and its peer monitor posts a greeting to the `api` endpoint of at most 16 it has not reached each run [Keeta TS] index.js:78464-78506, 75161, and only at an https endpoint on port 443 at a public address unless its address policy is lifted [Keeta TS] index.js:79205-79245, 87026-87041. The handler makes no request of its own.
- Each greeting of a representative's advertisement the switch may use, under a key it has not stored, leaves a `potentialPeers` record under that key [Keeta TS] index.js:76190, 79365. The switch keeps at most 256 records of keys without voting weight, making room by forgetting the one it learned earliest and has not reached [Keeta TS] index.js:75174, 79314-79340, 79904-79931, and its peer monitor drops one whose probes have failed for an hour [Keeta TS] index.js:78532, 75145, 79399-79416. This is the switch's own behavior.

The `/p2p` WebSocket server keeps at most 512 sockets open at once, and answers an upgrade beyond that with status 503. A client listening for its account's staples keeps one, and the switch takes no other [Keeta TS] index.js:63623-63636, 76344-76381; the bound stays below the 1024 open files a process may have by default on Linux.

## Development networks

A node whose network is `local` keeps the ledger of network 0, which the client validates without a configuration of its own [Keeta TS] index.js:63897-63903. The client still takes a network alias for it, and the node gives it `test`.

The client's `UserClient.history()` computes the effects of each staple it lists with the initial trusted account of the alias's default configuration, here the testnet's [Keeta TS] index.js:63186. The effect computation lets that account sign the opening blocks of the network address and of the base token without the permissions they would otherwise need [Keeta TS] index.js:71496-71506. On a development network the trusted account is the one the node was configured with, so the genesis staple, whose blocks the configured account signed, is computed as if its signer had no such exemption. Only that entry is affected, since the exemption covers opening blocks only. The API's responses carry no effects.
