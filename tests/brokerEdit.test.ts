import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

// Regression test for the v0.2.0 edit flow: clicking Edit on a connection
// opened nothing. The form rendered below the server list only after an
// async env load, with no scroll or feedback, and Cancel left the edit
// state behind.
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

describe('BrokerConnectView edit flow', () => {
  it('opens the form synchronously, before loading stored env vars', () => {
    expect(startEdit).toContain('setShowForm(true)');
    expect(startEdit).toContain('await loadMcpEnv(server.id)');
    expect(startEdit.indexOf('setShowForm(true)')).toBeLessThan(
      startEdit.indexOf('await loadMcpEnv(server.id)'),
    );
  });

  it('still opens the form when the env load fails, and says so', () => {
    expect(startEdit).toContain('} catch {');
    expect(startEdit).toContain('Could not load the saved environment variables');
  });

  it('pre-fills the form from the connection being edited', () => {
    for (const field of ['name: server.name', 'command: server.command', 'notes: server.notes', 'accountFilter: server.accountFilter']) {
      expect(startEdit).toContain(field);
    }
  });

  it('scrolls the form into view and focuses the name field when it opens', () => {
    expect(source).toContain('scrollIntoView');
    expect(source).toContain('ref={formRef}');
    expect(source).toContain('ref={nameInputRef}');
  });

  it('Cancel clears the edit state and resets the form', () => {
    // The form Cancel button text is on its own line. ConfirmDialog onCancel props contain 'Cancel' earlier in the file, so anchor on the button text newline.
  const cancelIdx = source.indexOf('Cancel\n');
    const cancel = source.slice(source.lastIndexOf('<button', cancelIdx), cancelIdx);
    expect(cancel).toContain('setEditingId(undefined)');
    expect(cancel).toContain('setForm(emptyForm)');
    expect(cancel).toContain('setShowForm(false)');
  });

  it('saving an edit uses the shared env merge (blank keeps stored)', () => {
    expect(source).toContain('mergeEnvForSave(storedEnv ?? {}, parsedEnv)');
    expect(source).toContain('updateMcpServer(editingId');
  });

  it('prefills the env box with the known keys when nothing is stored yet', () => {
    expect(startEdit).toContain('buildEnvVarPrefillText(server.name, storedEnv)');
    expect(startEdit).toContain('Object.keys(storedEnv ?? {})');
  });

  it('prefills the env box from the template when one is picked', () => {
    expect(source).toContain('envText: buildEnvVarPrefillText(cfg.name)');
  });

  it('explains the browser sign-in step on OAuth broker cards', () => {
    expect(source).toContain("server.requiresAuth && server.transport !== 'stdio'");
    expect(source).toContain("Connecting opens {server.name}&apos;s sign-in page in your browser");
  });
});

describe('Broker edit masked env values', () => {
  it('lists stored env keys masked in startEdit', () => {
    expect(startEdit).toContain("key + '=' + ENV_VALUE_MASK");
    expect(startEdit).toContain('buildEnvVarPrefillText(server.name, storedEnv)');
  });

  it('tells the user masked values keep the stored value', () => {
    expect(source).toContain('Stored values are shown as ********');
    expect(source).toContain('leave a masked value unchanged to keep the');
  });
});
