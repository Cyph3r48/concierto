import { Portrait } from "../components/CrewArt.tsx";
/** Which provider and model each agent of a live edit would use, and whether each is ready. A simulated edit needs none. Asked once; never sends a key. */
import { useEffect, useState } from "react";
import { Icon } from "../components/Icon.tsx";
import { api } from "../lib/api.ts";
import type { MaestroLLMStatus } from "../lib/contract.ts";
import { ROLE_INFO } from "../lib/settings.ts";

const COULD_NOT_ASK: MaestroLLMStatus = { ok: false, detail: "Could not reach the server to check.", billing: "per-call", billing_label: "", agents: [], providers: [] };

export function ProviderStatus() {
  const [status, setStatus] = useState<MaestroLLMStatus | null>(null);
  useEffect(() => {
    let live = true;
    api.maestroLLM().then((s) => live && setStatus(s), () => live && setStatus(COULD_NOT_ASK));
    return () => {
      live = false;
    };
  }, []);
  if (!status) return null;
  return (
    <div className={`maestro-provider ${status.ok ? "is-ok" : "is-wait"}`} role="status">
      <Icon name={status.ok ? "check" : "clock"} />
      <div>
        <p>
          <strong>Live models: {status.ok ? "every agent is ready." : "not ready yet."}</strong> {status.ok ? "" : `${status.detail}. `}Simulated edits need none.
        </p>
        {status.agents.length ? (
          <ul className="maestro-agents" aria-label="Model per agent">
            {status.agents.map((a) => (
              <li key={a.role} className={a.ok ? "is-ok" : "is-wait"}>
                <div className="crew-role"><Portrait actor={a.role} /><span>{ROLE_INFO[a.role].label}</span></div>
                <span className="mono">{a.label} · {a.model ?? "its own model"}</span>
                {a.ok ? null : <span className="llm-tag is-wait">Not ready</span>}
              </li>
            ))}
          </ul>
        ) : null}
      </div>
    </div>
  );
}
