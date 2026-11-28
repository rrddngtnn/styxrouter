import { readFile, stat } from "node:fs/promises";
import { join, resolve, sep } from "node:path";
import type { MiddlewareHandler } from "hono";
import { serveStatic } from "hono/serve-static";

// Only these retained legal documents are public text assets, not arbitrary .txt files.
const notices = new Map([
  ["/panel/brand/LICENSE-NOTICE.txt", "LICENSE-NOTICE.txt"],
  ["/panel/brand/PROVENANCE.txt", "PROVENANCE.txt"],
  ["/panel/brand/STYXROUTER-BRAND-KIT-NOTICE.txt", "STYXROUTER-BRAND-KIT-NOTICE.txt"],
]);

type BunFileLike = Blob & { exists(): Promise<boolean> };
type BunGlobalLike = { file?: (path: string) => BunFileLike };

export function servePanel(panelRoot: string): MiddlewareHandler {
  const resolvedRoot = resolve(panelRoot);
  const rootPrefix = resolvedRoot.endsWith(sep) ? resolvedRoot : `${resolvedRoot}${sep}`;
  const containPath = (candidate: string): string | null => {
    const target = resolve(candidate);
    return target === resolvedRoot || target.startsWith(rootPrefix) ? target : null;
  };
  const readStaticContent = async (path: string): Promise<Blob | Uint8Array<ArrayBuffer> | null> => {
    const safePath = containPath(path);
    if (!safePath) return null;
    const bun = (globalThis as { Bun?: BunGlobalLike }).Bun;
    if (typeof bun?.file === "function") {
      const file = bun.file(safePath);
      return (await file.exists()) ? file : null;
    }
    try {
      const bytes = await readFile(safePath);
      return new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength).slice();
    } catch {
      return null;
    }
  };
  const isDirectory = async (path: string): Promise<boolean> => {
    const safePath = containPath(path);
    if (!safePath) return false;
    try {
      return (await stat(safePath)).isDirectory();
    } catch {
      return false;
    }
  };
  const staticFiles = serveStatic({
    root: resolvedRoot,
    join,
    isDir: isDirectory,
    getContent: readStaticContent,
    rewriteRequestPath: (p) => {
      const stripped = p.replace(/^\/panel/, "");
      const lastSegment = stripped.split("/").pop() ?? "";
      // Dotted provider IDs remain client-side routes, not filesystem paths.
      const isStaticAsset = stripped.startsWith("/assets/") ||
        /\.(?:js|mjs|css|map|html|json|svg|png|jpe?g|gif|webp|ico|woff2?|ttf)$/i.test(lastSegment);
      return isStaticAsset ? stripped : "/index.html";
    },
  });
  return async (c, next) => {
    const path = new URL(c.req.url).pathname;
    // Reject ambiguous encodings, dotfiles and database paths before static resolution.
    // Never turn a URL-controlled path into a legal-document filesystem read.
    let decoded: string;
    try { decoded = decodeURIComponent(path); } catch { return c.notFound(); }
    if (/%(?:2e|2f|5c|00|25)/i.test(path) || /[\\\0]/.test(decoded) ||
        decoded.split("/").some(segment => segment.startsWith(".")) ||
        /\.(?:sqlite(?:3)?|db)(?:\/|$)/i.test(decoded)) return c.notFound();

    const notice = notices.get(path);
    if (notice) {
      if (c.req.method !== "GET" && c.req.method !== "HEAD") return c.notFound();
      c.header("Cache-Control", "no-store");
      let bytes: Buffer;
      try { bytes = await readFile(join(panelRoot, "brand", notice)); }
      catch { return c.notFound(); }
      c.header("Content-Type", "text/plain; charset=utf-8");
      c.header("X-Content-Type-Options", "nosniff");
      if (c.req.method === "HEAD") return c.body(null);
      return c.body(new Uint8Array(bytes));
    }
    // Unknown/case-mismatched legal documents must not masquerade as the SPA.
    if (/\.txt(?:\/|$)/i.test(decoded)) return c.notFound();
    return staticFiles(c, next);
  };
}
