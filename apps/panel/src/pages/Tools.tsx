import { modelLookup } from "../lib/modelLookup.ts";
import { ModelName } from "../components/ModelName.tsx";
import { useConfirmation } from "../components/ConfirmationDialog";
import { useTranslator } from "../lib/useTranslator.ts";
import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { BookOpen, Bot, Braces, ChevronDown, CodeXml, Globe, KeyRound, Monitor, Network, Play, SlidersHorizontal, Terminal, type LucideIcon } from "lucide-react";
import { toast } from "sonner";
import { api } from "../lib/api.ts";
import { SecretBanner, useAction } from "../lib/actions.tsx";
import { ModelPicker, type CatalogOption } from "../components/ModelPicker.tsx";
import { PanelSelect } from "../components/PanelSelect.tsx";
import { PanelSearchSelect } from "../components/PanelSearchSelect.tsx";
import { RecipeViewer, WorkspaceTabs, type Recipe } from "../components/tools/RecipeViewer.tsx";
import { ApiReference } from "../components/tools/ApiReference.tsx";
import { useFilterQuery } from "../lib/filter-query.ts";
import { useFetch } from "../lib/useFetch.ts";
import { cliSnippet, desktopSnippets } from "../lib/antigravityGateway.ts";
import { claudeDesktopDefaultModel, claudeDesktopHeaders, claudeDesktopModelEntries, claudeDesktopSnippets, type ClaudeCredential } from "../lib/claudeDesktop.ts";
import { isChatModel, normalizeRouterBase, shellQuote, type DesktopPicker, type PickerDraft } from "../lib/clientConfig.ts";
import "./tools.css";

export { SnippetCard } from "../components/tools/RecipeViewer.tsx";

export type ToolId =
  | "claude-code"
  | "claude-desktop"
  | "codex"
  | "codex-desktop"
  | "antigravity-desktop"
  | "antigravity-cli"
  | "opencode"
  | "aider"
  | "ide"
  | "python"
  | "curl";

export type ExtraToolId = "hermes-agent" | "factory-droid" | "goose";
export type AnyToolId = ToolId | ExtraToolId;
export type TunnelModeId = "local" | "ssh" | "cloudflared" | "tailscale" | "caddy";

interface ToolSpec<T extends string = ToolId> {
  id: T;
  name: string;
  badge: string;
  summary: string;
  icon: LucideIcon;
  aliases?: string;
}

export const TOOLS: ToolSpec<ToolId>[] = [
  {
    id: "claude-code",
    name: "Claude Code",
    icon: Terminal,
    badge: "Anthropic Messages",
    summary: "Point Anthropic's official CLI at StyxRouter's /v1/messages endpoint.",
  },
  {
    id: "claude-desktop",
    name: "Claude Desktop",
    aliases: "Anthropic 3P Claude App Cowork Gateway Third-Party Inference",
    icon: Monitor,
    badge: "Anthropic Messages",
    summary: "Enable Developer Mode in Help → Troubleshooting. Then open Developer → Configure Third-Party Inference → Import configuration.",
  },
  {
    id: "codex",
    name: "Codex CLI",
    icon: Terminal,
    badge: "OpenAI Responses",
    summary: "Configure ~/.codex/config.toml to route through StyxRouter's /v1/responses wire API.",
  },
  {
    id: "codex-desktop",
    name: "Codex Desktop",
    aliases: "ChatGPT Desktop OpenAI",
    icon: Monitor,
    badge: "OpenAI Responses",
    summary: "Set STYX_API_KEY for the app, restart it, then open a new Codex chat.",
  },
  {
    id: "antigravity-desktop",
    name: "Antigravity Desktop",
    aliases: "agy app Google",
    icon: Monitor,
    badge: "Gateway",
    summary: "Quit Antigravity fully. The launcher uses StyxRouter instead of Google sign-in for this session.",
  },
  {
    id: "antigravity-cli",
    name: "Antigravity CLI",
    icon: Terminal,
    aliases: "agy CLI Google OpenAI",
    badge: "OpenAI-compatible",
    summary: "Set STYX_API_KEY in your shell, run the command, then choose a model with /model.",
  },
  {
    id: "opencode",
    name: "OpenCode",
    icon: Terminal,
    badge: "OpenAI SDK",
    summary: "Drop an opencode.json provider block into your project or global config.",
  },
  {
    id: "aider",
    name: "Aider",
    icon: Terminal,
    badge: "CLI Flags",
    summary: "Launch Aider with OpenAI-compatible base URL and model flags.",
  },
  {
    id: "ide",
    name: "Cursor / Cline / Roo",
    aliases: "Continue Kilo Code",
    icon: CodeXml,
    badge: "IDE Extensions",
    summary: "Connection parameters for Cursor, Cline, Roo Code, Continue, and Kilo Code.",
  },
  {
    id: "python",
    name: "OpenAI Python / TS SDK",
    aliases: "TypeScript Bun",
    icon: Braces,
    badge: "SDK Client",
    summary: "Standard OpenAI client configuration in Python and TypeScript.",
  },
  {
    id: "curl",
    name: "cURL Smoke Test",
    icon: Globe,
    badge: "HTTP Probe",
    summary: "Verify authentication and end-to-end model dispatch from any terminal.",
  },
];

export const EXTRA_TOOLS: ToolSpec<ExtraToolId>[] = [
  {
    id: "hermes-agent",
    name: "Hermes Agent",
    icon: Bot,
    badge: "Autonomous Agent",
    summary: "Use the active Hermes profile and supply STYX_API_KEY in its environment.",
  },
  {
    id: "factory-droid",
    name: "Factory Droid",
    icon: Bot,
    badge: "BYOK Agent",
    summary: "Merge the custom model into Droid settings and select it with /model.",
  },
  {
    id: "goose",
    name: "Goose",
    icon: Bot,
    badge: "Agent Harness",
    summary: "Start a Goose session with the OpenAI-compatible gateway.",
  },
];

