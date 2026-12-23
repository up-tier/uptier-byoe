import type { BrokerConnectionConfig } from '../types/broker.js';
import { UniversalMcpAdapter } from './mcpAdapter.js';

/**
 * Live adapter instances, one per registered MCP server id. The store
 * and the registry UI share these so a server is connected once and its
 * connection status stays consistent across views. Instances are
 * dropped (and disconnected) when a server is edited or deleted, so
 * the next connect uses the new registration.
 */
const adapters = new Map<string, UniversalMcpAdapter>();

export function getMcpAdapter(config: BrokerConnectionConfig): UniversalMcpAdapter {
  const existing = adapters.get(config.id);
  if (existing) return existing;
  const adapter = new UniversalMcpAdapter(config);
  adapters.set(config.id, adapter);
  return adapter;
}

export async function invalidateMcpAdapter(id: string): Promise<void> {
  const adapter = adapters.get(id);
  adapters.delete(id);
  if (adapter) await adapter.disconnect();
}
