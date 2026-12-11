import { describe, expect, it } from 'vitest';
import {
  onRequest,
  onRequestGet,
  SUMMARY_SQL,
  summarise,
  type OrderRow,
} from '../functions/api/reporting/daily-summary';

const TOKEN = 'x'.repeat(40);
const rows: OrderRow[] = [
  {
    day: '2026-11-02',
    currency: 'usd',
    status: 'delivered',
    payment_status: 'paid',
    total_cents: 5000,
    shipping_cents: 500,
    discount_cents: 0,
    eu_vat_collected_eur: 4.1,
    cost_cents: 1800,
  },
  {
    day: '2026-11-02',
    currency: 'USD',
    status: 'refunded',
    payment_status: 'refunded',
    total_cents: 3000,
    shipping_cents: 0,
    discount_cents: 300,
    eu_vat_collected_eur: null,
    cost_cents: 900,
  },
  {
    day: '2026-11-03',
    currency: 'EUR',
    status: 'shipped',
    payment_status: 'partially_refunded',
    total_cents: 2000,
    shipping_cents: 0,
    discount_cents: 0,
    eu_vat_collected_eur: 3.33,
    cost_cents: null,
  },
];

function fakeDb(captured: { sql?: string; args?: unknown[] }) {
  return {
    prepare(sql: string) {
      captured.sql = sql;
      return {
        bind: (...args: unknown[]) => (
          (captured.args = args),
          { all: async () => ({ results: rows }) }
        ),
      };
    },
  } as unknown as D1Database;
}
const req = (qs: string, auth?: string) =>
  new Request(`https://davinova.com/api/reporting/daily-summary?${qs}`, {
    headers: auth ? { Authorization: auth } : {},
  });

describe('HQ reporting endpoint', () => {
  it('is disabled until a strong secret is configured', async () => {
    expect(
      (
        await onRequestGet({
          request: req('from=2026-11-01&to=2026-11-30', 'Bearer short'),
          env: { HQ_REPORTING_TOKEN: 'short' },
        })
      ).status,
    ).toBe(503);
  });

  it('rejects missing or wrong tokens', async () => {
    const env = { HQ_REPORTING_TOKEN: TOKEN, DB: fakeDb({}) };
    expect(
      (await onRequestGet({ request: req('from=2026-11-01&to=2026-11-30'), env })).status,
    ).toBe(401);
    expect(
      (
        await onRequestGet({
          request: req('from=2026-11-01&to=2026-11-30', `Bearer ${'y'.repeat(40)}`),
          env,
        })
      ).status,
    ).toBe(401);
  });

  it('validates the date range', async () => {
    const env = { HQ_REPORTING_TOKEN: TOKEN, DB: fakeDb({}) };
    expect(
      (
        await onRequestGet({
          request: req('from=2026-11-30&to=2026-11-01', `Bearer ${TOKEN}`),
          env,
        })
      ).status,
    ).toBe(400);
    expect(
      (
        await onRequestGet({
          request: req('from=2026-01-01&to=2026-12-31', `Bearer ${TOKEN}`),
          env,
        })
      ).status,
    ).toBe(400);
  });

  it('returns daily aggregates without any customer data and only reads', async () => {
    const captured: { sql?: string; args?: unknown[] } = {};
    const res = await onRequestGet({
      request: req('from=2026-11-01&to=2026-11-30', `Bearer ${TOKEN}`),
      env: { HQ_REPORTING_TOKEN: TOKEN, DB: fakeDb(captured) },
    });
    expect(res.status).toBe(200);
    expect(res.headers.get('Cache-Control')).toBe('no-store');
    const body = (await res.json()) as { days: unknown[] };
    expect(body.days).toHaveLength(2);
    expect(captured.args).toEqual(['2026-11-01', '2026-11-30']);
    expect(captured.sql).toBe(SUMMARY_SQL);
    expect(/\b(INSERT|UPDATE|DELETE|CREATE|ALTER|DROP|REPLACE)\b/i.test(SUMMARY_SQL)).toBe(false);
    expect(
      /email|address|order_number|payment_reference|first_name|phone/i.test(
        SUMMARY_SQL.split('FROM')[0]!,
      ),
    ).toBe(false);
  });

  it('refuses every method other than GET', async () => {
    expect((await onRequest()).status).toBe(405);
  });
});

describe('summarise', () => {
  it('groups by day and currency and separates refunds', () => {
    const [nov2, nov3] = summarise(rows);
    expect(nov2).toEqual({
      date: '2026-11-02',
      currency: 'USD',
      paidOrders: 2,
      grossCents: 8000,
      shippingCents: 500,
      discountCents: 300,
      supplierCostCents: 2700,
      euVatCollectedEur: 4.1,
      refundedOrders: 1,
      refundedCents: 3000,
      partiallyRefundedOrders: 0,
    });
    expect(nov3!.partiallyRefundedOrders).toBe(1);
    expect(nov3!.currency).toBe('EUR');
  });
});
