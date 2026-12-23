/**
 * Parsing and merging for the MCP server form's environment-variables text
 * area (one `KEY=value` line per variable).
 *
 * The form never shows stored values again: when editing, a stored key is
 * listed as `KEY=********` (a fixed masked placeholder, never the real
 * value and never its length). Saving must therefore treat a blank value
 * and the masked placeholder as "keep the stored value", not as "wipe
 * it"; deleting a line is how a variable is removed.
 */

/** Fixed masked placeholder shown for a stored env value. It is never a real value. */
export const ENV_VALUE_MASK = '********';

/** True when a value is the masked placeholder, not a real env value. */
export function isMaskedEnvValue(value: string): boolean {
  return value === ENV_VALUE_MASK;
}

export function parseEnvLines(text: string): Record<string, string> {
  const env: Record<string, string> = {};
  for (const rawLine of text.split('\n')) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const eq = line.indexOf('=');
    if (eq <= 0) continue;
    const key = line.slice(0, eq).trim();
    const value = line.slice(eq + 1).trim();
    env[key] = value;
  }
  return env;
}

/**
 * Merge the parsed form text over the stored (encrypted) values for a
 * server being edited. A parsed value wins when it is non-empty and is not
 * the masked placeholder; a blank value or the masked placeholder keeps the
 * stored one; a key absent from the parsed text is removed. For a new server
 * the stored map is empty, so this is just the parsed values (blank entries
 * and masked placeholders are dropped, so literal asterisks are never stored).
 */
export function mergeEnvForSave(
  stored: Record<string, string>,
  parsed: Record<string, string>,
): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(parsed)) {
    if (isMaskedEnvValue(value)) {
      if (stored[key]) env[key] = stored[key];
    } else if (value) {
      env[key] = value;
    } else if (stored[key]) {
      env[key] = stored[key];
    }
  }
  return env;
}
