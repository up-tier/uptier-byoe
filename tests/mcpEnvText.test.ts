import { describe, expect, it } from 'vitest';
import { ENV_VALUE_MASK, isMaskedEnvValue, mergeEnvForSave, parseEnvLines } from '../src/core/broker/mcpEnvText.js';

describe('parseEnvLines', () => {
  it('parses KEY=value lines, skips blanks, comments and lines without =', () => {
    expect(
      parseEnvLines('ALPACA_API_KEY=abc123\n# comment\n\nALPACA_PAPER_TRADE=true\nNOEQUALS\nKEY_WITH_EQ=a=b\n'),
    ).toEqual({
      ALPACA_API_KEY: 'abc123',
      ALPACA_PAPER_TRADE: 'true',
      KEY_WITH_EQ: 'a=b',
    });
  });

  it('keeps a blank value so the caller can tell "keep stored" from "absent"', () => {
    expect(parseEnvLines('ALPACA_API_KEY=\n')).toEqual({ ALPACA_API_KEY: '' });
  });
});

describe('mergeEnvForSave', () => {
  const stored = { ALPACA_API_KEY: 'old-key', ALPACA_SECRET_KEY: 'old-secret' };

  it('keeps a stored value when the form line is left blank', () => {
    expect(mergeEnvForSave(stored, { ALPACA_API_KEY: '' })).toEqual({
      ALPACA_API_KEY: 'old-key',
    });
  });

  it('replaces a stored value when a new value is typed', () => {
    expect(
      mergeEnvForSave(stored, { ALPACA_API_KEY: 'new-key', ALPACA_SECRET_KEY: '' }),
    ).toEqual({ ALPACA_API_KEY: 'new-key', ALPACA_SECRET_KEY: 'old-secret' });
  });

  it('drops a key whose line was deleted, and adds new keys', () => {
    expect(mergeEnvForSave(stored, { ALPACA_API_KEY: 'k', EXTRA: 'x' })).toEqual({
      ALPACA_API_KEY: 'k',
      EXTRA: 'x',
    });
  });

  it('drops blank entries for a new server (nothing stored to keep)', () => {
    expect(mergeEnvForSave({}, { ALPACA_API_KEY: '' })).toEqual({});
  });
});

describe('masked stored values', () => {
  const stored = { ALPACA_API_KEY: 'old-key', ALPACA_SECRET_KEY: 'old-secret' };

  it('uses a fixed eight-asterisk mask', () => {
    expect(ENV_VALUE_MASK).toBe('********');
    expect(ENV_VALUE_MASK).toHaveLength(8);
    expect(isMaskedEnvValue('********')).toBe(true);
    expect(isMaskedEnvValue('old-key')).toBe(false);
    expect(isMaskedEnvValue('')).toBe(false);
  });

  it('leaves the mask untouched when parsing, so the merge can see it', () => {
    expect(parseEnvLines('ALPACA_API_KEY=********')).toEqual({ ALPACA_API_KEY: '********' });
  });

  it('keeps the stored value when the form still has the mask', () => {
    const parsed = parseEnvLines('ALPACA_API_KEY=********\nALPACA_SECRET_KEY=********');
    expect(mergeEnvForSave(stored, parsed)).toEqual(stored);
  });

  it('never stores the literal mask for a new server', () => {
    const parsed = parseEnvLines('ALPACA_API_KEY=********');
    expect(mergeEnvForSave({}, parsed)).toEqual({});
  });

  it('replaces a stored value when a new value is typed, and keeps the masked one', () => {
    const parsed = parseEnvLines('ALPACA_API_KEY=new-key\nALPACA_SECRET_KEY=********');
    expect(mergeEnvForSave(stored, parsed)).toEqual({
      ALPACA_API_KEY: 'new-key',
      ALPACA_SECRET_KEY: 'old-secret',
    });
  });

  it('removes a key whose masked line was deleted', () => {
    const parsed = parseEnvLines('ALPACA_API_KEY=********');
    expect(mergeEnvForSave(stored, parsed)).toEqual({ ALPACA_API_KEY: 'old-key' });
  });
});
