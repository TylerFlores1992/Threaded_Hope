"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { Prisma } from "@prisma/client";
import type { Order } from "@prisma/client";
import { getPrisma } from "@/lib/db";
import { store } from "@/data/store";
import { getStripe, isStripeConfigured } from "@/lib/stripe";
import {
  buyLabel,
  findTransactionIdByTracking,
  getRefund,
  isShippoTestMode,
  refundLabel,
  type RefundResult,
} from "@/lib/shipping";
import {
  sendRefundConfirmation,
  sendShippingNotification,
  type EmailItem,
} from "@/lib/email";
import { computeInStock } from "@/lib/stock";
import { isStripeBackedOrder } from "@/lib/order-refunds";
import type { Variant } from "@/data/products";

/** Build the email payload from a stored order row. */
function toEmailOrder(order: Order) {
  return {
    id: order.id,
    email: order.email,
    customerName: order.customerName,
    amountTotalCents: order.amountTotalCents,
    subtotalCents: order.subtotalCents,
    discountCents: order.discountCents,
    shippingCents: order.shippingCents,
    taxCents: order.taxCents,
    isGift: order.isGift,
    carrier: order.carrier,
    trackingNumber: order.trackingNumber,
    items: (Array.isArray(order.items) ? order.items : []) as EmailItem[],
  };
}

/**
 * Insert a realistic sample order so the label / packing-slip flow can be tried
 * before real orders exist. Guarded to Shippo test mode only. Uses a real
 * product slug (if any) so per-product weight prefill works on the label page.
 */
export async function createTestOrder(
  isGift = false,
  pickup = false,
): Promise<void> {
  if (!isShippoTestMode()) {
    throw new Error("Sample orders can only be created in Shippo test mode.");
  }
  const prisma = getPrisma();
  const product = await prisma.product.findFirst({
    orderBy: { createdAt: "desc" },
    select: { slug: true, name: true, priceCents: true },
  });

  const items = [
    {
      name: product?.name ?? "Sample handmade item",
      slug: product?.slug ?? null,
      size: null,
      quantity: 1,
      unitAmountCents: product?.priceCents ?? 2500,
    },
  ];
  const subtotalCents = items[0].unitAmountCents;
  const shippingCents = pickup ? 0 : Math.round(store.shipping.flatRate * 100);
  const amountTotalCents = subtotalCents + shippingCents;

  await prisma.order.create({
    data: {
      stripeSessionId: `test_${Date.now()}`,
      email: "sample.customer@example.com",
      customerName: "Sample Customer",
      amountTotalCents,
      subtotalCents,
      shippingCents,
      isGift,
      giftMessage: isGift
        ? "Happy birthday! Hope this brings a little joy to your day. 💛"
        : null,
      pickup,
      currency: "usd",
      status: "paid",
      shipping: {
        name: "Sample Customer",
        address: {
          line1: "742 Evergreen Terrace",
          line2: "",
          city: "Portland",
          state: "OR",
          postal_code: "97201",
          country: "US",
        },
      } as unknown as Prisma.InputJsonValue,
      items: items as unknown as Prisma.InputJsonValue,
    },
  });
  revalidatePath("/admin/orders");
}

/**
 * Buy a shipping label for an order (via the chosen Shippo rate) and persist
 * the label URL + tracking number on the order.
 */
export async function purchaseLabel(
  orderId: string,
  rateObjectId: string,
): Promise<void> {
  const prisma = getPrisma();
  // Never buy a second label for an order that already has one (Shippo charges
  // real money per label). Send them to the existing-label view instead. A
  // label that's been sent back for a refund doesn't count — cancelling one is
  // how you get to buy the right one.
  const already = await prisma.order.findUnique({ where: { id: orderId } });
  if (already?.labelUrl && !already.labelVoidedAt) {
    redirect(`/admin/orders/${orderId}/label`);
  }

  let updated: Order | null = null;
  try {
    const { labelUrl, trackingNumber, carrier, transactionId } =
      await buyLabel(rateObjectId);
    const existing = await prisma.order.findUnique({ where: { id: orderId } });
    updated = await prisma.order.update({
      where: { id: orderId },
      data: {
        labelUrl,
        trackingNumber,
        carrier,
        labelTxId: transactionId || null,
        // This is a new label; the previous one's refund is its own history and
        // is no longer what the order's label fields describe.
        labelVoidedAt: null,
        labelRefundId: null,
        labelRefundStatus: null,
        // Buying a label marks the order shipped (once) and timestamps it.
        ...(existing?.shippedAt
          ? {}
          : { fulfillmentStatus: "shipped", shippedAt: new Date() }),
      },
    });
  } catch (e) {
    const msg = e instanceof Error ? e.message : "Label purchase failed.";
    redirect(
      `/admin/orders/${orderId}/label?buyError=${encodeURIComponent(msg)}`,
    );
  }

  // Notify the customer with tracking — best-effort, never blocks the redirect.
  if (updated) await sendShippingNotification(toEmailOrder(updated));

  revalidatePath("/admin/orders");
  redirect(`/admin/orders/${orderId}/label`);
}

