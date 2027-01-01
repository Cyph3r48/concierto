/** The keys of the services the Studio steps use. Write-only: the page learns whether a key is set, never the key. */
import { type FormEvent, useEffect, useState } from "react";
import { Icon } from "../components/Icon.tsx";
import { api, describeError } from "../lib/api.ts";
import { loadVoices } from "../lib/catalog.ts";
import { PROVIDER_KEY_IDS, type ProviderKeyId, type ProviderKeysStatus } from "../lib/contract.ts";

const PROVIDERS: Record<ProviderKeyId, { label: string; does: string; env: string; url: string; where: string }> = {
  vidlab: { label: "VidLab", does: "Makes images, clips, voices and music. Uses your VidLab credit.", env: "VIDLAB_API_KEY", url: "https://vidlab.ai/api-keys", where: "vidlab.ai" },
  apify: { label: "Apify", does: "Finds TikTok, Instagram and Pinterest posts for Research.", env: "APIFY_TOKEN", url: "https://console.apify.com/account/integrations", where: "console.apify.com" },
  elevenlabs: { label: "ElevenLabs", does: "Optional: changes the voice in Voice & Music.", env: "ELEVENLABS_API_KEY", url: "https://elevenlabs.io/app/settings/api-keys", where: "elevenlabs.io" },
  youtube: { label: "YouTube", does: "Free: searches YouTube in Research for videos to clip. Turn on YouTube Data API v3 there, then create an API key.", env: "YOUTUBE_API_KEY", url: "https://console.cloud.google.com/apis/library/youtube.googleapis.com", where: "console.cloud.google.com" },
};

function ProviderKey({ id, state, onSave }: { id: ProviderKeyId; state: "env" | "saved" | null; onSave: (key: string | null) => Promise<void> }) {
  const [draft, setDraft] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [said, setSaid] = useState("");
  const p = PROVIDERS[id];
  const field = `provider-key-${id}`;

  async function save(key: string | null) {
    setBusy(true);
    setError(null);
    setSaid("");
    try {
      await onSave(key);
      setDraft("");
      setSaid(key === null ? `${p.label} key removed.` : `${p.label} key saved.`);
    } catch (err) {
      setError(describeError(err));
    } finally {
      setBusy(false);
    }
  }
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (draft.trim() && !busy) void save(draft.trim());
  };

  const title = (
    <>
      {p.label} key <span className={`llm-tag ${state ? "is-ok" : "is-wait"}`}>{state ? "Set" : "Not set"}</span>
    </>
  );

  return (
    <form className="field" onSubmit={submit}>
      {state === "env" ? <span className="field-label">{title}</span> : <label className="field-label" htmlFor={field}>{title}</label>}
      <span className="llm-note">{p.does}</span>
      {state === "env" ? (
        <span className="llm-note">
          Set by <code>{p.env}</code> in <code>.env</code> or your environment. That wins over anything saved here.
        </span>
      ) : (
        <>
          <div className="llm-key-row">
            <input id={field} className="input" type="password" autoComplete="off" spellCheck={false} readOnly={busy} aria-describedby={`${field}-note`} value={draft} onChange={(e) => setDraft(e.target.value)} placeholder={state === "saved" ? "Paste a new key to replace the saved one" : "Paste your key"} />
            <button type="submit" className="btn-plain" aria-label={`Save ${p.label} key`} disabled={busy || !draft.trim()}>
              Save key
            </button>
            {state === "saved" ? (
              <button type="button" className="btn-plain" aria-label={`Remove saved ${p.label} key`} disabled={busy} onClick={() => void save(null)}>
                <Icon name="trash" />
                Remove saved key
              </button>
            ) : null}
          </div>
          <span className="llm-note" id={`${field}-note`}>
            {state === "saved" ? "A key is saved on this computer. For safety it is never shown again." : `It is saved on this computer in a file only you can read, and sent only to ${p.label}.`}{" "}
            <a href={p.url} target="_blank" rel="noreferrer noopener">
              Get a key at {p.where}
            </a>
          </span>
        </>
      )}
      <span className="llm-note" role="status">
        {said}
      </span>
      {error ? (
        <p className="cap-note" role="alert">
          {error}
        </p>
      ) : null}
    </form>
  );
}

export function ProviderKeys() {
  const [status, setStatus] = useState<ProviderKeysStatus | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    api.providerKeys().then(
      (s) => live && setStatus(s),
      (err) => live && setError(describeError(err)),
    );
    return () => {
      live = false;
    };
  }, []);

  return (
    <section aria-labelledby="providers-title" className="sec-gap">
      <div className="sec-head">
        <div className="sec-title">
          <h2 id="providers-title">Studio services</h2>
        </div>
      </div>
      <p className="llm-note">The accounts the Studio steps use to find posts and make images, clips and voices. A saved key is used from the next request; there is nothing to restart.</p>
      {status?.problem || error ? (
        <p className="cap-note" role="alert">
          {status?.problem ?? error}
        </p>
      ) : null}
      {status ? (
        <div className="llm-panel">
          {PROVIDER_KEY_IDS.map((id) => (
            <ProviderKey key={id} id={id} state={status.keys[id]} onSave={async (key) => {
              setStatus(await api.saveProviderKeys({ [id]: key }));
              if (id === "elevenlabs") loadVoices();
            }} />
          ))}
        </div>
      ) : error ? null : (
        <p className="llm-note">Checking.</p>
      )}
    </section>
  );
}
