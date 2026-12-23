import type { BrokerConnectionConfig, McpTransport } from '../types/broker.js';
import { ENV_VALUE_MASK } from './mcpEnvText.js';

/**
 * MCP registry — the single source of truth for registered MCP servers.
 *
 * Research (2026-11-23, docs.robinhood.com / robinhood.com support):
 * the official Robinhood Trading MCP server is a remote Streamable HTTP
 * server at https://agent.robinhood.com/mcp/trading, OAuth sign-in on
 * Robinhood's own page. Its OAuth authorization-server metadata
 * (https://agent.robinhood.com/.well-known/oauth-authorization-server/mcp/trading)
 * lists authorization_endpoint https://robinhood.com/oauth, token_endpoint
 * https://api.robinhood.com/oauth2/token/, code_challenge S256 and
 * token_endpoint_auth_methods ["none"] (public client, dynamic client
 * registration). The full tool inventory can only be read after sign-in
 * via tools/list; the public support page documents, among others,
 * get_accounts, get_portfolio, get_equity_positions, get_equity_quotes,
 * place_equity_order, review_equity_order and get_equity_orders. The
 * adapter therefore discovers tools at runtime and never hard-codes a
 * full tool list. Do not add the community password-login servers here.
 */

export const ROBINHOOD_MCP_ENDPOINT = 'https://agent.robinhood.com/mcp/trading';
export const ROBINHOOD_MCP_SERVER_ID = 'robinhood-mcp';

/** The seeded registry entries: Robinhood (first, the official Robinhood Trading MCP)
 *  and Alpaca (hosted, paper) (second, Alpaca's hosted Trading MCP server,
 *  paper only), and Moomoo (third, the official Moomoo MCP). Each is an
 *  ordinary, editable/deletable — nothing in the adapter special-cases any
 *  of them. */
export function createRobinhoodRegistration(): BrokerConnectionConfig {
  const now = new Date().toISOString();
  return {
    id: ROBINHOOD_MCP_SERVER_ID,
    name: 'Robinhood',
    type: 'mcp',
    transport: 'streamable-http',
    endpointUrl: ROBINHOOD_MCP_ENDPOINT,
    requiresAuth: true,
    supportsFractional: true,
    dryRun: true,
    tradingConfirmed: false,
    isActive: true,
    notes: 'Official Robinhood Trading MCP (Agentic Trading). Reads all Robinhood accounts; equity orders go to the separate Agentic account. Sign in on Robinhood when connecting.',
    createdAt: now,
    updatedAt: now,
  };
}

/** Apply the safe default to a registry entry: a missing dryRun is treated as ON. Use this whenever a new entry is created or loaded from storage, so an entry can never silently become live by omission. */
export const MOOMOO_MCP_ENDPOINT = 'https://mcp.moomoo.com/mcp';
export const MOOMOO_MCP_SERVER_ID = 'moomoo';

// Moomoo research notes (2026-11-27, https://open.moomoo.com/mcp-docs/):
// the official Moomoo MCP server is a hosted Streamable HTTP endpoint at
// https://mcp.moomoo.com/mcp. It uses OAuth 2.1 (dynamic client registration,
// PKCE); the MCP server handles authorization-server discovery, so BYOE does
// not hard-code Moomoo authorize/token URLs. Scopes are granted independently:
// quote:read, quote:write, trade:read, trade:write. Access tokens are
// short-lived (typically 2 hours) and refresh automatically; tokens expire
// after 14 days of inactivity and can be revoked from the Moomoo dashboard.
// Do NOT use the community servers (Litash/moomoo-api-mcp, iwanbk/moomoo-mcp):
// they need a local OpenD gateway and password login instead of OAuth.
// Moomoo has SIMULATE (paper) accounts, and the MCP docs list dedicated
// sim_trade_* tools (sim_trade_account_list, sim_trade_cash_info,
// sim_trade_position_list, sim_trade_input_order, sim_trade_cancel_order,
// sim_trade_modify_order) next to the live trading_* / account_* tools.
// Those tool names come from the docs tool list, not from a live tools/list:
// no Moomoo sign-in has been done, so they are UNVERIFIED live, and the
// adapter only ever calls tools the server actually lists (see mcpAdapter).
// supportsFractional is false because fractional trading through the MCP is
// not documented; BYOE rounds to whole shares for Moomoo.
export function createMoomooRegistration(): BrokerConnectionConfig {
  const now = new Date().toISOString();
  return {
    id: MOOMOO_MCP_SERVER_ID,
    name: 'Moomoo',
    type: 'mcp',
    transport: 'streamable-http',
    endpointUrl: MOOMOO_MCP_ENDPOINT,
    requiresAuth: true,
    supportsFractional: false,
    dryRun: true,
    tradingConfirmed: false,
    tradingMode: 'paper',
    isActive: true,
    notes:
      'Official Moomoo MCP (hosted, Streamable HTTP). Paper-first: paper mode ' +
      'uses the SIMULATE (paper) account tools (sim_trade_*). Live trading is ' +
      'opt-in only. Connect with your Moomoo account via OAuth 2.1 (dynamic ' +
      'registration + PKCE); scopes quote:read, quote:write, trade:read, ' +
      'trade:write are granted independently. No local gateway or uvx is ' +
      'needed. Tool names are from the Moomoo MCP docs, not a live tools/list ' +
      '— not verified live.',
    createdAt: now,
    updatedAt: now,
  };
}

