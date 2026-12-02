import { NextResponse } from "next/server";
import { createAdminServiceClient } from "../../../../utils/supabase/admin";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const reportLimit = new Map<string, number[]>();

export async function POST(request: Request) {
  try {
    const origin = request.headers.get("origin");
    const host = request.headers.get("host");
    if (origin && host && new URL(origin).host !== host) {
      return NextResponse.json({ error: "Invalid request origin." }, { status: 403 });
    }

    const forwarded = request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || "unknown";
    const now = Date.now();
    const recent = (reportLimit.get(forwarded) || []).filter((time) => now - time < 10 * 60 * 1000);
    if (recent.length >= 5) {
      return NextResponse.json({ error: "Too many payment reports. Please try again later." }, { status: 429 });
    }
    recent.push(now);
    reportLimit.set(forwarded, recent);

    const body = await request.json();
    const donationId = typeof body.donationId === "string" ? body.donationId : "";
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(donationId)) {
      return NextResponse.json({ error: "A valid donation reference is required." }, { status: 400 });
    }

    const supabase = createAdminServiceClient();
    const { data: donation, error: donationError } = await supabase
      .from("donations")
      .select("id,donation_reference,amount,currency,status,donor_id")
      .eq("id", donationId)
      .maybeSingle();

    if (donationError || !donation) {
      return NextResponse.json({ error: "This donation record could not be found." }, { status: 404 });
    }
    if (donation.status === "paid") {
      return NextResponse.json({ error: "This donation has already been confirmed as paid." }, { status: 409 });
    }
    if (donation.status !== "pending") {
      return NextResponse.json({ error: "This donation is not currently eligible for a transfer report. Please contact the Foundation." }, { status: 409 });
    }

    const { data: payment, error: paymentError } = await supabase
      .from("donation_payments")
      .select("id,provider,payment_method,status")
      .eq("donation_id", donationId)
      .order("created_at", { ascending: false })
      .limit(1)
      .maybeSingle();

    if (paymentError || !payment || payment.provider !== "manual_bank" || payment.payment_method !== "bank_transfer") {
      return NextResponse.json({ error: "This donation is not set up for bank-transfer reporting." }, { status: 409 });
    }
    if (payment.status === "under_review") {
      return NextResponse.json({ ok: true, alreadyReported: true, reference: donation.donation_reference });
    }
    if (payment.status !== "pending") {
      return NextResponse.json({ error: "This payment can no longer be reported. Please contact the Foundation." }, { status: 409 });
    }

    const reportedAt = new Date().toISOString();
    const { data: updatedPayment, error: updateError } = await supabase
      .from("donation_payments")
      .update({
        status: "under_review",
        updated_at: reportedAt,
        provider_payload: { donor_reported_transfer: true, donor_reported_at: reportedAt },
      })
      .eq("id", payment.id)
      .eq("status", "pending")
      .select("id,status,updated_at")
      .maybeSingle();

    if (updateError) {
      return NextResponse.json({ error: "Your transfer report could not be saved. Please try again." }, { status: 500 });
    }
    if (!updatedPayment) {
      const { data: current } = await supabase.from("donation_payments").select("status").eq("id", payment.id).maybeSingle();
      if (current?.status === "under_review") {
        return NextResponse.json({ ok: true, alreadyReported: true, reference: donation.donation_reference });
      }
      return NextResponse.json({ error: "The payment status changed. Refresh this page and check again." }, { status: 409 });
    }

    await supabase.from("sudf_admin_audit_logs").insert({
      actor_auth_user_id: null,
      actor_email: null,
      actor_role: null,
      action: "donor_reported_bank_transfer",
      resource_type: "donations",
      resource_id: donationId,
      details: { donation_reference: donation.donation_reference, payment_id: payment.id },
    });

    // Email is an additional alert; the dashboard payment status remains the source of truth.
    const { data: admins } = await supabase
      .from("sudf_admin_users")
      .select("email")
      .eq("is_active", true)
      .in("role", ["super_admin", "admin_email"]);
    const recipients = [...new Set((admins || []).map((admin) => admin.email).filter((email): email is string => typeof email === "string" && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)))];
    const resendKey = process.env.RESEND_API_KEY;
    const fromEmail = process.env.RESEND_FROM_EMAIL;

    if (resendKey && fromEmail && recipients.length) {
      const amount = new Intl.NumberFormat("en-NG", { style: "currency", currency: donation.currency || "NGN" }).format(Number(donation.amount));
      const emailResponse = await fetch("https://api.resend.com/emails", {
        method: "POST",
        headers: { Authorization: `Bearer ${resendKey}`, "Content-Type": "application/json" },
        body: JSON.stringify({
          from: fromEmail,
          to: recipients,
          subject: `SUDF bank transfer reported — ${donation.donation_reference}`,
          text: [
            "A donor has reported making a bank transfer.",
            "",
            `Donation reference: ${donation.donation_reference}`,
            `Amount: ${amount}`,
            "Payment status: Under review — not yet confirmed as received.",
            "",
            "Please check the SUDF UBA account and reconcile this donation in the admin dashboard.",
          ].join("\n"),
        }),
      });
      if (!emailResponse.ok) {
        console.error("SUDF transfer-report email failed:", await emailResponse.text());
      }
    } else {
      console.warn("SUDF transfer report saved; email alert skipped because RESEND_API_KEY, RESEND_FROM_EMAIL or active donation administrators are missing.");
    }

    return NextResponse.json({ ok: true, reference: donation.donation_reference, status: "under_review" });
  } catch (error) {
    console.error("SUDF transfer report failed:", error);
    return NextResponse.json({ error: "We could not process your transfer report. Please try again." }, { status: 500 });
  }
}
