import { describe, expect, it } from 'vitest';
import { isNewer } from '../src/shared/version';

describe('versões', () => {
  it('compara', () => {
    expect(isNewer('0.5.0', '0.4.1')).toBe(true);
    expect(isNewer('v0.4.10', '0.4.9')).toBe(true);
    expect(isNewer('0.4.1', '0.4.1')).toBe(false);
    expect(isNewer('0.4.0', '0.4.1')).toBe(false);
    expect(isNewer('1.0.0', '0.99.99')).toBe(true);
  });
});
