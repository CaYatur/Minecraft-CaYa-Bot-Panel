/**
 * Panel password over real HTTP and WebSocket. Needs a built server (npm run build).
 * Starts its own panel with an empty data folder; no Minecraft server needed.
 *
 *   node scripts/access-test.mjs
 */
import { spawn } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { io } from "../node_modules/socket.io-client/build/esm/index.js";

const root = path.resolve(import.meta.dirname, "..");
const dirs = [];
let failures = 0;
const check = (name, ok, detail = "") => {
  if (!ok) failures++;
  console.log(`  ${ok ? "ok" : "FAIL"} ${name}${ok || !detail ? "" : ` — ${detail}`}`);
};
const freePort = () =>
  new Promise((resolve) => {
    const s = net.createServer().listen(0, "127.0.0.1", () => {
      const { port } = s.address();
      s.close(() => resolve(port));
    });
  });

/** Raw request: fetch() does not let us set Host, Origin or Cookie freely. */
const request = (port, method, url, { headers = {}, body } = {}) =>
  new Promise((resolve, reject) => {
    const payload = body === undefined ? undefined : typeof body === "string" ? body : JSON.stringify(body);
    const req = http.request({ host: "127.0.0.1", port, method, path: url, headers: { ...(payload ? { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(payload) } : {}), ...headers } }, (res) => {
      let text = "";
      res.on("data", (d) => (text += d));
      res.on("end", () => {
        let json = null;
        try {
          json = JSON.parse(text);
        } catch {
          /* not JSON */
        }
        resolve({ status: res.statusCode, headers: res.headers, text, json });
      });
    });
    req.on("error", reject);
    req.end(payload);
  });
const upgrade = (port, url, headers = {}) =>
  new Promise((resolve) => {
    const req = http.request({ host: "127.0.0.1", port, path: url, headers: { Connection: "Upgrade", Upgrade: "websocket", "Sec-WebSocket-Version": "13", "Sec-WebSocket-Key": "dGhlIHNhbXBsZSBub25jZQ==", ...headers } });
    req.on("upgrade", (_r, s) => (s.destroy(), resolve("open")));
    req.on("response", (r) => (r.resume(), resolve(r.statusCode)));
    req.on("error", () => resolve("closed"));
    req.end();
  });
const socketState = (port, cookie) =>
  new Promise((resolve) => {
    const s = io(`http://127.0.0.1:${port}`, { transports: ["websocket"], reconnection: false, extraHeaders: cookie ? { Cookie: cookie } : {} });
    const done = (v) => (s.close(), resolve(v));
    s.on("snapshot", () => done("data"));
    s.onAny(() => done("data"));
    s.on("connect_error", () => done("refused"));
    setTimeout(() => done("timeout"), 5000);
  });

async function startPanel(env = {}, dir) {
  if (!dir) {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "caya-access-"));
    dirs.push(dir);
  }
  const port = await freePort();
  const clean = { ...process.env };
  for (const k of ["CAYA_HOST", "CAYA_PASSWORD", "CAYA_REQUIRE_PASSWORD", "CAYA_ALLOWED_HOSTS"]) delete clean[k];
  const child = spawn(process.execPath, ["server/dist/index.js"], { cwd: root, env: { ...clean, CAYA_DATA_DIR: dir, CAYA_SKIP_ACL: "1", CAYA_PORT: String(port), ...env } });
  let out = "";
  child.stdout.on("data", (d) => (out += d));
  child.stderr.on("data", (d) => (out += d));
  for (let i = 0; i < 120 && child.exitCode === null; i++) {
    if (await request(port, "GET", "/api/auth/status").then((r) => r.status === 200, () => false)) break;
    await new Promise((r) => setTimeout(r, 150));
  }
  return {
    port,
    dir,
    out: () => out,
    stop: () =>
      new Promise((r) => {
        if (child.exitCode !== null) return r();
        child.on("exit", r);
        child.kill();
      })
  };
}