/** Env var names the official Alpaca server reads. Names only, never values: the values live in the encrypted env store. */
export const ALPACA_ENV_VAR_NAMES = ['ALPACA_API_KEY', 'ALPACA_SECRET_KEY', 'ALPACA_PAPER_TRADE'];
/** Alpaca's own default for ALPACA_PAPER_TRADE is true; BYOE seeds it explicitly so paper is never accidental. */
export const ALPACA_PAPER_TRADE_DEFAULT = 'true';
export const ALPACA_HOSTED_PAPER_MCP_ENDPOINT = 'https://paper-api.alpaca.markets/mcp';
export const ALPACA_HOSTED_PAPER_MCP_SERVER_ID = 'alpaca-hosted-paper';
// Prefill text for the Broker form's Environment variables box: one `KEY=`
// line per env var the named server is known to need. Only Alpaca has
// known env vars; other servers return ''. A key with a stored value is shown as `KEY=********` instead of its value.
export function buildEnvVarPrefillText(serverName: string, storedEnv: Record<string, string> | null = {}): string {
  if (serverName.trim().toLowerCase() !== 'alpaca') return '';
  return ALPACA_ENV_VAR_NAMES.map((name) => (storedEnv ?? {})[name] ? name + '=' + ENV_VALUE_MASK : name === 'ALPACA_PAPER_TRADE' ? name + '=' + ALPACA_PAPER_TRADE_DEFAULT : name + '=').join(String.fromCharCode(10));
}

// The seeded local Alpaca entry (stdio, id `alpaca-mcp`) was retired in
// seed version 6; Alpaca (hosted, paper) is the only seeded Alpaca entry.
/**
 * The hosted Alpaca entry — Alpaca's own Trading MCP server, served by Alpaca
 * over Streamable HTTP (no local server, no uvx, no API keys). OAuth sign-in
 * with an Alpaca account; the existing generic PKCE loopback flow handles it,
 * exactly as for Robinhood and Moomoo — no Alpaca auth/token URLs are
 * hard-coded here, and none are published in Alpaca's docs to hard-code.
 *
 * Paper only. The paper endpoint serves the paper account, so this entry
 * stays paper-first with dry-run on. The live endpoint
 * (https://api.alpaca.markets/mcp) is deliberately not seeded: switching
 * this entry's trading mode to live would still hit the paper endpoint.
 *
 * Research (2026-11-24, docs.alpaca.markets/us/docs/agentic and
 * /us/docs/trading-api-mcp): the hosted server is the same Trading MCP
 * server as the local entry, including the Market Data API tools, and its
 * documented 65-tool list includes the three quote tools BYOE relies on
 * (get_stock_latest_quote, get_stock_quotes, get_stock_snapshot). The 9
 * extra tools in the local server's 72-tool README are short-selling
 * locates (not available in paper) and docs-lookup helpers BYOE does not
 * use. Alpaca publishes no hosted tool list, so the tools/list from inside
 * BYOE after OAuth sign-in is still unverified. Quotes go through the
 * same adapter paths as the local entry (quote fallback, envelope unwrap,
 * 120s per-request MCP timeout).
 */