/**
 * Cancel a bought label and ask Shippo to refund it — the parcel never went
 * out (the customer came to collect it, the address was wrong, the wrong
 * service got picked).
 *
 * The label fields are deliberately left on the order. A refund request is not
 * a refund: the carrier can still reject it days later if the parcel was
 * scanned, and if that happens the label is live again and she needs to be
 * able to print it. What changes now is the order's fulfillment — nothing has
 * shipped, so it goes back to unfulfilled and the label page offers to buy a
 * replacement.
 */
export async function voidLabel(orderId: string): Promise<void> {
  const prisma = getPrisma();
  const order = await prisma.order.findUnique({ where: { id: orderId } });

  function fail(message: string): never {
    redirect(
      `/admin/orders/${orderId}/label?voidError=${encodeURIComponent(message)}`,
    );
  }

  if (!order?.labelUrl) fail("There's no label on this order to cancel.");
  if (order.labelVoidedAt) redirect(`/admin/orders/${orderId}/label`);

  // Labels bought before the transaction id was stored can still be found by
  // their tracking number; only then is there nothing left to try.
  let txId = order.labelTxId;
  if (!txId && order.trackingNumber) {
    try {
      txId = await findTransactionIdByTracking(order.trackingNumber);
    } catch {
      txId = null;
    }
  }
  if (!txId) {
    fail(
      "Couldn't find this label in Shippo. Cancel it from the Shippo dashboard instead (Shipping labels → Refund).",
    );
  }

  let result: RefundResult;
  try {
    result = await refundLabel(txId);
  } catch (e) {
    fail(e instanceof Error ? e.message : "Label refund failed.");
  }

  // A refund Shippo rejects outright changes nothing: the label is still good
  // and still charged, so the order is left exactly as it was.
  if (result.status === "ERROR") {
    fail(
      result.error ??
        "Shippo rejected the refund — a label the carrier has already scanned can't be refunded.",
    );
  }

  await prisma.order.update({
    where: { id: orderId },
    data: {
      labelVoidedAt: new Date(),
      labelRefundId: result.refundId || null,
      labelRefundStatus: result.status,
      fulfillmentStatus: "unfulfilled",
      shippedAt: null,
    },
  });

  revalidatePath("/admin/orders");
  redirect(`/admin/orders/${orderId}/label`);
}

/**
 * Re-read a refund that Shippo hasn't settled yet. Carriers can take up to a
 * fortnight to confirm a parcel was never scanned, so the status on the order
 * is only as fresh as the last time it was asked for.
 */
export async function checkLabelRefund(orderId: string): Promise<void> {
  const prisma = getPrisma();
  const order = await prisma.order.findUnique({ where: { id: orderId } });
  if (!order?.labelRefundId) redirect(`/admin/orders/${orderId}/label`);

  try {
    const result = await getRefund(order.labelRefundId);
    await prisma.order.update({
      where: { id: orderId },
      data: { labelRefundStatus: result.status },
    });
  } catch (e) {
    const msg = e instanceof Error ? e.message : "Could not read the refund.";
    redirect(
      `/admin/orders/${orderId}/label?voidError=${encodeURIComponent(msg)}`,
    );
  }

  revalidatePath("/admin/orders");
  redirect(`/admin/orders/${orderId}/label`);
}

/**
 * Manually set an order's fulfillment status. Transitioning to "shipped" the
 * first time sends the customer a shipping email (with tracking if a label was
 * bought). "delivered" timestamps delivery.
 */
export async function setFulfillment(
  orderId: string,
  status: "unfulfilled" | "shipped" | "delivered",
): Promise<void> {
  const prisma = getPrisma();
  const order = await prisma.order.findUnique({ where: { id: orderId } });
  if (!order) return;

  // A pickup order is never shipped, so it never gets a tracking email — even
  // if something walks it through "shipped" on the way to picked up.
  const firstShip = status === "shipped" && !order.shippedAt && !order.pickup;
  const updated = await prisma.order.update({
    where: { id: orderId },
    data: {
      fulfillmentStatus: status,
      ...(status === "shipped" && !order.shippedAt ? { shippedAt: new Date() } : {}),
      ...(status === "delivered" && !order.deliveredAt
        ? { deliveredAt: new Date() }
        : {}),
    },
  });

  if (firstShip) await sendShippingNotification(toEmailOrder(updated));
  revalidatePath("/admin/orders");
}

