import { useEffect, useRef, useState } from "react";
import { Bot, Check, ChevronRight, Copy, KeyRound, Play, Terminal, X } from "lucide-react";
import { api, isDemoMode, type Session } from "./api";
import { parseRoute } from "./navigation";
import { ToolDialog } from "./ToolDialog";
import { w } from "./i18n";
import "./mcp-panel.css";

type McpProps = { providers: Session["providers"]; archives: string[] };
type ConfigTab = "claude" | "cursor" | "entra" | "playground";

const TOOLS = [
  "list_archives",
  "fleet_overview",
  "investigate_incident",
  "query_database_window",
  "diff_execution_plans",
];

function CopyButton({ text, label }: { text: string; label: string }) {
  const [feedback, setFeedback] = useState<"copied" | "denied" | null>(null);
  useEffect(() => {
    if (!feedback) return;
    const timeout = window.setTimeout(() => setFeedback(null), 2000);
    return () => window.clearTimeout(timeout);
  }, [feedback]);
  async function copy() {
    try {
      await navigator.clipboard.writeText(text);
      setFeedback("copied");
    } catch {
      setFeedback("denied");
    }
  }
  return (
    <button type="button" className="chip" onClick={copy} aria-live="polite">
      {feedback === "copied" ? <Check size={12} /> : <Copy size={12} />}
      {feedback === "copied" ? w.copied : feedback === "denied" ? w.mcpCopyFailed : label}
    </button>
  );
}

export function McpButton(props: McpProps) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button
        type="button"
        className="top-pill"
        aria-haspopup="dialog"
        aria-label={w.mcpConnect}
        title={w.mcpConnect}
        onClick={() => setOpen(true)}
      >
        <Bot size={14} />
        <span className="top-pill-label">MCP</span>
      </button>
      {open && <McpModal {...props} onClose={() => setOpen(false)} />}
    </>
  );
}

function McpModal({ providers, archives, onClose }: McpProps & { onClose: () => void }) {
  const [tab, setTab] = useState<ConfigTab>("claude");
  const [provider, setProvider] = useState(providers[0]?.id);
  const primaryProvider = providers.find(({ id }) => id === provider);
  const guides = [
    { id: "claude", label: "Claude Code", icon: Terminal },
    { id: "cursor", label: "Cursor & VS Code", icon: Bot },
    { id: "entra", label: w.mcpAuth, icon: KeyRound },
    { id: "playground", label: w.mcpTester, icon: Play },
  ] as const;
  const endpoint = location.origin + "/mcp";
  return (
    <ToolDialog className="mcp-modal" label={w.mcpConnect} onClose={onClose}>
      <header className="mcp-modal-head">
        <div className="mcp-modal-title">
          <span className="mcp-title-icon">
            <Bot size={18} />
          </span>
          <div>
            <h2>{w.mcpConnect}</h2>
            {isDemoMode() && <small>{w.mcpDemo}</small>}
          </div>
        </div>
        <button type="button" className="icon-button" aria-label={w.mcpClose} onClick={onClose}>
          <X size={17} />
        </button>
      </header>
      <div className="mcp-modal-body">
        <div className="mcp-endpoint-bar">
          <code>{endpoint}</code>
          <CopyButton text={endpoint} label={w.mcpCopyEndpoint} />
        </div>
        <nav className="drawer-tabs mcp-tabs" aria-label={w.mcpGuides}>
          {guides.map(({ id, label, icon: Icon }) => (
            <button
              type="button"
              key={id}
              data-active={id === tab}
              aria-pressed={id === tab}
              onClick={() => setTab(id)}
            >
              <Icon size={14} />
              {label}
            </button>
          ))}
        </nav>
        {tab === "playground" ? (
          <Tester key={JSON.stringify(archives)} archives={archives} />
        ) : (
          <>
            {providers.length > 1 && tab !== "cursor" && (
              <label className="mcp-picker">
                {w.mcpAuth}
                <select value={provider} onChange={(event) => setProvider(event.target.value)}>
                  {providers.map((item) => (
                    <option key={item.id} value={item.id}>
                      {item.label}
                    </option>
                  ))}
                </select>
              </label>
            )}
            <SetupGuide
              key={JSON.stringify([provider, tab])}
              primaryProvider={primaryProvider}
              tab={tab}
            />
          </>
        )}
        <details className="mcp-available-tools">
          <summary>
            <ChevronRight size={14} aria-hidden />
            {w.mcpTools} · {TOOLS.length}
          </summary>
          <ul>
            {TOOLS.map((tool) => (
              <li key={tool}>
                <code>{tool}</code>
              </li>
            ))}
          </ul>
        </details>
      </div>
    </ToolDialog>
  );
}

