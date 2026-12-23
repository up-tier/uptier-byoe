import React, { useState, type Dispatch, type SetStateAction } from 'react';
import { FileSpreadsheet, Upload } from 'lucide-react';
import { useByoeStore } from '../../store/useByoeStore.js';
import { CsvExpectedColumns } from '../../components/CsvExpectedColumns.js';
import { CsvFileInput } from '../../components/CsvFileInput.js';
import { CsvImportReport } from '../../components/CsvImportReport.js';
import { POSITIONS_CSV_SPEC, type CsvImportResult } from '../../../core/csvImport.js';
import { parseBrokerageCsvDetailed } from '../../../core/broker/csvFallbackAdapter.js';
import { DEMO_DISABLED_MESSAGE, isDemoMode } from '../../../core/demo.js';
import type { AccountSnapshot } from '../../../core/types/portfolio.js';
import type { BrokerViewNotice } from './brokerConnectShared.js';

const SAMPLE_FIDELITY_CSV = 'Brokerage - Individual\nAccount Number,Symbol,Description,Quantity,Last Price,Current Value\n12345678,AAPL,APPLE INC,25.000,228.00,5700.00\n12345678,MSFT,MICROSOFT CORP,15.000,420.00,6300.00\n12345678,NVDA,NVIDIA CORP,65.000,135.00,8775.00\n12345678,SPAXX,FIDELITY GOVERNMENT MONEY MARKET,4500.000,1.00,4500.00\n12345678,AVGO,BROADCOM INC,4.000,180.00,720.00\n12345678,Pending Activity,CASH,0,0,0';

const SAMPLE_VANGUARD_CSV = 'Investment Name,Symbol,Shares,Share Price,Total Value\nVanguard Total Stock Market,VTI,50,260.00,13000.00\nApple Inc.,AAPL,20,228.00,4560.00\nMicrosoft Corp,MSFT,10,420.00,4200.00\nVanguard Federal Money Market,VMFXX,6500,1.00,6500.00';

// The CSV fallback importer section from BrokerConnectView. Its input
// and report state are only used here, so they live in this component;
// results surface through the view's notice (the setNotice prop).
export const CsvImporter: React.FC<{
  setNotice: Dispatch<SetStateAction<BrokerViewNotice | null>>;
}> = ({ setNotice }) => {
  const importCsvSnapshot = useByoeStore((s) => s.importCsvSnapshot);
  const [csvInput, setCsvInput] = useState('');
  const [csvImportReport, setCsvImportReport] = useState<CsvImportResult<AccountSnapshot> | null>(null);

  const handleImportCsv = (csvText: string) => { if (isDemoMode()) { setNotice({ kind: 'error', message: DEMO_DISABLED_MESSAGE }); return; }
    const detailed = parseBrokerageCsvDetailed(csvText);
    setCsvImportReport(detailed);
    if (detailed.prevalidationIssues.length > 0) {
      setNotice({ kind: 'error', message: 'Check the CSV before importing: ' + detailed.prevalidationIssues[0].message });
      return;
    }
    if (detailed.items.length === 0) {
      setNotice({ kind: 'error', message: 'No usable positions were found in that CSV. See the errors below.' });
      return;
    }
    try {
      importCsvSnapshot(csvText);
      setCsvInput('');
      setNotice({
        kind: 'success',
        message:
          `CSV imported: ${detailed.rowsImported} position${detailed.rowsImported === 1 ? '' : 's'} loaded` +
          (detailed.rowsSkipped > 0
            ? `, ${detailed.rowsSkipped} row${detailed.rowsSkipped === 1 ? '' : 's'} skipped — see below`
            : '') +
          '. The snapshot is now the active brokerage snapshot.',
      });
    } catch (error) {
      setNotice({
        kind: 'error',
        message: error instanceof Error ? error.message : 'Could not parse that CSV.',
      });
    }
  };
  return (
      <div className="bg-surface-card border border-surface-border rounded-2xl p-5">
        <h2 className="text-lg font-semibold text-text-primary flex items-center gap-2">
          <FileSpreadsheet className="w-5 h-5 text-emerald-700 dark:text-emerald-400" /> CSV Fallback Importer
        </h2>
        <p className="text-sm text-text-muted mt-1">
          Paste a brokerage CSV export to create a snapshot without connecting a server.
          <CsvExpectedColumns spec={POSITIONS_CSV_SPEC} example="Symbol,Quantity,Last Price,Current Value,Cost Basis" />
        </p>
        <CsvFileInput label="Upload a positions CSV file" onText={(text) => { void handleImportCsv(text); }} onError={(msg) => setNotice({ kind: 'error', message: msg })} />
        <textarea
          value={csvInput}
          onChange={(e) => setCsvInput(e.target.value)}
          placeholder="Paste CSV here..."
          className="w-full h-40 mt-3 rounded-xl border border-surface-border bg-surface-card p-3 font-mono text-xs text-text-primary"
        />
        <div className="flex flex-wrap gap-2 mt-3">
          <button
            onClick={() => handleImportCsv(csvInput)}
            disabled={isDemoMode() || !csvInput.trim()}
            className="inline-flex items-center gap-1 rounded-lg bg-emerald-500 px-4 py-2 text-sm font-medium text-slate-950 hover:opacity-90 disabled:opacity-50"
          >
            <Upload className="w-4 h-4" /> Parse &amp; Import
          </button>
          <button onClick={() => setCsvInput(SAMPLE_FIDELITY_CSV)} className="rounded-lg border border-surface-border px-3 py-2 text-sm text-text-secondary hover:bg-surface-hover">
            Load Fidelity sample
          </button>
          <button onClick={() => setCsvInput(SAMPLE_VANGUARD_CSV)} className="rounded-lg border border-surface-border px-3 py-2 text-sm text-text-secondary hover:bg-surface-hover">
            Load Vanguard sample
          </button>
        </div>
        <CsvImportReport result={csvImportReport} />
      </div>
  );
};