/** Put the items of a refunded order back into stock. Mirrors the webhook's decrement. */
async function restockOrder(
  tx: Prisma.TransactionClient,
  items: { slug?: string | null; size?: string | null; options?: Record<string, string>; quantity?: number }[],
) {
  for (const it of items) {
    if (!it.slug) continue;
    const product = await tx.product.findUnique({ where: { slug: it.slug } });
    if (!product) continue;
    const qty = it.quantity ?? 1;

    const sizeStock =
      product.sizeStock && typeof product.sizeStock === "object"
        ? { ...(product.sizeStock as Record<string, number>) }
        : {};
    const optionStock: Record<string, Record<string, number>> = {};
    if (product.optionStock && typeof product.optionStock === "object") {
      for (const [g, counts] of Object.entries(
        product.optionStock as Record<string, Record<string, number>>,
      )) {
        if (counts && typeof counts === "object") optionStock[g] = { ...counts };
      }
    }

    const data: Prisma.ProductUpdateInput = {};
    let variantTracked = false;

    if (it.size && typeof sizeStock[it.size] === "number") {
      sizeStock[it.size] += qty;
      data.sizeStock = sizeStock as Prisma.InputJsonValue;
      variantTracked = true;
    }
    for (const [group, option] of Object.entries(it.options ?? {})) {
      const counts = optionStock[group];
      if (counts && typeof counts[option] === "number") {
        counts[option] += qty;
        data.optionStock = optionStock as Prisma.InputJsonValue;
        variantTracked = true;
      }
    }

    if (variantTracked) {
      const variants = (
        Array.isArray(product.variants) ? product.variants : []
      ) as Variant[];
      // Something is back on the shelf, so the product is purchasable again.
      data.inStock = computeInStock(
        { variants, sizeStock, optionStock, inStock: true },
        true,
      );
      await tx.product.update({ where: { id: product.id }, data });
    } else if (product.stock != null) {
      await tx.product.update({
        where: { id: product.id },
        data: { stock: product.stock + qty, inStock: true },
      });
    }
  }
}

/**
 * Refund an order, in full or in part.
 *
 * Real money leaves the Stripe balance here, so the amount is validated against
 * what's actually left to refund and Stripe's own error is passed through
 * rather than reworded. Stripe emails the customer its refund receipt itself —
 * there's no separate mail from us to duplicate it.
 *
 * Orders with no Stripe payment behind them (manual sales, imported history)
 * are recorded as refunded without a charge being touched, so the books match
 * what happened even when the money moved by cash or through Shopify.
 */