export const ALL_TOOLS: ToolSpec<AnyToolId>[] = [...TOOLS, ...EXTRA_TOOLS];

export interface TunnelModeSpec {
  id: TunnelModeId;
  name: string;
  badge: string;
  summary: string;
  recommendedBase: (port: string, host: string) => string;
}

export const TUNNEL_MODES: TunnelModeSpec[] = [
  {
    id: "local",
    name: "Local Loopback",
    badge: "Same Machine",
    summary: "Harness and StyxRouter run on the same workstation or server (zero network hops).",
    recommendedBase: (port) => `http://127.0.0.1:${port}`,
  },
  {
    id: "ssh",
    name: "SSH Port-Forward Tunnel",
    badge: "VPS → Laptop",
    summary: "Keep StyxRouter bound to 127.0.0.1 on your VPS and forward the port securely over SSH to your local machine.",
    recommendedBase: (port) => `http://127.0.0.1:${port}`,
  },
  {
    id: "cloudflared",
    name: "Cloudflare Tunnel (cloudflared)",
    badge: "Public HTTPS",
    summary: "Public HTTPS via a named tunnel. Quick Tunnels do not support SSE streaming.",
    recommendedBase: (_port, host) => `https://${host}`,
  },
  {
    id: "tailscale",
    name: "Tailscale Mesh / Serve",
    badge: "Private WireGuard",
    summary: "Private Serve and public Funnel are different exposure modes. Use the actual tailnet HTTPS URL.",
    recommendedBase: (_port, host) => `https://${host}`,
  },
  {
    id: "caddy",
    name: "Caddy / Nginx Reverse Proxy",
    badge: "Production TLS",
    summary: "Serve StyxRouter on a custom HTTPS domain with unbuffered SSE streaming for long reasoning traces.",
    recommendedBase: (_port, host) => `https://${host}`,
  },
];

export { normalizeRouterBase };
const literal = (value: string) => JSON.stringify(value);

function isCodex(tool: AnyToolId) {
  return tool === "codex" || tool === "codex-desktop";
}

