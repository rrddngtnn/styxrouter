import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { createBrowserRouter, RouterProvider } from "react-router-dom";
import { PreferencesProvider } from "./lib/preferences.tsx";
import "@radix-ui/themes/styles.css";
import "./main.css";
import { App } from "./App.tsx";
import { useTranslator } from "./lib/useTranslator.ts";

function LoadingPage() {
  const tr = useTranslator();
  return <div className="loading" role="status">{tr("Loading…")}</div>;
}

// A tab left open during a release may reference a retired page chunk.
// Let the operator reload explicitly instead of entering a reload loop.
function PageError() {
  const tr = useTranslator();
  return <div className="loading" role="alert">
    <p>{tr("Unable to load this page.")}</p>
    <button className="btn-ghost" type="button" onClick={() => location.reload()}>{tr("Reload")}</button>
  </div>;
}

const router = createBrowserRouter(
  [
    {
      path: "/",
      element: <App />,
      HydrateFallback: LoadingPage,
      ErrorBoundary: PageError,
      children: [
        { index: true, lazy: async () => ({ Component: (await import("./pages/Dashboard.tsx")).Dashboard }) },
        { path: "providers", lazy: async () => ({ Component: (await import("./pages/Providers.tsx")).Providers }) },
        { path: "providers/:providerId", lazy: async () => ({ Component: (await import("./pages/Providers.tsx")).ProviderDetail }) },
        { path: "connection-policy", lazy: async () => ({ Component: (await import("./pages/ConnectionPolicy.tsx")).ConnectionPolicy }) },
        { path: "routing", lazy: async () => ({ Component: (await import("./pages/Routing.tsx")).Routing }) },
        { path: "keys", lazy: async () => ({ Component: (await import("./pages/Keys.tsx")).Keys }) },
        { path: "activity", lazy: async () => ({ Component: (await import("./pages/Activity.tsx")).Activity }) },
        { path: "usage", lazy: async () => ({ Component: (await import("./pages/Usage.tsx")).Usage }) },
        { path: "quota", lazy: async () => ({ Component: (await import("./pages/Quota.tsx")).Quota }) },
        { path: "tools", lazy: async () => ({ Component: (await import("./pages/Tools.tsx")).Tools }) },
        { path: "audit", lazy: async () => ({ Component: (await import("./pages/Audit.tsx")).Audit }) },
        { path: "models", lazy: async () => ({ Component: (await import("./pages/Models.tsx")).Models }) },
        { path: "settings", lazy: async () => ({ Component: (await import("./pages/Settings.tsx")).Settings }) },
      ],
    },
    { path: "/login", HydrateFallback: LoadingPage, ErrorBoundary: PageError,
      lazy: async () => ({ Component: (await import("./pages/Login.tsx")).Login }) },
  ],
  { basename: "/panel" },
);

const root = document.getElementById("root");
if (!root) throw new Error("missing #root");

createRoot(root).render(
  <StrictMode>
    <PreferencesProvider><RouterProvider router={router} /></PreferencesProvider>
  </StrictMode>,
);
