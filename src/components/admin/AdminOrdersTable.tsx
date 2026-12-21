"use client";

import {
  useMemo,
  useState,
  useSyncExternalStore,
  useTransition,
} from "react";
import Link from "next/link";
import { formatPrice } from "@/lib/format";
import { FulfillmentControl } from "./FulfillmentControl";
import { isFullyRefunded, needsFulfilment } from "@/lib/order-refunds";
import {
  deleteOrders,
  setFulfillmentMany,
} from "@/app/admin/(panel)/orders/actions";
import { formatStoreDate } from "@/lib/time";

export type AdminOrder = {
  id: string;
  createdAt: string;
  customerName: string | null;
  email: string | null;
  itemCount: number;
  itemNames: string;
  amountTotalCents: number;
  refundedCents: number;
  status: string;
  fulfillmentStatus: string;
  source: string;
  isGift: boolean;
  pickup: boolean;
  hasLabel: boolean;
  carrier: string | null;
  trackingNumber: string | null;
};

/** Saved views, mirroring Shopify's tabs above the order list. */
type View =
  | "all"
  | "unfulfilled"
  | "shipped"
  | "delivered"
  | "pickup"
  | "gift"
  | "refunded"
  | "imported";
type Sort = "newest" | "oldest" | "total-desc" | "total-asc";
const SORTS: Sort[] = ["newest", "oldest", "total-desc", "total-asc"];

/**
 * The filters live in sessionStorage so they survive clicking into an order
 * and coming back. They're read through useSyncExternalStore rather than in a
 * `useState` initialiser: reading storage while rendering makes the client's
 * first render disagree with the server's HTML, which React reports as a
 * hydration text mismatch and recovers from by discarding the whole tree.
 * useSyncExternalStore hydrates against the server snapshot and then swaps in
 * the saved one, which is the same result without the error.
 */
const STORE_KEY = "admin-orders-filters";

type Filters = { query: string; view: View; sort: Sort };
const DEFAULT_FILTERS: Filters = { query: "", view: "all", sort: "newest" };

const filterSubs = new Set<() => void>();
let filterCache: Filters = DEFAULT_FILTERS;
/** The raw string `filterCache` was parsed from, so the snapshot stays stable. */
let filterCacheRaw: string | null = null;

function parseFilters(raw: string): Filters {
  try {
    const s = JSON.parse(raw) as Record<string, unknown>;
    return {
      query: typeof s.query === "string" ? s.query : "",
      view: VIEWS.some((v) => v.id === s.view) ? (s.view as View) : "all",
      sort: SORTS.includes(s.sort as Sort) ? (s.sort as Sort) : "newest",
    };
  } catch {
    return DEFAULT_FILTERS;
  }
}

function subscribeFilters(fn: () => void) {
  filterSubs.add(fn);
  return () => filterSubs.delete(fn);
}

function getFilters(): Filters {
  let raw = "";
  try {
    raw = sessionStorage.getItem(STORE_KEY) ?? "";
  } catch {
    /* private mode, etc. — fall back to the defaults */
  }
  if (raw !== filterCacheRaw) {
    filterCacheRaw = raw;
    filterCache = raw ? parseFilters(raw) : DEFAULT_FILTERS;
  }
  return filterCache;
}

const getServerFilters = () => DEFAULT_FILTERS;

function saveFilters(next: Filters) {
  filterCacheRaw = JSON.stringify(next);
  filterCache = next;
  try {
    sessionStorage.setItem(STORE_KEY, filterCacheRaw);
  } catch {
    /* ignore storage errors */
  }
  filterSubs.forEach((fn) => fn());
}

const VIEWS: { id: View; label: string }[] = [
  { id: "all", label: "All" },
  { id: "unfulfilled", label: "Unfulfilled" },
  { id: "shipped", label: "Shipped" },
  { id: "delivered", label: "Delivered" },
  { id: "pickup", label: "Local pickup" },
  { id: "gift", label: "Gifts" },
  { id: "refunded", label: "Refunded" },
  { id: "imported", label: "Imported" },
];

const PER_PAGE = 50;

const selectClass =
  "rounded-lg border border-border bg-white px-3 py-1.5 text-[13px] outline-none focus:border-ink";

