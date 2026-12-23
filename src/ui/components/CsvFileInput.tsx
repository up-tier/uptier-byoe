import { useRef, useState, type DragEvent } from 'react';

// File upload for every CSV / paste box (item 14): picker + drag-drop,
// same pattern Reconcile/Orders already use. Text pasting stays available.
export function CsvFileInput({ label = 'Upload CSV file', accept = '.csv,text/csv', onText, onError }: { label?: string; accept?: string; onText: (text: string, fileName: string) => void; onError?: (msg: string) => void }) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [dragOver, setDragOver] = useState(false);
  const [fileName, setFileName] = useState('');
  const read = (file: File) => {
    if (!/\.csv$/i.test(file.name) && file.type !== 'text/csv') { onError?.('Please choose a .csv file.'); return; }
    setFileName(file.name);
    file.text().then((t) => onText(t, file.name)).catch(() => onError?.('Could not read that file.'));
  };
  const onDrop = (e: DragEvent) => { e.preventDefault(); setDragOver(false); const f = e.dataTransfer.files?.[0]; if (f) read(f); };
  return (
    <div onDragOver={(e) => { e.preventDefault(); setDragOver(true); }} onDragLeave={() => setDragOver(false)} onDrop={onDrop}
      className={`rounded border-2 border-dashed p-3 text-center text-sm ${dragOver ? 'border-emerald-500 bg-emerald-50' : 'border-surface-border'}`}>
      <input ref={inputRef} type="file" accept={accept} className="hidden" aria-label={label} onChange={(e) => { const f = e.target.files?.[0]; if (f) read(f); e.target.value = ''; }} />
      <button type="button" onClick={() => inputRef.current?.click()} className="font-medium text-emerald-700 underline dark:text-emerald-400">{label}</button>
      <span className="text-text-muted"> or drag a CSV file here</span>
      {fileName && <p role="status" className="mt-1 text-xs text-text-muted">Loaded: {fileName}</p>}
    </div>
  );
}
