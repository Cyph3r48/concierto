/** Which model a live edit would use and whether it is ready. A simulated edit needs none. Asked once; never sends a key. */
import { useEffect, useState } from "react";
import { Icon } from "../components/Icon.tsx";
import { api } from "../lib/api.ts";
import type { MaestroLLMStatus } from "../lib/contract.ts";

export function ProviderStatus() {
  const [status, setStatus] = useState<MaestroLLMStatus | null>(null);
  useEffect(() => {
    let live = true;
    api.maestroLLM().then((s) => live && setStatus(s), () => live && setStatus({ provider: null, ok: false, detail: "Could not reach the server to check.", billing: "per-call" }));
    return () => {
      live = false;
    };
  }, []);
  if (!status) return null;
  return (
    <p className={`maestro-provider ${status.ok ? "is-ok" : "is-wait"}`} role="status">
      <Icon name={status.ok ? "check" : "clock"} />
      <span>
        <strong>Live model: {status.provider ?? "not set up"}.</strong> {status.detail}. Simulated edits need none.
      </span>
    </p>
  );
}
