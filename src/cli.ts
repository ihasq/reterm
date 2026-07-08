#!/usr/bin/env node
import crypto from "node:crypto";
import { createRequire } from "node:module";
import path from "node:path";
import process from "node:process";

import { startReTermServer } from "./server.js";

interface CliOptions {
  host: string;
  port: number;
  strictPort: boolean;
  cwd: string;
  shell?: string;
  authToken?: string;
}

const require = createRequire(import.meta.url);
const { version: VERSION } = require("../package.json") as { version: string };

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});

async function main() {
  const options = parseArgs(process.argv.slice(2));
  const server = await startReTermServer(options);

  console.log(`ReTerm ${VERSION}`);
  console.log(`URL:   ${server.url}`);
  console.log(`CWD:   ${server.cwd}`);
  console.log(`Shell: ${server.shell}`);
  console.log("Press Ctrl-C to stop.");

  const shutdown = async () => {
    await server.close();
    process.exit(0);
  };

  process.once("SIGINT", shutdown);
  process.once("SIGTERM", shutdown);
}

function parseArgs(args: string[]): CliOptions {
  const options: CliOptions = {
    host: process.env.RETERM_HOST ?? "127.0.0.1",
    port: Number(process.env.RETERM_PORT ?? 8787),
    strictPort: false,
    cwd: process.cwd(),
    authToken: crypto.randomBytes(16).toString("hex")
  };

  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index];

    switch (arg) {
      case "--help":
      case "-h":
        printHelp();
        process.exit(0);
      case "--version":
      case "-v":
        console.log(VERSION);
        process.exit(0);
      case "--host":
        options.host = readValue(args, ++index, "--host");
        break;
      case "--port":
        options.port = parsePort(readValue(args, ++index, "--port"));
        options.strictPort = true;
        break;
      case "--cwd":
        options.cwd = path.resolve(readValue(args, ++index, "--cwd"));
        break;
      case "--shell":
        options.shell = readValue(args, ++index, "--shell");
        break;
      case "--no-token":
        options.authToken = undefined;
        break;
      default:
        throw new Error(`Unknown argument: ${arg}`);
    }
  }

  if (!Number.isInteger(options.port) || options.port < 0 || options.port > 65535) {
    throw new Error(`Invalid port: ${options.port}`);
  }

  return options;
}

function readValue(args: string[], index: number, flag: string) {
  const value = args[index];
  if (!value || value.startsWith("-")) {
    throw new Error(`Missing value for ${flag}`);
  }
  return value;
}

function parsePort(value: string) {
  const port = Number(value);
  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    throw new Error(`Invalid port: ${value}`);
  }
  return port;
}

function printHelp() {
  console.log(`ReTerm ${VERSION}

Usage:
  reterm [options]

Options:
  --host <host>     Host to bind (default: 127.0.0.1)
  --port <port>     Port to bind (default: 8787, tries next free port)
  --cwd <path>      Working directory for new terminal panes
  --shell <path>    Shell executable for new terminal panes
  --no-token        Disable local access token
  -v, --version     Print version
  -h, --help        Print help
`);
}
