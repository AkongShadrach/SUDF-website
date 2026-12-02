import { createClient } from "@supabase/supabase-js";
import { NextRequest, NextResponse } from "next/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const allowedSupportTypes = new Set([
  "Financial donation",
  "Programme sponsorship",
  "In-kind contribution",
  "Partnership",
  "Other practical support",
]);
const allowedSupportAreas = new Set([
  "General support",
  "Community diabetes screening",
  "Care and patient support",
  "Health education and awareness",
  "Medical outreach",
  "Other",
]);

const requestLog = new Map<string, number[]>();
const WINDOW_MS = 10 * 60 * 1000;
const MAX_REQUESTS = 5;

function clean(value: unknown, max: number): string {
  return typeof value === "string" ? value.trim().replace(/[\u0000-\u001F\u007F]/g, "").slice(0, max) : "";
}

export async function POST(request: NextRequest) {
  try {
    const body = await request.json();
    // Quietly accept bot submissions that fill the hidden honeypot.
    if (clean(body.website, 200)) return NextResponse.json({ ok: true });

    const forwarded = request.headers.get("x-forwarded-for")?.split(",")[0]?.trim();
    const ip = forwarded || request.headers.get("x-real-ip") || "unknown";
    const now = Date.now();
    const recent = (requestLog.get(ip) || []).filter((time) => now - time < WINDOW_MS);
    if (recent.length >= MAX_REQUESTS) {
      return NextResponse.json({ error: "Too many submissions. Please try again later." }, { status: 429 });
    }
    recent.push(now);
    requestLog.set(ip, recent);

    const name = clean(body.name, 120);
    const email = clean(body.email, 254).toLowerCase();
    const phone = clean(body.phone, 40);
    const organisation = clean(body.organisation, 160);
    const supportType = clean(body.supportType, 60);
    const supportArea = clean(body.supportArea, 80);
    const indicativeAmount = clean(body.amount, 80);
    const message = clean(body.message, 3000);
    const consent = body.consent === true;

    if (!name || !email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      return NextResponse.json({ error: "Please provide a valid name and email address." }, { status: 400 });
    }
    if (!allowedSupportTypes.has(supportType) || !allowedSupportAreas.has(supportArea)) {
      return NextResponse.json({ error: "Please choose a valid support type and area." }, { status: 400 });
    }

    if (!consent) return NextResponse.json({ error: "Please agree to be contacted about this enquiry." }, { status: 400 });

    const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
    const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
    if (!supabaseUrl || !serviceRoleKey) {
      return NextResponse.json({ error: "The enquiry service is not configured yet. Please contact the Foundation through its official channels." }, { status: 503 });
    }

    const supabase = createClient(supabaseUrl, serviceRoleKey, {
      auth: { autoRefreshToken: false, persistSession: false },
    });
    const { data: enquiry, error } = await supabase.from("support_enquiries").insert({
      name,
      email,
      phone: phone || null,
      organisation: organisation || null,
      support_type: supportType,
      support_area: supportArea,
      indicative_amount: indicativeAmount || null,
      message: message || null,
      contact_consent: consent,
    }).select("id,name,email,support_type,support_area,indicative_amount,created_at").single();

    if (error) {
      console.error("SUDF support enquiry insert failed:", error.message);
      return NextResponse.json({ error: "We could not save your enquiry right now. Please try again later." }, { status: 500 });
    }

    if (!enquiry) {
      return NextResponse.json({ error: "Your enquiry was saved, but its reference could not be retrieved. Please contact the Foundation." }, { status: 500 });
    }

    // Notify active donation/support administrators. Email is an alert only;
    // the saved support_enquiries row remains the source of truth.
    const { data: admins } = await supabase
      .from("sudf_admin_users")
      .select("email")
      .eq("is_active", true)
      .in("role", ["super_admin", "admin_email"]);
    const recipients = [...new Set((admins || []).map((admin) => admin.email)
      .filter((address): address is string => typeof address === "string" && /^[^\\s@]+@[^\\s@]+\\.[^\\s@]+$/.test(address)))];
    const resendKey = process.env.RESEND_API_KEY;
    const fromEmail = process.env.RESEND_FROM_EMAIL;

    if (resendKey && fromEmail && recipients.length) {
      const escapeHtml = (value: string) => value.replace(/[&<>"]/g, (character: string) => ({
        "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;",
      })[character] || character);
      const safeName = escapeHtml(name);
      const safeEmail = escapeHtml(email);
      const safeOrganisation = escapeHtml(organisation || "Not provided");
      const safeType = escapeHtml(supportType);
      const safeArea = escapeHtml(supportArea);
      const safeAmount = escapeHtml(indicativeAmount || "Not specified");
      const safeMessage = escapeHtml(message || "No additional message provided.").replace(/\\n/g, "<br>");
      const dashboardUrl = new URL("/admin/support", request.url).toString();
      const emailHtml = [
        '<div style="margin:0;padding:32px 12px;background:#f3f6f3;font-family:Arial,Helvetica,sans-serif;color:#24352d;">',
        '<div style="max-width:620px;margin:0 auto;background:#fff;border:1px solid #e1e9e3;border-radius:18px;overflow:hidden;">',
        '<div style="padding:28px 32px;background:#0b3b2e;">',
        '<div style="font-size:12px;font-weight:700;letter-spacing:2px;color:#d8c37a;">SYLVESTER UJONG DIABETES FOUNDATION</div>',
        '<h1 style="margin:16px 0 0;color:#fff;font-size:24px;line-height:1.3;">New support enquiry</h1>',
        '<p style="margin:8px 0 0;color:#dce9e1;font-size:14px;line-height:1.6;">A new offer of support has been submitted through the SUDF website.</p></div>',
        '<div style="padding:30px 32px;">',
        '<div style="padding:20px;border:1px solid #e2eae4;border-radius:12px;background:#f8faf8;">',
        '<div style="margin-bottom:6px;color:#748178;font-size:11px;font-weight:700;letter-spacing:1px;">CONTACT</div>',
        '<div style="color:#0b3b2e;font-size:19px;font-weight:700;">' + safeName + '</div>',
        '<div style="margin-top:5px;color:#52645a;font-size:14px;">' + safeEmail + '</div>',
        '<div style="margin-top:5px;color:#52645a;font-size:14px;">' + safeOrganisation + '</div>',
        '<div style="height:1px;margin:17px 0;background:#e2eae4;"></div>',
        '<div style="margin-bottom:6px;color:#748178;font-size:11px;font-weight:700;letter-spacing:1px;">TYPE OF SUPPORT</div>',
        '<div style="color:#183e30;font-size:15px;font-weight:700;">' + safeType + '</div>',
        '<div style="margin-top:13px;margin-bottom:6px;color:#748178;font-size:11px;font-weight:700;letter-spacing:1px;">AREA OF SUPPORT</div>',
        '<div style="color:#183e30;font-size:15px;font-weight:700;">' + safeArea + '</div>',
        '<div style="margin-top:13px;margin-bottom:6px;color:#748178;font-size:11px;font-weight:700;letter-spacing:1px;">INDICATIVE AMOUNT / BUDGET</div>',
        '<div style="color:#183e30;font-size:15px;font-weight:700;">' + safeAmount + '</div></div>',
        '<div style="margin-top:18px;padding:18px;border:1px solid #e2eae4;border-radius:12px;">',
        '<div style="margin-bottom:8px;color:#748178;font-size:11px;font-weight:700;letter-spacing:1px;">MESSAGE</div>',
        '<div style="color:#52645a;font-size:14px;line-height:1.7;">' + safeMessage + '</div></div>',
        '<a href="' + dashboardUrl + '" style="display:inline-block;margin-top:22px;padding:13px 22px;border-radius:999px;background:#0b3b2e;color:#fff;text-decoration:none;font-size:13px;font-weight:700;">Review support enquiry</a>',
        '<p style="margin:28px 0 0;padding-top:18px;border-top:1px solid #e8eee9;color:#7a887f;font-size:12px;line-height:1.6;">This is an automated SUDF website notification. The enquiry has been saved in the Support Enquiries dashboard.</p></div></div>',
        '<div style="max-width:620px;margin:14px auto 0;text-align:center;color:#8a968e;font-size:11px;">Sylvester Ujong Diabetes Foundation · SUDF</div></div>'
      ].join("");
      try {
        const emailResponse = await fetch("https://api.resend.com/emails", {
          method: "POST",
          headers: { Authorization: `Bearer ${resendKey}`, "Content-Type": "application/json" },
          body: JSON.stringify({
            from: fromEmail,
            to: recipients,
            subject: `New SUDF support enquiry — ${name}`,
            text: [
              "A new support enquiry has been submitted.",
              "",
              `Name: ${name}`,
              `Email: ${email}`,
              `Organisation: ${organisation || "Not provided"}`,
              `Support type: ${supportType}`,
              `Support area: ${supportArea}`,
              `Indicative amount / budget: ${indicativeAmount || "Not specified"}`,
              `Message: ${message || "No additional message provided."}`,
              "",
              `Review enquiry: ${dashboardUrl}`,
            ].join("\\n"),
            html: emailHtml,
          }),
        });
        if (!emailResponse.ok) console.error("SUDF support-enquiry email failed:", await emailResponse.text());
      } catch (emailError) {
        console.error("SUDF support-enquiry email could not be sent:", emailError);
      }
    } else {
      console.warn("SUDF support enquiry saved; email alert skipped because Resend settings or active support administrators are missing.");
    }

    return NextResponse.json({ ok: true, enquiry });
  } catch {
    return NextResponse.json({ error: "Please check your details and try again." }, { status: 400 });
  }
}
