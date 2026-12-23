import type { McpTransport } from '../../../core/types/broker.js';

// Pieces shared by the Broker Connections view and the parts it was
// split into (this folder): the notice shape shown across the view, the
// MCP server form state, and the small pure helpers the pieces use.

export type BrokerViewNotice = { kind: 'success' | 'error'; message: string };

export const formatCurrency = (value: number) =>
  `$${value.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;


export interface McpFormState {
  name: string;
  transport: McpTransport;
  endpointUrl: string;
  command: string;
  argsText: string;
  accountFilter: string;
  notes: string;
  requiresAuth: boolean;
  supportsFractional: boolean;
  autoReconcileOnFirstConnect: boolean;
  tradingMode: '' | 'paper' | 'live';
  envText: string;
}

export const emptyForm: McpFormState = {
  name: '',
  transport: 'streamable-http',
  endpointUrl: '',
  command: '',
  argsText: '',
  accountFilter: '',
  notes: '',
  requiresAuth: false,
  supportsFractional: false,
  autoReconcileOnFirstConnect: true,
  tradingMode: '',
  envText: '',
};


export function statusLabel(status: string | undefined): string {
  if (status === 'connected') return 'Connected';
  if (status === 'error') return 'Error';
  return 'Disconnected';
}
