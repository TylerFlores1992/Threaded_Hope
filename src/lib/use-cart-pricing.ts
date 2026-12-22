"use client";

import { useEffect, useState } from "react";
import { store } from "@/data/store";
import {
  pickBestRule,
  ruleDiscountCents,
  type DiscountRule,
} from "@/lib/discount-rules";

/**
 * What the cart will actually cost — the one place the storefront works it out.
 *
 * The cart, the drawer and the checkout summary each used to compute their own
 * shipping line from the list-price subtotal, while `api/checkout` priced the
 * same cart against the discounted one. The drawer would say "you've unlocked
 * free shipping" and Stripe would charge for it. They all read this now, so
 * there's a single answer, and it's the server's answer.
 *
 * The rules are fetched once per mount. Until they arrive — or if the fetch
 * fails — the hook prices the cart with no discount, which charges shipping on
 * a cart near the threshold rather than promising free shipping it can't keep.
 */
export type CartPricing = {
  /** List-price goods total. */
  subtotal: number;
  /** What the automatic rule takes off, in dollars (0 when none applies). */
  discount: number;
  /** The rule's name, for the summary line. */
  discountLabel: string | null;
  /** Goods total after the discount — what the threshold is measured against. */
  discountedSubtotal: number;
  shipping: number;
  total: number;
  freeShipping: boolean;
  /**
   * Roughly what more they'd need to spend to earn free shipping, for the
   * drawer's nudge; null once it's earned or the cart is empty. A percent-off
   * rule grows as the cart does, so this can read a few cents low — but the
   * point it flips to earned is exactly the server's test.
   */
  remainingToFreeShipping: number | null;
};

export function useCartPricing(subtotal: number, totalQty: number): CartPricing {
  const [rules, setRules] = useState<DiscountRule[]>([]);

  useEffect(() => {
    let live = true;
    fetch("/api/discounts")
      .then((r) => (r.ok ? r.json() : { rules: [] }))
      .then((d) => {
        if (live && Array.isArray(d?.rules)) setRules(d.rules as DiscountRule[]);
      })
      .catch(() => {
        /* priced without a discount — see the note above */
      });
    return () => {
      live = false;
    };
  }, []);

  const subtotalCents = Math.round(subtotal * 100);
  const cart = { totalQty, subtotalCents };
  const rule = rules.length > 0 ? pickBestRule(rules, cart) : null;
  const discountCents = rule ? ruleDiscountCents(rule, cart) : 0;
  const discountedCents = subtotalCents - discountCents;

  const empty = subtotalCents === 0;
  const freeShipping =
    !empty && discountedCents >= store.shipping.freeThreshold * 100;
  const shipping = empty || freeShipping ? 0 : store.shipping.flatRate;
  const discountedSubtotal = discountedCents / 100;

  return {
    subtotal,
    discount: discountCents / 100,
    discountLabel: discountCents > 0 ? (rule?.label ?? null) : null,
    discountedSubtotal,
    shipping,
    total: discountedSubtotal + shipping,
    freeShipping,
    remainingToFreeShipping:
      empty || freeShipping
        ? null
        : store.shipping.freeThreshold - discountedSubtotal,
  };
}