/** Shopify's badge vocabulary: a dot plus a short status word. */
function Badge({
  tone,
  children,
}: {
  tone: "success" | "attention" | "info" | "critical";
  children: React.ReactNode;
}) {
  const style = {
    success: "bg-[#cdfee1] text-[#0c5132]",
    attention: "bg-[#ffd6a4] text-[#5e4200]",
    info: "bg-[#e3e3e3] text-[#4a4a4a]",
    critical: "bg-[#ffd6d6] text-[#8e1f0b]",
  }[tone];
  return (
    <span
      className={`inline-flex items-center gap-1.5 rounded-lg px-2 py-0.5 text-[12px] font-medium ${style}`}
    >
      <span className="h-1.5 w-1.5 rounded-full bg-current opacity-70" />
      {children}
    </span>
  );
}

const matchesView = (o: AdminOrder, view: View) => {
  switch (view) {
    case "unfulfilled":
      // A refunded order has nothing to send, so it leaves the to-do queue.
      return needsFulfilment(o);
    case "shipped":
      return o.fulfillmentStatus === "shipped";
    case "delivered":
      return o.fulfillmentStatus === "delivered";
    case "pickup":
      return o.pickup;
    case "gift":
      return o.isGift;
    case "refunded":
      return o.refundedCents > 0;
    case "imported":
      // Anything that didn't start as a checkout here — the Shopify history.
      return o.source !== "web";
    default:
      return true;
  }
};

