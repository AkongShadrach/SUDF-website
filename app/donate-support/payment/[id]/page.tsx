import Link from "next/link";
import { notFound } from "next/navigation";
import { ArrowLeft, CheckCircle2, Clock3, CreditCard, Landmark, ShieldCheck } from "lucide-react";
import { createAdminServiceClient } from "../../../../utils/supabase/admin";
import styles from "./PaymentPage.module.css";

export const dynamic = "force-dynamic";

export default async function DonationPaymentPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(id)) notFound();

  let donation: { id: string; amount: number; currency: string; purpose: string; status: string } | null = null;
  try {
    const supabase = createAdminServiceClient();
    const { data } = await supabase
      .from("donations")
      .select("id,amount,currency,purpose,status")
      .eq("id", id)
      .maybeSingle();
    donation = data;
  } catch {
    donation = null;
  }
  if (!donation) notFound();

  const amount = new Intl.NumberFormat("en-NG", { style: "currency", currency: "NGN", maximumFractionDigits: 2 }).format(Number(donation.amount));
  const reference = donation.id.slice(0, 8).toUpperCase();

  return (
    <main className={styles.page}>
      <div className={styles.wrap}>
        <Link href="/donate-support" className={styles.back}><ArrowLeft size={16}/> Back to Support & Donate</Link>
        <div className={styles.brand}>SUDF <span>DONATION</span></div>
        <section className={styles.card}>
          <div className={styles.headingIcon}><CheckCircle2 size={26}/></div>
          <p className={styles.eyebrow}>DONATION RECORD CREATED</p>
          <h1>Your support makes a difference.</h1>
          <p className={styles.description}>Your donation details have been securely recorded. You can complete your contribution by bank transfer using the Foundation's account details below. Online payment will be available after the payment gateway is connected.</p>
          <div className={styles.summary}>
            <span>Donation amount</span><strong>{amount}</strong>
            <span>Purpose</span><b>{donation.purpose}</b>
            <span>Reference</span><code>{reference}</code>
            <span>Current status</span><b className={styles.pending}><Clock3 size={14}/> {donation.status.replaceAll("_", " ")}</b>
          </div>
          <div className={styles.methods}>
            <div className={styles.method}>
              <CreditCard size={21}/>
              <div><strong>Pay online</strong><p>Secure card and supported online payment options will appear here after SUDF's payment gateway account is approved and connected.</p><span>Not yet activated</span></div>
            </div>
            <div className={styles.method}>
              <Landmark size={21}/>
              <div>
                <strong>Bank transfer</strong>
                <p>Transfer the exact donation amount shown above to the Foundation's account. Use your donation reference as the transfer narration.</p>
                <div className={styles.bankDetails}>
                  <span>Account name</span><strong>Sylvester Ujong Diabetes Foundation</strong>
                  <span>Bank</span><strong>UBA</strong>
                  <span>Account number</span><strong className={styles.accountNumber}>1028845987</strong>
                </div>
                <span>Available now · Payment confirmation is subject to verification</span>
              </div>
            </div>
          </div>
          <div className={styles.notice}><ShieldCheck size={18}/><p><strong>Important:</strong> Your donation remains pending until SUDF verifies the transfer. Keep your transfer receipt and quote reference <strong>{reference}</strong> if you contact the Foundation. Do not treat this page or a bank transfer receipt as an automatic payment confirmation.</p></div>
          <Link href="/donate-support" className={styles.return}>Return to SUDF website</Link>
        </section>
        <p className={styles.footer}>Sylvester Ujong Diabetes Foundation · Awareness · Prevention · Education · Support</p>
      </div>
    </main>
  );
}