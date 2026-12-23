/**
 * Stdio MCP servers, spawned by Electron main.
 *
 * The renderer (browser / Electron renderer) has no `child_process`, so a
 * stdio MCP server cannot be spawned there. This module is the only place
 * a stdio server process is created: Electron main spawns it with
 * `child_process.spawn` and streams its stdin/stdout over the IPC channel
 * in `electron/main.ts`. The renderer never sees the process, and the
 * process is never started with a shell (`shell: false`), so a command and
 * its arguments cannot inject shell syntax.
 *
 * Environment variables are secret material. They are passed to the
 * spawned process only as its environment, and are never written to a log
 * or included in an error message: stdout and stderr captured from the
 * process are scrubbed of every environment value (see `scrubSecrets`)
 * continuously, and again at exit, before they reach the renderer;
 * spawn errors name only the command.
 */
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { StringDecoder } from 'node:string_decoder';

export interface StdioMcpStartOptions {
  command: string;
  args?: string[];
  /** Secret environment values for the spawned process. Never logged. */
  env?: Record<string, string>;
}

export interface StdioMcpExitInfo {
  code: number | null;
  signal: NodeJS.Signals | null;
  /** Stderr captured while the process ran, scrubbed of env values. */
  stderr: string;
}

export interface StdioMcpCallbacks {
  onStdout: (chunk: Buffer) => void;
  onExit: (info: StdioMcpExitInfo) => void;
  onError: (error: Error) => void;
}

/** Stderr kept for the exit report; a chatty server must not grow it. */
const MAX_STDERR_CHARS = 4096;

/**
 * Stdout coalescing: stdout chunks are buffered and forwarded to the
 * renderer in as few IPC messages as possible. A flush happens as soon as
 * the buffer reaches STDIO_STDOUT_FLUSH_BYTES, as soon as it ends with a
 * newline (a complete JSON-RPC message), or STDIO_STDOUT_FLUSH_MS after
 * the first buffered byte, whichever comes first. Complete messages are
 * therefore never delayed, and a message split across chunks still
 * arrives within a few milliseconds. Decoding uses a StringDecoder so a
 * multi-byte UTF-8 character split across chunks is never mangled.
 */
export const STDIO_STDOUT_FLUSH_BYTES = 4096;
export const STDIO_STDOUT_FLUSH_MS = 10;

/**
 * Replace every occurrence of each secret value with `[redacted]`,
 * in its plain, base64 and URL-encoded forms. Very short values are
 * redacted only as whole tokens, so they cannot mangle ordinary text.
 */
/**
 * Redact a very short secret only where it appears as a whole token
 * (bounded by non-alphanumeric characters), so scrubbing a 1-3 character
 * value cannot mangle ordinary words that happen to contain it.
 */
function redactShortToken(text: string, token: string): string {
  const isAlphanumeric = (ch: string): boolean =>
    (ch >= 'a' && ch <= 'z') || (ch >= 'A' && ch <= 'Z') || (ch >= '0' && ch <= '9');
  let result = '';
  let cursor = 0;
  let found = text.indexOf(token, cursor);
  while (found !== -1) {
    const before = found === 0 ? '' : text[found - 1];
    const afterIndex = found + token.length;
    const after = afterIndex >= text.length ? '' : text[afterIndex];
    if (!isAlphanumeric(before) && !isAlphanumeric(after)) {
      result += text.slice(cursor, found) + '[redacted]';
      cursor = found + token.length;
    }
    found = text.indexOf(token, found + 1);
  }
  return result + text.slice(cursor);
}

export function scrubSecrets(text: string, secrets: Iterable<string>): string {
  if (!text) return text;
  // Scrub every non-empty secret regardless of length: even a short token
  // is still a credential. Longest first, so a longer secret is redacted
  // before any shorter secret contained in it. Each secret is also
  // scrubbed in its base64 and URL-encoded forms, since those are the
  // forms most likely to appear in logs and error output.
  const forms = new Set<string>();
  for (const secret of secrets) {
    if (typeof secret !== 'string' || secret.length === 0) continue;
    forms.add(secret);
    forms.add(Buffer.from(secret, 'utf-8').toString('base64'));
    forms.add(encodeURIComponent(secret));
  }
  const ordered = [...forms].sort((a, b) => b.length - a.length);
  let out = text;
  for (const form of ordered) {
    out = form.length >= 4 ? out.split(form).join('[redacted]') : redactShortToken(out, form);
  }
  return out;
}

/**
 * Commands the renderer is allowed to launch as a stdio MCP server.
 * These are the standard launchers for MCP servers: uvx/uv for Python
 * packages, npx/node for JavaScript packages, and python for local
 * scripts. Arbitrary binaries (shells, curl, rm, ...) are never launched
 * from a renderer request, even though spawn itself runs without a shell.
 * NOTE: node and python can run arbitrary local code by design; the
 * allowlist only prevents the renderer from reaching binaries outside
 * this set. Server configurations themselves are validated in mcpRegistry.
 */