export function AdminOrdersTable({ orders }: { orders: AdminOrder[] }) {
  const filters = useSyncExternalStore(
    subscribeFilters,
    getFilters,
    getServerFilters,
  );
  const { query, view, sort } = filters;
  const setQuery = (next: string) => saveFilters({ ...filters, query: next });
  const setView = (next: View) => saveFilters({ ...filters, view: next });
  const setSort = (next: Sort) => saveFilters({ ...filters, sort: next });
  const [page, setPage] = useState(0);
  const [selected, setSelected] = useState<string[]>([]);
  const [deleting, startDelete] = useTransition();
  const [marking, startMark] = useTransition();

  /**
   * Bulk fulfillment. Confirms first because it's a lot of rows at once, and
   * says plainly that nobody gets emailed — the single-order control does send.
   */
  const markSelected = (status: "shipped" | "delivered") => {
    const n = selected.length;
    if (
      !window.confirm(
        `Mark ${n} order${n === 1 ? "" : "s"} as ${status}? The customers won't be emailed.`,
      )
    ) {
      return;
    }
    startMark(async () => {
      await setFulfillmentMany(selected, status);
      setSelected([]);
    });
  };

  /** Deleting orders is irreversible, so it asks first. */
  const removeSelected = () => {
    const n = selected.length;
    if (
      !window.confirm(
        `Permanently delete ${n} order${n === 1 ? "" : "s"}? This can't be undone.`,
      )
    ) {
      return;
    }
    startDelete(async () => {
      await deleteOrders(selected);
      setSelected([]);
    });
  };

  /** Changing what you're looking at resets the page and the selection. */
  const reset = () => {
    setPage(0);
    setSelected([]);
  };

  const counts = useMemo(
    () =>
      Object.fromEntries(
        VIEWS.map((v) => [
          v.id,
          orders.filter((o) => matchesView(o, v.id)).length,
        ]),
      ) as Record<View, number>,
    [orders],
  );

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    const list = orders.filter((o) => {
      const matchQuery =
        q === "" ||
        (o.customerName ?? "").toLowerCase().includes(q) ||
        (o.email ?? "").toLowerCase().includes(q) ||
        o.itemNames.toLowerCase().includes(q) ||
        (o.trackingNumber ?? "").toLowerCase().includes(q) ||
        o.id.slice(-8).toLowerCase().includes(q);
      return matchQuery && matchesView(o, view);
    });

    return [...list].sort((a, b) => {
      switch (sort) {
        case "oldest":
          return (
            new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime()
          );
        case "total-desc":
          return b.amountTotalCents - a.amountTotalCents;
        case "total-asc":
          return a.amountTotalCents - b.amountTotalCents;
        default:
          return (
            new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime()
          );
      }
    });
  }, [orders, query, view, sort]);

  const pages = Math.max(1, Math.ceil(filtered.length / PER_PAGE));
  const start = page * PER_PAGE;
  const rows = filtered.slice(start, start + PER_PAGE);

  const allOnPageSelected =
    rows.length > 0 && rows.every((o) => selected.includes(o.id));
  const toggleAll = () =>
    setSelected(allOnPageSelected ? [] : rows.map((o) => o.id));
  const toggleOne = (id: string) =>
    setSelected((s) =>
      s.includes(id) ? s.filter((x) => x !== id) : [...s, id],
    );

  return (
    <div>
      {/* Saved views */}
      <div className="mb-3 flex flex-wrap gap-1 border-b border-border">
        {VIEWS.map((v) => (
          <button
            key={v.id}
            onClick={() => {
              setView(v.id);
              reset();
            }}
            className={`px-3 py-2 text-[13px] ${
              view === v.id
                ? "border-b-2 border-ink font-semibold text-ink"
                : "text-ink-soft hover:text-ink"
            }`}
          >
            {v.label}
            <span className="ml-1 text-[12px] text-ink-soft">
              ({counts[v.id]})
            </span>
          </button>
        ))}
      </div>

      <div className="mb-3 flex flex-wrap items-center gap-2">
        <input
          type="search"
          value={query}
          onChange={(e) => {
            setQuery(e.target.value);
            reset();
          }}
          placeholder="Search by customer, email, item, colour, or tracking"
          className="min-w-[220px] flex-1 rounded-lg border border-border bg-white px-3 py-1.5 text-[13px] outline-none focus:border-ink"
        />
        <select
          value={sort}
          onChange={(e) => {
            setSort(e.target.value as Sort);
            reset();
          }}
          className={selectClass}
          aria-label="Sort orders"
        >
          <option value="newest">Newest first</option>
          <option value="oldest">Oldest first</option>
          <option value="total-desc">Total: High to Low</option>
          <option value="total-asc">Total: Low to High</option>
        </select>
      </div>

      {/* Bulk action bar, shown once anything is ticked. */}
      {selected.length > 0 && (
        <div className="mb-2 flex flex-wrap items-center gap-3 rounded-lg bg-[#1a1a1a] px-3 py-2 text-[13px] text-white">
          <span className="font-medium">{selected.length} selected</span>
          {/* Route handler returning a file download — a plain <a> is correct. */}
          { }
          <a
            href={`/admin/orders/export?ids=${selected.join(",")}`}
            className="rounded px-2 py-1 hover:bg-white/10"
          >
            Export selected
          </a>
          <button
            onClick={() => markSelected("shipped")}
            disabled={marking || deleting}
            className="rounded px-2 py-1 hover:bg-white/10 disabled:opacity-50"
          >
            Mark shipped
          </button>
          <button
            onClick={() => markSelected("delivered")}
            disabled={marking || deleting}
            className="rounded px-2 py-1 hover:bg-white/10 disabled:opacity-50"
          >
            {marking ? "Saving…" : "Mark delivered"}
          </button>
          <button
            onClick={removeSelected}
            disabled={deleting || marking}
            className="rounded px-2 py-1 text-[#ff8a80] hover:bg-white/10 disabled:opacity-50"
          >
            {deleting ? "Deleting…" : "Delete"}
          </button>
          <button
            onClick={() => setSelected([])}
            className="ml-auto rounded px-2 py-1 text-white/70 hover:bg-white/10 hover:text-white"
          >
            Clear
          </button>
        </div>
      )}

      <div className="overflow-x-auto admin-card">
        <table className="w-full text-left text-[13px]">
          <thead className="border-b border-border text-ink-soft">
            <tr>
              <th className="w-10 px-3 py-2.5">
                <input
                  type="checkbox"
                  checked={allOnPageSelected}
                  onChange={toggleAll}
                  aria-label="Select all orders on this page"
                  className="h-4 w-4 accent-[#303030]"
                />
              </th>
              <th className="px-3 py-2.5 font-medium">Order</th>
              <th className="px-3 py-2.5 font-medium">Date</th>
              <th className="px-3 py-2.5 font-medium">Customer</th>
              <th className="px-3 py-2.5 font-medium">Total</th>
              <th className="px-3 py-2.5 font-medium">Payment</th>
              <th className="px-3 py-2.5 font-medium">Fulfillment</th>
              <th className="px-3 py-2.5 font-medium">Items</th>
              <th className="px-3 py-2.5 font-medium">Delivery method</th>
              <th className="px-3 py-2.5 font-medium text-right">Actions</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-border">
            {rows.map((o) => (
              <tr
                key={o.id}
                className={`group/row ${
                  selected.includes(o.id) ? "bg-[#f1f8ff]" : "hover:bg-black/[0.02]"
                }`}
              >
                <td className="px-3 py-2.5">
                  <input
                    type="checkbox"
                    checked={selected.includes(o.id)}
                    onChange={() => toggleOne(o.id)}
                    aria-label={`Select order ${o.id.slice(-8)}`}
                    className="h-4 w-4 accent-[#303030]"
                  />
                </td>
                <td className="px-3 py-2.5">
                  <Link
                    href={`/admin/orders/${o.id}`}
                    className="font-semibold text-ink hover:underline"
                  >
                    #{o.id.slice(-8).toUpperCase()}
                  </Link>
                </td>
                <td className="whitespace-nowrap px-3 py-2.5 text-ink-soft">
                  {formatStoreDate(o.createdAt, {
                    month: "short",
                    day: "numeric",
                  })}
                </td>
                <td className="px-3 py-2.5">
                  {o.email ? (
                    <Link
                      href={`/admin/customers/${encodeURIComponent(o.email)}`}
                      className="text-[#005bd3] hover:underline"
                    >
                      {o.customerName ?? o.email}
                    </Link>
                  ) : (
                    <span className="text-ink">{o.customerName ?? "—"}</span>
                  )}
                  {o.source !== "web" && (
                    <span className="ml-1.5 text-[11px] capitalize text-ink-soft">
                      {o.source}
                    </span>
                  )}
                </td>
                <td className="whitespace-nowrap px-3 py-2.5 font-medium text-ink">
                  {formatPrice(o.amountTotalCents / 100)}
                </td>
                <td className="px-3 py-2.5">
                  {o.refundedCents > 0 ? (
                    <Badge tone="attention">
                      {o.refundedCents >= o.amountTotalCents
                        ? "Refunded"
                        : "Partly refunded"}
                    </Badge>
                  ) : o.status === "paid" ? (
                    <Badge tone="info">Paid</Badge>
                  ) : (
                    <Badge tone="attention">{o.status}</Badge>
                  )}
                </td>
                <td className="px-3 py-2.5">
                  <FulfillmentControl
                    orderId={o.id}
                    status={o.fulfillmentStatus}
                    refunded={isFullyRefunded(o)}
                    pickup={o.pickup}
                  />
                </td>
                <td className="whitespace-nowrap px-3 py-2.5 text-ink-soft">
                  {o.itemCount} item{o.itemCount === 1 ? "" : "s"}
                </td>
                <td className="px-3 py-2.5 text-ink-soft">
                  {/* Carrier can be an empty string, not just null, so ?? isn't
                      enough — an unnamed carrier left a dangling separator. */}
                  {o.pickup
                    ? "Local pickup"
                    : o.trackingNumber
                      ? [o.carrier || "Shipping", o.trackingNumber].join(" · ")
                      : "Shipping"}
                  {o.isGift && (
                    <span className="ml-1.5 text-[11px] text-ink">Gift</span>
                  )}
                </td>
                <td className="whitespace-nowrap px-3 py-2.5 text-right">
                  <Link
                    href={`/admin/orders/${o.id}/slip`}
                    className="rounded px-1.5 py-1 text-[#005bd3] hover:bg-black/5"
                  >
                    Slip
                  </Link>
                  {/* Nothing to post for a pickup, so there's no label to buy. */}
                  {!o.pickup && (
                    <Link
                      href={`/admin/orders/${o.id}/label`}
                      className="rounded px-1.5 py-1 text-[#005bd3] hover:bg-black/5"
                    >
                      {o.hasLabel ? "Label" : "Buy label"}
                    </Link>
                  )}
                </td>
              </tr>
            ))}
            {rows.length === 0 && (
              <tr>
                <td colSpan={10} className="px-4 py-10 text-center text-ink-soft">
                  No orders match your filters.
                </td>
              </tr>
            )}
          </tbody>
        </table>

        {/* Pagination, along the bottom like Shopify's */}
        <div className="flex items-center justify-between border-t border-border px-3 py-2 text-[12px] text-ink-soft">
          <span>
            {filtered.length === 0
              ? "0"
              : `${start + 1}–${Math.min(start + PER_PAGE, filtered.length)}`}{" "}
            of {filtered.length}
          </span>
          <span className="flex gap-1">
            <button
              onClick={() => setPage((p) => Math.max(0, p - 1))}
              disabled={page === 0}
              aria-label="Previous page"
              className="rounded border border-border px-2 py-1 disabled:opacity-40"
            >
              ‹
            </button>
            <button
              onClick={() => setPage((p) => Math.min(pages - 1, p + 1))}
              disabled={page >= pages - 1}
              aria-label="Next page"
              className="rounded border border-border px-2 py-1 disabled:opacity-40"
            >
              ›
            </button>
          </span>
        </div>
      </div>
    </div>
  );
}