/** Every route the API router declares, taken from the source so a new one cannot be forgotten. */
function declaredRoutes() {
  const src = fs.readFileSync(path.join(root, "server/src/api/rest.ts"), "utf8");
  return [...src.matchAll(/\br\.(get|post|put|patch|delete)\(\s*"([^"]+)"/g)].map((m) => [m[1].toUpperCase(), "/api" + m[2].replace(/:\w+/g, "x")]);
}
const cookieOf = (res) => String(res.headers["set-cookie"]?.[0] ?? "").split(";")[0];
const PW = "correct horse";

async function run() {
  console.log("no password: as before");
  const a = await startPanel();
  check("API answers without a login", (await request(a.port, "GET", "/api/state")).status === 200);
  check("live connection works", (await socketState(a.port)) === "data");
  check("another address as Host is still refused", (await request(a.port, "GET", "/api/state", { headers: { Host: "192.168.1.5" } })).status === 403);
  check("network use needs a password first", (await request(a.port, "POST", "/api/auth/network", { body: { lan: true } })).status === 409);
  check("a short password is refused", (await request(a.port, "POST", "/api/auth/password", { body: { password: "short" } })).status === 400);
  const evil = await request(a.port, "POST", "/api/auth/password", { body: { password: "attacker-pass" }, headers: { Origin: "http://evil.test" } });
  check("another web page cannot set the password", evil.status === 403, String(evil.status));

  console.log("with a password");
  const live = io(`http://127.0.0.1:${a.port}`, { transports: ["websocket"], reconnection: false });
  await new Promise((r) => live.on("connect", r));
  const dropped = new Promise((r) => (live.on("disconnect", () => r(true)), setTimeout(() => r(false), 4000)));
  const set = await request(a.port, "POST", "/api/auth/password", { body: { password: PW } });
  const cookie = cookieOf(set);
  check("setting it logs this browser in", set.status === 200 && cookie.length > 40);
  check("the cookie is out of reach for scripts and other sites", /HttpOnly/.test(set.headers["set-cookie"][0]) && /SameSite=Strict/.test(set.headers["set-cookie"][0]) && !/Secure/.test(set.headers["set-cookie"][0]));
  check("behind HTTPS it is marked Secure", /Secure/.test((await request(a.port, "POST", "/api/auth/login", { body: { password: PW }, headers: { "X-Forwarded-Proto": "https" } })).headers["set-cookie"][0]));
  check("open connections are closed", await dropped);
  const routes = declaredRoutes();
  const leaks = [];
  for (const [m, u] of routes) {
    const r = await request(a.port, m, u, m === "GET" ? {} : { body: {} });
    if (r.status !== 401) leaks.push(`${m} ${u} ${r.status}`);
  }
  check(`all ${routes.length} API routes need the login`, routes.length > 80 && leaks.length === 0, leaks.join(", "));
  check("so does the 3D view page", (await request(a.port, "GET", "/api/bots/x/view/page/")).status === 401);
  check("and its live connection", (await upgrade(a.port, "/api/bots/x/view/page/socket.io/?EIO=4&transport=websocket")) === "closed");
  check("live connection is refused", (await socketState(a.port)) === "refused");
  check("a made-up cookie does not help", (await request(a.port, "GET", "/api/state", { headers: { Cookie: cookie.split("=")[0] + "=" + "A".repeat(43) } })).status === 401);
  check("a large body is refused before it is read", (await request(a.port, "POST", "/api/auth/login", { body: { password: "x".repeat(20_000) } })).status >= 400);
  const rpc = { jsonrpc: "2.0", id: 1, method: "tools/list" };
  check("/mcp needs its key", (await request(a.port, "POST", "/mcp", { body: rpc })).status === 401);
  const state = await request(a.port, "GET", "/api/state", { headers: { Cookie: cookie } });
  check("logged in: API answers", state.status === 200);
  check("logged in: live connection works", (await socketState(a.port, cookie)) === "data");
  const key = JSON.stringify(await request(a.port, "GET", "/api/mcp", { headers: { Cookie: cookie } }).then((r) => r.json)).match(/Bearer ([0-9a-f]{20,})/)?.[1];
  const mcp = await request(a.port, "POST", "/mcp", { body: rpc, headers: { Authorization: `Bearer ${key}` } });
  check("/mcp works with its key", Boolean(key) && mcp.status !== 401, `${key ? "key" : "no key"} ${mcp.status}`);
  check("an IP address is accepted as Host now", (await request(a.port, "GET", "/api/state", { headers: { Host: "192.168.1.5:3001", Cookie: cookie } })).status === 200);
  check("a foreign name is not", (await request(a.port, "GET", "/api/state", { headers: { Host: "evil.test", Cookie: cookie } })).status === 403);
  check("a page on another IP address is not", (await request(a.port, "GET", "/api/state", { headers: { Host: "192.168.1.5", Origin: "http://192.168.1.6", Cookie: cookie } })).status === 403);
  const onDisk = fs.readFileSync(path.join(a.dir, "panel-auth.json"), "utf8");
  check("neither password nor cookie is on disk", !onDisk.includes(PW) && !onDisk.includes(cookie.split("=")[1]));
  check("wrong password: 401", (await request(a.port, "POST", "/api/auth/login", { body: { password: "wrong-pass" } })).status === 401);
  check("changing it needs the current one", (await request(a.port, "POST", "/api/auth/password", { body: { password: "another-one", current: "nope" }, headers: { Cookie: cookie } })).status === 401);
  for (let i = 0; i < 4; i++) await request(a.port, "POST", "/api/auth/login", { body: { password: "wrong" + i } });
  let t = Date.now();
  await request(a.port, "POST", "/api/auth/login", { body: { password: "wrong-again" } });
  check("guessing gets slow", Date.now() - t > 900, `${Date.now() - t} ms`);
  const second = await request(a.port, "POST", "/api/auth/login", { body: { password: PW } });
  check("the owner still gets in", second.status === 200);
  await request(a.port, "POST", "/api/auth/logout", { headers: { Cookie: cookieOf(second) } });
  check("logging out ends that login only", (await request(a.port, "GET", "/api/state", { headers: { Cookie: cookieOf(second) } })).status === 401 && (await request(a.port, "GET", "/api/state", { headers: { Cookie: cookie } })).status === 200);
  check("network use can be switched on", (await request(a.port, "POST", "/api/auth/network", { body: { lan: true }, headers: { Cookie: cookie } })).status === 200);
  await a.stop();

  console.log("after a restart");
  const b = await startPanel({}, a.dir);
  if (b) await b.stop();
  // the cookie name carries the port, so ask the file instead of the browser
  check("the login survives a restart", JSON.parse(fs.readFileSync(path.join(a.dir, "panel-auth.json"), "utf8")).sessions.length >= 1);
  check("it listens on the network", /http:\/\/0\.0\.0\.0:/.test(b?.out() ?? ""), (b?.out() ?? "").slice(-300));
  fs.rmSync(path.join(a.dir, "panel-auth.json"));
  const c = await startPanel({}, a.dir);
  check("without the password file it is back to this computer only", /http:\/\/127\.0\.0\.1:/.test(c.out()) && (await request(c.port, "GET", "/api/state")).status === 200);
  await c.stop();
  fs.writeFileSync(path.join(a.dir, "panel-auth.json"), "{broken");
  const d = await startPanel({}, a.dir);
  check("a damaged password file does not open the panel", (await request(d.port, "GET", "/api/state")).status === 401);
  await d.stop();

  console.log("server setup");
  const [e, f] = await Promise.all([startPanel({ CAYA_HOST: "0.0.0.0", CAYA_PASSWORD: PW }), startPanel({ CAYA_REQUIRE_PASSWORD: "1" })]);
  const el = await request(e.port, "POST", "/api/auth/login", { body: { password: PW } });
  check("CAYA_PASSWORD works", el.status === 200);
  check("and cannot be changed in the panel", (await request(e.port, "POST", "/api/auth/password", { body: { password: null, current: PW }, headers: { Cookie: cookieOf(el) } })).status === 409);
  const made = /generated, shown once\): (\S+)/.exec(f.out())?.[1] ?? "";
  check("a missing password is generated and printed", made.length >= 12 && (await request(f.port, "POST", "/api/auth/login", { body: { password: made } })).status === 200);
  check("it is not in the panel's own log files", !fs.readdirSync(path.join(f.dir, "logs"), { recursive: true, withFileTypes: true }).some((x) => x.isFile() && fs.readFileSync(path.join(x.parentPath, x.name), "utf8").includes(made)));
  await Promise.all([e.stop(), f.stop()]);
}

try {
  await run();
} finally {
  for (const d of dirs) fs.rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
console.log(failures ? `\naccess test failed (${failures})` : "\naccess test passed");
process.exit(failures ? 1 : 0);