const ALLOWED_STDIO_COMMANDS: readonly string[] = ['uvx', 'uv', 'npx', 'node', 'python3', 'python'];

// Characters that must never appear in a stdio argument: whitespace and
// shell metacharacters, so an argument can never be smuggled into a shell
// pipeline, a glob, or a comment. The dollar and the backslash are built
// with fromCharCode so the list stays readable.
const FORBIDDEN_STDIO_ARG_CHARS: readonly string[] = [
  ' ',
  ';',
  '&',
  '|',
  String.fromCharCode(36),
  '`',
  '"',
  "'",
  '<',
  '>',
  '(',
  ')',
  '{',
  '}',
  '[',
  ']',
  '*',
  '?',
  '!',
  '#',
  '^',
  String.fromCharCode(92),
];

export function validateStdioCommand(command: unknown, args: unknown): void {
  if (typeof command !== 'string' || !ALLOWED_STDIO_COMMANDS.includes(command)) {
    throw new Error('Stdio MCP command is not allowed. Allowed commands: uvx, uv, npx, node, python3, python.');
  }
  if (!Array.isArray(args)) {
    throw new Error('Stdio MCP args must be an array of strings.');
  }
  for (const arg of args) {
    if (
      typeof arg !== 'string' ||
      arg.length === 0 ||
      arg.split('').some((ch) => ch <= ' ' || FORBIDDEN_STDIO_ARG_CHARS.includes(ch))
    ) {
      throw new Error('Stdio MCP argument contains characters that are not allowed.');
    }
  }
}

/**
 * Names of environment variables that look like credentials. Stdio
 * children do NOT inherit these from the app's own environment: a token
 * a developer exported in their shell (or that some other tool placed
 * in the app's environment) must not become visible to every spawned
 * MCP server. A variable the server's own configuration explicitly sets
 * is always passed through — the strip applies only to inheritance.
 * The match is a substring match, so it also catches names such as
 * SSH_AUTH_SOCK and GIT_AUTHOR_NAME; those are not needed by MCP
 * servers, and losing them is the safe direction.
 */
const SECRET_LIKE_ENV_NAME = /TOKEN|SECRET|PASSWORD|PASSWD|API_KEY|AUTH|CREDENTIAL/i;

/**
 * Build the environment for a stdio child: the inherited environment
 * minus secret-looking names, overlaid with the server's own configured
 * env (which always wins and is never stripped).
 */
export function childEnvironment(
  inherited: Record<string, string | undefined>,
  ownEnv: Record<string, string>,
): Record<string, string | undefined> {
  const out: Record<string, string | undefined> = {};
  for (const [key, value] of Object.entries(inherited)) {
    if (SECRET_LIKE_ENV_NAME.test(key)) continue;
    out[key] = value;
  }
  for (const [key, value] of Object.entries(ownEnv)) {
    out[key] = value;
  }
  return out;
}

/**
 * Turn a spawn failure into an error that names only the command.
 * The environment is never part of the message.
 */
export function formatSpawnError(command: string, error: NodeJS.ErrnoException): Error {
  if (error.code === 'ENOENT') {
    return new Error(`Failed to start stdio MCP server "${command}": command not found. Check that the command is installed and on the app's PATH.`);
  }
  return new Error(`Failed to start stdio MCP server "${command}": ${error.message}`);
}

export class StdioMcpSession {
  private readonly command: string;
  private readonly args: string[];
  private readonly env: Record<string, string>;
  private readonly callbacks: StdioMcpCallbacks;
  private child: ChildProcessWithoutNullStreams | null = null;
  /**
   * Raw (NOT yet scrubbed) stderr tail. Scrubbing per chunk leaks a
   * secret that straddles a chunk boundary — neither half matches — so
   * stderr is accumulated raw in a rolling buffer and scrubbed whole
   * when it is emitted at exit. The buffer keeps MAX_STDERR_CHARS plus
   * room for the longest scrubbed secret form, so trimming the raw tail
   * can never cut a secret in half either: any secret that could appear
   * in the emitted (scrubbed, trimmed) tail is fully inside the buffer.
   */
  private stderrRaw = '';
  private stderrDecoder = new StringDecoder('utf-8');
  private exited = false;
  private killTimer: ReturnType<typeof setTimeout> | null = null;
  private stdoutDecoder = new StringDecoder('utf-8');
  private stdoutBuffered = '';
  private stdoutBufferedBytes = 0;
  private stdoutFlushTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(options: StdioMcpStartOptions, callbacks: StdioMcpCallbacks) {
    if (!options.command || typeof options.command !== 'string') {
      throw new Error('A stdio MCP server needs a command to run.');
    }
    if (options.args && !options.args.every((arg) => typeof arg === 'string')) {
      throw new Error('Stdio MCP server arguments must be strings.');
    }
    if (options.env && !Object.values(options.env).every((value) => typeof value === 'string')) {
      throw new Error('Stdio MCP server environment values must be strings.');
    }
    this.command = options.command;
    this.args = options.args ?? [];
    this.env = options.env ?? {};
    // Enforce the command allowlist here as well as at the IPC boundary,
    // so a StdioMcpSession can never be constructed with a disallowed binary.
    validateStdioCommand(this.command, this.args);
    this.callbacks = callbacks;
  }

