/**
 * Order lifecycle types for BYOE.
 *
 * A placed order is NOT a filled order. An order may sit pending, partially
 * fill, expire unfilled, or be cancelled; holdings only change on a fill.
 * See src/core/orders/orderLifecycle.ts for the allowed transitions.
 */
import type { OrderSide } from './rebalance.js';

type OrderType = 'market' | 'limit';

/**
 * Persisted order lifecycle. Terminal states: filled, cancelled, expired, failed.
 * - planned: in a rebalance plan, not yet submitted to any broker.
 * - placed: submitted (or simulated in dry-run) but not yet confirmed working.
 * - pending: working at the broker (open, unfilled or not yet fully filled).
 * - partially-filled: the broker reports some fills; the remainder is still working.
 * - filled: fully filled.
 * - cancelled: cancelled before filling (by the user, BYOE, or the broker).
 * - expired: the broker expired the order (e.g. day order at close) unfilled.
 * - failed: submission was rejected by the broker.
 */
export type OrderStatus =
  | 'planned'
  | 'placed'
  | 'pending'
  | 'partially-filled'
  | 'filled'
  | 'cancelled'
  | 'expired'
  | 'failed';

/** Whether BYOE placed the order, or it was found at the broker (user / another app). */
type OrderOrigin = 'byoe' | 'external';

export interface OrderFill {
  id: string;
  orderId: string;
  brokerOrderId: string | null;
  symbol: string;
  side: OrderSide;
  quantity: number;
  /** Fill price per share, when the broker reports one. */
  price: number | null;
  filledAt: string;
}

export interface PlacedOrder {
  /** BYOE-local id (stable across broker syncs). */
  id: string;
  /** Broker-side order id. Null for planned orders and for dry-run simulations. */
  brokerOrderId: string | null;
  symbol: string;
  side: OrderSide;
  orderType: OrderType;
  /** Total quantity ordered. */
  quantity: number;
  /** Quantity the broker reports as filled so far. */
  filledQuantity: number;
  /** Limit price for limit orders. Undefined for market orders. */
  limitPrice: number | null;
  status: OrderStatus;
  origin: OrderOrigin;
  /** True when this order was only simulated (dry-run): it is not working at any broker. */
  dryRun: boolean;
  /** Id of the MCP server / broker the order belongs to, when known. */
  brokerServerId: string | null;
  /** Id of the rebalance plan this order was placed from, when known. */
  planId: string | null;
  placedAt: string;
  updatedAt: string;
  /** Broker expiry (e.g. end of day for a day order), when known. */
  expiresAt: string | null;
  /** Free-form note, e.g. why an order was cancelled or that it was simulated. */
  note: string | null;
}

/**
 * An open order as reported by the broker. This is the broker's view of the
 * order, before it is merged into BYOE's persisted PlacedOrder records
 * (matched by brokerOrderId). The tool used to fetch these is discovered at
 * runtime; no broker is guaranteed to expose one.
 */
export interface BrokerOrder {
  brokerOrderId: string;
  symbol: string;
  side: OrderSide;
  orderType: OrderType;
  quantity: number;
  filledQuantity: number;
  limitPrice: number | null;
  /** Raw broker status string, e.g. 'WORKING', 'QUEUED', 'PARTIALLY_FILLED'. */
  status: string;
  createdAt: string | null;
  updatedAt: string | null;
  raw: unknown;
}

export interface OpenOrdersSyncResult {
  /** False when the connected server exposes no open-orders tool. */
  supported: boolean;
  /** Name of the discovered open-orders tool, when one was found. */
  toolName: string | null;
  orders: BrokerOrder[];
  syncedAt: string;
  /** Human-readable reason when not supported, or the sync error. */
  reason: string | null;
}

/** Per-server open-order sync state, shown in the Broker and Orders views. */
export interface OrderSyncState {
  status: 'idle' | 'syncing' | 'ok' | 'unsupported' | 'error';
  lastSyncedAt: string | null;
  lastError: string | null;
  toolName: string | null;
  supported: boolean | null;
}

/** A working pending order that already covers (or exceeds) what a plan needs. */
export interface ExcessPendingOrder {
  symbol: string;
  side: OrderSide;
  /** Still-pending quantity of the order. */
  pendingQuantity: number;
  /** Quantity above what the plan needs (the full remainder when no trade is needed). */
  excessQuantity: number;
  brokerOrderId: string | null;
  reason: string;
}
