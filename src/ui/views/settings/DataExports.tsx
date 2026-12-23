import React, { useRef, useState } from 'react';
import { useByoeStore } from '../../store/useByoeStore.js';
import { ConfirmDialog } from '../../components/ConfirmDialog.js';
import {
  BACKUP_PLAINTEXT_WARNING,
  MAX_BACKUP_BYTES,
  formatBackupSummary,
  parseBackup,
  summarizeBackup,
} from '../../../core/storage/backup.js';
import { getElectronTextFileApi } from '../../../core/storage/tradeStore.js';

const CSV_PLAINTEXT_NOTE = 'CSV exports are plaintext, like the backup - keep them somewhere safe.';

/**
 * Settings › Data & exports: whole-app backup & restore plus CSV exports
 * of the order/fill audit log and rebalance plans. Moved here from the
 * Orders page — these manage app data, not the day-to-day order list.
 * Restore is blocked in demo mode by restoreBackupJson itself.
 */
export const DataExports: React.FC = () => {
  const exportBackupJson = useByoeStore((s) => s.exportBackupJson);
  const exportOrdersFillsCsv = useByoeStore((s) => s.exportOrdersFillsCsv);
  const exportRebalancePlansCsv = useByoeStore((s) => s.exportRebalancePlansCsv);
  const restoreBackupJson = useByoeStore((s) => s.restoreBackupJson);

  const [backupMessage, setBackupMessage] = useState<string | null>(null);
  const [backupBusy, setBackupBusy] = useState(false);
  const [confirmExport, setConfirmExport] = useState(false);
  const [pendingRestore, setPendingRestore] = useState<{ text: string; summary: ReturnType<typeof summarizeBackup> } | null>(null);
  const [csvBusy, setCsvBusy] = useState(false);
  const [csvMessage, setCsvMessage] = useState<string | null>(null);
  const restoreFileInputRef = useRef<HTMLInputElement | null>(null);

  const handleExportBackup = async () => {
    setBackupBusy(true);
    setBackupMessage(null);
    try {
      const json = await exportBackupJson();
      const fileName = `uptier-byoe-backup-${new Date().toISOString().slice(0, 10)}.json`;
      const fileApi = getElectronTextFileApi();
      if (fileApi) {
        const result = await fileApi.saveTextFile({
          defaultPath: fileName,
          filters: [{ name: 'Uptier BYOE backup', extensions: ['json'] }],
          contents: json,
          maxBytes: MAX_BACKUP_BYTES,
        });
        setBackupMessage(
          result.saved
            ? `Backup saved to ${result.filePath}. ${BACKUP_PLAINTEXT_WARNING}`
            : 'Backup export cancelled — nothing was written.',
        );
      } else {
        const blob = new Blob([json], { type: 'application/json' });
        const url = URL.createObjectURL(blob);
        const link = document.createElement('a');
        link.href = url;
        link.download = fileName;
        link.click();
        URL.revokeObjectURL(url);
        setBackupMessage(`Backup downloaded as ${fileName}. ${BACKUP_PLAINTEXT_WARNING}`);
      }
    } catch (error) {
      setBackupMessage(`Backup export failed: ${error instanceof Error ? error.message : String(error)}`);
    } finally {
      setBackupBusy(false);
    }
  };

  const saveCsvFile = async (fileName: string, csv: string, label: string) => {
    const fileApi = getElectronTextFileApi();
    if (fileApi) {
      const result = await fileApi.saveTextFile({
        defaultPath: fileName,
        filters: [{ name: 'CSV file', extensions: ['csv'] }],
        contents: csv,
      });
      setCsvMessage(
        result.saved
          ? `${label} saved to ${result.filePath}. ${CSV_PLAINTEXT_NOTE}`
          : `${label} export cancelled - nothing was written.`,
      );
    } else {
      const blob = new Blob([csv], { type: 'text/csv' });
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = fileName;
      link.click();
      URL.revokeObjectURL(url);
      setCsvMessage(`${label} downloaded as ${fileName}. ${CSV_PLAINTEXT_NOTE}`);
    }
  };

  const handleExportOrdersCsv = async () => {
    setCsvBusy(true);
    setCsvMessage(null);
    try {
      const csv = await exportOrdersFillsCsv();
      await saveCsvFile(`uptier-byoe-orders-fills-${new Date().toISOString().slice(0, 10)}.csv`, csv, 'Orders & fills CSV');
    } catch (error) {
      setCsvMessage(`Orders & fills CSV export failed: ${error instanceof Error ? error.message : String(error)}`);
    } finally {
      setCsvBusy(false);
    }
  };

  const handleExportPlansCsv = async () => {
    setCsvBusy(true);
    setCsvMessage(null);
    try {
      const csv = await exportRebalancePlansCsv();
      await saveCsvFile(`uptier-byoe-rebalance-plans-${new Date().toISOString().slice(0, 10)}.csv`, csv, 'Rebalance plans CSV');
    } catch (error) {
      setCsvMessage(`Rebalance plans CSV export failed: ${error instanceof Error ? error.message : String(error)}`);
    } finally {
      setCsvBusy(false);
    }
  };

  const restoreFromBackupText = async (text: string) => {
    let summary;
    try {
      summary = summarizeBackup(parseBackup(text));
    } catch (error) {
      setBackupMessage(
        `That file is not a valid Uptier BYOE backup: ${error instanceof Error ? error.message : String(error)}`,
      );
      return;
    }
    setPendingRestore({ text, summary });
    return;
  };

  const handleRestoreBackupClick = async () => {
    const fileApi = getElectronTextFileApi();
    if (fileApi) {
      const result = await fileApi.openTextFile({
        filters: [{ name: 'Uptier BYOE backup', extensions: ['json'] }],
        maxBytes: MAX_BACKUP_BYTES,
      });
      if (result.canceled || result.contents === undefined) return;
      await restoreFromBackupText(result.contents);
    } else {
      restoreFileInputRef.current?.click();
    }
  };

  const handleRestoreFileSelected = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    await restoreFromBackupText(await file.text());
  };

  return (
    <div className="space-y-6">
      <section className="rounded-xl border border-surface-border bg-surface-card p-4 space-y-3" aria-label="Backup and restore">
        <h2 className="text-base font-semibold text-text-primary">Backup &amp; restore</h2>
        <p className="rounded-xl border border-amber-300 bg-amber-50 p-3 text-sm font-semibold text-amber-900">
          ⚠️ {BACKUP_PLAINTEXT_WARNING}
        </p>
        <p className="text-sm text-text-muted">
          Export saves everything needed to restore this app — orders, fills, plans, snapshots, cost basis,
          recipes and broker registrations. Broker credentials and tokens are never included; reconnect each
          broker after restoring on a new machine.
        </p>
        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            className="rounded-xl bg-emerald-500 px-4 py-2 text-sm font-bold text-slate-950 hover:bg-emerald-600 disabled:opacity-50"
            onClick={() => setConfirmExport(true)}
            disabled={backupBusy}
          >
            Export backup (.json)
          </button>
          <button
            type="button"
            className="rounded-xl border border-surface-border bg-surface-card px-4 py-2 text-sm font-semibold text-text-secondary hover:bg-surface-hover disabled:opacity-50"
            onClick={handleRestoreBackupClick}
            disabled={backupBusy}
          >
            Restore from backup…
          </button>
        </div>
        <input
          ref={restoreFileInputRef}
          type="file"
          accept=".json,application/json"
          style={{ display: 'none' }}
          onChange={handleRestoreFileSelected}
        />
        {backupMessage && (
          <p className="whitespace-pre-line rounded-xl border border-surface-border bg-surface-elevated px-3 py-2 text-xs text-text-secondary">
            {backupMessage}
          </p>
        )}
      </section>

      <ConfirmDialog open={confirmExport} title="Export a backup file?" confirmLabel="Export backup" onConfirm={() => { setConfirmExport(false); void handleExportBackup(); }} onCancel={() => setConfirmExport(false)}>
        <p>{BACKUP_PLAINTEXT_WARNING}</p>
        <p className="mt-2">Export a backup file now?</p>
      </ConfirmDialog>
      <ConfirmDialog open={pendingRestore !== null} title="Restore this backup?" confirmLabel="Restore backup" danger onConfirm={async () => { if (!pendingRestore) return; const text = pendingRestore.text; setPendingRestore(null); setBackupBusy(true); try { const restored = await restoreBackupJson(text); setBackupMessage('Backup restored: ' + formatBackupSummary(restored)); } catch (error) { setBackupMessage('Backup restore failed: ' + (error instanceof Error ? error.message : String(error))); } finally { setBackupBusy(false); } }} onCancel={() => setPendingRestore(null)}>
        <p>Restore this backup? This replaces ALL current orders, fills, plans, snapshots, cost basis, recipes and broker registrations. This cannot be undone.</p>
        <pre className="mt-2 whitespace-pre-wrap text-xs">{pendingRestore ? formatBackupSummary(pendingRestore.summary) : ''}</pre>
      </ConfirmDialog>

      <section className="rounded-xl border border-surface-border bg-surface-card p-4 space-y-3" aria-label="Export audit logs as CSV">
        <h2 className="text-base font-semibold text-text-primary">Export audit logs (CSV)</h2>
        <p className="text-sm text-text-muted">
          Export the orders and fills in the SQLite log, with dates, prices, quantities and cost basis, and the rebalance plans with what was recommended vs what filled. Fees are not recorded in the trade log, so the fee column is empty. {CSV_PLAINTEXT_NOTE}
        </p>
        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            className="rounded-xl bg-emerald-500 px-4 py-2 text-sm font-bold text-slate-950 hover:bg-emerald-600 disabled:opacity-50"
            onClick={handleExportOrdersCsv}
            disabled={csvBusy}
          >
            Export orders &amp; fills (.csv)
          </button>
          <button
            type="button"
            className="rounded-xl border border-surface-border bg-surface-card px-4 py-2 text-sm font-semibold text-text-secondary hover:bg-surface-hover disabled:opacity-50"
            onClick={handleExportPlansCsv}
            disabled={csvBusy}
          >
            Export rebalance plans (.csv)
          </button>
        </div>
        {csvMessage && (
          <p className="whitespace-pre-line rounded-xl border border-surface-border bg-surface-elevated px-3 py-2 text-xs text-text-secondary">
            {csvMessage}
          </p>
        )}
      </section>
    </div>
  );
};
