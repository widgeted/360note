import { describe, expect, it } from 'vitest';
import { isPoolConnectTimeout } from '../db.js';

describe('isPoolConnectTimeout', () => {
  it('recognizes pg-pool checkout/connect timeouts', () => {
    expect(isPoolConnectTimeout(new Error('timeout exceeded when trying to connect'))).toBe(true);
    expect(isPoolConnectTimeout(Object.assign(new Error('connect timeout'), { code: 'ETIMEDOUT' }))).toBe(false);
    expect(isPoolConnectTimeout(new Error('relation "notes" does not exist'))).toBe(false);
    expect(isPoolConnectTimeout(null)).toBe(false);
  });
});
