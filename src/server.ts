import { chmodSync, existsSync } from "node:fs";
import { createServer, type IncomingMessage, type Server as HttpServer } from "node:http";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

import express, { type NextFunction, type Request, type Response } from "express";
import * as pty from "node-pty";
import { WebSocketServer, type RawData, type WebSocket } from "ws";

import { isClientMessage, type ClientMessage, type ServerMessage } from "./shared/protocol.js";

export interface ReTermServerOptions {
  host: string;
  port: number;
  strictPort: boolean;
  cwd: string;
  shell?: string;
  authToken?: string;
}

export interface ReTermServerHandle {
  host: string;
  port: number;
  url: string;
  shell: string;
  cwd: string;
  close(): Promise<void>;
}

interface PtySessionOptions {
  cwd: string;
  shell: string;
  authToken?: string;
}

const TOKEN_COOKIE = "reterm_token";
const DEFAULT_PUBLIC_DIR = fileURLToPath(new URL("./public", import.meta.url));
const require = createRequire(import.meta.url);

export async function startReTermServer(options: ReTermServerOptions): Promise<ReTermServerHandle> {
  const shell = options.shell ?? getDefaultShell();
  const publicDir = DEFAULT_PUBLIC_DIR;
  const app = express();

  ensureNodePtyHelperExecutable();

  app.disable("x-powered-by");
  app.use(createAuthMiddleware(options.authToken));

  app.get("/api/health", (_req, res) => {
    res.json({ ok: true, cwd: options.cwd, shell });
  });

  const indexHtml = path.join(publicDir, "index.html");

  app.use(express.static(publicDir, { index: false }));
  app.use((req, res, next) => {
    if (req.method !== "GET" || req.path.startsWith("/api/")) {
      next();
      return;
    }

    if (path.extname(req.path)) {
      next();
      return;
    }

    res.sendFile(indexHtml);
  });

  const server = createServer(app);
  const wss = new WebSocketServer({ noServer: true });
  const sessions = new Set<WebSocket>();

  wss.on("connection", (socket, request) => {
    sessions.add(socket);
    socket.on("close", () => sessions.delete(socket));
    attachPtySession(socket, request, { cwd: options.cwd, shell, authToken: options.authToken });
  });

  server.on("upgrade", (request, socket, head) => {
    const requestUrl = new URL(request.url ?? "/", "http://localhost");

    if (requestUrl.pathname !== "/api/pty") {
      socket.destroy();
      return;
    }

    if (!isAuthorized(request, requestUrl, options.authToken)) {
      socket.write("HTTP/1.1 403 Forbidden\r\n\r\n");
      socket.destroy();
      return;
    }

    wss.handleUpgrade(request, socket, head, (ws) => {
      wss.emit("connection", ws, request);
    });
  });

  const port = await listenWithFallback(server, options.host, options.port, options.strictPort);
  const displayHost = options.host === "0.0.0.0" ? "127.0.0.1" : options.host;
  const url = new URL(`http://${displayHost}:${port}/`);

  if (options.authToken) {
    url.searchParams.set("token", options.authToken);
  }

  return {
    host: options.host,
    port,
    url: url.toString(),
    shell,
    cwd: options.cwd,
    close: () =>
      new Promise((resolve, reject) => {
        for (const session of sessions) {
          session.close();
        }
        wss.close();
        server.close((error) => {
          if (error) {
            reject(error);
            return;
          }
          resolve();
        });
      })
  };
}

function createAuthMiddleware(authToken: string | undefined) {
  return (req: Request, res: Response, next: NextFunction) => {
    if (!authToken) {
      next();
      return;
    }

    const requestUrl = new URL(req.originalUrl, "http://localhost");
    if (requestUrl.searchParams.get("token") === authToken) {
      res.cookie(TOKEN_COOKIE, authToken, {
        httpOnly: true,
        sameSite: "strict",
        secure: false
      });
      next();
      return;
    }

    if (readCookie(req.headers.cookie, TOKEN_COOKIE) === authToken) {
      next();
      return;
    }

    res.status(403).type("text/plain").send("Forbidden");
  };
}

