"use client";

import { useState } from "react";
import { CheckCircle2, Clock3, LoaderCircle } from "lucide-react";
import styles from "./PaymentPage.module.css";

export default function TransferReportButton({ donationId, reference }: { donationId: string; reference: string }) {
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [reported, setReported] = useState(false);
  const [error, setError] = useState("");

  async function reportTransfer() {
    setBusy(true);
    setError("");
    try {
      const response = await fetch("/api/donations/report-transfer", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ donationId }),
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || "Your transfer report could not be submitted.");
      setReported(true);
      setConfirming(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Please try again.");
    } finally {
      setBusy(false);
    }
  }

  if (reported) {
    return (
      <div className={styles.reportSuccess} role="status">
        <CheckCircle2 size={22} />
        <div>
          <strong>Thank you for supporting SUDF!</strong>
          <p>Your transfer report has been received. The Foundation will verify the payment using reference <b>{reference}</b>. Your donation remains pending until verification is complete.</p>
          <span><Clock3 size={14}/> Awaiting Foundation verification</span>
        </div>
      </div>
    );
  }

  return (
    <div className={styles.reportTransfer}>
      {!confirming ? (
        <>
          <p>Already transferred your donation? Let the Foundation know so your payment can be checked.</p>
          <button type="button" onClick={() => setConfirming(true)} className={styles.reportButton}>
            <CheckCircle2 size={19} strokeWidth={2.5} /> I've Made the Transfer
          </button>
        </>
      ) : (
        <div className={styles.reportConfirm}>
          <strong>Confirm your transfer report</strong>
          <p>Only continue if you have successfully transferred the exact donation amount to the SUDF bank account. This does not automatically mark your donation as paid.</p>
          <div>
            <button type="button" className={styles.reportButton} disabled={busy} onClick={() => void reportTransfer()}>
              {busy ? <LoaderCircle size={17} className={styles.spin}/> : <CheckCircle2 size={17}/>}
              {busy ? "Submitting…" : "Yes, I've transferred"}
            </button>
            <button type="button" className={styles.reportCancel} disabled={busy} onClick={() => setConfirming(false)}>Not yet</button>
          </div>
        </div>
      )}
      {error && <p className={styles.reportError} role="alert">{error}</p>}
    </div>
  );
}
