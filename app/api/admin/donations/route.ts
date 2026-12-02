import { NextResponse } from "next/server";
import { revalidatePath } from "next/cache";
import { createAdminServiceClient, getAdminContext } from "../../../../utils/supabase/admin";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function PATCH(request: Request) {
  const admin = await getAdminContext();
  if (!admin || !["super_admin", "admin_email"].includes(admin.role)) {
    return NextResponse.json({ error: "Authorised donation-management access is required." }, { status: 403 });
  }

  let input: Record<string, unknown>;
  try { input = await request.json(); } catch {
    return NextResponse.json({ error: "Invalid request body." }, { status: 400 });
  }

  const id = typeof input.id === "string" ? input.id : "";
  const action = input.action;
  const status = input.status;
  const validId = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(id);
  const supabase = createAdminServiceClient();

  if (!validId) return NextResponse.json({ error: "A valid donation ID is required." }, { status: 400 });

  if (action === "mark_pledged") {
    const contactName = typeof input.contactName === "string" ? input.contactName.trim().slice(0, 160) : "";
    const pledgedAmount = Number(input.pledgedAmount);
    const expectedPaymentDate = typeof input.expectedPaymentDate === "string" ? input.expectedPaymentDate.trim() : "";
    const pledgeNote = typeof input.pledgeNote === "string" ? input.pledgeNote.trim().slice(0, 1000) : "";

    if (!contactName) return NextResponse.json({ error: "Enter the pledger's name or organisation." }, { status: 400 });
    if (!Number.isFinite(pledgedAmount) || pledgedAmount <= 0) {
      return NextResponse.json({ error: "Enter a valid amount promised." }, { status: 400 });
    }
    if (expectedPaymentDate && (!/^\\d{4}-\\d{2}-\\d{2}$/.test(expectedPaymentDate) || Number.isNaN(Date.parse(expectedPaymentDate)))) {
      return NextResponse.json({ error: "Enter a valid expected payment date." }, { status: 400 });
    }

    const pledgedAt = new Date().toISOString();
    const { data: pledged, error: pledgeError } = await supabase
      .from("donations")
      .update({
        status: "pledged",
        pledge_contact_name: contactName,
        pledged_amount: Number(pledgedAmount.toFixed(2)),
        expected_payment_date: expectedPaymentDate || null,
        pledge_note: pledgeNote || null,
        pledged_at: pledgedAt,
        pledged_by: admin.userId,
        updated_at: pledgedAt,
      })
      .eq("id", id)
      .eq("status", "pending")
      .select("id,status,updated_at,pledge_contact_name,pledged_amount,expected_payment_date,pledge_note,pledged_at,pledged_by")
      .maybeSingle();

    if (pledgeError) return NextResponse.json({ error: "The pledge details could not be saved. Confirm that the pledge database migration has been applied." }, { status: 500 });
    if (!pledged) return NextResponse.json({ error: "This donation is no longer pending and cannot be marked as pledged." }, { status: 409 });

    await supabase.from("sudf_admin_audit_logs").insert({
      actor_auth_user_id: admin.userId, actor_email: admin.email, actor_role: admin.role,
      action: "donation_marked_as_pledged", resource_type: "donations", resource_id: id,
      details: { pledger_name: contactName, pledged_amount: Number(pledgedAmount.toFixed(2)), expected_payment_date: expectedPaymentDate || null, note: pledgeNote || null },
    });
    revalidatePath("/admin/donations");
    return NextResponse.json({ item: pledged });
  }

  if (action === "confirm_payment") {
    const bankReference = typeof input.bankReference === "string" ? input.bankReference.trim().slice(0, 120) : "";
    const note = typeof input.note === "string" ? input.note.trim().slice(0, 500) : "";
    const amountReceived = Number(input.amountReceived);
    if (!bankReference || !Number.isFinite(amountReceived) || amountReceived <= 0) {
      return NextResponse.json({ error: "Enter the bank transaction reference and the amount received." }, { status: 400 });
    }

    const { data: donation, error: donationReadError } = await supabase
      .from("donations").select("id,amount,status").eq("id", id).maybeSingle();
    if (donationReadError || !donation) return NextResponse.json({ error: "Donation record could not be found." }, { status: 404 });
    if (donation.status === "paid") return NextResponse.json({ error: "This donation is already confirmed as paid." }, { status: 409 });
    if (Number(donation.amount) !== Number(amountReceived.toFixed(2))) {
      return NextResponse.json({ error: "The amount received does not match the donation amount. Flag this record for review instead." }, { status: 400 });
    }

    const verifiedAt = new Date().toISOString();
    const { data: existingPayment, error: paymentReadError } = await supabase
      .from("donation_payments").select("id,provider").eq("donation_id", id).order("created_at", { ascending: false }).limit(1).maybeSingle();
    if (paymentReadError) return NextResponse.json({ error: "Payment record could not be checked." }, { status: 500 });
    if (existingPayment && existingPayment.provider !== "manual_bank") {
      return NextResponse.json({ error: "Online payments must be confirmed by the payment provider, not manually." }, { status: 403 });
    }

    const paymentPayload = {
      provider: "manual_bank",
      payment_method: "bank_transfer",
      provider_reference: bankReference,
      amount: Number(amountReceived.toFixed(2)),
      currency: "NGN",
      status: "successful",
      verified_at: verifiedAt,
      updated_at: verifiedAt,
    };
    const paymentWrite = existingPayment
      ? await supabase.from("donation_payments").update(paymentPayload).eq("id", existingPayment.id).select("id,provider,payment_method,provider_reference,amount,currency,status,verified_at,created_at").single()
      : await supabase.from("donation_payments").insert({ ...paymentPayload, donation_id: id }).select("id,provider,payment_method,provider_reference,amount,currency,status,verified_at,created_at").single();

    if (paymentWrite.error || !paymentWrite.data) {
      return NextResponse.json({ error: "Payment verification details could not be saved." }, { status: 500 });
    }

    const { data: updatedDonation, error: updateError } = await supabase
      .from("donations").update({ status: "paid", updated_at: verifiedAt }).eq("id", id).neq("status", "paid")
      .select("id,status,updated_at").maybeSingle();
    if (updateError || !updatedDonation) {
      return NextResponse.json({ error: "Payment details were saved, but the donation status could not be updated. Refresh and reconcile this record before retrying." }, { status: 500 });
    }

    await supabase.from("sudf_admin_audit_logs").insert({
      actor_auth_user_id: admin.userId, actor_email: admin.email, actor_role: admin.role,
      action: "donation_payment_manually_verified", resource_type: "donations", resource_id: id,
      details: { bank_reference: bankReference, amount_received: amountReceived, note },
    });
    revalidatePath("/admin/donations");
    return NextResponse.json({ item: updatedDonation, payment: paymentWrite.data });
  }

  const allowedStatuses = ["pledged", "cancelled", "manual_review"] as const;
  if (typeof status !== "string" || !allowedStatuses.includes(status as (typeof allowedStatuses)[number])) {
    return NextResponse.json({ error: "A permitted donation status is required." }, { status: 400 });
  }
  const { data, error } = await supabase.from("donations")
    .update({ status, updated_at: new Date().toISOString() }).eq("id", id).neq("status", "paid")
    .select("id,status,updated_at").maybeSingle();

  if (error) return NextResponse.json({ error: "The donation record could not be updated." }, { status: 400 });
  if (!data) return NextResponse.json({ error: "The donation was not found or is already confirmed as paid." }, { status: 409 });

  await supabase.from("sudf_admin_audit_logs").insert({
    actor_auth_user_id: admin.userId, actor_email: admin.email, actor_role: admin.role,
    action: "donation_status_updated", resource_type: "donations", resource_id: id, details: { status },
  });
  revalidatePath("/admin/donations");
  return NextResponse.json({ item: data });
}
