import { prisma, isDbConfigured } from "@/lib/db";
import { variantValues } from "@/lib/order-items";
import { storeDayKey } from "@/lib/time";

export const dynamic = "force-dynamic";

/**
 * CSV export of all recorded orders for bookkeeping. Gated by the admin
 * middleware (it lives under /admin). Streams a downloadable file.
 */
type Item = {
  name?: string;
  size?: string | null;
  /** Non-size choices (colour, style, …) as { group: option }. */
  options?: Record<string, string>;
  quantity?: number;
};

const cell = (v: unknown) => {
  const s = v == null ? "" : String(v);
  // Quote if it contains comma, quote, or newline; double internal quotes.
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

const dollars = (cents: number | null | undefined) =>
  cents == null ? "" : (cents / 100).toFixed(2);

export async function GET(request: Request) {
  if (!isDbConfigured() || !prisma) {
    return new Response("Database not configured.", { status: 503 });
  }

  // `?ids=` exports just the ticked rows (the bulk action bar); no ids = all.
  const ids = new URL(request.url).searchParams
    .get("ids")
    ?.split(",")
    .map((s) => s.trim())
    .filter(Boolean);

  const orders = await prisma.order.findMany({
    where: ids && ids.length > 0 ? { id: { in: ids } } : undefined,
    orderBy: { createdAt: "desc" },
    take: 5000,
  });

  const headers = [
    "Date",
    "Order",
    "Customer",
    "Email",
    "Items",
    "Item count",
    "Subtotal",
    "Discount",
    "Shipping",
    "Tax",
    "Total",
    "Status",
    "Fulfillment",
    "Tracking",
    "Carrier",
    "Gift",
    "Pickup",
    "Source",
    "Notes",
  ];

  const rows = orders.map((o) => {
    const items = (Array.isArray(o.items) ? o.items : []) as Item[];
    const itemsText = items
      .map(
        (it) =>
          (() => {
            // Every choice, so a colour-only line isn't just a product name.
            const v = variantValues(it);
            return `${it.name ?? "Item"}${v ? ` (${v})` : ""} x${it.quantity ?? 1}`;
          })(),
      )
      .join("; ");
    const count = items.reduce((n, it) => n + (it.quantity ?? 1), 0);
    return [
      storeDayKey(o.createdAt),
      `#${o.id.slice(-8).toUpperCase()}`,
      o.customerName ?? "",
      o.email ?? "",
      itemsText,
      count,
      dollars(o.subtotalCents),
      dollars(o.discountCents),
      dollars(o.shippingCents),
      dollars(o.taxCents),
      dollars(o.amountTotalCents),
      o.status,
      o.fulfillmentStatus,
      o.trackingNumber ?? "",
      o.carrier ?? "",
      o.isGift ? "yes" : "",
      o.pickup ? "yes" : "",
      o.source,
      o.notes ?? "",
    ]
      .map(cell)
      .join(",");
  });

  const csv = [headers.join(","), ...rows].join("\r\n");
  const today = storeDayKey(new Date());

  return new Response(csv, {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="threaded-hope-orders-${today}.csv"`,
    },
  });
}
