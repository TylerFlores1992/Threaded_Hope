"use client";

import Link from "next/link";
import { useState } from "react";
import { useCart } from "@/lib/cart-context";
import { useCartPricing } from "@/lib/use-cart-pricing";
import { formatPrice } from "@/lib/format";
import { ProductImage } from "@/components/ProductImage";

/*
 * Checkout hands off to Stripe's secure, hosted payment page.
 * We POST the cart to /api/checkout, which builds a Stripe Checkout Session
 * (pricing is recomputed server-side) and returns a URL we redirect to.
 * Stripe collects the card, email, and shipping address; on success the
 * shopper returns to /checkout/success. See README for key setup.
 */
export default function CheckoutPage() {
  const { items, subtotal, count } = useCart();
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [isGift, setIsGift] = useState(false);
  const [giftMessage, setGiftMessage] = useState("");
  const [giftFrom, setGiftFrom] = useState("");

  const {
    discount,
    discountLabel,
    discountedSubtotal,
    shipping: shippingCost,
  } = useCartPricing(subtotal, count);
  // Optional flat sales-tax line (matches the flat Stripe tax rate). Set
  // NEXT_PUBLIC_SALES_TAX_RATE to the percent (e.g. "7.25") to show it; leave
  // unset when using automatic Stripe Tax (varies by address) or no tax.
  // Tax follows the discounted goods total, the figure Stripe taxes.
  const taxRate = Number(process.env.NEXT_PUBLIC_SALES_TAX_RATE) || 0;
  const taxCost = taxRate > 0 ? (discountedSubtotal * taxRate) / 100 : 0;
  const total = discountedSubtotal + shippingCost + taxCost;

  const payWithStripe = async () => {
    setLoading(true);
    setError("");
    try {
      const res = await fetch("/api/checkout", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          items: items.map((i) => ({
            slug: i.slug,
            quantity: i.quantity,
            options: i.options,
          })),
          isGift,
          giftMessage: isGift ? giftMessage : "",
          giftFrom: isGift ? giftFrom : "",
        }),
      });
      const data = await res.json();
      if (!res.ok || !data.url) {
        setError(data.error ?? "Checkout is unavailable right now.");
        setLoading(false);
        return;
      }
      window.location.href = data.url; // hand off to Stripe
    } catch {
      setError("Network error. Please try again.");
      setLoading(false);
    }
  };

  if (items.length === 0) {
    return (
      <div className="mx-auto max-w-lg px-4 py-20 text-center">
        <h1 className="font-serif text-3xl text-ink">Your cart is empty</h1>
        <p className="mt-3 text-ink-soft">Add a few handmade goodies to check out.</p>
        <Link
          href="/shop"
          className="mt-6 inline-block rounded-full bg-sage-deep px-6 py-3 text-sm font-semibold text-white hover:bg-sage"
        >
          Shop products
        </Link>
      </div>
    );
  }

  return (
    <div className="mx-auto max-w-3xl px-4 py-10">
      <h1 className="font-serif text-4xl text-ink">Checkout</h1>
      <p className="mt-2 text-ink-soft">
        Review your order below, then continue to our secure payment partner to
        enter your shipping and payment details.
      </p>

      <div className="mt-8 grid gap-8 lg:grid-cols-[1fr_320px]">
        {/* Order review */}
        <ul className="divide-y divide-border rounded-2xl bg-white/70 px-4 ring-1 ring-border">
          {items.map((item) => (
            <li key={item.id} className="flex gap-4 py-5">
              <ProductImage
                name={item.name}
                hue={item.hue}
                className="h-20 w-20 flex-none rounded-lg object-cover ring-1 ring-border"
              />
              <div className="flex flex-1 flex-col">
                <span className="font-medium text-ink">{item.name}</span>
                {Object.entries(item.options).length > 0 && (
                  <span className="text-xs text-ink-soft">
                    {Object.entries(item.options)
                      .map(([k, v]) => `${k}: ${v}`)
                      .join(" · ")}
                  </span>
                )}
                <span className="text-sm text-ink-soft">Qty {item.quantity}</span>
              </div>
              <span className="font-semibold text-sage-deep">
                {formatPrice(item.price * item.quantity)}
              </span>
            </li>
          ))}
        </ul>

        {/* Summary + pay */}
        <aside className="h-fit rounded-2xl bg-white/70 p-6 ring-1 ring-border">
          <h2 className="font-serif text-xl text-ink">Order Summary</h2>
          <dl className="mt-4 space-y-2 text-sm">
            <div className="flex justify-between">
              <dt className="text-ink-soft">Subtotal</dt>
              <dd>{formatPrice(subtotal)}</dd>
            </div>
            {discount > 0 && (
              <div className="flex justify-between text-sage-deep">
                <dt>{discountLabel ?? "Discount"}</dt>
                <dd>−{formatPrice(discount)}</dd>
              </div>
            )}
            <div className="flex justify-between">
              <dt className="text-ink-soft">Shipping</dt>
              <dd>{shippingCost === 0 ? "Free" : formatPrice(shippingCost)}</dd>
            </div>
            {taxRate > 0 && (
              <div className="flex justify-between">
                <dt className="text-ink-soft">Sales tax ({taxRate}%)</dt>
                <dd>{formatPrice(taxCost)}</dd>
              </div>
            )}
            <div className="flex justify-between border-t border-border pt-2 text-base font-semibold">
              <dt>{taxRate > 0 ? "Total" : "Estimated total"}</dt>
              <dd>{formatPrice(total)}</dd>
            </div>
          </dl>
          <p className="mt-2 text-xs text-ink-soft">
            {taxRate > 0
              ? "Final tax is confirmed on the secure payment page."
              : "Taxes calculated by our payment partner at checkout."}
          </p>

          {/* Gift option */}
          <div className="mt-4 border-t border-border pt-4">
            <label className="flex items-start gap-2 text-sm text-ink">
              <input
                type="checkbox"
                checked={isGift}
                onChange={(e) => setIsGift(e.target.checked)}
                className="mt-0.5"
              />
              <span>
                This is a gift
                <span className="block text-xs text-ink-soft">
                  We’ll leave prices off the packing slip and can include a note.
                </span>
              </span>
            </label>
            {isGift && (
              <div className="mt-3">
                <label className="text-xs text-ink-soft">
                  Gift message (optional)
                  <textarea
                    value={giftMessage}
                    onChange={(e) => setGiftMessage(e.target.value.slice(0, 450))}
                    rows={3}
                    placeholder="Add a little note to include with the gift…"
                    className="mt-1 w-full rounded-lg border border-border bg-white px-3 py-2 text-sm text-ink outline-none focus:ring-2 focus:ring-sage-deep"
                  />
                  <span className="mt-1 block text-right text-[11px] text-ink-soft">
                    {giftMessage.length}/450
                  </span>
                </label>
                <label className="mt-2 block text-xs text-ink-soft">
                  From (optional)
                  <input
                    type="text"
                    value={giftFrom}
                    onChange={(e) => setGiftFrom(e.target.value.slice(0, 80))}
                    placeholder="Who is it from?"
                    className="mt-1 w-full rounded-lg border border-border bg-white px-3 py-2 text-sm text-ink outline-none focus:ring-2 focus:ring-sage-deep"
                  />
                  <span className="mt-1 block text-[11px] text-ink-soft">
                    Signed under the note on the gift card.
                  </span>
                </label>
              </div>
            )}
          </div>

          {error && (
            <p className="mt-4 rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700" role="alert">
              {error}
            </p>
          )}

          <button
            type="button"
            onClick={payWithStripe}
            disabled={loading}
            className="mt-4 flex w-full items-center justify-center gap-2 rounded-full bg-sage-deep px-6 py-3 text-sm font-semibold text-white transition hover:bg-sage disabled:cursor-not-allowed disabled:bg-taupe"
          >
            {loading ? "Redirecting…" : "Pay securely →"}
          </button>
          <p className="mt-3 flex items-center justify-center gap-1 text-xs text-ink-soft">
            Secure payment powered by Stripe
          </p>
          <Link
            href="/cart"
            className="mt-3 block text-center text-sm text-sage-deep hover:underline"
          >
            ← Back to cart
          </Link>
        </aside>
      </div>
    </div>
  );
}