function SetupGuide({
  primaryProvider,
  tab,
}: {
  primaryProvider?: Session["providers"][number];
  tab: Exclude<ConfigTab, "playground">;
}) {
  const origin = location.origin;
  const endpoint = origin + "/mcp";
  const clientId = primaryProvider?.client_id || "<ENTRA-APP-CLIENT-ID>";
  const issuer = primaryProvider?.issuer || "https://login.microsoftonline.com/<TENANT-GUID>/v2.0";

  const claudeCmd = `# 1. Zero-secret Microsoft Entra ID OAuth 2.1 (auto-discovers /.well-known/oauth-protected-resource)
claude mcp add --transport http culprit-fleet "${endpoint}"

# 2. Or pass a short-lived Entra ID token minted from your signed-in Azure CLI session
TOKEN="$(az account get-access-token --resource api://${clientId} --query accessToken -o tsv)"
claude mcp add --transport http culprit-fleet "${endpoint}" \\
  --header "Authorization: Bearer \${TOKEN}"`;

  const cursorJson = JSON.stringify(
    {
      mcpServers: {
        "culprit-fleet": {
          type: "streamable-http",
          url: endpoint,
          headers: {
            Authorization: "Bearer ${env:CULPRIT_MCP_TOKEN}",
          },
        },
      },
    },
    null,
    2,
  );

  const entraNotes = `Issuer:     ${issuer}
Client ID:  ${clientId}
Audience:   api://${clientId}  (or ${clientId})
Discovery:  ${origin}/.well-known/oauth-protected-resource

# Mint a token locally with Azure CLI (inherits your MFA + Entra roles):
export CULPRIT_MCP_TOKEN="$(az account get-access-token \\
  --resource api://${clientId} \\
  --query accessToken -o tsv)"`;

  const guides = {
    claude: { label: "Claude Code", code: claudeCmd },
    cursor: { label: ".cursor/mcp.json · .vscode/mcp.json", code: cursorJson },
    entra: { label: "Microsoft Entra ID", code: entraNotes },
  };
  const { label, code } = guides[tab];
  return (
    <div className="mcp-code-box">
      <div className="mcp-code-head">
        <span>{label}</span>
        <CopyButton text={code} label={w.mcpCopy} />
      </div>
      <pre>{code}</pre>
    </div>
  );
}

function initialArchive(archives: string[]) {
  const route = parseRoute();
  const current = "archive" in route && route.archive;
  return current && archives.includes(current) ? current : (archives[0] ?? "");
}

type TestOutcome = { kind: "running" } | { kind: "error" | "response"; text: string };
function Tester({ archives }: Pick<McpProps, "archives">) {
  const [archive, select] = useState(() => initialArchive(archives));
  const [output, setOutput] = useState<TestOutcome>();
  const request = useRef<AbortController | null>(null);
  const pending = output?.kind === "running";
  useEffect(() => () => request.current?.abort(), []);

  async function run(method: "tools/list" | "tools/call", params: Record<string, unknown>) {
    if (request.current) return;
    const controller = new AbortController();
    request.current = controller;
    setOutput({ kind: "running" });
    try {
      const result = await api.mcp({ jsonrpc: "2.0", id: 1, method, params }, controller.signal);
      if (controller.signal.aborted) return;
      const response = result.result;
      const failed =
        result.error ||
        (response && typeof response === "object" && "isError" in response && response.isError);
      setOutput({ kind: failed ? "error" : "response", text: JSON.stringify(result, null, 2) });
    } catch (error) {
      if (!controller.signal.aborted) {
        setOutput({ kind: "error", text: error instanceof Error ? error.message : w.error });
      }
    } finally {
      request.current = null;
    }
  }

  return (
    <div className="mcp-playground">
      <div className="mcp-playground-actions">
        <button
          type="button"
          className="button button-accent"
          disabled={pending}
          onClick={() => run("tools/list", {})}
        >
          <Play size={13} />
          {w.mcpRun} tools/list
        </button>
        <button
          type="button"
          className="button"
          disabled={pending}
          onClick={() => run("tools/call", { name: "list_archives", arguments: {} })}
        >
          <Play size={13} />
          {w.mcpCall} list_archives
        </button>
      </div>
      {archives.length > 0 && (
        <div className="mcp-playground-actions">
          <label className="mcp-picker">
            {w.archive}
            <select
              value={archive}
              disabled={pending}
              onChange={(event) => {
                select(event.target.value);
                setOutput(undefined);
              }}
            >
              {archives.map((name) => (
                <option key={name}>{name}</option>
              ))}
            </select>
          </label>
          <button
            type="button"
            className="button"
            disabled={pending || !archives.includes(archive)}
            onClick={() =>
              run("tools/call", { name: "fleet_overview", arguments: { archive, attention_only: true } })
            }
          >
            <Play size={13} />
            {w.mcpCall} fleet_overview
          </button>
        </div>
      )}
      {output?.kind === "running" && <p role="status">{w.mcpRunning}</p>}
      {output && output.kind !== "running" && (
        <pre className="mcp-playground-out" role={output.kind === "error" ? "alert" : undefined}>
          {output.text}
        </pre>
      )}
    </div>
  );
}
