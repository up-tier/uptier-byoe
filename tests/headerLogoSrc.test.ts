import { describe, expect, it } from 'vitest';
import { headerLogoSrc } from '../src/ui/components/layout/Header.js';

describe('headerLogoSrc', () => {
  it('keeps a relative logo path for the desktop build served from /', () => {
    expect(headerLogoSrc('/')).toBe('uptier-logo-gradient.png');
  });

});
