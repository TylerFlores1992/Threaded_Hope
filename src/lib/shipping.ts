import "server-only";
import { store } from "@/data/store";

/**
 * Thin Shippo REST client for buying + printing shipping labels from the admin.
 *
 * No SDK dependency — we call the Shippo API directly. Everything is gated on
 * `SHIPPO_API_KEY`; when it's absent the admin shows setup instructions instead
 * of the buy-a-label UI, so the app builds and runs fine without it.
 *
 * Flow: createShipment() returns live carrier rates → buyLabel(rateId) purchases
 * the chosen rate and returns the printable label URL + tracking number.
 */

const API = "https://api.goshippo.com";

export function isShippingConfigured(): boolean {
  return Boolean(process.env.SHIPPO_API_KEY);
}

/** True while a Shippo TEST token is configured — gates test-only tooling. */
export function isShippoTestMode(): boolean {
  return Boolean(process.env.SHIPPO_API_KEY?.startsWith("shippo_test_"));
}

function authHeaders(): HeadersInit {
  return {
    Authorization: `ShippoToken ${process.env.SHIPPO_API_KEY}`,
    "Content-Type": "application/json",
  };
}

export type Parcel = {
  length: number; // inches
  width: number;
  height: number;
  weightOz: number; // ounces
};

export type Rate = {
  objectId: string;
  provider: string; // "USPS", "UPS", …
  servicelevel: string; // human-readable service name
  amount: string; // e.g. "7.50"
  currency: string;
  estimatedDays: number | null;
};

export type ShipToAddress = {
  name?: string | null;
  street1?: string | null;
  street2?: string | null;
  city?: string | null;
  state?: string | null;
  zip?: string | null;
  country?: string | null;
  phone?: string | null;
  email?: string | null;
};

type ShippoRate = {
  object_id: string;
  provider: string;
  servicelevel?: { name?: string };
  amount: string;
  currency: string;
  estimated_days?: number | null;
};

/**
 * Create a Shippo shipment and return its live rates (cheapest first).
 * Throws with a readable message on validation / auth failures.
 */
export async function createShipment(
  to: ShipToAddress,
  parcel: Parcel,
): Promise<{ rates: Rate[]; messages: string[] }> {
  const from = store.shipFrom;
  const body = {
    address_from: {
      name: from.name,
      street1: from.street1,
      street2: from.street2 || undefined,
      city: from.city,
      state: from.state,
      zip: from.zip,
      country: from.country,
      phone: from.phone || undefined,
      email: from.email || undefined,
    },
    address_to: {
      name: to.name ?? "",
      street1: to.street1 ?? "",
      street2: to.street2 || undefined,
      city: to.city ?? "",
      state: to.state ?? "",
      zip: to.zip ?? "",
      country: to.country ?? "US",
      phone: to.phone || undefined,
      email: to.email || undefined,
    },
    parcels: [
      {
        length: String(parcel.length),
        width: String(parcel.width),
        height: String(parcel.height),
        distance_unit: "in",
        weight: String(parcel.weightOz),
        mass_unit: "oz",
      },
    ],
    async: false,
  };

  const res = await fetch(`${API}/shipments/`, {
    method: "POST",
    headers: authHeaders(),
    body: JSON.stringify(body),
    cache: "no-store",
  });
  if (!res.ok) {
    const text = await res.text();
    throw new Error(`Shippo error (${res.status}): ${text.slice(0, 500)}`);
  }
  const data = (await res.json()) as {
    rates?: ShippoRate[];
    messages?: { text?: string }[];
  };
  const rates: Rate[] = (data.rates ?? [])
    .map((r) => ({
      objectId: r.object_id,
      provider: r.provider,
      servicelevel: r.servicelevel?.name ?? "",
      amount: r.amount,
      currency: r.currency,
      estimatedDays: r.estimated_days ?? null,
    }))
    .sort((a, b) => Number(a.amount) - Number(b.amount));
  const messages = (data.messages ?? [])
    .map((m) => m.text ?? "")
    .filter(Boolean);
  return { rates, messages };
}

type TransactionResult = {
  object_id?: string;
  status?: string;
  label_url?: string;
  tracking_number?: string;
  messages?: { text?: string }[];
  rate?: { provider?: string };
};

/** POST one transaction and return Shippo's parsed response. */
async function createTransaction(
  rateObjectId: string,
  labelFileType: string,
): Promise<TransactionResult> {
  const res = await fetch(`${API}/transactions/`, {
    method: "POST",
    headers: authHeaders(),
    body: JSON.stringify({
      rate: rateObjectId,
      label_file_type: labelFileType,
      async: false,
    }),
    cache: "no-store",
  });
  if (!res.ok) {
    const text = await res.text();
    throw new Error(`Shippo error (${res.status}): ${text.slice(0, 500)}`);
  }
  return (await res.json()) as TransactionResult;
}

function transactionError(data: TransactionResult): string {
  return (
    (data.messages ?? []).map((m) => m.text).filter(Boolean).join("; ") ||
    "Label purchase failed."
  );
}

