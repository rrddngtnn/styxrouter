import { Activity, BarChart3, Cpu, Database, Gauge, GitBranch, KeyRound, LayoutDashboard, Settings, ShieldCheck, Terminal } from "lucide-react";

export const navigation = [
  { group: "Gateway", label: "Overview", to: "/", icon: LayoutDashboard, summary: "Check gateway health, recent traffic and request errors." },
  { group: "Gateway", label: "Providers", to: "/providers", icon: Database, summary: "Connect accounts and manage custom endpoints." },
  { group: "Gateway", label: "Connection Policy", to: "/connection-policy", icon: Settings, summary: "Configure outbound proxies and error rules." },
  { group: "Gateway", label: "Models", to: "/models", icon: Cpu, summary: "Inspect model capabilities, context limits and reasoning defaults." },
  { group: "Gateway", label: "Routing", to: "/routing", icon: GitBranch, summary: "Manage combos, fallback order and routing policies. Inspect the decision trace." },
  { group: "Gateway", label: "API Keys", to: "/keys", icon: KeyRound, summary: "Create client keys and set model permissions and usage limits." },
  { group: "Observability", label: "Quota", to: "/quota", icon: Gauge, summary: "Review account allowances, reset times and shared pools." },
  { group: "Observability", label: "Usage", to: "/usage", icon: BarChart3, summary: "Compare requests, tokens and estimated costs by provider or model." },
  { group: "Observability", label: "Activity", to: "/activity", icon: Activity, summary: "Inspect individual requests, errors and webhook alerts." },
  { group: "System", label: "Connect tools", to: "/tools", icon: Terminal, summary: "Generate client configurations and review network and API settings." },
  { group: "System", label: "Audit log", to: "/audit", icon: ShieldCheck, summary: "Review administrative actions and when they happened." },
  { group: "System", label: "Settings", to: "/settings", icon: Settings, summary: "Check runtime health, CLI versions, security and backups." },
];
