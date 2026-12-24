/**
 * @fileoverview The real server as a child process on stdio, and a client for it. The MCP SDK's own
 * client is a package this project doesn't have, so this one writes the protocol's lines itself.
 * @module tests/helpers/server-process
 */

import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { z } from '@cyanheads/mcp-ts-core';

const pathOf = (file: string) => fileURLToPath(new URL(file, import.meta.url));

/** One line of the protocol. A notification has no ID. */
const lineSchema = z.object({
  jsonrpc: z.literal('2.0'),
  id: z.number().optional(),
  result: z.unknown().optional(),
  error: z.object({ code: z.number(), message: z.string() }).optional(),
});

type Line = z.output<typeof lineSchema>;

/** How the server ended, and what it wrote besides the protocol. */
export interface Ending {
  readonly code: number | null;
  /** Addresses it tried to reach. */
  readonly requests: readonly string[];
}

/** A running server. */
export interface ServerProcess {
  /** The result of `initialize`. */
  readonly greeting: unknown;
  /** Sends a request and returns its result. A protocol error is thrown. */
  request(method: string, params?: Readonly<Record<string, unknown>>): Promise<unknown>;
  /** Closes the pipe, as a client does when it is done, and waits for the server to end. */
  stop(): Promise<Ending>;
}

/**
 * Starts `src/index.ts` with the runtime the test runs on, in an empty directory of its own, and
 * greets it as a client does. It gets none of this process's variables but `PATH`.
 */
export async function startServer(
  variables: Readonly<Record<string, string>> = {},
): Promise<ServerProcess> {
  const directory = mkdtempSync(join(tmpdir(), 'rockchem-server-'));
  const child = spawn(
    process.execPath,
    [
      process.versions.bun ? '--preload' : '--import',
      pathOf('./run-from-source.ts'),
      pathOf('../../src/index.ts'),
    ],
    {
      cwd: directory,
      env: {
        PATH: process.env.PATH,
        LOGS_DIR: directory,
        MCP_TRANSPORT_TYPE: 'stdio',
        ...variables,
      },
    },
  );

  let written = '';
  child.stderr.setEncoding('utf8').on('data', (text: string) => {
    written += text;
  });
  const waiting = new Map<number, (line: Line) => void>();
  createInterface({ input: child.stdout }).on('line', (text) => {
    // Anything else on standard output breaks a client, so it breaks the test too.
    const line = lineSchema.parse(JSON.parse(text));
    if (line.id !== undefined) waiting.get(line.id)?.(line);
  });
  const ended = once(child, 'close').then(([code]) => {
    rmSync(directory, { recursive: true, force: true });
    return code as number | null;
  });

  const send = (message: object) =>
    child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`);
  let lastId = 0;
  const request: ServerProcess['request'] = async (method, params = {}) => {
    lastId += 1;
    const id = lastId;
    const answer = new Promise<Line>((resolve) => {
      waiting.set(id, resolve);
    });
    send({ id, method, params });
    const gone = ended.then((code) => {
      throw new Error(`The server ended with ${code} before it answered ${method}:\n${written}`);
    });
    const { error, result } = await Promise.race([answer, gone]);
    waiting.delete(id);
    if (error) throw Object.assign(new Error(error.message), { code: error.code });
    return result;
  };

  const greeting = await request('initialize', {
    protocolVersion: '2025-11-25',
    capabilities: {},
    clientInfo: { name: 'test-client', version: '1.0.0' },
  });
  send({ method: 'notifications/initialized' });

  return {
    greeting,
    request,
    async stop() {
      child.stdin.end();
      const code = await ended;
      return {
        code,
        requests: [...written.matchAll(/^REQUEST (.+)$/gm)].map(([, url = '']) => url),
      };
    },
  };
}
