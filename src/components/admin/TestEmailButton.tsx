"use client";

import { useState, useTransition } from "react";
import { testOrderAlert } from "@/app/admin/(panel)/actions";

type Result = {
  ok: boolean;
  to: string[];
  from: string;
  error: string | null;
};

/**
 * "Are the new-order alerts actually arriving?" — asked and answered.
 *
 * A send Resend accepted and an inbox nobody reads look exactly the same from
 * in here, so the result says both things: whether Resend took it, and the
 * address it went to. If it says sent and nothing turns up, the address is the
 * problem (or the spam folder), not the shop.
 */
export function TestEmailButton() {
  const [pending, start] = useTransition();
  const [result, setResult] = useState<Result | null>(null);

  return (
    <div className="mt-2">
      <button
        type="button"
        onClick={() =>
          start(async () => setResult(await testOrderAlert()))
        }
        disabled={pending}
        className="rounded-lg border border-border bg-white px-3 py-1.5 text-[12px] font-medium text-ink-soft hover:bg-sand disabled:opacity-60"
      >
        {pending ? "Sending…" : "Send a test order alert"}
      </button>

      {result && (
        <div
          className={`mt-2 rounded-lg p-3 text-[12px] ${
            result.ok ? "bg-sand text-ink-soft" : "bg-red-50 text-red-700"
          }`}
        >
          {result.ok ? (
            <>
              <p className="font-medium text-ink">
                Resend accepted it — sent to {result.to.join(", ")}.
              </p>
              <p className="mt-1">
                From {result.from}. Nothing in that inbox within a minute or two
                means the mail is being delivered somewhere no one is reading:
                check the spam folder first, then whether that address is a real
                mailbox. Set <code>ORDER_NOTIFY_EMAIL</code> in Vercel to send
                the alerts to an inbox you actually open (comma-separate several).
              </p>
            </>
          ) : (
            <>
              <p className="font-medium">Couldn’t send it.</p>
              <p className="mt-1">{result.error}</p>
            </>
          )}
        </div>
      )}
    </div>
  );
}