/**
 * Purchase the given rate and return the printable label.
 *
 * `PDF_4x6` — NOT plain `PDF`. Shippo's plain `PDF` is an 8.5x11 letter sheet
 * with the 4x6 label rotated into one corner; a thermal label printer then
 * fits that whole letter page onto the 4x6 stock and the label comes out
 * postage-stamp sized. `PDF_4x6` is a 4x6 page that fills the stock, which is
 * what PirateShip and the carriers' own tools hand you.
 *
 * A carrier that can't produce 4x6 fails the transaction rather than silently
 * downgrading, so fall back to plain letter once in that case — a letter
 * label that still prints beats no label at all. The fallback only runs when
 * the first attempt produced no label, so it can never buy (or be charged
 * for) twice.
 */
export async function buyLabel(rateObjectId: string): Promise<{
  labelUrl: string;
  trackingNumber: string;
  carrier: string;
  transactionId: string;
}> {
  let data = await createTransaction(rateObjectId, "PDF_4x6");

  if (data.status !== "SUCCESS" || !data.label_url) {
    const firstError = transactionError(data);
    // Only retry when the complaint is about the label format itself. Any
    // other failure (bad address, no funds) would fail identically and the
    // first message is the useful one.
    if (/label_file_type|file type|file_type|format/i.test(firstError)) {
      data = await createTransaction(rateObjectId, "PDF");
    }
    if (data.status !== "SUCCESS" || !data.label_url) {
      throw new Error(firstError);
    }
  }

  return {
    labelUrl: data.label_url,
    trackingNumber: data.tracking_number ?? "",
    carrier: data.rate?.provider ?? "",
    // Kept on the order so the label can be refunded later: Shippo refunds a
    // transaction, and this id is the only handle on it.
    transactionId: data.object_id ?? "",
  };
}

/* ── Refunding (cancelling) a label ──────────────────────────────────────── */

export type RefundStatus = "QUEUED" | "PENDING" | "SUCCESS" | "ERROR";

export type RefundResult = {
  refundId: string;
  /** Shippo's own status, normalised. See the UI copy for what each means. */
  status: RefundStatus;
  /** Shippo's explanation when the refund was rejected outright. */
  error: string | null;
};

type ShippoRefund = {
  object_id?: string;
  status?: string;
  messages?: { text?: string }[];
};

function readRefund(data: ShippoRefund): RefundResult {
  const raw = (data.status ?? "").toUpperCase();
  const status: RefundStatus =
    raw === "SUCCESS" || raw === "PENDING" || raw === "ERROR" ? raw : "QUEUED";
  const error =
    (data.messages ?? []).map((m) => m.text).filter(Boolean).join("; ") || null;
  return { refundId: data.object_id ?? "", status, error };
}

/**
 * Ask Shippo to refund a bought label.
 *
 * The money doesn't come back as cash: a refunded label becomes a credit line
 * on the next Shippo invoice. Carriers decide, not Shippo, so the answer is
 * rarely immediate — QUEUED/PENDING can sit for up to 14 days while the
 * carrier confirms the parcel was never scanned, and a label that *was*
 * scanned comes back ERROR and stays chargeable. Shippo only accepts a refund
 * request within 90 days of buying the label.
 */
export async function refundLabel(transactionId: string): Promise<RefundResult> {
  const res = await fetch(`${API}/refunds/`, {
    method: "POST",
    headers: authHeaders(),
    body: JSON.stringify({ transaction: transactionId, async: false }),
    cache: "no-store",
  });
  if (!res.ok) {
    const text = await res.text();
    throw new Error(`Shippo error (${res.status}): ${text.slice(0, 500)}`);
  }
  return readRefund((await res.json()) as ShippoRefund);
}

/** Re-read a refund that was QUEUED or PENDING, to see where it got to. */
export async function getRefund(refundId: string): Promise<RefundResult> {
  const res = await fetch(`${API}/refunds/${refundId}/`, {
    headers: authHeaders(),
    cache: "no-store",
  });
  if (!res.ok) {
    const text = await res.text();
    throw new Error(`Shippo error (${res.status}): ${text.slice(0, 500)}`);
  }
  return readRefund((await res.json()) as ShippoRefund);
}

/**
 * Find the transaction id of an already-bought label from its tracking number.
 *
 * Only needed for labels bought before the id was stored on the order. Shippo
 * has no tracking-number filter on the transactions list, so this walks the
 * most recent pages and matches locally — fine for a shop that buys a handful
 * of labels a week, and it gives up rather than paging forever.
 */
export async function findTransactionIdByTracking(
  trackingNumber: string,
): Promise<string | null> {
  if (!trackingNumber) return null;
  const PAGES = 5;
  for (let page = 1; page <= PAGES; page++) {
    const res = await fetch(`${API}/transactions/?results=100&page=${page}`, {
      headers: authHeaders(),
      cache: "no-store",
    });
    if (!res.ok) return null;
    const data = (await res.json()) as {
      results?: { object_id?: string; tracking_number?: string }[];
      next?: string | null;
    };
    const hit = (data.results ?? []).find(
      (t) => t.tracking_number === trackingNumber,
    );
    if (hit?.object_id) return hit.object_id;
    if (!data.next) return null;
  }
  return null;
}
