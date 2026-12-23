import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

// Regression test for the save/cancel focus bug: after saving an edit, the
// form closed and the view landed on the last server in the list
// (TickerInside) instead of returning to the server that was edited. The
// env load could also discard values typed while it was in flight, and a
// stdio server that needs auth saved with a plain success notice even when
// no env vars were stored.
// BrokerConnectView was split into src/ui/views/broker/*; the pinned
// strings now live across those files, so read them as one source.
const source = [
  '../src/ui/views/broker/useMcpServerForm.ts',
  '../src/ui/views/BrokerConnectView.tsx',
  '../src/ui/views/broker/McpServerCard.tsx',
  '../src/ui/views/broker/McpServerForm.tsx',
  '../src/ui/views/broker/CsvImporter.tsx',
  '../src/ui/views/broker/AutoReconcileBanners.tsx',
  '../src/ui/views/broker/brokerConnectShared.ts',
]
  .map((path) => readFileSync(new URL(path, import.meta.url), 'utf-8'))
  .join('\n');
const startEdit = source.slice(
  source.indexOf('const startEdit'),
  source.indexOf('const handleSave'),
);
const handleSave = source.slice(
  source.indexOf('const handleSave'),
  source.indexOf('const handleDelete'),
);

describe('BrokerConnectView edit focus', () => {
  it('gives each server card an anchor id', () => {
    expect(source).toContain('id={`mcp-server-${server.id}`}');
  });

  it('returns to the edited server when the form closes', () => {
    expect(source).toContain('const [returnToServerId, setReturnToServerId]');
    expect(source).toContain('document.getElementById(`mcp-server-${returnToServerId}`)');
    expect(source).toContain('setReturnToServerId(undefined)');
    expect(source).toContain('}, [showForm, editingId, returnToServerId]);');
  });

  it('records the edited server on save and on cancel', () => {
    expect(handleSave).toContain('setReturnToServerId(editingId); setShowForm(false);');
    expect(source).toContain('setReturnToServerId(editingId); setShowForm(false); setEditingId(undefined);');
  });

  it('merges stored env keys into text typed while the env load was in flight', () => {
    expect(startEdit).toContain('parseEnvLines(prev.envText)');
    expect(startEdit).toContain('Object.keys(storedEnv ?? {})');
  });

  it('warns when a stdio server that needs auth is saved with no env vars', () => {
    expect(handleSave).toContain('Object.keys(env).length === 0');
    expect(handleSave).toContain('No environment variables are stored for this server yet');
  });

  it('names the edited server in the form heading', () => {
    expect(source).toContain("Edit ${form.name || 'MCP server'}");
  });
});
