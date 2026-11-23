import { describe, expect, it } from 'vitest';
import { ApiError, isNetworkError, isServiceUnavailable } from './api';

describe('transient error classification', () => {
  it('treats gateway/pool failures as service unavailability, not session loss', () => {
    expect(isServiceUnavailable(new ApiError(503, 'SERVICE_UNAVAILABLE', 'unavailable'))).toBe(true);
    expect(isServiceUnavailable(new ApiError(502, 'BAD_GATEWAY', 'bad gateway'))).toBe(true);
    expect(isServiceUnavailable(new ApiError(504, 'GATEWAY_TIMEOUT', 'timeout'))).toBe(true);
    expect(isServiceUnavailable(new ApiError(401, 'UNAUTHORIZED', 'unauthorized'))).toBe(false);
    expect(isServiceUnavailable(new ApiError(0, 'NETWORK', 'offline'))).toBe(false);
  });

  it('keeps network errors distinct', () => {
    expect(isNetworkError(new ApiError(0, 'NETWORK', 'offline'))).toBe(true);
    expect(isNetworkError(new ApiError(503, 'SERVICE_UNAVAILABLE', 'unavailable'))).toBe(false);
  });
});