export async function refundOrder(
  orderId: string,
  amountCents: number,
  opts: { restock?: boolean; reason?: string } = {},
): Promise<{ ok: boolean; message: string }> {
  const prisma = getPrisma();
  const order = await prisma.order.findUnique({ where: { id: orderId } });
  if (!order) return { ok: false, message: "That order no longer exists." };

  const remaining = order.amountTotalCents - order.refundedCents;
  const amount = Math.round(amountCents);
  if (!Number.isFinite(amount) || amount <= 0) {
    return { ok: false, message: "Enter an amount greater than zero." };
  }
  if (remaining <= 0) {
    return { ok: false, message: "This order has already been fully refunded." };
  }
  if (amount > remaining) {
    return {
      ok: false,
      message: `Only ${(remaining / 100).toFixed(2)} is left to refund on this order.`,
    };
  }

  let viaStripe = false;
  if (isStripeBackedOrder(order)) {
    if (!isStripeConfigured()) {
      return {
        ok: false,
        message: "Stripe isn't configured, so the payment can't be refunded here.",
      };
    }
    try {
      const stripe = getStripe();
      const session = await stripe.checkout.sessions.retrieve(
        order.stripeSessionId,
      );
      const pi =
        typeof session.payment_intent === "string"
          ? session.payment_intent
          : (session.payment_intent?.id ?? null);
      if (!pi) {
        return {
          ok: false,
          message:
            "Stripe has no payment recorded for this order — refund it from the Stripe Dashboard.",
        };
      }
      await stripe.refunds.create({
        payment_intent: pi,
        amount,
        ...(opts.reason ? { metadata: { reason: opts.reason.slice(0, 500) } } : {}),
      });
      viaStripe = true;
    } catch (err) {
      return {
        ok: false,
        message:
          err instanceof Error ? err.message : "Stripe rejected the refund.",
      };
    }
  }

  // Stripe has already moved the money at this point, so the bookkeeping must
  // not be allowed to fail halfway: the total and the restock go together.
  const refundedCents = order.refundedCents + amount;
  const full = refundedCents >= order.amountTotalCents;
  // Restock at most once per order. Without this, two partial refunds each put
  // the whole order back on the shelf and the count climbs past what was sold.
  const restocking = Boolean(opts.restock) && !order.restockedAt;
  await prisma.$transaction(async (tx) => {
    await tx.order.update({
      where: { id: order.id },
      data: {
        refundedCents,
        refundedAt: new Date(),
        refundReason: opts.reason?.trim() || order.refundReason,
        status: full ? "refunded" : "partially_refunded",
        ...(restocking ? { restockedAt: new Date() } : {}),
      },
    });
    if (restocking) {
      await restockOrder(
        tx,
        (Array.isArray(order.items) ? order.items : []) as Parameters<
          typeof restockOrder
        >[1],
      );
    }
  });

  // Best-effort, after the money and the books are settled: a mail failure must
  // never look like a failed refund.
  const emailed = await sendRefundConfirmation(toEmailOrder(order), {
    amountCents: amount,
    full,
    viaStripe,
  });

  revalidatePath("/admin");
  revalidatePath("/admin/orders");
  revalidatePath(`/admin/orders/${order.id}`);
  revalidatePath("/admin/inventory");
  revalidatePath("/admin/products");

  const money = `$${(amount / 100).toFixed(2)}`;
  const emailNote = emailed ? " We've emailed the customer a confirmation." : "";
  const restockNote = restocking
    ? " Items are back in stock."
    : opts.restock
      ? " Stock was already put back by the earlier refund, so it's unchanged."
      : "";
  return {
    ok: true,
    message: viaStripe
      ? `Refunded ${money}. The money lands back on their card in 5–10 days.${emailNote}${restockNote}`
      : `Recorded a ${money} refund. This order wasn't paid through Stripe, so no money moved — return it however it was paid.${emailNote}${restockNote}`,
  };
}

/** Permanently delete orders. Used by the list's bulk actions. */
export async function deleteOrders(ids: string[]): Promise<{ deleted: number }> {
  const prisma = getPrisma();
  if (ids.length === 0) return { deleted: 0 };
  const { count } = await prisma.order.deleteMany({ where: { id: { in: ids } } });
  revalidatePath("/admin");
  revalidatePath("/admin/orders");
  revalidatePath("/admin/customers");
  return { deleted: count };
}

/**
 * Remove the sample orders created while Shippo was in test mode. They're
 * identifiable by their placeholder session id, so this can't touch a real one.
 */
export async function deleteSampleOrders(): Promise<{ deleted: number }> {
  const prisma = getPrisma();
  const { count } = await prisma.order.deleteMany({
    where: { stripeSessionId: { startsWith: "test_" } },
  });
  revalidatePath("/admin");
  revalidatePath("/admin/orders");
  revalidatePath("/admin/customers");
  return { deleted: count };
}

/**
 * Set the fulfillment status of many orders at once, from the orders list.
 *
 * Deliberately silent: `setFulfillment` emails the customer the first time an
 * order becomes "shipped", which is right for one order and wrong for fifty —
 * nobody wants to send a year of imported history a shipping notice. Use the
 * single-order control when the customer should hear about it.
 */
export async function setFulfillmentMany(
  ids: string[],
  status: "unfulfilled" | "shipped" | "delivered",
): Promise<{ updated: number }> {
  if (ids.length === 0) return { updated: 0 };
  const prisma = getPrisma();
  const now = new Date();

  const { count } = await prisma.order.updateMany({
    where: { id: { in: ids } },
    data: {
      fulfillmentStatus: status,
      // Timestamps are set for the whole batch; an order that already carried
      // one keeps it, since updateMany can't be conditional per row.
      ...(status === "delivered" ? { deliveredAt: now } : {}),
      ...(status === "unfulfilled" ? { shippedAt: null, deliveredAt: null } : {}),
    },
  });

  revalidatePath("/admin");
  revalidatePath("/admin/orders");
  revalidatePath("/admin/customers");
  return { updated: count };
}

