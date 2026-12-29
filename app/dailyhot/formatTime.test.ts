import { afterEach, expect, it, vi } from 'vitest';
import { formatTime } from './formatTime';

afterEach(() => {
  vi.useRealTimers();
});

it('reads Unix seconds and milliseconds as numbers, including strings', () => {
  vi.useFakeTimers();
  vi.setSystemTime(1798501013000);
  for (const value of [
    1798500713000,
    '1798500713000',
    '1798500713',
    1798500713,
  ]) {
    expect(formatTime(value)).toBe('5分钟前更新');
  }
  expect(formatTime('2026-12-25T17:00:00Z')).toBe('12月26日');
  expect(formatTime('invalid')).toBe('');
  expect(formatTime()).toBe('');
});
