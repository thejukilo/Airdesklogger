/**
 * Local development server: runs the Vercel functions in api/ on
 * http://localhost:3000 with Vercel-style file routing, plus a mail catcher so
 * emailed links (verification, password reset, sign-off requests, signing codes)
 * can be opened without a real SMTP server.
 *
 *   npm run dev:api        (API on :3000, SMTP sink on :1025, inbox at /__dev/mail)
 *   npm run dev:web        (Vite on :5173, proxies /api to :3000)
 *
 * DEVELOPMENT ONLY. Never deploy this file; Vercel only deploys api/.
 */
import http from "node:http";
import { readdirSync, statSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { pathToFileURL, fileURLToPath } from "node:url";
import { SMTPServer } from "smtp-server";
import { simpleParser } from "mailparser";

const ROOT = fileURLToPath(new URL("../..", import.meta.url));
const API_DIR = join(ROOT, "api");
const PORT = Number(process.env.DEV_API_PORT ?? 3000);
const SMTP_PORT = Number(process.env.SMTP_PORT ?? 1025);
const BODY_LIMIT = 4.5 * 1024 * 1024; // Vercel's request body limit

if (process.env.VERCEL_ENV === "production" || process.env.NODE_ENV === "production") {
  console.error("Refusing to start the dev server with a production environment.");
  process.exit(1);
}

// ---------------------------------------------------------------- routing ---

interface Route {
  file: string;
  segments: string[]; // "auth", "[action]", ...
}

function collectRoutes(dir: string): Route[] {
  const routes: Route[] = [];
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) {
      routes.push(...collectRoutes(full));
    } else if (name.endsWith(".ts") && !name.endsWith(".d.ts")) {
      const rel = relative(API_DIR, full).slice(0, -3).split(sep);
      if (rel[rel.length - 1] === "index") rel.pop();
      routes.push({ file: full, segments: rel });
    }
  }
  // Static segments win over dynamic ones (Vercel's precedence).
  const score = (r: Route) => r.segments.map((s) => (s.startsWith("[") ? "1" : "0")).join("");
  return routes.sort((a, b) => score(a).localeCompare(score(b)) || b.segments.length - a.segments.length);
}

const ROUTES = collectRoutes(API_DIR);

function match(pathname: string): { route: Route; params: Record<string, string> } | null {
  const parts = pathname.replace(/^\/api\/?/, "").replace(/\/+$/, "").split("/").filter(Boolean).map(decodeURIComponent);
  for (const route of ROUTES) {
    if (route.segments.length !== parts.length) continue;
    const params: Record<string, string> = {};
    let ok = true;
    route.segments.forEach((seg, i) => {
      if (seg.startsWith("[") && seg.endsWith("]")) params[seg.slice(1, -1)] = parts[i]!;
      else if (seg !== parts[i]) ok = false;
    });
    if (ok) return { route, params };
  }
  return null;
}

// ------------------------------------------------------------ mail catcher ---

interface CaughtMail {
  id: number;
  at: string;
  to: string;
  subject: string;
  text: string;
  links: string[];
}
const inbox: CaughtMail[] = [];

