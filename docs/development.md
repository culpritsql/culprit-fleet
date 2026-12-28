# Development and verification

## Follow an investigation

| Responsibility | Owner |
|---|---|
| Choose the database, range and archive cutoff | [investigationClock.ts](../src/ui/investigationClock.ts) resolves a rolling preset or a fixed link once per refresh. [navigation.ts](../src/ui/navigation.ts) encodes the selection. |
| Load the visible panels | [databaseReads.ts](../src/ui/databaseReads.ts) chooses the requests. [investigationReads.ts](../src/ui/investigationReads.ts) shares reads within the selection. The first successful panel can render while others load. A live refresh keeps the previous complete view together until the next one settles. |
| Decode the wire response | [api.ts](../src/ui/api.ts) and [windowReply.ts](../src/ui/windowReply.ts) validate the workload text references before presentation. The collector owns SQL redaction. Render published text as text. |
| Authorize an operation | [operation.rs](../src/archives/operation.rs) checks the resource and permission before dispatch from HTTP or MCP. The connection list exposes the archive reference and whether the UI can request ADX summaries. |
| Manage work and reuse results | [read.rs](../src/archives/read.rs) coordinates HTTP reads. [dispatch.rs](../src/archives/dispatch.rs) bounds native work. [pages.rs](../src/pages.rs) owns report cache policy. The cache key includes operation, language and the complete request body. |
| Read ADX summaries | [browse](../src/browse/mod.rs) selects a query for each requested section. [source.rs](../src/browse/source.rs) binds the recovery namespace. [workers.rs](../src/browse/workers.rs) limits large responses and CPU work. Each report owns its query, row decoding and coverage rules. |
| Open a statement from a finding | [advisors](../src/browse/advisors/statements.rs) validates the published case. [statementTargets.ts](../src/ui/statementTargets.ts) selects its query, interval and capture. [statementPlans.ts](../src/ui/statementPlans.ts) matches the saved workload, and [StatementInspector](../src/ui/StatementInspector.tsx) shares the on-demand read and drawer with incidents. |
| Verify evidence | The pinned archive service reads incident revisions, originals and exports. Its incident endpoint accepts either a point in time or an explicit range with a cutoff. A compact page can load even when the wider database report exceeds its budget. |

The findings list reserves room for titles and guidance first. A statement preview can skip a parameter declaration, while the inspector keeps the collector’s SQL intact. An explicitly identified plan opens directly. A finding about measured work can instead identify the query definition and its capture. In that case the inspector shows runtime history and waits for a selection if several plans ran. A hash, table name or default plan cannot identify the statement.

[Finding actions](../src/ui/findingStatementActions.ts) combine a sampled request with measured work only when they cite the same query definition, native plan and role, and the sample falls in the recorded period. The inspector uses the recorded period and capture for the lookup. A distinct definition or variant keeps its own action.

[Timeline measurements](../src/ui/timelineMeasurements.ts) prepare the series once per window. The [cursor](../src/ui/useTimelineCursor.ts) tracks the selected time or exact session bar. The [floating readout](../src/ui/TimelineReadout.tsx) shows the original timestamps side by side with their values, so readings a few seconds apart stay distinguishable.

Keep expensive plan and original reads behind the user's selection. A missing measurement must stay unavailable. A missing actor or statement must never become an attribution on the strength of a nearby event.

## Validate

```sh
cargo fmt --check
cargo test --locked
cargo test --locked --features local-azure-cli
cargo clippy --locked --all-targets --all-features -- -D warnings
bun install --frozen-lockfile
bun run build
cargo build --locked
bunx playwright install chromium --only-shell
bun run test:e2e
```

Browser tests run the application binary with a disposable loopback OIDC provider, real signed tokens and synthetic archive responses. They exercise authorization on the HTTP routes, incident links across sign-in, window pagination and explicit reads of original payloads. The native storage test uses Docker, the AWS CLI and Python 3. It starts two independent ClickHouse servers and two S3-compatible object stores. One web process serves both archives. A regional DBA opens the European SQL Server history, while a US-scoped DBA and viewer exercise the PostgreSQL incident and its evidence permissions.

```sh
python3 -B tests/native/verify.py
```

| Input | Browser proof |
|---|---|
| Published SQL Server resource observation | After recovery restarts, Fleet opens the database and reports an empty incident window. |
| PostgreSQL blocking corpus | A DBA reopens the same incident revision and participants at the exact recorded cutoff, then checks the affected SQL against its original. A fleet viewer receives a denial for the same incident link and a 403 when replaying the DBA's successful original-SQL request. |
| Regional outage | The runner stops both European stores. Europe reports an error while the US fleet, incident and original remain accessible in the same web process. Each ClickHouse archive uses its own read-only login. |
| Missing Azure identity | The same process opens an ADX/Blob configuration for Japan. Its missing workload identity assertion produces an error on the Japan card while the other archives remain independently readable. |

### Verify Azure Data Explorer and Blob alongside ClickHouse

Use a dedicated archive of synthetic incidents. Give the web process an evidence config with read access to ADX and Blob. Select a published native blocking incident with an affected statement and its original SQL. Supply its investigation link from a deployment using the same config and archive name `production`. The fixture follows the link's database, archive revision and time window on loopback.

```sh
python3 -B tests/native/verify.py --azure-archive /path/to/azure-evidence.json \
  --incident-link "$CULPRIT_TEST_INCIDENT_URL"
```

This run reads the supplied archive. It creates the other region's ClickHouse/S3 stores locally, stops them, and repeats the evidence and access checks against Azure. The test identity provider runs on loopback. Live Microsoft Entra sign-in requires the tenant's registered web application.

## Local Azure archive

Use your own signed-in Azure CLI account on a developer machine with read access to ADX and Blob. Keep the web and archive configurations outside the checkout. Configure Fleet's OIDC provider and grants as described in [self-hosting](self-hosting.md). A local Azure CLI identity authorizes the server to read the archive. Users still sign in to Fleet.

1. Copy the [Azure archive example](../config/archive.azure.example.json). Set the pipeline, shard, query endpoint, database, storage account, container and recovery prefix to the collector's values.
2. Replace the two named credential profiles with the following entries, using the tenant ID for each service.

```json
{
  "warehouse-read": { "kind": "local-azure-cli", "service": "adx", "tenant_id": "<tenant-guid>" },
  "recovery-read": { "kind": "local-azure-cli", "service": "blob", "tenant_id": "<tenant-guid>" }
}
```

3. Point the web configuration at this archive, use `http://127.0.0.1:8080` for the public URL and register the corresponding callback with the OIDC provider. Start the server from the repository root.

```sh
bun install --frozen-lockfile
bun run build
cargo run --locked --features local-azure-cli --bin culprit-fleet -- /path/to/web.json
```

This opt-in build requires a loopback listener and a local public URL. Each profile requests tokens for its named service in Azure public cloud. The default binary and published container omit this provider. The disposable sign-in used by the browser tests is for synthetic fixtures only.

## Refresh the README screenshots

```sh
bun run build
cargo build --locked
CULPRIT_WEB_SCREENSHOTS=1 bun run test:e2e showcase demo
```

The showcase signs in with a disposable OIDC identity, opens Checkout from Fleet, follows the resource into Workload and expands a captured plan. It captures both system themes. Fleet and incident responses describe an illustrative estate. The workload uses the pinned SQL Server sample report with its recorded queries and plans.