export function buildSnippets(
  tool: AnyToolId,
  base: string,
  key: string,
  model: string,
  picker: DesktopPicker = { mode: "discover" },
  catalog: CatalogOption[] = [],
  claudeCredential: ClaudeCredential = "static",
): Recipe[] {
  if (tool === "claude-desktop") return claudeDesktopSnippets(base, model, picker, catalog, claudeCredential);
  if (tool === "antigravity-cli") return [cliSnippet(base, key, model)];
  if (tool === "antigravity-desktop") return desktopSnippets(base, model, picker, catalog);
  base = normalizeRouterBase(base);
  switch (tool) {
    case "claude-code":
      return [
        {
          title: "Shell environment & launch", tab: "Terminal",
          file: "bash / zsh",
          body: `export ANTHROPIC_BASE_URL=${shellQuote(base)}\nexport ANTHROPIC_AUTH_TOKEN=${shellQuote(key)}\nexport ANTHROPIC_MODEL=${shellQuote(model)}\nclaude`,
        },
        {
          title: "Persistent settings (never type export again)", tab: "Settings file",
          file: "~/.claude/settings.json",
          body: JSON.stringify(
            {
              env: {
                ANTHROPIC_BASE_URL: base,
                ANTHROPIC_AUTH_TOKEN: key,
                ANTHROPIC_MODEL: model,
                ANTHROPIC_DEFAULT_HAIKU_MODEL: model,
                CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
              },
            },
            null,
            2,
          ),
        },
      ];
    case "codex":
    case "codex-desktop":
      return [
        {
          title: "Provider configuration", tab: "1 · config.toml",
          file: "~/.codex/config.toml",
          body: `model = ${literal(model)}\nmodel_provider = "styx"\n\n[model_providers.styx]\nname = "StyxRouter"\nbase_url = ${literal(base + "/v1")}\nmodel_catalog_url = ${literal(base + "/v1/codex/models")}\nenv_key = "STYX_API_KEY"\nwire_api = "responses"`,
        },
        tool === "codex-desktop" ? {
          title: "Desktop environment", tab: "2 · .env",
          file: "~/.codex/.env",
          // Do not interpolate arbitrary text, quotes or extra assignments into a dotenv file.
          body: `STYX_API_KEY=${/^[A-Za-z0-9_.+/=-]+$/.test(key) ? key : "YOUR_STYX_KEY"}`,
        } : {
          title: "Export key & launch", tab: "2 · Terminal",
          file: "bash / zsh",
          body: `export STYX_API_KEY=${shellQuote(key)}\ncodex`,
        },
      ];
    case "opencode":
      return [
        {
          title: "Project or global config",
          file: "opencode.json",
          body: JSON.stringify(
            {
              $schema: "https://opencode.ai/config.json",
              provider: {
                styx: {
                  npm: "@ai-sdk/openai-compatible",
                  name: "StyxRouter",
                  options: { baseURL: `${base}/v1`, apiKey: key },
                  models: { [model]: {} },
                },
              },
              model: `styx/${model}`,
            },
            null,
            2,
          ),
        },
      ];
    case "hermes-agent":
      return [
        {
          title: "Hermes Agent configuration", tab: "config.yaml",
          file: "~/.hermes/config.yaml",
          body: `model:\n  provider: custom\n  default: ${literal(model)}\n  base_url: "${base}/v1"\n  key_env: STYX_API_KEY`,
        },
        {
          title: "Apply settings to the active Hermes profile & launch", tab: "Terminal",
          file: "bash / zsh",
          body: `# Merge settings; do not replace an existing config.\n# These commands use the active HERMES_HOME/profile.\nexport STYX_API_KEY=${shellQuote(key)}\nhermes config set model.provider custom\nhermes config set model.default ${shellQuote(model)}\nhermes config set model.base_url ${shellQuote(base + "/v1")}\nhermes config set model.key_env STYX_API_KEY\nhermes`,
        },
      ];
    case "factory-droid":
      return [
        {
          title: "Factory Droid BYOK configuration", tab: "1 · settings.json",
          file: "~/.factory/settings.json",
          body: JSON.stringify(
            {
              customModels: [
                {
                  displayName: `Styx (${model})`,
                  model,
                  baseUrl: `${base}/v1`,
                  apiKey: "${STYX_API_KEY}",
                  provider: "generic-chat-completion-api",
                },
              ],
            },
            null,
            2,
          ),
        },
        { title: "Export key; launch and select the custom model with /model", tab: "2 · Terminal", file: "bash / zsh", body: `export STYX_API_KEY=${shellQuote(key)}\ndroid` },
      ];
    case "goose": {
      const url = new URL(base);
      return [{
        title: "Block Goose OpenAI-compatible environment", file: "bash / zsh",
        body: `export GOOSE_PROVIDER='openai'\nexport OPENAI_HOST=${shellQuote(url.origin)}\nexport OPENAI_BASE_PATH=${shellQuote(url.pathname.replace(/^\//, "").replace(/\/$/, "") + (url.pathname === "/" ? "" : "/") + "v1/chat/completions")}\nexport OPENAI_API_KEY=${shellQuote(key)}\nexport GOOSE_MODEL=${shellQuote(model)}\ngoose session`,
      }];
    }
    case "python":
      return [
        {
          title: "OpenAI Python SDK", tab: "Python",
          file: "main.py",
          body: `from openai import OpenAI\n\nclient = OpenAI(\n    base_url="${base}/v1",\n    api_key=${literal(key)},\n)\n\nresp = client.chat.completions.create(\n    model=${literal(model)},\n    messages=[{"role": "user", "content": "Hello!"}],\n)\nprint(resp.choices[0].message.content)`,
        },
        {
          title: "OpenAI TypeScript / Bun SDK", tab: "TypeScript",
          file: "index.ts",
          body: `import OpenAI from "openai";\n\nconst client = new OpenAI({\n  baseURL: "${base}/v1",\n  apiKey: ${literal(key)},\n});\n\nconst res = await client.chat.completions.create({\n  model: ${literal(model)},\n  messages: [{ role: "user", content: "Hello!" }],\n});\nconsole.log(res.choices[0]?.message?.content);`,
        },
      ];
    case "aider":
      return [
        {
          title: "Launch command", tab: "Terminal",
          file: "bash / zsh",
          body: `aider \\\n  --openai-api-base ${shellQuote(base + "/v1")} \\\n  --openai-api-key ${shellQuote(key)} \\\n  --model ${shellQuote("openai/" + model)}`,
        },
        {
          title: "Persistent Aider config", tab: "Settings file",
          file: "~/.aider.conf.yml",
          body: `openai-api-base: ${literal(base + "/v1")}\nopenai-api-key: ${literal(key)}\nmodel: ${literal("openai/" + model)}\nauto-commits: false`,
        },
      ];
    case "ide":
      return [
        {
          title: "Extension settings (Cline / Roo Code / Cursor / Continue)", tab: "Settings",
          file: "OpenAI-Compatible Provider",
          body: `API Provider   : OpenAI Compatible\nBase URL       : ${base}/v1\nAPI Key        : ${key}\nModel ID       : ${model}`,
        },
        {
          title: "Cursor IDE Cloud-Relay Note", tab: "Cursor relay",
          file: "Cursor Override Base URL",
          body: `# IMPORTANT: Cursor routes OpenAI-Compatible requests through Cursor's cloud servers.\n# Therefore, Cursor CANNOT reach http://127.0.0.1 or a local SSH forward.\n# Use a reviewed public HTTPS endpoint: a named Cloudflare Tunnel (not a Quick Tunnel),\n# Tailscale Funnel, or a TLS reverse proxy. Protect admin routes before exposure.\n# Private Tailscale Serve is not reachable by a public cloud relay.`,
        },
      ];
    case "curl":
      return [
        ["Chat completions probe", "chat/completions", { model, messages: [{ role: "user", content: "Reply with ok." }], max_tokens: 16 }],
        ["Anthropic Messages probe (Claude Code wire)", "messages", { model, messages: [{ role: "user", content: "Reply with ok." }], max_tokens: 32 }],
        ["OpenAI Responses probe (Codex wire)", "responses", { model, input: "Reply with ok." }],
      ].map(([title, path, payload]) => ({
        title: String(title), tab: path === "chat/completions" ? "Chat" : path === "messages" ? "Messages" : "Responses", file: "bash / zsh",
        body: `curl --fail-with-body -sS ${shellQuote(`${base}/v1/${path}`)} -H ${shellQuote(`Authorization: Bearer ${key}`)} -H 'Content-Type: application/json' ${path === "messages" ? "-H 'anthropic-version: 2023-06-01' " : ""}--data-raw ${shellQuote(JSON.stringify(payload, null, 2))}`,
      }));
  }
}

