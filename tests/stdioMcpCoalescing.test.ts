import { describe, expect, it } from 'vitest';
import { join } from 'node:path';
import {
  StdioMcpSession,
  STDIO_STDOUT_FLUSH_BYTES,
  STDIO_STDOUT_FLUSH_MS,
  type StdioMcpExitInfo,
} from '../electron/stdioMcp.js';

const FIXTURE = join(process.cwd(), 'tests/fixtures/chunk-writer.mjs');
const LINE = '{"jsonrpc":"2.0","id":1,"result":"ok"}\n';
const PARTIAL = 'partial-chunk-no-newline';

const letter = (i: number): string => String.fromCharCode(97 + (i % 26));

/** Run the chunk writer and collect every onStdout call, in order. */
async function collectOutput(args: string[]): Promise<{ calls: Buffer[]; exit: StdioMcpExitInfo }> {
  const calls: Buffer[] = [];
  let exitInfo: StdioMcpExitInfo | null = null;
  let resolveExit!: () => void;
  const exited = new Promise<void>((resolve) => {
    resolveExit = resolve;
  });
  const session = new StdioMcpSession(
    { command: 'node', args: [FIXTURE, ...args] },
    {
      onStdout: (chunk) => {
        calls.push(chunk);
      },
      onExit: (info) => {
        exitInfo = info;
        resolveExit();
      },
      onError: () => undefined,
    },
  );
  await session.start();
  await exited;
  // The close handler flushes before onExit, so all output is already
  // delivered; wait a beat so a stray timer flush would also land.
  await new Promise((resolve) => setTimeout(resolve, 50));
  if (exitInfo === null) throw new Error('chunk writer exited without an exit info');
  return { calls, exit: exitInfo };
}

describe('stdio stdout chunk coalescing', () => {
  it('coalesces many small chunks into few sends, preserving order and bytes', async () => {
    const { calls } = await collectOutput(['burst', '20', '50', '1']);
    const expected = Array.from({ length: 20 }, (_, i) => letter(i).repeat(50)).join('');
    expect(Buffer.concat(calls).toString('utf-8')).toBe(expected);
    expect(calls.length).toBeGreaterThanOrEqual(1);
    expect(calls.length).toBeLessThan(20);
  });

  it('flushes a complete line immediately, before a later partial chunk', async () => {
    const { calls } = await collectOutput(['line-then-partial', '5']);
    expect(calls).toHaveLength(2);
    expect(calls[0].toString('utf-8')).toBe(LINE);
    expect(Buffer.concat(calls).toString('utf-8')).toBe(LINE + PARTIAL);
  });
  it('flushes a large burst at the size threshold', async () => {
    const total = 20480;
    const piece = 2048;
    const { calls } = await collectOutput(['big', String(total), String(piece), '1']);
    const expected = Array.from({ length: total / piece }, (_, i) => letter(i).repeat(piece)).join('');
    expect(Buffer.concat(calls).toString('utf-8')).toBe(expected);
    expect(calls.length).toBeGreaterThanOrEqual(1);
    expect(calls.length).toBeLessThanOrEqual(12);
    const largest = Math.max(...calls.map((call) => call.length));
    expect(largest).toBeGreaterThanOrEqual(STDIO_STDOUT_FLUSH_BYTES);
  });

  it('keeps a multi-byte character split across chunks intact', async () => {
    const { calls } = await collectOutput(['split-emoji', '2']);
    expect(Buffer.concat(calls).toString('utf-8')).toBe('\u{1F600}');
    expect(calls.length).toBeGreaterThanOrEqual(1);
  });

  it('uses the 4 KB / 10 ms flush thresholds', () => {
    expect(STDIO_STDOUT_FLUSH_BYTES).toBe(4096);
    expect(STDIO_STDOUT_FLUSH_MS).toBe(10);
  });
});
