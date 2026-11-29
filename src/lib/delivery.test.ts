import { describe, expect, it } from 'vitest';
import { deliveryWindow } from './delivery';

describe('deliveryWindow', () => {
  it('counts business days only', () => {
    // Monday 2026-10-26: +7 business days = Wednesday Nov 4, +15 = Monday Nov 16.
    const [first, last] = deliveryWindow(new Date(2026, 9, 26));
    expect([first.getMonth(), first.getDate()]).toEqual([10, 4]);
    expect([last.getMonth(), last.getDate()]).toEqual([10, 16]);
  });
});
