<div align="center">

<img src="docs/images/culprit.svg" width="56" height="56" alt="" />

# Culprit Fleet

**Self-hosted database fleet command center, archive time-machine, and MCP server for SQL Server, PostgreSQL, TimescaleDB, YugabyteDB, MySQL, MariaDB, and ClickHouse.**

[![Checks](https://github.com/culpritsql/culprit-fleet/actions/workflows/check.yml/badge.svg)](https://github.com/culpritsql/culprit-fleet/actions/workflows/check.yml)
[![GHCR & Helm](https://github.com/culpritsql/culprit-fleet/actions/workflows/publish.yml/badge.svg)](https://github.com/culpritsql/culprit-fleet/actions/workflows/publish.yml)
[![Live Demo](https://github.com/culpritsql/culprit-fleet/actions/workflows/pages.yml/badge.svg)](https://fleet.culpritsql.com/)
[![Collector](https://img.shields.io/badge/collector-culprit--sql--studio-ffcf33)](https://github.com/culpritsql/culprit-sql-studio)
[![License: MIT](https://img.shields.io/badge/license-MIT-6b93f0)](LICENSE)

[Architecture](#architecture) · [1. Collector](#1-deploy-the-collector) · [2. Deploy Fleet](#2-deploy-culprit-fleet) · [3. MCP for Agents](#3-connect-coding-agents-mcp) · [Live Demo](https://fleet.culpritsql.com/) · [Self-Hosting Guide](docs/self-hosting.md)

</div>

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/fleet-dark.png">
  <img src="docs/images/fleet-light.png" alt="Culprit Fleet overview across production databases" width="100%">
</picture>

## Architecture

Culprit separates **database collection** from **fleet investigation** so engineers and coding agents never need network access or credentials to production databases:

```mermaid
flowchart LR
  DB[("SQL Server · PostgreSQL\nTimescaleDB · YugabyteDB\nMySQL · MariaDB · ClickHouse")] -->|"catalog & stats views"| COL["culprit-collector\n(inside DB network)"]
  COL -->|"sealed telemetry &\ndiagnoses"| SINK[("ClickHouse + S3\nor ADX + Blob")]
  SINK -->|"read-only"| FLEET["culprit-fleet\n(Web UI + POST /mcp)"]
  IDP["Microsoft Entra ID\n/ OIDC"] -->|"RBAC & audit"| FLEET
```

- Investigate recorded activity in **ClickHouse + S3** or **Azure Data Explorer + Azure Blob**. Fleet never connects to a production database.
- Select **Inspect SQL & plan** on a finding to open the statement, waits and recorded execution plan. **Inspect SQL & runtime** shows the measured query history when the finding identifies a query without naming a plan.
- Connect [multiple regional archives](config/web.regional.example.json) and map Microsoft Entra ID or OIDC claims to individual archives and databases.
- Give coding agents read-only access to the fleet, incident, workload, and plan comparison tools at `POST /mcp`. The same archive grants apply to both clients.

---

## 1. Deploy the Collector

Run [`culprit-collector`](https://github.com/culpritsql/culprit-sql-studio) inside each database network/VPC to capture lightweight catalog and DMV/pg_stat snapshots, run Culprit's diagnostic engine locally, and publish sealed captures to ClickHouse + S3 or ADX + Azure Blob:

```sh
helm upgrade --install culprit-collector oci://ghcr.io/culpritsql/charts/culprit-collector \
  --namespace culprit --create-namespace \
  -f collector-values.yaml
```

Full collector setup, sink schemas, and database least-privilege grants: **[culprit-sql-studio → docs/collector.md](https://github.com/culpritsql/culprit-sql-studio/blob/main/docs/collector.md)**.

---

## 2. Deploy Culprit Fleet

Fleet 0.7.4 reads the Collector 0.7.4 archive contract. The reader needs both the warehouse and the matching recovery prefix. For interactive development, [run Fleet on loopback with Azure CLI](docs/development.md#local-azure-archive).

Point `culprit-fleet` at your published archive(s) and OIDC provider ([config/web.example.json](config/web.example.json)) and deploy with one Helm command:

```sh
helm upgrade --install culprit-fleet oci://ghcr.io/culpritsql/charts/culprit-fleet \
  --namespace culprit --create-namespace \
  --set imageTag=main \
  --set config.existingConfigMap=culprit-fleet-config \
  --set existingSecret=culprit-fleet-credentials \
  --set persistence.existingClaim=culprit-fleet-state
```

Or run the multi-arch container (`linux/amd64`, `linux/arm64`) directly with Docker:

```sh
docker run --rm -p 127.0.0.1:8080:8080 \
  -v "$PWD/runtime/config:/run/config:ro" \
  -v culprit-fleet-state:/var/lib/culprit-fleet \
  -v "$PWD/runtime/secrets:/run/secrets:ro" \
  ghcr.io/culpritsql/culprit-fleet:main
```

Full configuration for Microsoft Entra ID / OIDC role mapping, per-database grants, ClickHouse/ADX credentials, and Ingress TLS: **[docs/self-hosting.md](docs/self-hosting.md)**.

### Read an investigation

Open a database and select **Triage**. On Azure Data Explorer, incidents, resource samples and published findings load independently. **Timeline & coverage** places recorded changes and incidents alongside resource use. A change detected between two observations spans that interval. The event may have happened anywhere inside it.

Choose **Last 15m** through **Last 24h** for a moving range. Refresh advances a relative range to the current time. Live updates it automatically. A shared incident link pins the range, the archive cutoff and the incident revision so someone else can investigate the same observations.

Select an incident or a published finding. The investigation shows who waited, what the database observed and how strongly that evidence links a statement to the problem. A head blocker can be known while the statement that acquired the lock is unknown. A deadlock can involve several participants. Follow the evidence links to inspect each original. An execution plan link requires an unambiguous match in the selected workload.

### Find expensive queries and plans

Open a database and select **Workload**. Fleet asks the archive for the last two hours of query history unless you selected a range or opened a specific incident. Check the observed interval above **Top SQL**. SQL Server publishes closed Query Store intervals, so the latest activity can be newer than the latest workload. A partial overlap includes the whole recorded interval. If the range is too recent, **Show latest interval** opens the most recent available interval when the archive reports one.

Rank by CPU, duration or logical reads. Search and ranking cover all returned statements in each population. Select a row to inspect its SQL and measured plan variants. For a large result Fleet requests the selected plan separately and checks its original record and capture before displaying it. **Read full original** requests recovery storage explicitly when only a preview is available.

The collector can publish execution and wait counts while definitions are still being collected. Check coverage when a statement has no plan. For an archive input limit, narrow the range. No operation on this screen connects to the monitored database.

---

## 3. Connect Coding Agents (MCP)

Coding agents connect to `POST /mcp` using an OAuth bearer token. Set [`metadata_db`](docs/self-hosting.md#connect-coding-agents-mcp) to record archive authorization decisions.

```sh
# Auto-discovers /.well-known/oauth-protected-resource, or pass an Azure CLI Entra token:
TOKEN="$(az account get-access-token --resource api://<ENTRA-CLIENT-ID> --query accessToken -o tsv)"
claude mcp add --transport http culprit-fleet "https://fleet.example.com/mcp" \
  --header "Authorization: Bearer ${TOKEN}"
```

Exposed tools: `list_archives`, `fleet_overview`, `investigate_incident`, `query_database_window`, `diff_execution_plans`.

---

## Try the Demo

Open the **[hosted interactive demo](https://fleet.culpritsql.com/)** in your browser (static mode, zero backend required), or run the local demo server with Bun:

```sh
git clone --recurse-submodules https://github.com/culpritsql/culprit-fleet.git
cd culprit-fleet
bun install --frozen-lockfile && bun run demo
```

For local builds, end-to-end Playwright verification, and ClickHouse/S3 integration tests, see **[docs/development.md](docs/development.md)**.

## License

[MIT](LICENSE)
