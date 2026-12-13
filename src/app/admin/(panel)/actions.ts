"use server";

import { sendTestOwnerAlert } from "@/lib/email";

/**
 * Dashboard-level admin actions.
 *
 * Send a test new-order alert to whoever `ORDER_NOTIFY_EMAIL` names (or the
 * shop's contact address, when it names nobody) and hand the outcome back to
 * the button that asked for it.
 */
export async function testOrderAlert(): Promise<{
  ok: boolean;
  to: string[];
  from: string;
  error: string | null;
}> {
  return sendTestOwnerAlert();
}