export function buildTunnelSnippets(
  mode: TunnelModeId,
  localPort: string,
  publicHost: string,
  sshTarget: string,
  options?: { sshPort: string; remotePort: string },
): Recipe[] {
  const port = localPort.trim() || "20128";
  const host = publicHost.trim() || "styx.example.com";
  const ssh = sshTarget.trim() || "user@your-vps-ip";
  const sshPort = options?.sshPort ?? "22";
  const remotePort = options?.remotePort ?? port;
  for (const value of [sshPort, remotePort]) {
    if (!/^\d+$/.test(value) || Number(value) < 1 || Number(value) > 65535) throw new Error("Port must be an integer from 1 to 65535.");
  }
  if (!/^\d+$/.test(port) || Number(port) < 1 || Number(port) > 65535) throw new Error("Port must be an integer from 1 to 65535.");
  const hostname = /^(?=.{1,253}$)[a-zA-Z0-9](?:[a-zA-Z0-9.-]*[a-zA-Z0-9])?$/;
  if (["cloudflared", "tailscale", "caddy"].includes(mode) && (!hostname.test(host) || host.split(".").some(label => !label || label.length > 63 || label.startsWith("-") || label.endsWith("-")))) throw new Error("Enter a DNS hostname only (no scheme, port, or path).");
  if (mode === "ssh" && !/^(?:[a-zA-Z0-9_][a-zA-Z0-9_.-]*@)?[a-zA-Z0-9][a-zA-Z0-9.-]*$/.test(ssh)) throw new Error("SSH target must be [user@]hostname; configure IPv6 or advanced options in SSH config.");

  switch (mode) {
    case "local":
      return [
        {
          title: "Verify local listener & health", tab: "Health check",
          file: "bash / zsh",
          body: `curl -sS http://127.0.0.1:${port}/api/health\n# Harnesses on this machine connect directly to: http://127.0.0.1:${port}`,
        },
        {
          title: "Confirm loopback binding before network exposure", tab: "Checklist",
          file: "operator checklist",
          body: `# Confirm the actual StyxRouter listener is bound to 127.0.0.1:${port}.\n# Check your launcher and deployment configuration; do not assume HOST is honored.\n# Inspect listeners with: ss -ltn\n# Do not expose admin routes or disable authentication to make a tunnel work.`,
        },
      ];
    case "ssh":
      return [
        {
          title: "Foreground SSH local port-forward (run on your laptop; Ctrl-C to stop)", tab: "Terminal",
          file: "bash / zsh",
          body: `ssh -N ${options ? `-p ${sshPort} ` : ""}-o ExitOnForwardFailure=yes -o ServerAliveInterval=30 -L 127.0.0.1:${port}:127.0.0.1:${remotePort} ${ssh}\n\n# Now point local Claude Code / Codex / OpenCode at:\n# http://127.0.0.1:${port}`,
        },
        {
          title: "Persistent SSH config profile", tab: "SSH config",
          file: "~/.ssh/config",
          body: `Host styx-tunnel\n  HostName ${ssh.includes("@") ? ssh.split("@")[1] : ssh}\n${ssh.includes("@") ? `  User ${ssh.split("@")[0]}\n` : ""}  ExitOnForwardFailure yes\n${options ? `  Port ${sshPort}\n` : ""}  LocalForward 127.0.0.1:${port} 127.0.0.1:${remotePort}\n  ServerAliveInterval 30\n  ServerAliveCountMax 3\n\n# Connect with: ssh -N styx-tunnel (Ctrl-C to stop)`,
        },
      ];
    case "cloudflared":
      return [
        {
          title: "Quick Tunnel: non-streaming development only", tab: "Quick Tunnel",
          file: "bash / zsh",
          body: `# WARNING: Quick Tunnels do not support SSE; do not use for streaming agents.\n# PUBLIC: authenticate API traffic and protect the admin panel first.\ncloudflared tunnel --url http://127.0.0.1:${port}\n# Copy the generated https://*.trycloudflare.com URL into the client's Router base URL.`,
        },
        {
          title: "Named persistent Cloudflare Tunnel config", tab: "Named Tunnel",
          file: "~/.cloudflared/config.yml",
          body: `# Prerequisites: Cloudflare-managed DNS, an already-created named tunnel,\n# and its actual UUID/credentials path (replace placeholders; never copy secrets).\n# PUBLIC: protect admin routes; API-key auth alone does not hide the panel.\ntunnel: TUNNEL_UUID\ncredentials-file: /absolute/path/to/TUNNEL_UUID.json\n\ningress:\n  - hostname: ${host}\n    service: http://127.0.0.1:${port}\n  - service: http_status:404\n\n# After saving and replacing placeholders, operator commands:\n# cloudflared tunnel ingress validate\n# cloudflared tunnel route dns TUNNEL_UUID ${host}\n# cloudflared tunnel run TUNNEL_UUID\n# DNS routing is a write; review before running.`,
        },
      ];
    case "tailscale":
      return [
        {
          title: "Tailscale Serve (private HTTPS inside your tailnet)", tab: "Serve · Private",
          file: "bash / zsh",
          body: `# Requires an authenticated node, MagicDNS and tailnet HTTPS certificates.\n# Private to permitted tailnet clients; not reachable by a public cloud relay.\ntailscale serve --bg http://127.0.0.1:${port}\ntailscale serve status\n# Use the actual *.ts.net URL reported by status, not an arbitrary custom domain.\n# Stop with: tailscale serve --https=443 off`,
        },
        {
          title: "Tailscale Funnel (public HTTPS for Cursor cloud relay / webhooks)", tab: "Funnel · Public",
          file: "bash / zsh",
          body: `# PUBLIC internet exposure, NOT private Serve. Requires HTTPS, MagicDNS,\n# Funnel policy permission and a supported Tailscale client.\n# Protect admin routes and require scoped API keys before enabling.\ntailscale funnel --bg http://127.0.0.1:${port}\ntailscale funnel status\n# Use the actual *.ts.net URL shown; stop with: tailscale funnel --https=443 off`,
        },
      ];
    case "caddy":
      return [
        {
          title: "Caddyfile with unbuffered SSE streaming", tab: "Caddy",
          file: "/etc/caddy/Caddyfile",
          body: `# Requires DNS A/AAAA pointing to this host and reachable ports 80/443\n# for default automatic HTTPS. Protect admin routes before public exposure.\n# Validate before applying: caddy validate --config /etc/caddy/Caddyfile\n${host} {\n  reverse_proxy 127.0.0.1:${port} {\n    flush_interval -1\n    transport http {\n      read_timeout 600s\n      write_timeout 600s\n    }\n  }\n}`,
        },
        {
          title: "Nginx TLS reverse proxy with proxy_buffering off", tab: "Nginx",
          file: "/etc/nginx/conf.d/styxrouter.conf",
          body: `# First provision a trusted certificate and renewal process for this hostname.\n# Replace these certificate paths; restrict private-key permissions.\n# Protect admin routes before exposure. Validate before applying: nginx -t\nserver {\n  listen 443 ssl;\n  server_name ${host};\n  ssl_certificate /absolute/path/to/fullchain.pem;\n  ssl_certificate_key /absolute/path/to/privkey.pem;\n\n  location / {\n    proxy_pass http://127.0.0.1:${port};\n    proxy_http_version 1.1;\n    proxy_set_header Host $host;\n    proxy_set_header X-Real-IP $remote_addr;\n    proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;\n    proxy_set_header X-Forwarded-Proto $scheme;\n    proxy_buffering off;\n    proxy_cache off;\n    proxy_read_timeout 600s;\n  }\n}`,
        },
      ];
  }
}