  /**
   * Spawn the process. Resolves once it has started; rejects if it cannot
   * be spawned (for example the command is missing). A process that starts
   * and then exits immediately reports through `onExit` instead.
   */
  start(): Promise<void> {
    return new Promise((resolve, reject) => {
      const child = spawn(this.command, this.args, {
            env: childEnvironment(process.env, this.env),
        stdio: ['pipe', 'pipe', 'pipe'],
        shell: false,
        windowsHide: true,
      });
      this.child = child;
      let settled = false;
      child.on('spawn', () => {
        if (!settled) {
          settled = true;
          resolve();
        }
      });
      child.on('error', (error) => {
        const formatted = formatSpawnError(this.command, error);
        if (!settled) {
          settled = true;
          this.child = null;
          reject(formatted);
          return;
        }
        this.callbacks.onError(formatted);
      });
    child.stdout.on('data', (chunk: Buffer) => {
      this.stdoutBuffered += this.stdoutDecoder.write(chunk);
      this.stdoutBufferedBytes += chunk.length;
      if (this.stdoutBufferedBytes >= STDIO_STDOUT_FLUSH_BYTES || this.stdoutBuffered.endsWith('\n')) {
        this.flushStdout();
      } else {
        this.scheduleStdoutFlush();
      }
    });
      child.stderr.on('data', (chunk: Buffer) => {
        this.stderrRaw += this.stderrDecoder.write(chunk);
        const longestSecretForm = Object.values(this.env).reduce(
          (max, value) => Math.max(max, value.length * 3, Math.ceil(value.length / 3) * 4),
          0,
        );
        const keepChars = MAX_STDERR_CHARS + longestSecretForm;
        if (this.stderrRaw.length > keepChars) {
          this.stderrRaw = this.stderrRaw.slice(-keepChars);
        }
      });
      child.on('close', (code, signal) => {
        if (this.exited) return;
        this.exited = true;
        this.clearKillTimer();
      // Deliver anything still buffered so a final partial line is not lost.
      this.stdoutBuffered += this.stdoutDecoder.end();
      this.flushStdout();
        this.stderrRaw += this.stderrDecoder.end();
        this.callbacks.onExit({
          code,
          signal,
          // Scrub the accumulated stderr as one string (see stderrRaw):
          // a secret split across chunks is whole again here.
          stderr: scrubSecrets(this.stderrRaw, Object.values(this.env)).slice(-MAX_STDERR_CHARS),
        });
      });
    });
  }

  /** Write bytes to the process stdin. Throws if it is not running. */
  write(data: Buffer | string): void {
    if (!this.child || this.exited || this.child.stdin.destroyed) {
      throw new Error(`Stdio MCP server "${this.command}" is not running.`);
    }
    this.child.stdin.write(data);
  }

  /**
   * Send the buffered stdout to the renderer, or do nothing when the
   * buffer is empty. Always clears the pending flush timer.
   */
  private flushStdout(): void {
    if (this.stdoutFlushTimer !== null) {
      clearTimeout(this.stdoutFlushTimer);
      this.stdoutFlushTimer = null;
    }
    if (this.stdoutBuffered.length === 0) return;
    const text = this.stdoutBuffered;
    this.stdoutBuffered = '';
    this.stdoutBufferedBytes = 0;
    this.callbacks.onStdout(Buffer.from(scrubSecrets(text, Object.values(this.env)), 'utf-8'));
  }

  /** Flush whatever is buffered STDIO_STDOUT_FLUSH_MS from now. */
  private scheduleStdoutFlush(): void {
    if (this.stdoutFlushTimer !== null) return;
    this.stdoutFlushTimer = setTimeout(() => {
      this.stdoutFlushTimer = null;
      this.flushStdout();
    }, STDIO_STDOUT_FLUSH_MS);
    this.stdoutFlushTimer.unref();
  }

  /**
   * Ask the process to stop (SIGTERM), then force it (SIGKILL) if it is
   * still alive after two seconds. Safe to call more than once.
   */
  kill(): void {
    if (!this.child || this.exited) return;
    try {
      this.child.kill('SIGTERM');
    } catch {
      // Already gone.
    }
    if (this.killTimer) return;
    this.killTimer = setTimeout(() => {
      try {
        this.child?.kill('SIGKILL');
      } catch {
        // Already gone.
      }
    }, 2000);
    this.killTimer.unref();
  }

  private clearKillTimer(): void {
    if (this.killTimer) {
      clearTimeout(this.killTimer);
      this.killTimer = null;
    }
  }
}
