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
      const reference = donation.donation_reference.replace(/[&<>"]/g, (character: string) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[character] || character);
      const safeAmount = amount.replace(/[&<>"]/g, (character: string) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[character] || character);
      const dashboardUrl = new URL("/admin/donations", request.url).toString();
      const emailHtml = [
        '<div style="margin:0;padding:32px 12px;background:#f3f6f3;font-family:Arial,Helvetica,sans-serif;color:#24352d;">',
        '<div style="max-width:600px;margin:0 auto;background:#fff;border:1px solid #e1e9e3;border-radius:18px;overflow:hidden;">',
        '<div style="padding:28px 32px;background:#0b3b2e;">',
        '<div style="font-size:12px;font-weight:700;letter-spacing:2px;color:#d8c37a;">SYLVESTER UJONG DIABETES FOUNDATION</div>',
        '<h1 style="margin:16px 0 0;color:#fff;font-size:24px;line-height:1.3;">Bank transfer reported</h1>',
        '<p style="margin:8px 0 0;color:#dce9e1;font-size:14px;line-height:1.6;">A donor has notified the Foundation of a bank transfer.</p></div>',
        '<div style="padding:30px 32px;">',
        '<p style="margin:0 0 20px;color:#52645a;font-size:15px;line-height:1.7;">Please review the donation details below and verify the funds in the SUDF bank account before confirming payment.</p>',
        '<div style="padding:20px;border:1px solid #e2eae4;border-radius:12px;background:#f8faf8;">',
        '<div style="margin-bottom:7px;color:#748178;font-size:11px;font-weight:700;letter-spacing:1.2px;">DONATION REFERENCE</div>',
        '<div style="color:#0b3b2e;font-size:19px;font-weight:700;overflow-wrap:anywhere;">' + reference + '</div>',
        '<div style="height:1px;margin:17px 0;background:#e2eae4;"></div>',
        '<div style="margin-bottom:6px;color:#748178;font-size:11px;font-weight:700;letter-spacing:1.2px;">DONATION AMOUNT</div>',
        '<div style="color:#183e30;font-size:24px;font-weight:700;">' + safeAmount + '</div></div>',
        '<div style="margin:20px 0;padding:14px 16px;border:1px solid #eadfb8;border-radius:10px;background:#fff9e9;">',
        '<div style="margin-bottom:5px;color:#8a681b;font-size:11px;font-weight:700;letter-spacing:1px;">PAYMENT STATUS</div>',
        '<div style="color:#604d22;font-size:14px;font-weight:700;line-height:1.6;">Under review, not yet confirmed as received.</div></div>',
        '<p style="margin:0 0 22px;color:#52645a;font-size:14px;line-height:1.7;">Please check the SUDF UBA account and reconcile this donation in the admin dashboard. Do not mark it as paid until the transfer is verified.</p>',
        '<a href="' + dashboardUrl + '" style="display:inline-block;padding:13px 22px;border-radius:999px;background:#0b3b2e;color:#fff;text-decoration:none;font-size:13px;font-weight:700;">Review donation in dashboard</a>',
        '<p style="margin:28px 0 0;padding-top:18px;border-top:1px solid #e8eee9;color:#7a887f;font-size:12px;line-height:1.6;">This is an automated SUDF website notification. This alert is not proof that funds have been received.</p></div></div>',
        '<div style="max-width:600px;margin:14px auto 0;text-align:center;color:#8a968e;font-size:11px;">Sylvester Ujong Diabetes Foundation · SUDF</div></div>'
      ].join("");
      try {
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
              "Payment status: Under review, not yet confirmed as received.",
              "",
              "Please check the SUDF UBA account and reconcile this donation in the admin dashboard.",
              `Review donation: ${dashboardUrl}`,
            ].join("\n"),
            html: emailHtml,
          }),
        });
        if (!emailResponse.ok) console.error("SUDF transfer-report email failed:", await emailResponse.text());
      } catch (emailError) {
        // The transfer report is already saved; email delivery must not undo that result.
        console.error("SUDF transfer-report email could not be sent:", emailError);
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
