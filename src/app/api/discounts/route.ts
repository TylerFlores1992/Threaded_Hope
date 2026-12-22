import { NextResponse } from "next/server";
import { getActiveDiscountRules } from "@/lib/discounts";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * The active automatic discount rules, for the cart's own arithmetic.
 *
 * The cart used to show a shipping line worked out from the list-price subtotal
 * while Stripe charged against the discounted one, so the drawer could promise
 * free shipping that checkout then billed for. The rules are what the cart needs
 * to agree with the server, and they're already public in effect — every shopper
 * sees them applied at checkout — so there's nothing here worth gating.
 *
 * Still a preview, never the authority: `api/checkout` recomputes from the
 * database and that figure is what Stripe charges.
 */
export async function GET() {
  try {
    const rules = await getActiveDiscountRules();
    return NextResponse.json({ rules });
  } catch {
    // The cart falls back to charging shipping, which is the safe way to be
    // wrong: nobody is promised free shipping they won't get.
    return NextResponse.json({ rules: [] });
  }
}
