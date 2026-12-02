"use client";

import { useState } from "react";
import { Check, Copy } from "lucide-react";
import styles from "./PaymentPage.module.css";

const details = [
  { label: "Account name", value: "Sylvester Ujong Diabetes Foundation" },
  { label: "Bank", value: "UBA" },
  { label: "Account number", value: "1028845987" },
];

export default function CopyableBankDetails({ reference }: { reference: string }) {
  const [copied, setCopied] = useState<string | null>(null);

  async function copyValue(label: string, value: string) {
    try {
      await navigator.clipboard.writeText(value);
      setCopied(label);
      window.setTimeout(() => setCopied((current) => current === label ? null : current), 1800);
    } catch {
      setCopied(null);
    }
  }

  return (
    <div className={styles.bankDetails}>
      {details.map(({ label, value }) => (
        <div className={styles.copyRow} key={label}>
          <div className={styles.copyText}>
            <span>{label}</span>
            <strong className={label === "Account number" ? styles.accountNumber : undefined}>{value}</strong>
          </div>
          <button
            type="button"
            className={styles.copyButton}
            onClick={() => copyValue(label, value)}
            aria-label={`Copy ${label.toLowerCase()}`}
            title={copied === label ? "Copied" : `Copy ${label.toLowerCase()}`}
          >
            {copied === label ? <Check size={17} /> : <Copy size={17} />}
            <span>{copied === label ? "Copied" : "Copy"}</span>
          </button>
        </div>
      ))}
      <div className={styles.copyRow}>
        <div className={styles.copyText}>
          <span>Payment reference number</span>
          <strong className={styles.accountNumber}>{reference}</strong>
          <small className={styles.transferNarrationHint}>Use as transfer narration</small>
        </div>
        <button
          type="button"
          className={styles.copyButton}
          onClick={() => copyValue("Payment reference number", reference)}
          aria-label="Copy payment reference number"
          title={copied === "Payment reference number" ? "Copied" : "Copy payment reference number"}
        >
          {copied === "Payment reference number" ? <Check size={17} /> : <Copy size={17} />}
          <span>{copied === "Payment reference number" ? "Copied" : "Copy"}</span>
        </button>
      </div>
    </div>
  );
}