const modes = [
  { id: "harnesses", label: "Clients", icon: Terminal },
  { id: "tunnels", label: "Network", icon: Network },
  { id: "endpoints", label: "API reference", icon: BookOpen },
] as const;
const toolQuery = {
  tab: modes.map(m => m.id),
  client: ALL_TOOLS.map(t => t.id),
  tunnel: TUNNEL_MODES.map(t => t.id),
  example: ["0", "1", "2"],
};

/** On narrow screens keep the preview in reach and expose invalid fields for correction. */
function SettingsPanel({ label, icon: Icon, required, children, result }: {
  label: string; icon: LucideIcon; required: boolean; children: ReactNode; result?: ReactNode;
}) {
  const fields = useId();
  const [expanded, setExpanded] = useState(false);
  const open = required || expanded;
  return <section className="tools-settings" aria-label={label}>
    <h2><Icon size={16} aria-hidden="true" />{label}</h2>
    <button type="button" className="tools-settings-toggle" aria-expanded={open} aria-controls={fields}
      disabled={required} onClick={() => setExpanded(!expanded)}>
      <Icon size={16} aria-hidden="true" />{label}<ChevronDown size={16} aria-hidden="true" />
    </button>
    <div id={fields} className="tools-settings-fields" data-open={open} onFocus={() => setExpanded(true)}>
      {children}
    </div>
    {result}
  </section>;
}

