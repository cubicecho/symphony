import { describe, expect, it } from 'vitest';
import { freeSlug, isSlug, slugOf } from '../../server/core/slug.ts';

describe('slugOf', () => {
  it('drops accents instead of splitting words on them', () => {
    expect(slugOf('Café Ünïcode', 'x')).toBe('cafe-unicode');
  });

  it('falls back when nothing is left', () => {
    expect(slugOf('注文', 'module')).toBe('module');
  });

  it('cuts to the limit without a trailing dash', () => {
    expect(slugOf('abcd efgh', 'x', 5)).toBe('abcd');
  });
});

describe('freeSlug', () => {
  it('suffixes a taken slug', () => {
    expect(freeSlug('orders', new Set(['orders', 'orders-2']))).toBe('orders-3');
  });

  it('cuts the base so a suffixed slug stays in the limit', () => {
    const base = 'a'.repeat(10);
    const slug = freeSlug(base, new Set([base]), 10);
    expect(slug).toBe(`${'a'.repeat(8)}-2`);
    expect(isSlug(slug)).toBe(true);
  });
});