function attachPtySession(socket: WebSocket, request: IncomingMessage, options: PtySessionOptions) {
  const requestUrl = new URL(request.url ?? "/", "http://localhost");
  const cols = parseDimension(requestUrl.searchParams.get("cols"), 80);
  const rows = parseDimension(requestUrl.searchParams.get("rows"), 24);
  let terminal: pty.IPty | undefined;

  try {
    terminal = pty.spawn(options.shell, [], {
      name: "xterm-256color",
      cols,
      rows,
      cwd: options.cwd,
      env: {
        ...process.env,
        COLORTERM: "truecolor",
        RETERM: "1",
        TERM: "xterm-256color"
      }
    });
  } catch (error) {
    send(socket, {
      type: "error",
      message: error instanceof Error ? error.message : "Failed to spawn PTY"
    });
    socket.close();
    return;
  }

  send(socket, { type: "ready", shell: options.shell, cwd: options.cwd });

  terminal.onData((data) => {
    send(socket, { type: "output", data });
  });

  terminal.onExit(({ exitCode, signal }) => {
    send(socket, { type: "exit", exitCode, signal: signal ?? null });
  });

  socket.on("message", (raw) => {
    const message = parseClientMessage(raw);
    if (!message || !terminal) {
      return;
    }

    handleClientMessage(terminal, message);
  });

  socket.on("close", () => {
    if (!terminal) {
      return;
    }

    terminal.kill();
    terminal = undefined;
  });
}

function handleClientMessage(terminal: pty.IPty, message: ClientMessage) {
  switch (message.type) {
    case "input":
      terminal.write(message.data);
      return;
    case "resize":
      terminal.resize(message.cols, message.rows);
      return;
    case "ping":
      return;
  }
}

function parseClientMessage(raw: RawData): ClientMessage | null {
  try {
    const payload = Array.isArray(raw) ? Buffer.concat(raw).toString("utf8") : raw.toString("utf8");
    const parsed: unknown = JSON.parse(payload);
    return isClientMessage(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

function send(socket: WebSocket, message: ServerMessage) {
  if (socket.readyState === socket.OPEN) {
    socket.send(JSON.stringify(message));
  }
}

function isAuthorized(request: IncomingMessage, requestUrl: URL, authToken: string | undefined) {
  if (!authToken) {
    return true;
  }

  if (requestUrl.searchParams.get("token") === authToken) {
    return true;
  }

  return readCookie(request.headers.cookie, TOKEN_COOKIE) === authToken;
}

function readCookie(header: string | undefined, name: string) {
  if (!header) {
    return undefined;
  }

  for (const part of header.split(";")) {
    const [rawKey, ...rawValue] = part.trim().split("=");
    if (rawKey === name) {
      return decodeURIComponent(rawValue.join("="));
    }
  }

  return undefined;
}

function parseDimension(value: string | null, fallback: number) {
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed <= 0) {
    return fallback;
  }
  return parsed;
}

async function listenWithFallback(
  server: HttpServer,
  host: string,
  preferredPort: number,
  strictPort: boolean
) {
  const maxAttempts = preferredPort === 0 || strictPort ? 1 : 20;

  for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
    const port = preferredPort === 0 ? 0 : preferredPort + attempt;

    try {
      return await listenOnce(server, host, port);
    } catch (error) {
      if (!isAddressInUse(error) || attempt === maxAttempts - 1) {
        throw error;
      }
    }
  }

  throw new Error("No available port found");
}

function listenOnce(server: HttpServer, host: string, port: number) {
  return new Promise<number>((resolve, reject) => {
    const onError = (error: Error) => {
      server.off("listening", onListening);
      reject(error);
    };

    const onListening = () => {
      server.off("error", onError);
      const address = server.address();
      if (!address || typeof address === "string") {
        reject(new Error("Unable to resolve listening address"));
        return;
      }
      resolve(address.port);
    };

    server.once("error", onError);
    server.once("listening", onListening);
    server.listen(port, host);
  });
}

function isAddressInUse(error: unknown) {
  return (
    error instanceof Error &&
    "code" in error &&
    (error as NodeJS.ErrnoException).code === "EADDRINUSE"
  );
}

function getDefaultShell() {
  if (process.platform === "win32") {
    return process.env.ComSpec ?? "powershell.exe";
  }

  return process.env.SHELL ?? "/bin/sh";
}

function ensureNodePtyHelperExecutable() {
  if (process.platform === "win32") {
    return;
  }

  let packageRoot: string;
  try {
    packageRoot = path.dirname(require.resolve("node-pty/package.json"));
  } catch {
    return;
  }

  const candidates = [
    path.join(packageRoot, "prebuilds", `${process.platform}-${process.arch}`, "spawn-helper"),
    path.join(packageRoot, "build", "Release", "spawn-helper"),
    path.join(packageRoot, "build", "Debug", "spawn-helper")
  ];

  for (const candidate of candidates) {
    if (!existsSync(candidate)) {
      continue;
    }

    try {
      chmodSync(candidate, 0o755);
    } catch {
      // If chmod is unavailable, node-pty will surface the spawn error.
    }
  }
}
