import * as crypto from "crypto";
import { EventEmitter } from "events";
import * as fs from "fs";
import type { IncomingMessage } from "http";
import * as path from "path";
import express, { Router, type NextFunction, type Request, type Response } from "express";
import { createLogger } from "../utils/logger";

const log = createLogger("security");

/**
 * Optional panel password.
 *
 * Without one the panel behaves as it always did: this computer only. With one, every API route,
 * the live connection and the 3D view need a login, also from this computer - behind a reverse
 * proxy every visitor looks local. The password is kept as a salted scrypt hash (it needs no
 * encryption key, so it works in Docker too) and logins as hashes of random tokens.
 */

const FILE_VERSION = 1;
const SESSION_MS = 30 * 24 * 3600_000;
const MAX_SESSIONS = 50;
const MAX_PENDING = 20;
export const MIN_PASSWORD = 8;
const MAX_PASSWORD = 200;
const SCRYPT = { N: 16384, r: 8, p: 1 };

interface StoredSession {
  h: string;
  exp: number;
}
interface AuthFile {
  v: number;
  salt: string;
  hash: string;
  sessions: StoredSession[];
}

const sha = (s: string) => crypto.createHash("sha256").update(s).digest("hex");
const derive = (password: string, salt: Buffer) =>
  new Promise<Buffer>((resolve, reject) => crypto.scrypt(password.normalize("NFKC"), salt, 32, SCRYPT, (err, key) => (err ? reject(err) : resolve(key))));

export class AuthError extends Error {
  constructor(
    public readonly code: "wrong" | "busy" | "short" | "managed" | "local-only" | "needs-password",
    message: string,
    public readonly status = 400
  ) {
    super(message);
  }
}

export function parseCookies(header: string | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  for (const part of String(header ?? "").split(";")) {
    const i = part.indexOf("=");
    if (i > 0) out[part.slice(0, i).trim()] = part.slice(i + 1).trim();
  }
  return out;
}

export class PanelAuth extends EventEmitter {
  private data: AuthFile | null = null;
  private failures = 0;
  private lastFailure = 0;
  private pending = 0;
  /** Set through CAYA_PASSWORD: the panel cannot change it. */
  managed = false;
  /** An auth file that cannot be read must not open the panel to everyone. */
  private broken = false;

  constructor(
    private readonly file: string,
    readonly cookieName: string
  ) {
    super();
    this.load();
  }

  private load(): void {
    if (!fs.existsSync(this.file)) return;
    try {
      const d = JSON.parse(fs.readFileSync(this.file, "utf8")) as AuthFile;
      if (d.v !== FILE_VERSION || !d.salt || !d.hash) throw new Error("unexpected content");
      this.data = { ...d, sessions: (Array.isArray(d.sessions) ? d.sessions : []).filter((s) => s?.h && s.exp > Date.now()) };
    } catch (err) {
      this.broken = true;
      log.error(`${path.basename(this.file)} cannot be read, so nobody can log in. Delete it to remove the password.`, String(err));
    }
  }