export function Tools() {
  const tr = useTranslator();
  const { values, commit } = useFilterQuery(toolQuery, { tab: "harnesses", client: "claude-code", tunnel: "ssh", example: "0" });
  const workspaceTab = values.tab;
  const activeSpec = ALL_TOOLS.find(t => t.id === values.client) ?? ALL_TOOLS[0];
  const activeTunnel = TUNNEL_MODES.find(t => t.id === values.tunnel)!;
  const tool = activeSpec.id;
  const tunnelMode = activeTunnel.id;
  const antigravity = tool === "antigravity-desktop";
  const claude = tool === "claude-desktop";
  const desktop = antigravity || claude;
  const agy = tool === "antigravity-cli";
  const [base, setBase] = useState(() => location.origin);
  const [key, setKey] = useState("");
  const sharedModel = useState("");
  const claudeModel = useState("");
  const [model, setModel] = claude ? claudeModel : sharedModel;
  const [claudeCredential, setClaudeCredential] = useState<ClaudeCredential>("static");
  const claudePicker = useState<PickerDraft>({ mode: "discover", additional: "" });
  const agyPicker = useState<PickerDraft>({ mode: "discover", additional: "" });
  const [{ mode: pickerMode, additional }, setPicker] = claude ? claudePicker : agyPicker;
  const pickerLabel = tr(claude ? "Claude Desktop model picker" : "Antigravity model picker");
  const picker: DesktopPicker = pickerMode === "pin" ? { mode: "pin", additional } : { mode: "discover" };
  const [localPort, setLocalPort] = useState("20128");
  const [publicHost, setPublicHost] = useState(() =>
    location.hostname && location.hostname !== "127.0.0.1" && location.hostname !== "localhost"
      ? location.hostname
      : "styx.yourdomain.com",
  );
  const [sshTarget, setSshTarget] = useState("user@your-vps-ip");
  const [sshPort, setSshPort] = useState("22");
  const [remotePort, setRemotePort] = useState("");
  const [fresh, setFresh] = useState<{ title: string; key: string } | null>(null);
  const [probing, setProbing] = useState(false);
  const [probeResult, setProbeResult] = useState<{
    ok: boolean;
    status: number;
    latencyMs: number;
    reply: string;
  } | null>(null);

  const models = useFetch<{ data?: CatalogOption[] }>("/v1/models?configuredOnly=true&prefix=canonical");
  const allModels = models.status === "ok" ? models.data.data ?? [] : [];
  const catalog = desktop || agy || isCodex(tool) ? allModels.filter(isChatModel) : allModels;
  const defaultModel = claude ? claudeDesktopDefaultModel(catalog) :
    catalog.find((m) => m.owned_by && m.owned_by !== "combo")?.id ??
    catalog[0]?.id ?? "";

  const { busy, error, run, confirmationDialog } = useAction();
  const confirmation = useConfirmation();
  const probe = useRef<AbortController | null>(null);
  const reviewing = useRef(false);
  const intent = useRef(0);
  const [keyUncertain, setKeyUncertain] = useState(false);
  useEffect(() => { setFresh(null); }, [tool, workspaceTab]);
  useEffect(() => {
    intent.current++;
    setProbing(false);
    setProbeResult(null);
    return () => { intent.current++; probe.current?.abort(); probe.current = null; };
  }, [base, key, model, tool, workspaceTab, defaultModel, pickerMode, additional, claudeCredential]);
  useEffect(() => {
    const hide = () => { if (document.hidden) setFresh(null); };
    document.addEventListener("visibilitychange", hide);
    return () => document.removeEventListener("visibilitychange", hide);
  }, []);

  const shownKey = key.trim();
  const hasRealKey = !!shownKey && shownKey !== "YOUR_STYX_KEY";
  const shownModel = model.trim() || defaultModel;
  let probeModel = shownModel;
  let probeModelError = "";
  if (claude && shownModel) {
    try {
      // The discovery target is only a probe; use the same wire name as a pin.
      probeModel = claudeDesktopModelEntries(shownModel, { mode: "pin", additional: "" }, allModels)[0].name;
    } catch (e) {
      probeModel = "";
      probeModelError = e instanceof Error ? e.message : "Invalid Desktop routing ID.";
    }
  }
  const lookup = modelLookup(new Map(catalog.flatMap(m => m.name ? [[m.id, m.name] as const] : [])));
  const describe = (id: string) => {
    const name = lookup(id);
    return name && name !== id ? `${name} (${id})` : id;
  };

  async function makeKey() {
    if (keyUncertain) return;
    const name = activeSpec.name.slice(0, 40);
    const version = intent.current;
    const made = await run("key", async () => {
      if (intent.current !== version) return;
      try {
        const result = await api.post<{ key: string; name: string }>("/api/keys", { name });
        await api.get("/api/keys");
        return result;
      } catch {
        setKeyUncertain(true);
        throw new Error(tr("Outcome unknown; reload Client API Keys to reconcile before creating another key."));
      }
    }, { title: tr("Create client API key?"), description: tr("Creates a credential for this client. Save it securely."), resource: name, action: tr("Create key"), danger: true });
    if (made && intent.current === version && !document.hidden) {
      setKey(made.key);
      setFresh({ title: tr("New client API key"), key: made.key });
    }
  }

  async function runLiveProbe() {
    if (probe.current || reviewing.current || !hasRealKey || !probeModel || snippetError) return;
    const responses = isCodex(tool);
    const messages = claude || tool === "claude-code";
    const target = `${root}/v1/${responses ? "responses" : messages ? "messages" : "chat/completions"}`;
    const version = intent.current;
    reviewing.current = true;
    const accepted = await confirmation.confirm({
      title: tr("Send real router request?"),
      description: tr("Usage may incur real charges. This does not certify the native client."),
      resource: `POST ${target} · ${describe(shownModel)}`,
      action: tr("Send request"), danger: true,
    });
    reviewing.current = false;
    if (!accepted || version !== intent.current) return;
    const controller = new AbortController();
    probe.current = controller;
    setProbing(true);
    setProbeResult(null);
    const started = performance.now();
    const redact = (value: unknown) => String(value).split(shownKey).join("[REDACTED]").slice(0, 2000);
    try {
      const res = await fetch(target, {
        method: "POST", redirect: "error", signal: controller.signal,
        headers: {
          Authorization: `Bearer ${shownKey}`, "Content-Type": "application/json",
          ...(messages && { "anthropic-version": "2023-06-01" }),
          ...(claude && claudeDesktopHeaders),
        },
        body: JSON.stringify(responses
          ? { model: probeModel, input: "Reply with the word ok.", max_output_tokens: 16, stream: false }
          : messages ? { model: probeModel, messages: [{ role: "user", content: "Reply with the word ok." }], max_tokens: 32, stream: false }
          : { model: probeModel, messages: [{ role: "user", content: "Reply with the word ok." }], max_tokens: 16 }),
      });
      const payload = await res.json().catch(() => null);
      if (probe.current !== controller) return;
      const text = responses ? payload?.output_text ?? payload?.output?.find?.((item: { type: string }) => item?.type === "message")?.content?.[0]?.text
        : messages ? payload?.content?.find?.((block: { type: string; text?: string }) => block?.type === "text" && typeof block.text === "string" && block.text.trim())?.text
        : payload?.choices?.[0]?.message?.content;
      const ok = res.ok && !payload?.error && typeof text === "string" && !!text.trim() &&
        (!messages || (payload.type === "message" && payload.role === "assistant"));
      const reply = redact(ok ? text : payload?.error?.message ?? (res.ok ? tr("(empty response)") : res.statusText));
      setProbeResult({ ok, status: res.status, latencyMs: Math.round(performance.now() - started), reply });
    } catch {
      if (probe.current === controller) setProbeResult({ ok: false, status: 0, latencyMs: Math.round(performance.now() - started), reply: tr("Request failed; outcome unknown. No automatic retry.") });
    } finally {
      if (probe.current === controller) { probe.current = null; setProbing(false); }
    }
  }

  // Invalid intermediate input must not crash the page while the user edits.
  let snippets: Recipe[] = [];
  let secretSnippets: Recipe[] = [];
  let tunnelSnippets: Recipe[] = [];
  let root = "";
  let snippetError = "";
  let tunnelError = "";
  try {
    root = normalizeRouterBase(base);
    if (workspaceTab === "harnesses") {
      // Let agy discover its own default, even when the panel has a suggested model.
      const target = agy ? model.trim() : desktop ? shownModel : shownModel || "provider/model-id";
      snippets = buildSnippets(tool, base, "YOUR_STYX_KEY", target, picker, allModels, claudeCredential);
      if (hasRealKey && !desktop) secretSnippets = buildSnippets(tool, base, shownKey, target);
    }
  }
  catch (e) { snippetError = e instanceof Error ? e.message : "Invalid connection settings."; }
  try {
    if (workspaceTab === "tunnels") tunnelSnippets = buildTunnelSnippets(tunnelMode, localPort, publicHost, sshTarget,
      tunnelMode === "ssh" ? { sshPort: sshPort.trim(), remotePort: remotePort.trim() || localPort.trim() || "20128" } : undefined);
  }
  catch (e) { tunnelError = e instanceof Error ? e.message : "Invalid tunnel settings."; }

  const example = Number(values.example);
  const chooseExample = (next: string) => commit({ example: next });
  const selectTab = (tab: string) => commit({ tab, example: "0" });
  const recommended = activeTunnel.recommendedBase(localPort.trim() || "20128", publicHost.trim() || "styx.example.com");
  const baseField = <label className="tools-field">
    <span>{tr("Router base URL")}</span>
    <input type="text" autoComplete="off" spellCheck={false} value={base} aria-invalid={!root}
      placeholder="http://127.0.0.1:20128" onChange={e => setBase(e.target.value)} />
  </label>;
  return <div className="page tools-page">
    {confirmation.dialog}{confirmationDialog}
    <WorkspaceTabs className="tools-modes" heading={tr("Connect tools")} label={tr("Integration mode")}
      items={modes.map(m => ({ ...m, label: tr(m.label) }))} value={workspaceTab} onChange={selectTab}>
      {workspaceTab === "harnesses" && <>
        <div className="tools-choice">
          <PanelSearchSelect className="tools-client-trigger" label={tr("Client tools")} searchLabel={tr("Search clients")}
            choices={ALL_TOOLS} selected={activeSpec} onChange={client => commit({ client, example: "0" })} />
          <div className="tools-description"><span className="vendor-badge">{tr(activeSpec.badge)}</span>{tr(activeSpec.summary)}</div>
        </div>
        {fresh && <SecretBanner title={fresh.title} secret={fresh.key} onDismiss={() => setFresh(null)} />}
        <div className="tools-workspace">
          <SettingsPanel key="clients" label={tr("Connection settings")} icon={SlidersHorizontal}
            required={probing || !!snippetError || !!fresh}
            result={probeResult && <div className={`tools-probe-banner ${probeResult.ok ? "probe-ok" : "probe-bad"}`} role="status">
              <strong>{tr(probeResult.ok ? "Live dispatch succeeded" : "Live dispatch failed")}</strong>
              <div>{probeResult.status ? `HTTP ${probeResult.status}` : "NETWORK"} · {probeResult.latencyMs}ms</div>
              <ModelName id={shownModel} name={lookup(shownModel)} />
              <pre className="tools-probe-reply">{probeResult.reply}</pre>
              <button type="button" className="btn-ghost" onClick={() => setProbeResult(null)}>{tr("Dismiss")}</button>
            </div>}>
              {baseField}
              {claude && <label className="tools-field">
                {tr("Credential source")}
                <PanelSelect label={tr("Credential source")} value={claudeCredential}
                  onValueChange={source => {
                    setClaudeCredential(source === "keyring" ? "keyring" : "static");
                    if (example !== 0) chooseExample("0");
                  }} options={[
                    { value: "static", label: tr("Static API key") },
                    { value: "keyring", label: tr("Linux keyring") },
                  ]} />
              </label>}
              {desktop && <label className="tools-field">
                {pickerLabel}
                <PanelSelect label={pickerLabel} value={picker.mode}
                  onValueChange={mode => setPicker({ mode: mode === "pin" ? "pin" : "discover", additional })} options={[
                    { value: "discover", label: tr("Discover chat models at launch") },
                    { value: "pin", label: tr("Pin the target model and optional alternatives") },
                  ]} />
              </label>}
              <div className="tools-field">
                <ModelPicker label={tr(agy ? "Target model (optional)" : claude && picker.mode === "pin" ? "Default model" : "Target model")} value={model} onChange={setModel} catalog={catalog}
                  includeNoThink={claude} placeholder={agy ? tr("Choose in agy with /model") : defaultModel ? describe(defaultModel) : "provider/model-id"} />
                {desktop && picker.mode === "discover" && <small>{tr("The app loads /v1/models with its own key. Target model only affects Test connection.")}</small>}
                {probeModelError && picker.mode === "discover" && <small className="bad" role="alert">{tr(probeModelError)}</small>}
              </div>
              {desktop && picker.mode === "pin" && <label className="tools-field">
                {tr("Additional model IDs (one per line)")}
                <textarea rows={2} value={additional} placeholder="provider/model-id"
                  onChange={e => setPicker({ mode: "pin", additional: e.target.value })} />
                <small>{tr("The target model comes first. Use exact IDs allowed by the key.")}</small>
              </label>}
              <div className="tools-field">
                <label htmlFor="tools-key">{tr("Client API key")}</label>
                <div className="tools-key-input">
                  <input id="tools-key" type="password" autoComplete="off" placeholder={tr("Paste a key")} value={key}
                    onChange={e => { setFresh(null); setKey(e.target.value); }} />
                  <button type="button" className="btn-ghost" disabled={busy !== null || keyUncertain} onClick={makeKey}
                    aria-label={tr("Generate key for {0}", { 0: activeSpec.name })}>
                    <KeyRound size={15} aria-hidden="true" />{busy === "key" ? tr("Generating…") : tr("Generate")}
                  </button>
                </div>
                <small>{claude ? tr("Only used by Test connection. The JSON never includes your key.")
                  : antigravity ? tr("Only used by Test connection. The launcher asks for a key at startup.")
                  : agy ? tr("Copy snippet reads STYX_API_KEY. Copy with key puts the key in your shell history.")
                  : hasRealKey ? tr("Key supplied. Previews use a placeholder.") : tr("Previews use YOUR_STYX_KEY. Add a key to enable copying with credentials.")}</small>
              </div>
              {error && <p className="bad" role="alert">{error}</p>}
              <div className="row-actions tools-request-test">
                <button type="button" className="btn-add" disabled={probing || !hasRealKey || !probeModel || !!snippetError} onClick={runLiveProbe}>
                  <Play size={14} aria-hidden="true" />{probing ? tr("Testing…") : tr("Test connection")}
                </button>
                {probing && <button type="button" className="btn-ghost" onClick={() => {
                  probe.current?.abort(); probe.current = null; setProbing(false);
                }}>{tr("Cancel request")}</button>}
              </div>
          </SettingsPanel>
          <section className="tools-output" aria-label={tr("Configuration preview")}>
            {snippetError ? <p className="bad" role="alert">{tr(snippetError)}</p> :
              <RecipeViewer key={tool} recipes={snippets} withKey={secretSnippets} index={example} onChange={chooseExample}>
                {agy && <div className="tools-note">{tr("On managed devices, check the gateway URL with your administrator before using a key.")}</div>}
                {claude && <div className="tools-note">{claudeCredential === "static"
                  ? tr("After import, replace YOUR_STYX_KEY in the app, apply changes and restart.")
                  : example === 1 ? tr("Run once in a terminal with libsecret-tools. Enter your key at the prompt.")
                  : tr("Use Store key first, then import the JSON and restart Claude.")}
                  {(claudeCredential === "static" || example !== 1) && <> {tr("Non-Claude routes use Styx compatibility aliases and show the original model ID. Translated routes do not support provider reviews.")}</>}
                </div>}
                {antigravity && <div className="tools-note">{example === 1
                  ? tr("Merge the managed JSON and supply AGY_LLM_GATEWAY_API_KEY separately. Skip the launcher.")
                  : picker.mode === "discover" ? tr("Discovers models with your key at launch.") : tr("Uses the models pinned in Connection settings.")}</div>}
                {isCodex(tool) && (example !== 1 || tool === "codex-desktop") && <div className="tools-note">{example === 1
                  ? tr("Use a private .env file only if the app cannot read STYX_API_KEY from its environment. Keep it out of your project.")
                  : tr("Keep model and model_provider above the first TOML table. Update existing settings instead of duplicating them.")}</div>}
              </RecipeViewer>}
          </section>
        </div>
      </>}

      {workspaceTab === "tunnels" && <>
        <div className="tools-choice">
          <PanelSelect label={tr("Tunnel topologies")} value={tunnelMode}
            options={TUNNEL_MODES.map(t => ({ value: t.id, label: tr(t.name) }))}
            onValueChange={tunnel => commit({ tunnel, example: "0" })} />
          <div className="tools-description"><span className="vendor-badge">{tr(activeTunnel.badge)}</span>{tr(activeTunnel.summary)}</div>
        </div>
        <div className="tools-workspace tools-network">
          <SettingsPanel key="network" label={tr("Network settings")} icon={Network} required={!!tunnelError}>
              <label className="tools-field">{tr("Local StyxRouter port")}
                <input inputMode="numeric" value={localPort} placeholder="20128" onChange={(e) => setLocalPort(e.target.value)} />
              </label>
              {tunnelMode === "ssh" ? <>
                <label className="tools-field">{tr("SSH target")}
                  <input value={sshTarget} placeholder="user@example.org" onChange={e => setSshTarget(e.target.value)} />
                </label>
                <div className="tools-port-pair">
                  <label className="tools-field">{tr("SSH server port")}<input inputMode="numeric" value={sshPort} onChange={e => setSshPort(e.target.value)} /></label>
                  <label className="tools-field">{tr("Remote port")}<input inputMode="numeric" value={remotePort} placeholder={localPort || "20128"} onChange={e => setRemotePort(e.target.value)} /></label>
                </div>
              </> : tunnelMode !== "local" && <label className="tools-field">{tr("Public / Tailnet hostname")}
                <input value={publicHost} placeholder="styx.example.com" onChange={e => setPublicHost(e.target.value)} />
              </label>}
              {tunnelError ? <p role="alert" className="bad">{tr(tunnelError)}</p> : <div className="tools-apply-base">
                <code>{recommended}</code>
                <button type="button" className="btn-add" onClick={() => {
                  setBase(recommended); selectTab("harnesses");
                  toast.success(tr("Base URL updated to {0}", { 0: recommended }));
                }}>{tr("Use in client settings")}</button>
              </div>}
          </SettingsPanel>
          <section className="tools-output" aria-label={tr("Configuration preview")}>
            <RecipeViewer key={tunnelMode} recipes={tunnelSnippets} index={example} onChange={chooseExample} />
          </section>
        </div>
      </>}
      {workspaceTab === "endpoints" && <>
        {baseField}
        {root ? <ApiReference root={root} /> : <p role="alert" className="bad">{tr(snippetError)}</p>}
      </>}
    </WorkspaceTabs>
  </div>;
}