export function createAlpacaHostedPaperRegistration(): BrokerConnectionConfig {
  const now = new Date().toISOString();
  return {
    id: ALPACA_HOSTED_PAPER_MCP_SERVER_ID,
    name: 'Alpaca (hosted, paper)',
    type: 'mcp',
    transport: 'streamable-http',
    endpointUrl: ALPACA_HOSTED_PAPER_MCP_ENDPOINT,
    requiresAuth: true,
    supportsFractional: true,
    dryRun: true,
    tradingConfirmed: false,
    tradingMode: 'paper',
    isActive: true,
    notes:
      'Hosted Alpaca paper trading (Alpaca-hosted Trading MCP, Streamable HTTP). Sign in with your Alpaca account in the browser — no API keys and no local server. Paper only: this endpoint serves the paper account. Live trading uses the separate live endpoint (https://api.alpaca.markets/mcp), which is not seeded — do not switch this entry to live. Paper first, dry-run on. The hosted tool list is unverified until the first signed-in tools/list from inside BYOE.',
    createdAt: now,
    updatedAt: now,
  };
}

export function applyDryRunDefault<T extends Partial<BrokerConnectionConfig>>(config: T): T & { dryRun: boolean } {
  return { ...config, dryRun: config.dryRun ?? true };
}

export function inferTransport(input: Partial<BrokerConnectionConfig>): McpTransport {
  if (input.transport) return input.transport;
  if (input.command) return 'stdio';
  return 'streamable-http';
}

export function isMcpServer(config: BrokerConnectionConfig): boolean {
  return config.type === 'mcp';
}

/** Short human summary for the registry list, e.g. the endpoint or command. */
export function describeMcpServer(config: BrokerConnectionConfig): string {
  const transport = inferTransport(config);
  if (transport === 'stdio') {
    return [config.command, ...(config.args ?? [])].filter(Boolean).join(' ') || 'stdio';
  }
  return config.endpointUrl ?? '';
}

/**
 * Validate a registration. Returns a list of human-readable problems;
 * an empty list means the registration is valid. Pure function — no I/O,
 * so it is used by both the store and the form.
 */
export function validateMcpServer(input: Partial<BrokerConnectionConfig>): string[] {
  const errors: string[] = [];
  if (!input.name || !input.name.trim()) errors.push('Name is required.');
  const transport = inferTransport(input);
  if (transport === 'stdio') {
    if (!input.command || !input.command.trim()) {
      errors.push('Command is required for a stdio server.');
    }
  } else {
    if (!input.endpointUrl || !input.endpointUrl.trim()) {
      errors.push('Endpoint URL is required for an HTTP/SSE server.');
    } else {
      try {
        const url = new URL(input.endpointUrl.trim());
        const isLoopbackHost = url.hostname === 'localhost' || url.hostname === '127.0.0.1' || url.hostname === '[::1]'; if (url.protocol !== 'https:' && !(url.protocol === 'http:' && isLoopbackHost)) {
          errors.push('Endpoint URL must use https:// (http:// is allowed only for localhost).');
        }
      } catch {
        errors.push('Endpoint URL is not a valid URL.');
      }
    }
  }
  if (input.args && input.args.some((a) => typeof a !== 'string')) {
    errors.push('Arguments must be strings.');
  }
  return errors;
}

function newServerId(): string {
  if (typeof crypto === 'undefined' || typeof crypto.randomUUID !== 'function') { throw new Error('crypto.randomUUID is required to create an MCP server id.'); } const random = crypto.randomUUID().slice(0, 8);
    // crypto.randomUUID is required; no Math.random() fallback.


  return `mcp-${Date.now().toString(36)}-${random}`;
}

