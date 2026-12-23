# Uptier BYOE (Bring Your Own ETF)

> **Public source mirror.** Development happens in a private repository;
> squashed snapshots of the app source are synced to this repository, so
> history here is intentionally a single snapshot commit. The source is
> available under the MIT License (see `LICENSE`); use of the app itself
> is governed by the Terms of Use at https://www.uptier.com/terms . Prebuilt installers are
> published at https://github.com/up-tier/byoe-release/releases .

> **Desktop Application**: `com.uptier.byoe` | **Domain**: [uptier.com](https://uptier.com)  
> **Platform**: Electron, TypeScript, React, Vite, Tailwind CSS  
> **Philosophy**: 100% Local-First • Local-first by design — your data stays on your device • Hardware Token Encryption  

---

## 🚀 Overview

**Uptier BYOE** is a local-first cross-platform desktop application (Windows `.exe`, macOS `.dmg`, Ubuntu `.deb`/`.AppImage`) that lets retail investors construct custom stock baskets ("Personal ETFs") and rebalance them across multiple brokerage accounts with zero cloud storage, no remote servers, and zero SaaS subscription fees.

---

## 🛠 Core Capabilities

### 1. Custom ETF Recipe Builder & Mirroring
- **Exact Weight Allocations**: Custom baskets with percentage weights summing strictly to 100.00%.
- **Configurable Guardrails**:
  - **Drift Threshold Band**: Dead-band percentage (e.g. $\pm 2.0\%$) to prevent churn.
  - **Cash Buffer Reserve**: Configurable reserve (e.g. $1.0\%$ or minimum $\$50$ cash floor) preventing overdrafts.
- **ETF Mirror & Multi-Blend (`src/core/recipe/etfMirror.ts`)**:
  - Ingests daily issuer CSV holdings or SEC N-PORT JSON filings (QQQ, SCHD, SPY, VTI, custom).
  - Multi-ETF Blending with custom weighting factors (e.g. $60\%$ QQQ + $40\%$ SCHD).
  - **Top-N Slicing**: Trims to top $N$ holdings (Top 10, 20, 30, or all).
  - **RSU Exclusion**: Strips out employer RSUs / "Do Not Touch" legacy holdings.
  - **Auto-Normalize**: Proportionally rescales remaining active weights strictly to 100.00%.
- **P0 Launch Accelerators**:
  - One-click **Auto-Normalize to 100%** button.
  - One-click **Equal-Weight ($100\% / N$)** button.

### 2. Multi-Broker Connectivity (`BrokerAdapter` Architecture)
- **Universal MCP Adapter (`src/core/broker/mcpAdapter.ts`)**:
  - **Moomoo (paper-first, third seeded MCP server)**: Moomoo is the paper-trading-first hosted broker. Its official server is the hosted Moomoo MCP at `https://mcp.moomoo.com/mcp` (Streamable HTTP) — no local gateway, no `uvx`, and no OpenD is needed, unlike the community Moomoo servers, which BYOE does not use. It signs in with OAuth 2.1 (dynamic client registration + PKCE, the same flow as Robinhood): the quote scopes (`quote:read`, `quote:write`) and trade scopes (`trade:read`, `trade:write`) are granted independently, access tokens are short-lived (typically 2 hours) with automatic refresh, and tokens expire after 14 days of inactivity. Paper trading is ON by default, and Settings › Broker Connections shows a 'Paper trading' badge on the entry, so the mode is obvious before any order; dry-run is also ON by default, and the first real order still asks for confirmation. In paper mode the adapter uses Moomoo's SIMULATE (paper) account tools (`sim_trade_*`: `sim_trade_input_order`, `sim_trade_position_list`, `sim_trade_cash_info`, `sim_trade_cancel_order`) and never the live tools; in live mode it uses only the live tools (`trading_order_place`, `account_positions`, `account_funds`, `trading_order_cancel`). Live trading is opt-in only: flip the entry's Trading mode to Live. Whole shares only: Moomoo does not support fractional shares through its MCP server, so BYOE rounds to whole shares. The adapter discovers Moomoo's tools at runtime with tools/list — the documented tools include `quote_stock_quote`, `quote_market_snapshot`, `account_orders_active`, and the order tools above, but no tool name is guaranteed and a missing tool is reported by the capability check. **Not verified live**: no Moomoo sign-in, no live tools/list, and no live paper order was placed; the tool names and parameter names come from the official Moomoo MCP docs (https://open.moomoo.com/mcp-docs/available-tools).
  - **TickerInside (holdings data, read-only — fourth seeded MCP entry, not a broker):** TickerInside is a read-only ETF holdings data source, not a broker. Its hosted MCP server is at `https://tickerinside.com/mcp` (Streamable HTTP, no key, no auth). It backs the Copy ETFs fallback: when an issuer holdings CSV cannot be fetched, or the ETF has no issuer file (for example VOO or QQQ), the lookup calls its `get_etf_holdings` tool and shows the source and as-of date with the holdings. It can never be the active broker, never be assigned to a strategy, and never appears in order paths; Settings › Broker Connections shows no dry-run controls for it. TickerInside data is CC BY 4.0 and is credited with a link wherever the holdings are shown. Verified live in the Vite preview (2026-11-29): IVV returned 500 holdings (issuer file, as of 2026-11-25) and VOO returned 500 holdings (SEC Form N-PORT, as of 2026-09-30).
  - **Alpaca (hosted, paper-first — the only seeded Alpaca entry):** Alpaca's hosted Trading MCP server at `https://paper-api.alpaca.markets/mcp` (Streamable HTTP). It signs in with your Alpaca account in the browser (OAuth, the same PKCE loopback flow as Robinhood and Moomoo) — no API keys, no `uvx`, and no local server. Paper only: this endpoint serves the paper account. The live endpoint (`https://api.alpaca.markets/mcp`) is not seeded — do not switch this entry to live. Paper trading is ON by default, with a 'Paper trading' badge on the entry, and dry-run is also ON by default, with the first real order still asking for confirmation. It exposes the same Trading MCP tools, including the Market Data API tools, so quotes use the same fallback (latest quote, then quotes, then snapshot). **Not verified live**: no hosted Alpaca sign-in, no live tools/list, and no live paper order was placed; Alpaca publishes no hosted tool list.
  - **Dry-run order mode (safe default):** every registered server defaults to dry-run ON; when dry-run is on, order batches return simulated results and no order tool is ever called. Turning dry-run off for a server is an explicit toggle in Settings › Broker Connections, and the first real order for a server asks for confirmation in the Smart Rebalance view.
  - **Connection health (Settings › Broker Connections):** each server shows its last successful sync time, last error, the account a snapshot came from, and whether an order tool (for example place_equity_order) was discovered. A server that has never synced successfully is not shown as healthy.
  - Automatically adapts between fractional dollar-notional orders and whole-share rounding.
  - **Per-strategy broker assignment**: each strategy (sleeve) trades on exactly one registered MCP server, chosen in the top bar (a Broker dropdown in the sleeve editor and on each sleeve card) and shown in Settings › Broker Connections under each server ("Strategies on this broker"). Rebalance, order placement, open-order sync, and snapshot/cost-basis for a strategy use only its assigned broker -- never another broker's holdings or orders. If the assigned broker is not connected, the strategy is shown as blocked ("Connect [broker] to run this strategy") and no order is placed for it. Existing sleeves are migrated on load to their account's broker (or the first registered one). The assignment is stored as a list (`Sleeve.brokerIds`, today exactly one entry) so a future cross-account mode can assign one strategy to several brokers without changing the data model: the UI would allow picking several brokers and `getSleevePlans` would split the sleeve's allocation across the assigned brokers' snapshots. The rebalance math (`calculateSleevePlans`) stays broker-agnostic -- it plans a sleeve against one account snapshot, whichever broker that snapshot came from.
- **CSV Fallback Adapter (`src/core/broker/csvFallbackAdapter.ts`)**:
  - Universal CSV parser for read-only accounts (Fidelity Investments, Vanguard Group, Charles Schwab).
  - **Intelligent Cash Sweep Detection**: Automatically identifies money-market funds (`SPAXX`, `FDRXX`, `SWVXX`, `VMFXX`, `FCASH`, etc.) to calculate real purchasing power.
  - Generates interactive, step-by-step trade checklists.

### 3. Smart Rebalancing & Guardrails (`src/core/rebalancing/rebalancer.ts`)
- **Tax-Smart Mode (Cash-Inflow Only)**:
  - Deploys available cash and incoming dividends exclusively into underweight stocks.
  - **Zero SELL orders** generated, preventing realized capital gains on appreciated winners.
- **Full Rebalance Mode**:
  - Calculates target dollar values across all holdings.
  - **Deterministic Order Sequencing**: SELL orders are queued first (sorted largest overweight to smallest) to unlock settled cash before BUY orders dispatch.
- **Human-in-the-Loop Execution**:
  - **30-Day Wash-Sale Guard:** a sale at a loss that is repurchased within 30 days before or after is blocked (or flagged in flag mode), and a replacement security is proposed for the harvested loss instead of repurchasing the same one. Blocked and flagged trades and proposed replacements are shown in the Smart Rebalance view. The app only knows about the purchases listed there plus planned repurchases; it does not have the broker's purchase history.
  - **Multi-ETF Account Sleeves:** one brokerage account can hold several sleeves, each with its own recipe/weights and allocation of the account. Each sleeve rebalances on its own slice (its symbols plus its share of cash); the single-recipe plan is unchanged. Sleeves are listed and added in the Smart Rebalance view.
  - Never auto-trades without explicit user confirmation.
  - One-click trade checklist export (CSV and formatted clipboard text).

#### Drift monitoring and threshold rebalancing

The Rebalance tab shows drift monitoring (`src/core/rebalancing/drift.ts`, `src/ui/components/DriftMonitor.tsx`): per-holding and per-sleeve drift — current weight vs target weight — in percentage points (pp) and in %.

- **Thresholds are percentage points, not percent.** A holding targeted at 20% that now sits at 27% has drifted +7 pp. The relative change (+35%) is shown alongside it, but the threshold is always compared against pp: a 5% relative move on a 1% target is 0.05 pp of the portfolio (noise), while a 5 pp move is 5% of the portfolio for any holding. This matches the planner's own convention (`AssetDrift.driftPercent` is already a pp difference).
- **Default threshold is 5 pp.** A rebalance is only suggested when drift is strictly over the threshold; exactly at the threshold is still within threshold. Below the threshold the tab shows "Within threshold — no rebalance needed" instead of proposing trades, and the Copy Checklist / Approve & Dispatch buttons are disabled. A "Review plan anyway" button lets you inspect the plan without trading. An account with cash and no holdings is the exception: it is not "over threshold", so the view shows "No holdings yet — buying from cash" and the plan proposes BUY orders funded by that cash.
- **Per-sleeve thresholds.** Each sleeve can override the global default through its drift band (`Sleeve.driftBand.thresholdPercent`); clearing it falls back to the global default. The global default is editable in the Drift monitoring section.
- **Prices are snapshot-only.** Drift is computed from the latest snapshot's prices and effective holdings (current + pending buys − pending sells), so the numbers shown are the numbers the planner would trade on. No live price API is used for holdings, and no price is invented: a holding with shares but no price and no value is listed under "Holdings without a price" with drift unknown, and it never counts as breaching. The one exception is a recipe target the account does not hold yet: the app fetches a live price for it from the broker's own quote tool so an empty portfolio can propose buys from cash. That price is a real broker quote, never invented; a target with no quote stays unpriced and is skipped with a reason.
- **Persistence.** The global threshold and the last drift check (with as-of date and the snapshot prices used) are stored in the app state (`AppStateData.lastDriftCheck`, `settings.defaultDriftThresholdPercent`) and persisted in the app state, which is encrypted at rest whenever an OS keychain is available (see the app-state bullet under the trade log below); the SQLite trade log already records rebalance plans (which include drifts) when a plan is generated. A fresh snapshot import re-runs the check automatically.
- **No auto-execution.** A drift breach only surfaces the existing rebalance plan; nothing runs automatically. Dispatching still goes through the same limit-order, dry-run, confirmation, midpoint-check and wash-sale guard flow as any manual rebalance.

This is separate from the recipe drift band (default 2.0 pp) used by the planner's trade-level dead band and by the background drift scheduler's notifications: the band decides which individual trades the planner makes, while the 5 pp threshold decides whether a rebalance is suggested at all.


### 4. Background Drift Scheduler (`src/core/scheduler/driftScheduler.ts`)
- Configurable background cadence: Daily, Weekly, or Hourly on market days.
- US Market Hours filter: market days (Mon–Fri excluding US market holidays), 9:30 AM – 4:00 PM ET (America/New_York).
- OS System Tray integration and silent scans that trigger native OS toast notifications only when drift exceeds the configured band.

### 5. Local-First Security & Hardware Token Vault (`src/core/security/`)
- Zero remote user accounts or cloud databases.
- Ephemeral `127.0.0.1` PKCE OAuth loopback server for brokerage authorization.
- Token vault backed by hardware-grade platform storage:
  - **Windows**: Data Protection API (DPAPI)
  - **macOS**: Apple Keychain
  - **Linux**: Secret Service API (libsecret / GNOME Keyring / KWallet)

---

### 6. Historical Backtesting vs SPY/QQQ

- **Backtest view (a tab inside Recipe Studio):** run a basket recipe over a date range against SPY and QQQ, with monthly or quarterly rebalancing at month-end closes, and see final value, total return, CAGR, volatility, max drawdown, Sharpe, turnover and number of trades for the basket and both benchmarks. Prices are real historical daily adjusted closes from Yahoo Finance (free, no API key), fetched on demand and cached locally for 24 hours, with a Stooq CSV fallback; when no real history can be fetched for a ticker, that ticker falls back to clearly labelled sample data instead of invented prices. Adjusted closes reflect splits and (Yahoo only) dividends; fees, taxes and slippage are not modelled, delisted tickers have no history, and past performance is not a guarantee of future results.

- **Date-range slider:** pick the backtest range by dragging the start and end handles of the slider (10-year window ending today, default last 5 years) or by typing exact dates — the slider and the date inputs stay in sync, and the backtest runs only when you press Run backtest, not while dragging. Typed dates are clamped to the window when you leave the field or press Run backtest.

### 7. Reconciliation of External Activity (src/core/rebalancing/reconcile.ts)

BYOE only plans trades itself, so trades made outside the app (in the broker's own app or another tool) used to leave holdings, cost basis, drift and the wash-sale guard stale. The Reconcile view (sidebar: Reconcile) fixes that:

- Import an external transactions CSV (date, symbol, side buy/sell, quantity, price, fees optional, id optional) and/or a positions snapshot (positions CSV in the CSV-fallback shape, or a JSON AccountSnapshot). A live snapshot from a connected MCP registry server can be fetched instead; no live Robinhood sign-in and no live trade are involved.
- The report matches external buys/sells against the current plan's planned trades (matched / partially matched / unplanned / missing), flags quantity and price mismatches with reasons, and computes corrected holdings and average cost basis after applying the external activity.
- Nothing is applied on import. The user reviews the report and explicitly applies the corrections, which update local holdings and cost basis and add external buys to the purchase history the wash-sale guard uses, so a sell outside the app followed by a repurchase within 30 days is now caught.
- First connect: the first time a registered MCP server connects successfully, BYOE automatically reconciles its live snapshot and shows the report in Settings › Broker Connections and the Reconcile tab. Nothing is applied until the user presses "Apply corrections"; dismissing the report records that choice per server so it is not re-run on reconnect. If BYOE has no local holdings yet, the live snapshot is adopted as the baseline instead of being flagged as unplanned; an empty snapshot or a failed fetch shows an error and the server is not marked as reconciled. Servers that connected before this feature do not trigger it retroactively. A per-server "Auto-reconcile on first connect" toggle (on by default) in the registry form turns it off for a server.
- Applied corrections are stored locally (localStore / Zustand store) as reconciliation history. Re-running reconcile on the same file does not double-apply: transactions are deduped by a key that is the broker transaction id when present, otherwise date|symbol|side|quantity|price.

### 8. Limit Orders & the SQLite Trade / Order Log (`src/core/orders/`, `src/core/storage/`)

- Placed is not filled. Every order BYOE places is a limit order priced at the last price at plan time, and it stays pending until the broker fills it. Holdings only change on a fill. An order can sit pending, partially fill, expire unfilled, or be cancelled. Every placed order is persisted with its symbol, side, quantity, limit price, broker order id, status, timestamps, filled quantity, and whether BYOE or an external app placed it.
- Rebalancing uses effective holdings: current holdings plus pending buys minus pending sells. A working pending order is never re-placed, a partial fill counts only its still-pending remainder, and when pending orders already exceed what a rebalance needs, BYOE places nothing and flags the excess for review in the Rebalance tab. Nothing is auto-cancelled.
- External orders count too. On connect and refresh, BYOE syncs open orders from the broker. The MCP server's open-orders tool is discovered at runtime — the Robinhood server is expected to expose `get_equity_orders` and the Alpaca server `get_orders`, and the Moomoo server `account_orders_active`, but no tool name is guaranteed and is verified by discovery, never hard-coded as present. Orders placed by the user or another app are flagged External and count the same toward effective holdings. If a server exposes no open-orders tool, the Broker and Orders tabs say so plainly instead of assuming there are no open orders.
- The trade and order log is a real SQLite database in the Electron app's user-data folder (`uptier-byoe.sqlite`), holding placed orders and their lifecycle, fills, rebalance plans, snapshot history, and per-share cost basis. Cost basis survives an MCP or CSV refresh: it is preserved from the stored record when a fresh snapshot does not report one.
- The log is encrypted at rest. The SQLite file is stored as AES-256-GCM ciphertext, with the 32-byte key held in the OS keychain via Electron `safeStorage` (`uptier-byoe.key` in the user-data folder). A copied database file is unreadable without the machine's keychain. This is whole-file encryption, not SQLCipher — sql.js is a WebAssembly build of SQLite and SQLCipher cannot be linked into it. If the keychain is unavailable, the database stays plaintext and the Orders tab says so.
- The core app state (recipes, broker registrations, snapshots, settings — `AppStateData`) is encrypted at rest the same way: a whole-blob AES-256-GCM envelope (`UPSTATE1`) in local storage under `uptier_byoe_state_v2`, with its own 32-byte key held in the secure vault under `state:core-state-key`. There is no migration from the pre-encryption plaintext key (`uptier_byoe_state_v1`): it is deleted unread on first run, so upgraders from a pre-encryption build restore from a backup file. When no keychain is available the state falls back to plaintext JSON under the same v2 key and the Orders tab says so; a corrupt blob is never overwritten — the app blocks saves and offers an explicit reset (see SECURITY.md).
- Backup & restore (Settings › Data & exports) exports the log and local state — orders, fills, plans, snapshots, cost basis, recipes and broker registrations — to a JSON file, and restores from it, re-encrypting on restore. Restore validates the file first and asks for confirmation before replacing all current data. Broker credentials and OAuth tokens are never in a backup. A clean uninstall still wipes the user-data folder, so keeping a backup is the user's responsibility; there is no cloud backup.
- Exportable audit logs (Settings › Data & exports) export orders & fills as CSV — dates, prices, quantities and cost basis — and rebalance plans as CSV with what was recommended vs what filled. Fees are not recorded in the trade log, so the fee column is empty. Exports are decrypted on export: a backup or CSV file is plaintext, so keep it somewhere safe, such as an encrypted drive. The app and the docs say so on export.
- Open orders are polled in the background while the app is open (every 60 seconds, plus on connect/refresh), reusing the open-order sync — a pending limit order that fills, partially fills, cancels or expires updates without a manual refresh. Polling only covers servers that are already connected; a server with no open-orders tool is reported as unknown, never as having no open orders. The Orders tab shows the polling status and last-poll time.
- The web / Vite preview has no SQLite. It uses a localStorage fallback for the same log and says so in the Orders tab ("Browser localStorage (web preview — SQLite is Electron-only)").
- Cancelling an order from BYOE never happens automatically. Cancelling an external order needs an explicit confirmation in the Orders tab and is only offered when the server exposes a cancel tool.
- The limit price is the last price at plan time, and before dispatching, each trade's limit price is checked against the broker's current bid/ask quote (discovered at runtime, e.g. `get_equity_quotes`). A limit crossing the spread or more than 1% from the midpoint warns; more than 5% from the midpoint requires an explicit confirmation to dispatch unchanged. The price is never changed silently. If no quote tool is available, the check says so and does not block the order.

## 🗺 Roadmap Milestones

- **P0 (Launch — Implemented)**:
  - Excluded / "Do Not Touch" legacy holdings (employer RSUs).
  - One-click Equal-Weight and Auto-Normalize buttons.
  - Universal MCP and CSV fallback adapters with money-market sweep detection.
- Limit orders with a persisted lifecycle, effective-holdings rebalancing, and a SQLite trade/order log (see section 8).
- **P1 (v1.1)**:
  - Multi-ETF account sleeves within a single brokerage account. (Implemented)
  - 30-day wash-sale guard with automated tax-loss harvesting swaps. (Implemented)
  - Midpoint / bid-ask limit order protection. (Implemented)
- **P2 (v1.2)**:
  - Historical backtester against SPY/QQQ benchmarks. (Implemented — engine and Backtest tab run on real historical prices from Yahoo Finance, with labelled sample data only as a per-ticker fallback)
  - New deposit & dividend auto-routing alerts.
  - Exportable tax and rebalance CSV audit logs. (Implemented)

---

## 💻 Development & Testing

```bash
# Install dependencies
npm install

# Run unit test suite (Vitest)
npm run test

# Launch Vite dev server
npm run dev

# Compile TypeScript and bundle with Vite + Electron
npm run build

# Package desktop installer
npm run package:win   # Windows NSIS .exe
npm run package:mac   # macOS .dmg
npm run package:linux # Linux .AppImage / .deb
```

---

## 📁 Project Architecture

```
byoe/
├── electron/
│   ├── main.ts              # Electron lifecycle, single-instance lock, tray, IPC handlers
│   └── preload.ts           # Context-isolated IPC bridge (safeStorage, notifications, PKCE)
├── src/
│   ├── core/                # Pure headless TypeScript domain logic (100% test coverage)
│   │   ├── types/           # Recipe, Portfolio, Rebalance, Broker types
│   │   ├── recipe/          # Recipe builder, normalizer, ETF mirror, multi-blend
│   │   ├── rebalancing/     # Drift calculator, cash buffer, Tax-Smart inflow, order sequencer
│   │   ├── broker/          # Universal MCP & CSV fallback adapters (SPAXX/SWVXX sweeps)
│   │   ├── security/        # DPAPI/Keychain safeStorage vault & PKCE OAuth loopback
│   │   ├── scheduler/       # Market-day aware drift scheduler & native notifications
│   │   └── storage/         # LocalStoreManager (~/.uptier-byoe local persistence)
└── ui/                  # React + Tailwind CSS desktop interface
│       ├── store/           # Zustand state store
│       ├── components/      # Header, Sidebar, common widgets
│       └── views/           # Dashboard, Recipe Studio, ETF Mirror, Broker Connect, Rebalance, Settings
└── tests/                   # Vitest unit test suite (453 tests passing, 52 files)
```

## 📦 v0.2.0 — Release Notes (2026-11-25)

Uptier BYOE v0.2.0 is the first packaged release: [download it from the public releases page](https://github.com/up-tier/byoe-release/releases/tag/v0.2.0) (Windows `.exe`, macOS Intel + Apple Silicon `.dmg`, Linux AppImage + `.deb`).

- **Seed once per upgrade** — the seeded broker registry is seeded once per upgrade, not on every launch.
- **Alpaca paper trading** — Alpaca is a second seeded MCP broker (paper-first, alongside Robinhood); API keys live in the safe storage-backed env store, never in plain localStorage.
- **Limit orders** — rebalance prices send `order_type: 'limit'`, with a full order lifecycle (planned → placed → pending → filled / partially filled / cancelled / expired / failed), an Orders tab, cancel, and polling.
- **SQLite trade/order log** — a real SQLite store (`uptier-byoe.sqlite`) holds orders, fills, plans, snapshots, and cost basis.
- **Features #1–#5** — encrypted trade log (AES-256-GCM at rest), backup/restore, midpoint protection, CSV audit logs, order polling.
- **Dependabot 0** — no open Dependabot alerts.
- **Packaging** — built by the artifact-bypass workflow: no GitHub Actions artifacts are used; each package job uploads its installer(s) straight to the GitHub Release with `gh release upload`. Tests: 247 passing (34 files).
- **Re-packaging an existing tag** — do not move the tag or re-push it (that would run the workflow file from the tagged commit). Dispatch the "Desktop Build, Test & Package" workflow with the tag instead; it checks the tag out and runs the full pipeline, attaching the installers to the existing release.


## 📦 v0.2.1 — Release Notes (2026-11-26)

Uptier BYOE v0.2.1 is the second packaged release: [download it from the public releases page](https://github.com/up-tier/byoe-release/releases/tag/v0.2.1) (Windows `.exe`, macOS Intel + Apple Silicon `.dmg`, Linux AppImage + `.deb`).

- **Per-strategy broker assignment** — each strategy (sleeve) trades on exactly one registered MCP server, chosen in the Rebalance tab.
- **Dependency pre-check + in-app uv install** — the app checks for required dependencies (uv/uvx) on startup and offers to install uv from inside the app instead of failing.
- **Actionable missing-uvx error** — if the uvx spawn fails, the app now tells you what is missing and what to do.
- **Broker Connections contrast, fixed** — broker text that was black-on-dark is readable again, including the dry-run box labels.
- **Header branding** — the app header shows the real product name and the package version, with the approved green header lockup and app icon.
- **Edit flow, fixed** — Edit on a broker connection now opens the edit form instead of doing nothing.
- **Website header/favicon** — the website header and favicon use the approved lockup, and the download copy points at v0.2.1 with the actual installer names and sizes.
- **Packaging** — built by the artifact-bypass workflow: no GitHub Actions artifacts are used; each package job uploads its installer(s) straight to the GitHub Release with `gh release upload`. Tests: 313 passing (42 files).

## 📦 v0.2.2 — Release Notes (2026-11-27)

Uptier BYOE v0.2.2 is the third packaged release: [download it from the public releases page](https://github.com/up-tier/byoe-release/releases/tag/v0.2.2) (Windows `.exe`, macOS Intel + Apple Silicon `.dmg`, Linux AppImage + `.deb`).

- **Copy ETFs** — create a recipe from an ETF's holdings: choose "Copy ETFs", enter ETF tickers, and BYOE looks up their holdings, merges them, normalizes the weights, and shows a review step before saving. In v1, holdings lookup supports iShares IVV only.
- **Workflow run cleanup** — each workflow now deletes its own completed runs older than 2 hours, so the Actions history stays tidy. Cleanup is per-workflow and never touches another workflow's runs.
- **HELP.md** — an end-user help file is now included with each release. The public release repo now contains `README.md` and `HELP.md`, and no source code.
- **Packaging** — built by the artifact-bypass workflow: no GitHub Actions artifacts are used; each package job uploads its installer(s) straight to the GitHub Release with `gh release upload`. Tests: 350 passing (44 files).

## 📦 v0.2.3 — Release Notes (2026-11-27) 

Uptier BYOE v0.2.3 is the fourth packaged release: [download it from the public releases page](https://github.com/up-tier/byoe-release/releases/tag/v0.2.3) (Windows `.exe`, macOS Intel + Apple Silicon `.dmg`, Linux AppImage + `.deb`). 

- **Drift monitoring** — the Rebalance tab shows per-holding and per-sleeve drift in percentage points, and suggests a rebalance only when drift is strictly over the threshold (default 5 pp, adjustable per sleeve, editable in Settings).
- **Real historical backtesting** — the Backtest tab runs on real historical daily adjusted closes from Yahoo Finance (Stooq CSV fallback), vs SPY and QQQ, with a dual-handle date-range slider (10-year window, default last 5 years); a backtest runs only when you press Run.
- **Copy ETFs, as shipped** — create a recipe from an ETF's holdings; iShares holdings are seeded so IVV works offline, and other ETFs can be supplied as a pasted or uploaded holdings CSV, validated locally. BYOE never invents holdings.
- **Ease-of-use improvements** — confirmation dialogs, inline validation, slider plus numeric inputs, theme toggle, ticker search, presets, true allocation bars, keyboard and focus handling, persisted Settings, autosave with undo, file uploads, usable tables, consistent formatting, per-action loading, labels and glossary, responsive layout, empty states, Toast notifications, MCP form presets, broker assignment shown, Reviewed vs Done, and a dry-run banner.
- **Security fixes** — pinned and SHA-256-verified uv installer, $250,000 per-order notional cap, release SHA-256 checksums, and the other security hardening in this release (see SECURITY.md). Installers are not code-signed; the public-release sync still uses a classic personal access token.
- **HELP.md** — refreshed for v0.2.3: a "What's new in v0.2.3" section, Copy ETFs as shipped, drift monitoring, real backtesting with the date-range slider, the UI improvements, and the security fixes, plus checksum verification instructions. The public release repo still contains only README.md and HELP.md, and no source code.
- **Packaging** — built by the artifact-bypass workflow: no GitHub Actions artifacts are used; each package job uploads its installer(s) straight to the GitHub Release with `gh release upload`. This is the first release with SHA-256 checksums files (SHA256SUMS-windows.txt, SHA256SUMS-macos.txt, SHA256SUMS-linux.txt) published alongside the installers. Tests: 453 passing (52 files).

## 📦 v0.2.4 — Release Notes (2026-11-28)

Uptier BYOE v0.2.4 is the fifth packaged release: [download it from the public releases page](https://github.com/up-tier/byoe-release/releases/tag/v0.2.4) (Windows `.exe`, macOS Intel + Apple Silicon `.dmg`, Linux AppImage + `.deb`).

- **Moomoo** — a third seeded broker (paper-first, alongside Robinhood and Alpaca): its official hosted MCP server at https://mcp.moomoo.com/mcp (Streamable HTTP), with SIMULATE paper-trading tools until you opt in to live trading.
- **Faster to start and use** — the app window opens before the trade store finishes loading, views load on demand, and saves are batched, so startup is faster and typing stays responsive.
- **Backtests that do not freeze the app** — a backtest fetches prices without blocking the interface, reuses price history it already downloaded, and can be cancelled while it runs.
- **Drift alerts that honour their schedule** — drift is now checked with a lightweight check on the frequency you set (hourly, daily, or weekly).
- **Your settings are saved** — your rebalance mode and wash-sale purchases are now saved, so they survive a restart.
- **Bigger backups** — backup and restore now accept files up to 100 MB.
- **Tray** — the system tray no longer shows a hardcoded drift status.
- **HELP.md** — refreshed for v0.2.4: a "What's new in v0.2.4" section, Moomoo as the third broker, and the performance changes above.
- **Packaging** — built by the artifact-bypass workflow: no GitHub Actions artifacts are used; each package job uploads its installer(s) straight to the GitHub Release with `gh release upload`. SHA-256 checksums files are attached again (SHA256SUMS-windows.txt, SHA256SUMS-macos.txt, SHA256SUMS-linux.txt) published alongside the installers. Tests: 509 passing (57 files).

## 📦 v0.2.5 — Release Notes (2026-11-29)

Uptier BYOE v0.2.5 is the sixth packaged release: [download it from the public releases page](https://github.com/up-tier/byoe-release/releases/tag/v0.2.5) (Windows `.exe`, macOS Intel + Apple Silicon `.dmg`, Linux AppImage + `.deb`).

- **Copy ETFs from a second source** — if the issuer's daily holdings file cannot be fetched, or the ETF has no issuer file (for example VOO or QQQ), BYOE falls back to the TickerInside MCP holdings feed and shows the source and as-of date with the holdings. Issuer-file dates are the file's own date; TickerInside dates come from the SEC N-PORT filing, which can be older.
- **CSV imports show what they expect** — every CSV import now lists its expected columns next to the file picker or paste box, checks the whole file before importing, and reports any per-row problems during import.
- **Faster to start and use** — the app window opens before the trade store finishes loading, views load on demand, and saves are batched, so startup is faster and typing stays responsive.
 - **Backtests that do not freeze the app** — a backtest now runs in a Web Worker, so the interface stays responsive while it runs; it also reuses price history it already downloaded, and can be cancelled while it runs.
 - **Drift alerts that honour their schedule** — drift is now checked with a lightweight check on the frequency you set (hourly, daily, or weekly).
 - **Hosted broker connections can connect again** — a fix to the app's security policy means hosted MCP servers (such as Robinhood and Moomoo) are no longer blocked from connecting in the packaged app.
 - **Not yet verified in the packaged app** — the desktop security-policy change and the iShares holdings fetch in the packaged app have not been tested there yet (the desktop app cannot launch in the test environment).
 - **HELP.md** — refreshed for v0.2.5: a "What's new in v0.2.5" section, the TickerInside fallback for Copy ETFs, clearer CSV imports, and the performance changes above.
- **Packaging** — built by the artifact-bypass workflow: no GitHub Actions artifacts are used; each package job uploads its installer(s) straight to the GitHub Release with `gh release upload`. SHA256 checksums files are attached again (SHA256SUMS-windows.txt, SHA256SUMS-macos.txt, SHA256SUMS-linux.txt) published alongside the installers. Tests: 632 passing (71 files).
## 📦 v0.2.6 — Release Notes (2026-11-30)

Uptier BYOE v0.2.6 is the seventh packaged release: [download it from the public releases page](https://github.com/up-tier/byoe-release/releases/tag/v0.2.6) (Windows `.exe`, macOS Intel + Apple Silicon `.dmg`, Linux AppImage + `.deb`).

- **Prebuilt recipe and template library** — eight ready-made templates — Core Broad Market, Dividend Growers, Tech Leaders, Value, Healthcare, Energy & Industrials, ESG-Tilted Broad Market, and Small-Cap Tilt — load complete, diversified recipes with one click.
- **Cash-flow-first rebalancing** — a third rebalancing mode that puts new cash to work in underweight holdings first.
- **Analytics dashboard** — actual-vs-target allocation, sector breakdown, holding overlap, and portfolio performance versus SPY and QQQ.
- **Preload / CommonJS fix batch** — fixes for preload and CommonJS loading so the app starts reliably.
- **HELP.md** — refreshed for v0.2.6: a "What's new in v0.2.6" section, the template library, cash-flow-first rebalancing, and the analytics dashboard.
- **Packaging** — built by the artifact-bypass workflow: no GitHub Actions artifacts are used; each package job uploads its installer(s) straight to the GitHub Release with `gh release upload`. SHA256-checksums files are attached again (SHA256SUMS-windows.txt, SHA256SUMS-macos.txt, SHA256SUMS-linux.txt). Tests: 689 passing (78 files).


## 📦 v0.2.7 — Release Notes (2026-11-30)

Uptier BYOE v0.2.7 is the eighth packaged release: [download it from the public releases page](https://github.com/up-tier/byoe-release/releases/tag/v0.2.7) (Windows `.exe`, macOS Intel + Apple Silicon `.dmg`, Linux AppImage + `.deb`).

- **The packaged app starts again** — the main process and preload bundles are now emitted as `main.cjs` / `preload.cjs`, fixing the "require is not defined" error that stopped v0.2.6 from launching. This is the fixed replacement for v0.2.6.
- **Terms of Use v1** — the Terms of Use are published on the website, shown as the installer license, and presented as a first-run agreement in the app.
- **HELP.md** — refreshed for v0.2.7: a "What's new in v0.2.7" section, the fixed app start, and the Terms of Use.
- **Packaging** — built by the artifact-bypass workflow: no GitHub Actions artifacts are used; each package job uploads its installer(s) straight to the GitHub Release with `gh release upload`. SHA256 checksums files are attached again (SHA256SUMS-windows.txt, SHA256SUMS-macos.txt, SHA256SUMS-linux.txt). Tests: 703 passing (79 files).

## 📦 v0.2.8 — Release Notes (2026-12-01)

Uptier BYOE v0.2.8 is the ninth packaged release: [download it from the public releases page](https://github.com/up-tier/byoe-release/releases/tag/v0.2.8) (Windows `.exe`, macOS Intel + Apple Silicon `.dmg`, Linux AppImage + `.deb`).

- **Alpaca fixed** — broker requests now get 120 seconds instead of timing out, and Alpaca positions, orders and cash read correctly again. This is the fixed replacement for v0.2.7.
- **No more unwanted OAuth** — Alpaca and TickerInside no longer attempt OAuth, and seeded broker settings are repaired on upgrade.
- **Server editing fixes** — saving a server no longer wipes fields you did not change, you are warned when you save a server with no environment, and you are returned to the server you edited after saving.
- **Tray icon shipped** — the tray icon is now included with the app.
- **HELP.md** — refreshed for v0.2.8: a "What's new in v0.2.8" section, the Alpaca fix, and the installer file list.
- **Packaging** — built by the artifact-bypass workflow: no GitHub Actions artifacts are used; each package job uploads its installer(s) straight to the GitHub Release with `gh release upload`. SHA256 checksums files are attached again (SHA256SUMS-windows.txt, SHA256SUMS-macos.txt, SHA256SUMS-linux.txt). Tests: 737 passing (84 files).

   ## 📦 v0.2.9 — Release Notes (2026-12-02)

  Uptier BYOE v0.2.9 is the tenth packaged release: [download it from the public releases page](https://github.com/up-tier/byoe-release/releases/tag/v0.2.9) (Windows `.exe`, macOS Intel + Apple Silicon `.dmg`, Linux AppImage + `.deb`).

- **Broker selector** — a Broker dropdown at the top of the Dashboard and Analytics pages lets you pick which connected broker to look at: "Robinhood (Agentic)" or "Alpaca (Paper)". The numbers on screen come only from the broker you picked, with no fallback to another broker's snapshot, so the Dashboard no longer shows only Alpaca after you connect both Alpaca paper and Robinhood agentic.
- **HELP.md** — refreshed for v0.2.9: a "What's new in v0.2.9" section, the broker selector, and the installer file list.
- **Packaging** — built by the artifact-bypass workflow: no GitHub Actions artifacts are used; each package job uploads its installer(s) straight to the GitHub Release with `gh release upload`. SHA256 checksums files are attached again (SHA256SUMS-windows.txt, SHA256SUMS-macos.txt, SHA256SUMS-linux.txt). Tests: 746 passing (85 files).
- **Website** — uptier.com now shows v0.2.9 with the v0.2.9 installer names and sizes.
    
## 📦 v0.2.10 — Release Notes (2026-12-03)

Uptier BYOE v0.2.10 is the eleventh packaged release: [download it from the public releases page](https://github.com/up-tier/byoe-release/releases/tag/v0.2.10) (Windows `.exe`, macOS Intel + Apple Silicon `.dmg`, Linux AppImage + `.deb`).

- **Top-bar selectors** — the Recipe, Rebalance strategy, Broker, and Sleeve dropdowns now live at the top of the app; the per-screen selectors are gone.
- **Settings reorg** — broker connections moved to Settings › Broker Connections, and the global drift threshold moved to a Drift threshold card in Settings (default 5 pp).
- **Recipe Studio** — ETF Mirror and Backtest are now tabs inside Recipe Studio (Create and Backtest).
- **Broker Edit** — stored environment values are shown masked as ******** instead of blank.
- **Orders** — the Orders tab shows the active broker's orders only, and there is no more Set Active.
- **HELP.md** — refreshed for v0.2.10: a "What's new in v0.2.10" section, the top-bar selectors, Settings › Broker Connections, the Drift threshold card, and Recipe Studio.
- **Packaging** — built by the artifact-bypass workflow: no GitHub Actions artifacts are used; each package job uploads its installer(s) straight to the GitHub Release with `gh release upload`. SHA256 checksums files are attached again (SHA256SUMS-windows.txt, SHA256SUMS-macos.txt, SHA256SUMS-linux.txt). Tests: 798 passing (91 files).
- **Website** — uptier.com now shows v0.2.10 with the v0.2.10 installer names and sizes.


## 📦 v0.2.11 — Release Notes (2026-12-04)

Uptier BYOE v0.2.11 is the twelfth packaged release: [download it from the public releases page](https://github.com/up-tier/byoe-release/releases/tag/v0.2.11) (Windows `.exe`, macOS Intel + Apple Silicon `.dmg`, Linux AppImage + `.deb`).

- **Auto-reconnect on launch** — if you were connected to a broker when you last closed BYOE, the app now reconnects to that broker on launch, and remembers which broker was active.
- **Cleaner top bar** — the broker dropdown now shows just the broker's name, and the drift pill reads Drift found when a holding is off target, or Balanced when everything matches.
- **Recent purchases contrast** — the Recent purchases list now has stronger contrast, so amounts and dates are easier to read.
- **Sync timestamps** — the time each broker was last synced now shows both the date and the time.
- **Empty-portfolio rebalance from cash** — if a strategy has no holdings yet, rebalancing now uses the cash in the account and live broker prices to build the first positions.
- **Drift checks** — drift checks now compare each holding exactly against its target (strict snapshot), so a mismatch in one holding no longer hides mismatches in the others.
- **MCP help moved to the Info tab** — the longer MCP description now lives on the Info tab, so the Connect screen stays short and clear.
- **HELP.md** — refreshed for v0.2.11: a What's new in v0.2.11 section, the auto-reconnect, and the installer names.
- **Website** — uptier.com now shows v0.2.11 with the v0.2.11 installer names and sizes.
- **Packaging** — built by the artifact-bypass workflow: no GitHub Actions artifacts are used; each package job uploads its installer(s) straight to the GitHub Release with `gh release upload`. SHA256SUMS checksums files are attached again (SHA256SUMS-windows.txt, SHA256SUMS-macos.txt, SHA256SUMS-linux.txt). Tests: 861 passing (97 files).

## 📦 v0.2.12 — Release Notes (2026-12-04)

Uptier BYOE v0.2.12 is the thirteenth packaged release: [download it from the public releases page](https://github.com/up-tier/byoe-release/releases/tag/v0.2.12) (Windows `.exe`, macOS Intel + Apple Silicon `.dmg`, Linux AppImage + `.deb`).

- **Alpaca quotes fixed, with a fallback** — BYOE now prices stocks through Alpaca's V2 quote tools, and if Alpaca cannot price a stock it tries the quote tools of your other connected brokers. Empty-account BUY orders placed from cash are now priced from live broker quotes.
- **Cleaner broker connections screen** — the Connection tab is now full width, each connection card shows its own account snapshot, TickerInside now has a Connection panel, and the separate snapshot section is gone.
- **Recipe Studio restructured** — the Create tab is now Recipes, with a dropdown to add a new recipe or remove the current one.
- **Sleeve picker moved** — pick the sleeve at the top of the Smart Rebalance view; the Sleeve dropdown is gone from the top bar.
- **Public demo** — a public demo at https://www.uptier.com/demo shows TickerInside only, with a fake $10,000 demo account, a dismissible banner, and a dark theme. No real money or broker connection is involved.
- **Website simulator removed** — the interactive simulator on the website is gone; try the demo instead.
- **HELP.md** — refreshed for v0.2.12: a "What's new in v0.2.12" section, the Recipes tab, the moved Sleeve picker, and the per-card account snapshots.
- **Website** — uptier.com now shows v0.2.12 with the v0.2.12 installer names and sizes.
- **Packaging** — built by the artifact-bypass workflow: no GitHub Actions artifacts are used; each package job uploads its installer(s) straight to the GitHub Release with `gh release upload`. SHA256SUMS checksums files are attached again (SHA256SUMS-windows.txt, SHA256SUMS-macos.txt, SHA256SUMS-linux.txt). Tests: 930 passing (108 files).

## 📦 v0.2.14 — Release Notes (2026-12-09)

Uptier BYOE v0.2.14 is the fourteenth packaged release: [download it from the public releases page](https://github.com/up-tier/byoe-release/releases/tag/v0.2.14) (Windows `.exe`, macOS Intel + Apple Silicon `.dmg`, Linux AppImage + `.deb`).

- **Hosted-only Alpaca** — Alpaca (hosted, paper) is now the only seeded Alpaca entry: the hosted Alpaca Trading MCP server over streamable HTTP, paper-first, with dry-run on by default and a Paper badge. No seeded local Alpaca server remains, so Alpaca needs no extra software, no `uv`/`uvx`, and no API keys.
- **No in-app uv installer** — BYOE no longer checks for `uv`/`uvx` or offers to install `uv`. If you register a stdio MCP server that runs through `uvx`, install `uv` yourself first. You can still register any stdio MCP server with your own command.
- **HELP.md** — refreshed for v0.2.14: a What's new in v0.2.14 section, hosted-only Alpaca, and the removal of the in-app `uv` installer.
- **Website** — uptier.com now shows v0.2.14 with the v0.2.14 installer names and sizes.
- **Packaging** — built by the artifact-bypass workflow: no GitHub Actions artifacts are used; each package job uploads its installer(s) straight to the GitHub Release with `gh release upload`. SHA256SUMS checksums files are attached again (SHA256SUMS-windows.txt, SHA256SUMS-macos.txt, SHA256SUMS-linux.txt). Tests: 1223 passing (138 files).

## 📦 v0.2.15 — Release Notes (2026-12-10)

Uptier BYOE v0.2.15 is the fifteenth packaged release: [download it from the public releases page](https://github.com/up-tier/byoe-release/releases/tag/v0.2.15) (Windows `.exe`, macOS Intel + Apple Silicon `.dmg`, Linux AppImage + `.deb`).

- **Blank-screen fix** — the packaged desktop app now uses a relative Vite base (`./`), so the renderer bundles load from the installed app instead of absolute paths that resolve to nothing on disk. The `/demo/` base remains for the web demo only.
- **Packaged-assets CI guard** — a new `check-packaged-renderer-assets` script verifies that every asset referenced by the packaged `index.html` exists in the build output, and it runs in the desktop build workflow before packaging.
- **HELP.md** — refreshed for v0.2.15: a What's new in v0.2.15 section, the blank-screen fix, and the new CI guard.
- **Website** — uptier.com now shows v0.2.15 with the v0.2.15 installer names and sizes.
- **Packaging** — built by the artifact-bypass workflow: no GitHub Actions artifacts are used; each package job uploads its installer(s) straight to the GitHub Release with `gh release upload`. SHA256SUMS checksums files are attached again (SHA256SUMS-windows.txt, SHA256SUMS-macos.txt, SHA256SUMS-linux.txt). Tests: 1223 passing (138 files).

## 📦 v0.3.0 — Release Notes (2026-12-15)

Uptier BYOE v0.3.0 is the sixteenth packaged release: [download it from the public releases page](https://github.com/up-tier/byoe-release/releases/tag/v0.3.0) (Windows `.exe`, macOS Intel + Apple Silicon `.dmg`, Linux AppImage + `.deb`).

- **AI Stock Analysis (bring your own token)** — a new Stock Analysis sidebar item analyzes one stock with the user's own AI provider (Anthropic, OpenAI, Meta Muse, or local Ollama; key in the OS vault only), grounded in SEC EDGAR filed financials (annual + recent quarters), Yahoo Finance market data, and the user's position/recipe context. The analysis prompt is user-reviewable and editable in Settings > AI Analysis; the saved prompt governs future analyses, with the data block always appended. Reports saved locally (last 50), backed up without the key.
- **Direct-indexing-lite** — Recipe Studio creation mode owning an ETF's top 25/50/75/100/all stocks directly, exclusions redistributed over kept stocks (never into the completion ETF), tail held as the ETF; refresh-with-diff on approval, tracking-error measurement, per-stock tax-loss harvesting automatic.
- **TickerInside built-in data source** — auto-connects at startup with backoff retry, status in Settings > Data sources, retired from the broker list (seed v7; backup restores apply the same rules), Orders tab/polling/sync exclude data sources. Offline errors are stated in plain language.
- **ETF Mirror provenance** — mirrored recipes persist sources, blend weights, holdings snapshots, trim, exclusions, mirror date, and per-source holdings as-of dates; Recipe Studio re-trims Top 10/20/30/50/All from the snapshot.
- **HELP.md** — refreshed for v0.3.0: What's new in v0.3.0, Stock Analysis, tax-loss harvesting, Tax Report and lot selection, Share a recipe.
- **Packaging** — built by the artifact-bypass workflow: no GitHub Actions artifacts are used; each package job uploads its installer(s) straight to the GitHub Release with `gh release upload`. SHA256SUMS checksums files are attached again (SHA256SUMS-windows.txt, SHA256SUMS-macos.txt, SHA256SUMS-linux.txt).

🧩 
Create a Recipe from ETFs ("Copy ETFs") — in v0.2.
When you create a recipe, you choose one of two ways to build it: **"Choose stocks"** (enter symbols manually — the existing flow) or **"Copy ETFs"** (enter a list of ETFs and BYOE looks up their 

holdings as the base for the recipe).

- **ETF mode:** enter a comma-separated list of ETF tickers (e.g. `VOO, QQQ`), look up holdings, then review them before saving. Overlapping holdings are summed across ETFs and the combined list is normalized to 100%. Each holding shows which ETF(s) it came from and the holdings as-of date.
- **Holdings source:** issuer daily holdings CSV files, fetched over HTTPS with no API key (`src/core/recipe/etfHoldings.ts`). iShares is seeded (IVV). If the issuer file cannot be fetched, or the ETF has no issuer file (for example VOO or QQQ), BYOE falls back to the TickerInside MCP holdings feed (`get_etf_holdings` on `https://tickerinside.com/mcp`, Streamable HTTP, no key, no auth; `src/core/recipe/tickerInside.ts`) and shows the source and as-of date with the holdings. Issuer-file holdings are fresh daily; N-PORT holdings are dated to the quarter they were filed for (VOO was as of 2026-09-30 in the 2026-11-28 live check), so check the date shown. TickerInside data is CC BY 4.0 and is credited to TickerInside with a link wherever the holdings are shown. If an ETF is not supported, or a lookup fails, the UI says so and never invents holdings. You can also paste an issuer holdings CSV instead.
- **Trimming (defaults):** holdings under 0.10% and anything beyond the Top 50 are set aside — listed with their reason and restorable, not silently dropped. Edit weights or remove holdings in the review step before saving.
- **Saved recipes:** a recipe copied from ETFs is an ordinary recipe — rebalance, sleeves, per-strategy broker assignment, and the wash-sale guard all apply. The fetched holdings snapshot is cached with the recipe (`Recipe.etfSource`, `src/core/types/recipe.ts`).
- **Sources investigated and not used:** SEC N-PORT filings (holdings by CUSIP, no ticker — cannot build a ticker recipe without a CUSIP-to-ticker map, and no keyless one exists; ticker-mapped N-PORT holdings now arrive through the TickerInside MCP fallback above instead of reading N-PORT directly); Yahoo Finance quoteSummary (needs a crumb + cookie, top 10 only); Invesco holdings download (URL dead); Vanguard (no stable holdings CSV URL verified).
- **Not verified live:** the actual iShares CSV fetch from the Electron app, and as-of-date parsing against a real iShares file. Live ETF lookups in the running app are verified in the Vite preview (IVV and VOO via the TickerInside MCP fallback, 2026-11-29).

## 🧹 Workflow run cleanup (2 hours)

