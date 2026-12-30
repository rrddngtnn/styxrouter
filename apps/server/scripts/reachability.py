#!/usr/bin/env python3
"""Reachability analyzer for the StyxRouter Hono host.

Use the locally installed TypeScript parser via Bun. Report production runtime,
type-only and test reachability separately. Static findings need manual review:
computed imports and filesystem loads may not appear in the graph.
"""
import re
import sys
import json
import subprocess
from pathlib import Path
from collections import deque

ROOT = Path(__file__).resolve().parent.parent

CODE_EXTS = (".ts", ".tsx", ".js", ".mjs", ".cjs")


def resolve_local(from_file: Path, spec: str):
    # Query strings create distinct module instances but point at the same file.
    spec = spec.partition("?")[0]
    if spec == "next/server":
        c = ROOT / "server/shims/next-server.ts"
        return c.resolve() if c.exists() else None
    if spec == "next/headers":
        c = ROOT / "server/shims/next-headers.ts"
        return c.resolve() if c.exists() else None
    if spec == "@styxrouter/open-sse":
        base = ROOT / "open-sse"
    elif spec.startswith("@styxrouter/open-sse/"):
        base = ROOT / "open-sse" / spec[len("@styxrouter/open-sse/"):]
    elif spec.startswith("@/"):
        base = ROOT / "src" / spec[2:]
    elif spec.startswith(("./", "../")):
        base = from_file.parent / spec
    else:
        return None
    candidates = [base]
    for ext in CODE_EXTS:
        candidates.append(Path(str(base) + ext))
    if base.suffix in (".js", ".mjs", ".cjs"):
        stem = base.with_suffix("")
        for ext in (".ts", ".tsx", ".js", ".mjs", ".cjs"):
            candidates.append(Path(str(stem) + ext))
    for ext in CODE_EXTS:
        candidates.append(base / f"index{ext}")
    for c in candidates:
        if c.is_file():
            return c.resolve()
    return None


def seeds():
    s = {ROOT / "server/styx.ts", ROOT / "bin/styxrouter.ts"}
    for worker in ("src/lib/usage/callLogArtifactWorker.ts", "src/lib/db/databaseWorker.ts"):
        w = ROOT / worker
        if w.is_file():
            s.add(w.resolve())
    up = ROOT / "server/upstream.ts"
    if up.is_file() and re.search(r"\bmountTree\s*\(", up.read_text()):
        for pref in json.loads(
            re.search(r"UPSTREAM_PREFIXES\s*=\s*(\[.*?\])\s*as const", up.read_text(), re.S).group(1)
            .replace("'", '"')
        ):
            base = ROOT / "src/app/api" / pref
            if base.exists():
                for rf in base.rglob("route.ts"):
                    if not any(p.startswith("[...") for p in rf.parts):
                        s.add(rf.resolve())
    return s


def walk(graph, roots, include_types=False):
    visited = set()
    unresolved = []
    q = deque(roots)
    while q:
        cur = q.popleft()
        if cur in visited or not cur.is_file():
            continue
        visited.add(cur)
        for spec, type_only in graph.get(str(cur.relative_to(ROOT)), []):
            if type_only and not include_types:
                continue
            is_local = (
                spec in ("next/server", "next/headers", "@styxrouter/open-sse")
                or spec.startswith(("@styxrouter/open-sse/", "@/", "./", "../"))
            )
            if not is_local:
                continue
            t = resolve_local(cur, spec)
            if t is None:
                if cur.parent.name == "tests" and spec.startswith("./src/"):
                    alt = (ROOT / spec[2:]).resolve()
                    if alt.is_file():
                        t = alt
            if t is None:
                unresolved.append((str(cur.relative_to(ROOT)), spec))
            elif t.is_relative_to(ROOT) and t not in visited:
                q.append(t)
    return visited, unresolved

def main():
    files = [f for d in ("server", "bin", "src", "open-sse", "tests")
             for f in (ROOT / d).rglob("*") if f.suffix in CODE_EXTS and f.is_file()
             and "node_modules" not in f.parts and "src/lib/db/migrations" not in str(f)]
    tests = {f for f in files if f.is_relative_to(ROOT / 'tests')}
    all_code = set(files) - tests - {f for f in files if f.is_relative_to(ROOT / 'bin')}
    graph = json.loads(subprocess.check_output(
        ["bun", "scripts/import-graph.ts"], cwd=ROOT, text=True,
        input=json.dumps([str(f.relative_to(ROOT)) for f in files])))
    production = seeds()
    runtime, runtime_missing = walk(graph, production)
    typed, _ = walk(graph, production, True)
    visited, unresolved = walk(graph, production | {f for f in tests if '.test.' in f.name}, True)

    def paths(items):
        return sorted(str(p.relative_to(ROOT)) for p in all_code & items)

    unreachable = paths(all_code - visited)
    out = {
        "runtime_reachable": len(runtime & all_code),
        "runtime_unresolved": sorted(runtime_missing),
        "type_only": paths(typed - runtime),
        "test_only": paths(visited - typed),
        "reachable": len(visited & all_code),
        "total_code": len(all_code),
        "unreachable_count": len(unreachable),
        "unreachable": unreachable,
        "unresolved": sorted(unresolved),
    }
    Path(sys.argv[1] if len(sys.argv) > 1 else "/tmp/unreachable.json").write_text(
        json.dumps(out, indent=1)
    )
    print(
        f"code files: {out['total_code']} | runtime: {out['runtime_reachable']} | "
        f"type-only: {len(out['type_only'])} | test-only: {len(out['test_only'])} | "
        f"UNREACHABLE: {out['unreachable_count']} | unresolved: {len(unresolved)}"
    )


if __name__ == "__main__":
    main()
