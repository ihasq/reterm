export type ClientMessage =
  | { type: "input"; data: string }
  | { type: "resize"; cols: number; rows: number }
  | { type: "ping" };

export type ServerMessage =
  | { type: "output"; data: string }
  | { type: "ready"; shell: string; cwd: string }
  | { type: "exit"; exitCode: number | null; signal: number | null }
  | { type: "error"; message: string };

export function isClientMessage(value: unknown): value is ClientMessage {
  if (!value || typeof value !== "object") {
    return false;
  }

  const candidate = value as Record<string, unknown>;

  if (candidate.type === "ping") {
    return true;
  }

  if (candidate.type === "input") {
    return typeof candidate.data === "string";
  }

  if (candidate.type === "resize") {
    return (
      Number.isInteger(candidate.cols) &&
      Number.isInteger(candidate.rows) &&
      Number(candidate.cols) > 0 &&
      Number(candidate.rows) > 0
    );
  }

  return false;
}
