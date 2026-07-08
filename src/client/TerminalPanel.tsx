import { useCallback, useEffect, useRef, useState } from "react";
import { Terminal, useTerminal } from "@wterm/react";
import type { IDockviewPanelProps } from "dockview-react";

import type { ClientMessage, ServerMessage } from "../shared/protocol";

export interface TerminalPanelParams {
  createdAt: number;
}

type ConnectionState = "connecting" | "connected" | "closed" | "error";

export function TerminalPanel({ api }: IDockviewPanelProps<TerminalPanelParams>) {
  const terminal = useTerminal();
  const socketRef = useRef<WebSocket | null>(null);
  const readyRef = useRef(false);
  const pendingOutputRef = useRef<string[]>([]);
  const lastSizeRef = useRef({ cols: 80, rows: 24 });
  const [connectionState, setConnectionState] = useState<ConnectionState>("connecting");

  const write = useCallback(
    (data: string) => {
      if (!readyRef.current) {
        pendingOutputRef.current.push(data);
        return;
      }
      terminal.write(data);
    },
    [terminal]
  );

  useEffect(() => {
    const socket = new WebSocket(createPtyUrl(api.id, lastSizeRef.current));
    socketRef.current = socket;

    socket.addEventListener("open", () => {
      setConnectionState("connected");
      send(socket, { type: "resize", ...lastSizeRef.current });
    });

    socket.addEventListener("message", (event) => {
      const message = parseServerMessage(event.data);
      if (!message) {
        return;
      }

      switch (message.type) {
        case "ready":
          api.setTitle(shortShellName(message.shell));
          return;
        case "output":
          write(message.data);
          return;
        case "exit":
          setConnectionState("closed");
          write(`\r\n[process exited: ${message.exitCode ?? message.signal ?? "unknown"}]\r\n`);
          return;
        case "error":
          setConnectionState("error");
          write(`\r\n[reterm error: ${message.message}]\r\n`);
          return;
      }
    });

    socket.addEventListener("close", () => {
      setConnectionState((current) => (current === "closed" ? current : "closed"));
    });

    socket.addEventListener("error", () => {
      setConnectionState("error");
    });

    const activeDisposable = api.onDidActiveChange((event) => {
      if (event.isActive) {
        terminal.focus();
      }
    });

    return () => {
      activeDisposable.dispose();
      socket.close();
      socketRef.current = null;
    };
  }, [api, terminal, write]);

  const handleData = useCallback((data: string) => {
    const socket = socketRef.current;
    if (socket?.readyState === WebSocket.OPEN) {
      send(socket, { type: "input", data });
    }
  }, []);

  const handleResize = useCallback((cols: number, rows: number) => {
    lastSizeRef.current = { cols, rows };
    const socket = socketRef.current;
    if (socket?.readyState === WebSocket.OPEN) {
      send(socket, { type: "resize", cols, rows });
    }
  }, []);

  const handleReady = useCallback(() => {
    readyRef.current = true;
    for (const chunk of pendingOutputRef.current.splice(0)) {
      terminal.write(chunk);
    }
    if (api.isActive) {
      terminal.focus();
    }
  }, [api, terminal]);

  return (
    <div className="terminal-panel" data-state={connectionState}>
      <Terminal
        ref={terminal.ref}
        className="terminal-instance"
        cols={lastSizeRef.current.cols}
        rows={lastSizeRef.current.rows}
        autoResize
        cursorBlink
        onData={handleData}
        onResize={handleResize}
        onReady={handleReady}
      />
      <div className="terminal-status" aria-hidden="true">
        <span className="status-dot" />
      </div>
    </div>
  );
}

function send(socket: WebSocket, message: ClientMessage) {
  socket.send(JSON.stringify(message));
}

function createPtyUrl(panelId: string, size: { cols: number; rows: number }) {
  const protocol = window.location.protocol === "https:" ? "wss:" : "ws:";
  const params = new URLSearchParams({
    panel: panelId,
    cols: String(size.cols),
    rows: String(size.rows)
  });
  const token = new URLSearchParams(window.location.search).get("token");
  if (token) {
    params.set("token", token);
  }
  return `${protocol}//${window.location.host}/api/pty?${params.toString()}`;
}

function parseServerMessage(data: unknown): ServerMessage | null {
  if (typeof data !== "string") {
    return null;
  }

  try {
    return JSON.parse(data) as ServerMessage;
  } catch {
    return null;
  }
}

function shortShellName(shell: string) {
  const normalized = shell.replace(/\\/g, "/");
  return normalized.split("/").pop() || "terminal";
}