const smtp = new SMTPServer({
  authOptional: true,
  disabledCommands: ["STARTTLS"],
  logger: false,
  onData(stream, _session, callback) {
    simpleParser(stream)
      .then((mail) => {
        const text = mail.text ?? "";
        const links = Array.from(new Set(text.match(/https?:\/\/[^\s<>"')]+/g) ?? []));
        const to = Array.isArray(mail.to) ? mail.to.map((a) => a.text).join(", ") : mail.to?.text ?? "";
        const caught: CaughtMail = { id: inbox.length + 1, at: new Date().toISOString(), to, subject: mail.subject ?? "", text, links };
        inbox.unshift(caught);
        console.log(`\n✉  Mail to ${to}: ${caught.subject}${links.length ? `\n   ${links.join("\n   ")}` : ""}\n`);
        callback();
      })
      .catch((err) => callback(err as Error));
  },
});
smtp.listen(SMTP_PORT, "127.0.0.1");

const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);

function inboxPage(): string {
  const items = inbox
    .map(
      (m) => `<article><h3>${esc(m.subject)}</h3><p class="meta">To ${esc(m.to)} · ${esc(m.at)}</p>
      ${m.links.map((l) => `<p><a href="${esc(l)}" target="_blank">${esc(l)}</a></p>`).join("")}
      <pre>${esc(m.text)}</pre></article>`,
    )
    .join("");
  return `<!doctype html><meta charset="utf-8"><title>Dev inbox</title><meta http-equiv="refresh" content="5">
  <style>body{font:14px system-ui;max-width:900px;margin:2rem auto;padding:0 1rem}article{border:1px solid #ddd;border-radius:8px;padding:1rem;margin:1rem 0}
  .meta{color:#666}pre{white-space:pre-wrap;background:#f6f6f6;padding:.75rem;border-radius:6px}</style>
  <h1>Dev inbox</h1><p class="meta">Every email the app sends locally lands here (auto-refreshes). ${inbox.length} message(s).</p>${items || "<p>No mail yet.</p>"}`;
}

// --------------------------------------------------------- request bridge ---

const handlerCache = new Map<string, { default: (req: unknown, res: unknown) => unknown; config?: { api?: { bodyParser?: boolean } } }>();

async function loadHandler(file: string) {
  let mod = handlerCache.get(file);
  if (!mod) {
    mod = await import(pathToFileURL(file).href);
    handlerCache.set(file, mod!);
  }
  return mod!;
}

function readBody(req: http.IncomingMessage): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    req.on("data", (c: Buffer) => {
      size += c.length;
      if (size > BODY_LIMIT) {
        reject(Object.assign(new Error("Payload too large"), { status: 413 }));
        req.destroy();
      } else chunks.push(c);
    });
    req.on("end", () => resolve(Buffer.concat(chunks)));
    req.on("error", reject);
  });
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url ?? "/", `http://${req.headers.host ?? "localhost"}`);
  try {
    if (url.pathname === "/__dev/mail") {
      res.writeHead(200, { "content-type": "text/html; charset=utf-8" }).end(inboxPage());
      return;
    }
    if (url.pathname === "/__dev/mail.json") {
      res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(inbox));
      return;
    }
    if (!url.pathname.startsWith("/api")) {
      res.writeHead(302, { location: `http://localhost:5173${url.pathname}${url.search}` }).end();
      return;
    }
    const found = match(url.pathname);
    if (!found) {
      res.writeHead(404, { "content-type": "application/json" }).end(JSON.stringify({ error: "Not found" }));
      return;
    }
    const mod = await loadHandler(found.route.file);
    const bodyParser = mod.config?.api?.bodyParser !== false;

    // Vercel-style request: query (URL + route params), parsed body.
    const query: Record<string, string | string[]> = { ...found.params };
    for (const [k, v] of url.searchParams) {
      const prev = query[k];
      query[k] = prev === undefined ? v : Array.isArray(prev) ? [...prev, v] : [prev, v];
    }
    const vreq = req as http.IncomingMessage & { query: typeof query; body?: unknown; cookies: Record<string, string> };
    vreq.query = query;
    vreq.cookies = {};
    if (bodyParser && req.method !== "GET" && req.method !== "HEAD") {
      const raw = await readBody(req);
      const type = String(req.headers["content-type"] ?? "");
      const text = raw.toString("utf8");
      if (type.includes("application/json")) {
        try {
          vreq.body = text ? JSON.parse(text) : undefined;
        } catch {
          res.writeHead(400, { "content-type": "application/json" }).end(JSON.stringify({ error: "Invalid JSON body" }));
          return;
        }
      } else if (type.includes("application/x-www-form-urlencoded")) {
        vreq.body = Object.fromEntries(new URLSearchParams(text));
      } else {
        vreq.body = text.length ? text : undefined;
      }
    }

    // Vercel-style response helpers.
    const vres = res as http.ServerResponse & {
      status: (c: number) => typeof vres;
      json: (b: unknown) => typeof vres;
      send: (b: unknown) => typeof vres;
      redirect: (a: number | string, b?: string) => typeof vres;
    };
    vres.status = (c) => ((vres.statusCode = c), vres);
    vres.json = (b) => {
      if (!vres.getHeader("content-type")) vres.setHeader("content-type", "application/json; charset=utf-8");
      vres.end(JSON.stringify(b));
      return vres;
    };
    vres.send = (b) => {
      if (Buffer.isBuffer(b) || b instanceof Uint8Array) vres.end(b);
      else if (typeof b === "object" && b !== null) return vres.json(b);
      else vres.end(String(b ?? ""));
      return vres;
    };
    vres.redirect = (a, b) => {
      const [code, loc] = typeof a === "number" ? [a, b!] : [307, a];
      vres.writeHead(code, { location: loc }).end();
      return vres;
    };

    const started = Date.now();
    await mod.default(vreq, vres);
    console.log(`${req.method} ${url.pathname} → ${res.statusCode} (${Date.now() - started} ms)`);
  } catch (err) {
    const status = (err as { status?: number }).status ?? 500;
    console.error(`${req.method} ${url.pathname} failed:`, err);
    if (!res.headersSent) res.writeHead(status, { "content-type": "application/json" });
    res.end(JSON.stringify({ error: status === 413 ? "Payload too large" : "Dev server error (see terminal)" }));
  }
});

server.listen(PORT, () => {
  console.log(`API dev server   http://localhost:${PORT}/api  (${ROUTES.length} routes)`);
  console.log(`Dev inbox        http://localhost:${PORT}/__dev/mail`);
  console.log(`SMTP sink        127.0.0.1:${SMTP_PORT}`);
  console.log(`Web app          http://localhost:5173  (run: npm run dev:web)`);
});
