import { useMemo } from "react";
import { useFetch } from "../lib/useFetch.ts";
import "./catalog-controls.css";

type NamedModel = { id: string; name?: string };

/** ID -> display name for views that only have a model ID. Unknown IDs are simply absent. */
export function useModelNames(enabled = true): ReadonlyMap<string, string> {
  const state = useFetch<{ data?: NamedModel[] }>(enabled ? "/v1/models?configuredOnly=true&prefix=canonical" : null);
  return useMemo(() => new Map((state.status === "ok" ? state.data.data ?? [] : [])
    .flatMap((model) => model.name ? [[model.id, model.name] as const] : [])), [state.data]);
}

/** Name over ID; the ID alone when no name is known. */
export function ModelName({ id, name }: { id: string; name?: string }) {
  if (!name || name === id) return <code>{id}</code>;
  return <span className="model-name"><span>{name}</span> <code>{id}</code></span>;
}
