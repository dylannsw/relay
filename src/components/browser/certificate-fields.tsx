// What a page's certificate says: in the site card, and in a blocked page's Advanced dialog.

import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";

type Certificate = { issuer: string; subject: string; validFrom: number; validTo: number; protocol: string; cipher: string };

const date = (seconds: number) => (seconds > 0 ? new Date(seconds * 1000).toLocaleDateString(undefined, { year: "numeric", month: "short", day: "numeric" }) : "");

export function CertificateFields({ tab }: { tab: number }) {
  // undefined: still asking; null: the browser had nothing to say about the certificate.
  const [cert, setCert] = useState<Certificate | null | undefined>(undefined);
  useEffect(() => {
    let live = true;
    invoke<Certificate | null>("browser_site_certificate", { tab }).then(c => { if (live) setCert(c); }).catch(() => { if (live) setCert(null); });
    return () => { live = false; };
  }, [tab]);
  const fields: [string, string][] = cert ? [
    ["Issued to", cert.subject],
    ["Issued by", cert.issuer],
    ["Valid", [date(cert.validFrom), date(cert.validTo)].filter(Boolean).join(" to ")],
    ["Protocol", [cert.protocol, cert.cipher].filter(Boolean).join(", ")],
  ] : [];
  return (
    <div className="flex flex-col gap-2 text-sm">
      {cert === undefined && <p className="text-xs text-muted-foreground">Reading the certificate…</p>}
      {cert === null && <p className="text-xs text-muted-foreground">The certificate details aren't available for this page.</p>}
      {fields.filter(([, v]) => v).map(([k, v]) => (
        <div key={k} className="flex flex-col">
          <span className="text-xs text-muted-foreground">{k}</span>
          <bdi dir="ltr" className="wrap-anywhere select-text">{v}</bdi>
        </div>
      ))}
    </div>
  );
}
