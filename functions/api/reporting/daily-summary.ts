/**
 * Read-only reporting endpoint for DAVI GROUP HQ (the holding company's management platform).
 *
 * GET /api/reporting/daily-summary?from=YYYY-MM-DD&to=YYYY-MM-DD
 * Authorization: Bearer <HQ_REPORTING_TOKEN>   (Pages secret, at least 32 characters)
 *
 * Returns daily totals per charged currency. It never returns customer names, emails,
 * addresses, order numbers, products or payment references, and it only runs SELECT
 * statements: nothing in Davinova changes when HQ calls it. Disabled until the secret is set.
 */

interface Env {
  DB?: D1Database;
  HQ_REPORTING_TOKEN?: string;
}

export const MAX_RANGE_DAYS = 92;
const DAY = /^\d{4}-\d{2}-\d{2}$/;

export interface OrderRow {
  day: string;
  currency: string;
  status: string;
  payment_status: string;
  total_cents: number;
  shipping_cents: number;
  discount_cents: number;
  eu_vat_collected_eur: number | null;
  cost_cents: number | null;
}

export interface DaySummary {
  date: string;
  currency: string;
  paidOrders: number;
  grossCents: number;
  shippingCents: number;
  discountCents: number;
  supplierCostCents: number;
  euVatCollectedEur: number;
  refundedOrders: number;
  refundedCents: number;
  partiallyRefundedOrders: number;
}

/** Orders that were paid at some point. Partial refund amounts are not stored in Davinova, so they are only counted. */
export function summarise(rows: OrderRow[]): DaySummary[] {
  const map = new Map<string, DaySummary>();
  for (const r of rows) {
    const currency = String(r.currency || 'USD').toUpperCase();
    const key = `${r.day}|${currency}`;
    let s = map.get(key);
    if (!s) {
      s = {
        date: r.day,
        currency,
        paidOrders: 0,
        grossCents: 0,
        shippingCents: 0,
        discountCents: 0,
        supplierCostCents: 0,
        euVatCollectedEur: 0,
        refundedOrders: 0,
        refundedCents: 0,
        partiallyRefundedOrders: 0,
      };
      map.set(key, s);
    }
    s.paidOrders += 1;
    s.grossCents += Number(r.total_cents || 0);
    s.shippingCents += Number(r.shipping_cents || 0);
    s.discountCents += Number(r.discount_cents || 0);
    s.supplierCostCents += Number(r.cost_cents || 0);
    s.euVatCollectedEur =
      Math.round((s.euVatCollectedEur + Number(r.eu_vat_collected_eur || 0)) * 100) / 100;
    if (r.payment_status === 'refunded' || r.status === 'refunded') {
      s.refundedOrders += 1;
      s.refundedCents += Number(r.total_cents || 0);
    } else if (r.payment_status === 'partially_refunded') {
      s.partiallyRefundedOrders += 1;
    }
  }
  return [...map.values()].sort((a, b) => (a.date + a.currency).localeCompare(b.date + b.currency));
}

function timingSafeEqual(a: string, b: string): boolean {
  const length = Math.max(a.length, b.length);
  let difference = a.length === b.length ? 0 : 1;
  for (let i = 0; i < length; i++) difference |= (a.charCodeAt(i) || 0) ^ (b.charCodeAt(i) || 0);
  return difference === 0;
}

const json = (body: unknown, status = 200) =>
  Response.json(body, {
    status,
    headers: { 'Cache-Control': 'no-store', 'X-Robots-Tag': 'noindex' },
  });

export const SUMMARY_SQL = `
  SELECT substr(COALESCE(o.paid_at, o.created_at), 1, 10) AS day, o.currency, o.status, o.payment_status,
         o.total_cents, o.shipping_cents, o.discount_cents, o.eu_vat_collected_eur,
         (SELECT SUM(i.unit_cost_cents * i.quantity) FROM order_items i WHERE i.order_id = o.id) AS cost_cents
  FROM orders o
  WHERE o.payment_status IN ('paid', 'partially_refunded', 'refunded')
    AND substr(COALESCE(o.paid_at, o.created_at), 1, 10) BETWEEN ? AND ?`;

export async function onRequestGet({
  request,
  env,
}: {
  request: Request;
  env: Env;
}): Promise<Response> {
  const expected = env.HQ_REPORTING_TOKEN || '';
  if (expected.length < 32) return json({ error: 'Reporting is not enabled' }, 503);
  const header = request.headers.get('Authorization') || '';
  const supplied = header.startsWith('Bearer ') ? header.slice(7) : '';
  if (!timingSafeEqual(supplied, expected)) return json({ error: 'Unauthorized' }, 401);
  if (!env.DB) return json({ error: 'Database unavailable' }, 503);

  const url = new URL(request.url);
  const from = url.searchParams.get('from') || '';
  const to = url.searchParams.get('to') || '';
  if (
    !DAY.test(from) ||
    !DAY.test(to) ||
    Number.isNaN(Date.parse(from)) ||
    Number.isNaN(Date.parse(to)) ||
    to < from
  ) {
    return json({ error: 'Use from and to as YYYY-MM-DD, with to on or after from.' }, 400);
  }
  if ((Date.parse(to) - Date.parse(from)) / 864e5 + 1 > MAX_RANGE_DAYS) {
    return json({ error: `At most ${MAX_RANGE_DAYS} days per request.` }, 400);
  }
  const { results } = await env.DB.prepare(SUMMARY_SQL).bind(from, to).all<OrderRow>();
  return json({
    source: 'davinova',
    schemaVersion: 1,
    generatedAt: new Date().toISOString(),
    from,
    to,
    basis:
      'Orders paid in the period (by payment date), totals as charged, in the charged currency. Partial refund amounts are not recorded by Davinova.',
    days: summarise(results ?? []),
  });
}

/** Any other method is refused: this endpoint is read-only. */
export async function onRequest(): Promise<Response> {
  return json({ error: 'Method not allowed' }, 405);
}