/**
 * Record that an invoiced order has been paid, when it wasn't paid by card.
 *
 * The invoice email offers Venmo, Zelle and cash alongside the Stripe link, and
 * none of those three tell Stripe anything — so without this an order settled
 * in person would sit "pending" for ever and never reach the sales figures.
 *
 * The Stripe invoice is voided on the way past. Leaving it open would keep it
 * payable (and keep Stripe chasing it), so the customer could end up paying
 * twice for the same order.
 */
/**
 * Ask Stripe what it thinks of this order's invoice, and believe it.
 *
 * An invoiced order only flips to paid when the `invoice.paid` webhook arrives.
 * If that event isn't subscribed on the Stripe endpoint, or a delivery is lost,
 * the money is in Stripe and the order sits "pending" for ever with nothing in
 * the admin to say otherwise — the customer says they paid and the shop can't
 * see it. This closes that gap: it reads the invoice back and settles the
 * question either way, including for an order that was paid before whatever was
 * wrong got fixed.
 *
 * Unlike "They paid another way" this is not an override — it records what
 * Stripe reports, and leaves the order alone when Stripe says it is unpaid.
 */
export async function checkInvoicePayment(orderId: string): Promise<{
  changed: boolean;
  /** Stripe's own invoice status, when it could be read. */
  status: string | null;
  message: string;
}> {
  const prisma = getPrisma();
  const order = await prisma.order.findUnique({ where: { id: orderId } });
  if (!order) return { changed: false, status: null, message: "Order not found." };
  if (order.status !== "pending") {
    return {
      changed: false,
      status: null,
      message: `This order is already marked ${order.status}.`,
    };
  }
  if (!isStripeConfigured()) {
    return {
      changed: false,
      status: null,
      message: "Stripe isn’t connected, so the invoice can’t be read.",
    };
  }
  // Only an order whose payment reference *is* a Stripe invoice can be checked;
  // a sale recorded without one carries a `manual_…` reference instead.
  if (!order.stripeSessionId.startsWith("in_")) {
    return {
      changed: false,
      status: null,
      message:
        "This order has no Stripe invoice behind it, so there's nothing to check.",
    };
  }

  let status: string | null = null;
  try {
    const invoice = await getStripe().invoices.retrieve(order.stripeSessionId);
    status = invoice.status ?? null;
  } catch (err) {
    console.error("Couldn't read the invoice from Stripe:", err);
    return {
      changed: false,
      status: null,
      message:
        err instanceof Error
          ? `Stripe wouldn’t answer: ${err.message}`
          : "Stripe wouldn’t answer.",
    };
  }

  if (status !== "paid") {
    return {
      changed: false,
      status,
      message:
        status === "void"
          ? "Stripe says this invoice was voided, so no card payment can arrive for it. If they paid another way, use the button beside this one."
          : "Stripe says this invoice still isn’t paid by card. If they paid by Venmo, Zelle or cash, use “They paid another way”.",
    };
  }

  // Paid in Stripe. Clearing `invoiceUrl` matches what the webhook's own
  // counterpart does and retires the "Awaiting payment" banner.
  await prisma.order.update({
    where: { id: orderId },
    data: { status: "paid", invoiceUrl: null },
  });
  revalidatePath("/admin");
  revalidatePath("/admin/orders");
  revalidatePath(`/admin/orders/${orderId}`);
  revalidatePath("/admin/customers");
  return {
    changed: true,
    status,
    message: "Stripe has it as paid — the order is now marked paid.",
  };
}

export async function markInvoicePaid(orderId: string): Promise<void> {
  const prisma = getPrisma();
  const order = await prisma.order.findUnique({ where: { id: orderId } });
  if (!order || order.status !== "pending") return;

  // Best-effort: a voided-already or long-gone invoice must not block the order
  // being marked paid, which is the part that actually matters here.
  if (order.invoiceUrl && isStripeConfigured()) {
    try {
      const invoice = await getStripe().invoices.retrieve(order.stripeSessionId);
      if (invoice.status === "open" || invoice.status === "draft") {
        await getStripe().invoices.voidInvoice(order.stripeSessionId);
      }
    } catch (err) {
      console.error("Couldn't void the Stripe invoice (continuing):", err);
    }
  }

  await prisma.order.update({
    where: { id: orderId },
    data: { status: "paid", invoiceUrl: null },
  });

  revalidatePath("/admin");
  revalidatePath("/admin/orders");
  revalidatePath(`/admin/orders/${orderId}`);
  revalidatePath("/admin/customers");
}