/** Normalize user input into a complete registration. Does not validate. */
export function normalizeMcpServer(
  input: Partial<BrokerConnectionConfig>,
  existing?: BrokerConnectionConfig,
): BrokerConnectionConfig {
  const transport = inferTransport(input);
  const now = new Date().toISOString();
  return {
    id: input.id ?? existing?.id ?? newServerId(),
    name: (input.name ?? existing?.name ?? '').trim(),
    type: 'mcp',
    transport,
    endpointUrl:
      transport === 'stdio'
        ? undefined
        : (input.endpointUrl ?? existing?.endpointUrl ?? '').trim() || undefined,
    command:
      transport === 'stdio'
        ? (input.command ?? existing?.command ?? '').trim() || undefined
        : undefined,
    args:
      transport === 'stdio'
        ? (input.args ?? existing?.args ?? []).filter((a) => a.trim().length > 0)
        : undefined,
    accountFilter: (input.accountFilter ?? existing?.accountFilter ?? '').trim() || undefined,
    notes: (input.notes ?? existing?.notes ?? '').trim() || undefined,
    requiresAuth: input.requiresAuth ?? existing?.requiresAuth ?? false,
    supportsFractional: input.supportsFractional ?? existing?.supportsFractional ?? false,
    dryRun: input.dryRun ?? existing?.dryRun ?? true,
    tradingConfirmed: input.tradingConfirmed ?? existing?.tradingConfirmed ?? false,
    tradingMode: input.tradingMode ?? existing?.tradingMode,
    purpose: input.purpose ?? existing?.purpose,
    lastSyncAt: input.lastSyncAt ?? existing?.lastSyncAt ?? null,
    lastSyncError: input.lastSyncError ?? existing?.lastSyncError ?? null,
    lastSnapshotAccountId: input.lastSnapshotAccountId ?? existing?.lastSnapshotAccountId ?? null,
    lastSnapshotAccountName: input.lastSnapshotAccountName ?? existing?.lastSnapshotAccountName ?? null,
    discoveredOrderTools: input.discoveredOrderTools ?? existing?.discoveredOrderTools,
    lastConnected: input.lastConnected ?? existing?.lastConnected,
    autoReconcileOnFirstConnect:
      input.autoReconcileOnFirstConnect ?? existing?.autoReconcileOnFirstConnect ?? true,
    firstConnectReconcile: input.firstConnectReconcile ?? existing?.firstConnectReconcile,
    isActive: input.isActive ?? existing?.isActive ?? true,
    createdAt: existing?.createdAt ?? input.createdAt ?? now,
    updatedAt: now,
  };
}
export const TICKERINSIDE_MCP_ENDPOINT = 'https://tickerinside.com/mcp';
export const TICKERINSIDE_MCP_SERVER_ID = 'tickerinside';

/**
 * TickerInside - a NON-TRADING, read-only ETF-holdings data source, seeded
 * alongside the brokers. It backs the Copy ETFs fallback: when the issuer's
 * own holdings file cannot be fetched (src/core/recipe/etfHoldings.ts), the
 * lookup calls this server's `get_etf_holdings` tool - the name the server
 * advertises in its own tools/list - for one fund's holdings.
 *
 * No key, no sign-in, no account, no orders. The entry is labelled
 * "holdings data, read-only" in the UI, is never offered as a per-strategy
 * broker, and never gets dry-run / first-order confirmation UI
 * (see `purpose: 'data-source'` in src/core/types/broker.ts).
 * Data is CC BY 4.0 - credit TickerInside where it is shown.
 */
export function createTickerInsideRegistration(now: Date = new Date()): BrokerConnectionConfig {
  const stamp = now.toISOString();
  return {
    id: TICKERINSIDE_MCP_SERVER_ID,
    name: 'TickerInside (holdings data, read-only)',
    type: 'mcp',
    transport: 'streamable-http',
    endpointUrl: TICKERINSIDE_MCP_ENDPOINT,
    requiresAuth: false,
    supportsFractional: false,
    dryRun: true,
    tradingConfirmed: false,
    tradingMode: 'paper',
    purpose: 'data-source',
    isActive: true,
    notes:
      'Read-only ETF holdings data (TickerInside MCP, no key, no sign-in). ' +
      'Used only as the Copy ETFs fallback when an issuer holdings file cannot be fetched. ' +
      'Never used for orders, positions, or broker assignment. Data is CC BY 4.0 - credit TickerInside where it is shown.',
    createdAt: stamp,
    updatedAt: stamp,
  };
}
