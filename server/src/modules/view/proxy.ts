import * as http from "http";
import type { Duplex } from "stream";
import { Router } from "express";
import { viewStatus } from "./session";

/**
 * The 3D view runs on its own port on this computer. Serving it through the panel's address makes
 * it work from other devices and puts it behind the same checks and login.
 */
export const viewPagePath = (botId: string) => `/api/bots/${encodeURIComponent(botId)}/view/page/`;
const PAGE = /^\/api\/bots\/([^/?]+)\/view\/page(\/[^]*)$/;

function forwardHeaders(headers: http.IncomingHttpHeaders, port: number): http.OutgoingHttpHeaders {
  const out: http.OutgoingHttpHeaders = { ...headers, host: `127.0.0.1:${port}` };
  // the login stays with the panel
  delete out.cookie;
  delete out.authorization;
  delete out.origin;
  return out;
}

export function createViewProxy(): Router {
  const r = Router({ mergeParams: true });
  r.use((req, res) => {
    const botId = (req.params as { id?: string }).id ?? "";
    if (!req.originalUrl.split("?")[0]!.includes("/view/page/")) return void res.redirect(302, viewPagePath(botId));
    const { port } = viewStatus(botId);
    if (!port) return void res.status(404).json({ error: "The 3D view is not running." });
    const up = http.request({ host: "127.0.0.1", port, method: req.method, path: req.url, headers: forwardHeaders(req.headers, port) }, (answer) => {
      res.writeHead(answer.statusCode ?? 502, answer.headers);
      answer.pipe(res);
      answer.on("error", () => res.destroy());
    });
    up.on("error", () => {
      if (!res.headersSent) res.status(502).json({ error: "The 3D view stopped." });
      else res.destroy();
    });
    res.on("close", () => up.destroy());
    req.pipe(up);
  });
  return r;
}

/** Bot id when the upgrade is for a 3D view page, otherwise null. */
export function viewUpgradeTarget(url: string | undefined): { botId: string; path: string } | null {
  const m = PAGE.exec(url ?? "");
  if (!m) return null;
  try {
    return { botId: decodeURIComponent(m[1]!), path: m[2]! };
  } catch {
    return null;
  }
}

export function proxyViewUpgrade(req: http.IncomingMessage, socket: Duplex, head: Buffer, target: { botId: string; path: string }): void {
  const { port } = viewStatus(target.botId);
  if (!port) return void socket.destroy();
  const up = http.request({ host: "127.0.0.1", port, method: "GET", path: target.path, headers: forwardHeaders(req.headers, port) });
  up.on("upgrade", (answer, upSocket, upHead) => {
    const lines = [`HTTP/1.1 101 Switching Protocols`];
    for (let i = 0; i < answer.rawHeaders.length; i += 2) lines.push(`${answer.rawHeaders[i]}: ${answer.rawHeaders[i + 1]}`);
    socket.write(lines.join("\r\n") + "\r\n\r\n");
    if (upHead.length) socket.write(upHead);
    if (head.length) upSocket.write(head);
    const end = () => {
      socket.destroy();
      upSocket.destroy();
    };
    for (const s of [socket, upSocket]) s.on("error", end).on("close", end);
    upSocket.pipe(socket);
    socket.pipe(upSocket);
  });
  up.on("response", () => socket.destroy());
  up.on("error", () => socket.destroy());
  socket.on("error", () => up.destroy());
  up.end();
}
