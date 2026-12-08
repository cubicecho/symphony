import { describe, expect, it } from 'vitest';
import { isUuid, mintUuid } from '../../server/concepts/uuid.ts';

describe('mintUuid', () => {
  it('mints a version 7 UUID with the RFC 9562 variant', () => {
    const id = mintUuid();
    expect(isUuid(id)).toBe(true);
    expect(id[14]).toBe('7');
    expect(['8', '9', 'a', 'b']).toContain(id[19]);
  });

  it('stamps the time in its first 48 bits, so later ids sort after earlier ones', () => {
    const at = Date.UTC(2026, 11, 8);
    const id = mintUuid(at);
    expect(Number.parseInt(id.slice(0, 8) + id.slice(9, 13), 16)).toBe(at);
    expect(mintUuid(at + 1) > id).toBe(true);
  });
});