  private save(): void {
    if (!this.data) {
      fs.rmSync(this.file, { force: true });
      return;
    }
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    const tmp = `${this.file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(this.data), { mode: 0o600 });
    fs.renameSync(tmp, this.file);
  }

  get enabled(): boolean {
    return this.broken || this.data !== null;
  }

  private async matches(password: string): Promise<boolean> {
    if (!this.data || password.length > MAX_PASSWORD) return false;
    const want = Buffer.from(this.data.hash, "hex");
    const got = await derive(password, Buffer.from(this.data.salt, "hex"));
    return want.length === got.length && crypto.timingSafeEqual(want, got);
  }

  /** Each wrong password makes the next answer slower. Nobody is locked out. */
  private async check(password: string): Promise<void> {
    if (this.pending >= MAX_PENDING) throw new AuthError("busy", "Too many login attempts right now. Try again in a moment.", 429);
    this.pending++;
    try {
      if (Date.now() - this.lastFailure > 10 * 60_000) this.failures = 0;
      const wait = this.failures < 3 ? 0 : Math.min(5000, 250 * 2 ** (this.failures - 3));
      if (wait) await new Promise((r) => setTimeout(r, wait));
      if (await this.matches(password)) {
        this.failures = 0;
        return;
      }
      this.failures++;
      this.lastFailure = Date.now();
      if (this.failures === 5 || this.failures % 50 === 0) log.warn(`${this.failures} wrong panel passwords in a row`);
      throw new AuthError("wrong", "Wrong password.", 401);
    } finally {
      this.pending--;
    }
  }

  async login(password: string): Promise<string> {
    await this.check(password);
    return this.newSession();
  }

  private newSession(): string {
    const token = crypto.randomBytes(32).toString("base64url");
    const d = this.data!;
    d.sessions = d.sessions.filter((s) => s.exp > Date.now()).slice(-(MAX_SESSIONS - 1));
    d.sessions.push({ h: sha(token), exp: Date.now() + SESSION_MS });
    this.save();
    return token;
  }

  private tokenOf(req: { headers: IncomingMessage["headers"] }): string {
    return parseCookies(req.headers.cookie)[this.cookieName] ?? "";
  }

  /** True when no password is set, or the request carries a valid login. */
  allowed(req: { headers: IncomingMessage["headers"] }): boolean {
    if (!this.enabled) return true;
    const token = this.tokenOf(req);
    if (!token || !this.data) return false;
    const h = sha(token);
    return this.data.sessions.some((s) => s.h === h && s.exp > Date.now());
  }

  logout(req: { headers: IncomingMessage["headers"] }): void {
    if (!this.data) return;
    const h = sha(this.tokenOf(req));
    const before = this.data.sessions.length;
    this.data.sessions = this.data.sessions.filter((s) => s.h !== h);
    if (this.data.sessions.length !== before) this.save();
    this.emit("revoked");
  }

  /** Sets, changes or (null) removes the password. Everyone is logged out. */
  async setPassword(next: string | null, current?: string): Promise<string | null> {
    if (this.managed) throw new AuthError("managed", "The password is set with CAYA_PASSWORD. Change it there.", 409);
    if (this.enabled) await this.check(String(current ?? ""));
    return this.store(next);
  }

  private async store(next: string | null): Promise<string | null> {
    if (next !== null && (next.length < MIN_PASSWORD || next.length > MAX_PASSWORD))
      throw new AuthError("short", `The password needs ${MIN_PASSWORD} to ${MAX_PASSWORD} characters.`);
    let token: string | null = null;
    if (next === null) {
      this.data = null;
      this.save();
    } else {
      const salt = crypto.randomBytes(16);
      this.data = { v: FILE_VERSION, salt: salt.toString("hex"), hash: (await derive(next, salt)).toString("hex"), sessions: [] };
      token = this.newSession();
    }
    this.emit("revoked");
    this.emit("changed");
    return token;
  }

  /** CAYA_PASSWORD, or a generated one when the setup (Docker) must not start open. */
  async initFromEnv(env: NodeJS.ProcessEnv): Promise<void> {
    const given = env.CAYA_PASSWORD;
    if (given) {
      if (given.length < MIN_PASSWORD) throw new Error(`CAYA_PASSWORD needs at least ${MIN_PASSWORD} characters.`);
      // same password as before: keep the logins
      if (!(await this.matches(given))) {
        this.broken = false;
        await this.store(given);
        this.data!.sessions = [];
        this.save();
      }
      this.managed = true;
      return;
    }
    if (env.CAYA_REQUIRE_PASSWORD === "1" && !this.enabled) {
      const made = crypto.randomBytes(12).toString("base64url");
      await this.store(made);
      this.data!.sessions = [];
      this.save();
      // stdout only: the panel's own log is shown in the panel and kept in files
      process.stdout.write(`\n  Panel password (generated, shown once): ${made}\n  Set CAYA_PASSWORD to choose your own.\n\n`);
    }
  }
}

function isLoopbackAddress(address: string | undefined): boolean {
  const a = String(address ?? "").replace(/^::ffff:/, "");
  return a === "::1" || a.startsWith("127.");
}

export interface NetworkInfo {
  /** Address the server listens on now. */
  host: string;
  port: number;
  /** Fixed by CAYA_HOST; the switch in the panel has no effect. */
  hostFixed: boolean;
  lanWanted: () => boolean;
  setLan: (on: boolean) => void;
  addresses: () => string[];
}

/** Login, logout and password routes. The only API routes that answer without a login. */
export function createAuthRouter(auth: PanelAuth, net: NetworkInfo): Router {
  const r = Router();
  // strangers can reach these routes: no large bodies
  r.use(express.json({ limit: "4kb" }));
  const setCookie = (req: Request, res: Response, token: string | null) => {
    const secure = req.secure || String(req.headers["x-forwarded-proto"] ?? "").split(",")[0]!.trim() === "https";
    const age = token ? Math.floor(SESSION_MS / 1000) : 0;
    res.setHeader("Set-Cookie", `${auth.cookieName}=${token ?? ""}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${age}${secure ? "; Secure" : ""}`);
  };
  const h = (fn: (req: Request, res: Response) => Promise<void> | void) => async (req: Request, res: Response) => {
    try {
      await fn(req, res);
    } catch (err) {
      if (err instanceof AuthError) res.status(err.status).json({ error: err.message, code: err.code });
      else {
        log.error("Login request failed", String(err));
        res.status(500).json({ error: "Login request failed." });
      }
    }
  };
  const status = (req: Request) => {
    const authed = auth.allowed(req);
    return {
      required: auth.enabled,
      authed,
      // network details only for people who are in
      ...(authed
        ? {
            managed: auth.managed,
            network: { listening: net.host, port: net.port, fixed: net.hostFixed, lan: net.lanWanted(), addresses: net.addresses() }
          }
        : {})
    };
  };

  r.get("/status", (req, res) => {
    res.setHeader("Cache-Control", "no-store");
    res.json(status(req));
  });
  r.post(
    "/login",
    h(async (req, res) => {
      if (auth.enabled) setCookie(req, res, await auth.login(String(req.body?.password ?? "")));
      res.json({ ok: true });
    })
  );
  r.post(
    "/logout",
    h((req, res) => {
      auth.logout(req);
      setCookie(req, res, null);
      res.json({ ok: true });
    })
  );
  r.post(
    "/password",
    h(async (req, res) => {
      if (!auth.allowed(req)) throw new AuthError("wrong", "Log in first.", 401);
      // An open panel on a network: a stranger must not be able to lock the owner out.
      if (!auth.enabled && !isLoopbackAddress(req.socket.remoteAddress))
        throw new AuthError("local-only", "Set the first password on the computer that runs the panel, or with CAYA_PASSWORD.", 403);
      const next = req.body?.password === null ? null : String(req.body?.password ?? "");
      const token = await auth.setPassword(next, typeof req.body?.current === "string" ? req.body.current : undefined);
      if (next === null) net.setLan(false);
      setCookie(req, res, token);
      res.json({ ok: true });
    })
  );
  r.post(
    "/network",
    h((req, res) => {
      if (!auth.allowed(req)) throw new AuthError("wrong", "Log in first.", 401);
      const on = req.body?.lan === true;
      if (on && !auth.enabled) throw new AuthError("needs-password", "Set a password first.", 409);
      net.setLan(on);
      res.json({ ok: true, restart: !net.hostFixed });
    })
  );
  return r;
}

/** Everything after this needs a login when a password is set. */
export function requireLogin(auth: PanelAuth) {
  return (req: Request, res: Response, next: NextFunction) => {
    if (auth.allowed(req)) return next();
    res.status(401).json({ error: "Log in to the panel first.", code: "login" });
  };
}
