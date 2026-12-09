// Local server for the webapp. Zero deps.
//
//   node serve.mjs            (http://localhost:5173)
//   node serve.mjs 8080
//
// Web Serial needs a secure context, and localhost counts (file:// does not),
// so any static server works for the editor itself. This one also forwards
// /core/<address>/api/v1/... to a HeadRush Core on the local network, which
// the HeadRush rig panel needs: the Core's API sends no CORS headers, so a
// page can't call it directly.
//
// The forwarding is limited so other websites can't use it to reach the
// Core: it listens on localhost only, forwards only to private-network
// addresses and .local names, and requires an X-Remedy header (a cross-site
// page can't send one without a CORS preflight, which this server refuses).

import { createServer, request } from "node:http";
import { readFile } from "node:fs/promises";
import { dirname, extname, join, normalize } from "node:path";
import { fileURLToPath } from "node:url";

const root = dirname(fileURLToPath(import.meta.url));
const port = Number(process.argv[2]) || 5173;
const TYPES = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
};

/** Hosts the Core proxy may reach: private IPv4 ranges and mDNS names. */
export function allowedCoreHost(host) {
  if (/^[a-z0-9-]+(\.[a-z0-9-]+)*\.local$/i.test(host)) return true;
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
  if (!m) return false;
  const [a, b] = m.slice(1).map(Number);
  if (m.slice(1).some((x) => Number(x) > 255)) return false;
  return a === 10 || (a === 192 && b === 168) || (a === 172 && b >= 16 && b <= 31);
}

function fail(res, status, message) {
  res.writeHead(status, { "content-type": "application/json" });
  res.end(JSON.stringify({ error: message }));
}

function proxyCore(req, res) {
  // /core/<host>/api/v1/<rest>
  const m = /^\/core\/([^/]+)(\/api\/v1\/.*)$/.exec(req.url);
  if (!m) return fail(res, 404, "not a Core API path");
  const host = decodeURIComponent(m[1]);
  if (!allowedCoreHost(host)) return fail(res, 403, `${host} isn't a local-network address`);
  if (req.headers["x-remedy"] !== "1") return fail(res, 403, "missing X-Remedy header");
  if (!["GET", "PUT", "POST"].includes(req.method)) return fail(res, 405, "method not allowed");

  const up = request(
    { host, port: 80, path: m[2], method: req.method, timeout: 15000,
      headers: { "content-type": "application/json" } },
    (r) => {
      res.writeHead(r.statusCode ?? 502, { "content-type": r.headers["content-type"] ?? "application/json" });
      r.pipe(res);
    },
  );
  up.on("timeout", () => up.destroy(new Error("timed out")));
  up.on("error", (e) => {
    if (!res.headersSent) fail(res, 502, `can't reach the Core at ${host}: ${e.message}`);
    else res.destroy();
  });
  req.pipe(up);
}

async function serveFile(req, res) {
  try {
    let rel = decodeURIComponent(req.url.split("?")[0]);
    if (rel === "/" || rel.endsWith("/")) rel += "index.html";
    const path = normalize(join(root, rel));
    if (!path.startsWith(root)) return fail(res, 403, "forbidden");
    const body = await readFile(path);
    res.setHeader("content-type", TYPES[extname(path)] || "application/octet-stream");
    res.end(body);
  } catch {
    res.statusCode = 404;
    res.end("404");
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === normalize(process.argv[1])) {
  createServer((req, res) => (req.url.startsWith("/core/") ? proxyCore(req, res) : serveFile(req, res)))
    .listen(port, "127.0.0.1", () => console.log(`serving webapp/ on http://localhost:${port}/`));
}
