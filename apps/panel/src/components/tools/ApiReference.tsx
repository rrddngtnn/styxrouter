import { useState } from "react";
import { ChevronDown, Copy, Search } from "lucide-react";
import { toast } from "sonner";
import { useTranslator } from "../../lib/useTranslator.ts";

const endpoints = [
  { method: "POST", path: "/v1/chat/completions", protocol: "OpenAI Chat Completions (SSE & JSON)",
    clients: "Antigravity Desktop, Antigravity CLI (agy), Hermes Agent, OpenCode, Aider, Cursor, Cline, Roo Code, Continue, Factory Droid, Goose" },
  { method: "POST", path: "/v1/responses", protocol: "OpenAI Responses API (Stateful & Reasoning)",
    clients: "Codex Desktop, Codex CLI, OpenAI SDK" },
  { method: "POST", path: "/v1/messages", protocol: "Anthropic Messages API (with Thinking blocks)",
    clients: "Claude Desktop, Claude Code, Anthropic Python/TS SDK" },
  { method: "GET", path: "/v1/models", protocol: "Model Discovery Catalog",
    clients: "Claude Desktop, Antigravity Desktop, Antigravity CLI (agy), OpenAI SDK" },
  { method: "GET", path: "/v1/codex/models", protocol: "Codex model catalog",
    clients: "Codex Desktop, Codex CLI" },
  { method: "POST", path: "/v1/embeddings", protocol: "OpenAI Embeddings Wire",
    clients: "Codebase indexers (Continue, Roo Code, RAG pipelines)" },
];

export function ApiReference({ root }: { root: string }) {
  const tr = useTranslator();
  const [search, setSearch] = useState("");
  const matches = endpoints.filter(row =>
    `${row.method} ${row.path} ${tr(row.protocol)} ${tr(row.clients)}`.toLowerCase().includes(search.trim().toLowerCase()));
  async function copy(url: string) {
    try { await navigator.clipboard.writeText(url); toast.success(tr("Copied")); }
    catch { toast.error(tr("Clipboard unavailable")); }
  }
  return <section className="tools-reference" aria-label={tr("StyxRouter wire protocol endpoints")}>
    <label className="tools-field tools-search"><Search size={16} aria-hidden="true" />
      <input type="search" aria-label={tr("Search endpoints")} placeholder={tr("Search endpoints or clients")}
        value={search} onChange={e => setSearch(e.target.value)} />
    </label>
    {matches.length === 0 && <p className="muted" role="status">{tr("No matches. Try another search.")}</p>}
    {matches.map(({ method, path, clients, protocol }) => <details key={path} name="tools-endpoint">
      <summary><span className="tools-method" data-method={method}>{method}</span>
        <strong>{path}</strong><span className="muted">{tr(protocol)}</span><ChevronDown size={16} aria-hidden="true" />
      </summary>
      <div className="tools-endpoint-detail">
        <div className="row-actions"><code>{root}{path}</code>
          <button type="button" className="btn-ghost" onClick={() => void copy(root + path)}>
            <Copy size={14} aria-hidden="true" />{tr("Copy URL")}
          </button>
        </div>
        <code>Authorization: Bearer &lt;key&gt;</code>
        {path === "/v1/messages" && <code>anthropic-version: 2023-06-01</code>}
        <span className="muted">{tr(clients)}</span>
      </div>
    </details>)}
  </section>;
}
