import { Portrait } from "../components/CrewArt.tsx";
/** The AI models: which companies are connected (keys, an Ollama address, a login), and which provider and model each agent uses. */
import { useCallback, useEffect, useMemo, useState } from "react";
import { Icon } from "../components/Icon.tsx";
import { api, describeError } from "../lib/api.ts";
import { LLM_ROLE_IDS, type LLMModelList, type LLMProviderInfo, type LLMReadiness, type LLMRoleId, type LLMSettings, type LLMTestReport, type LLMTestResult, JOB_KIND_OLLAMA_PULL } from "../lib/contract.ts";
import { allOnProvider, type AgentDraft, blockedReason, choiceValue, connectionOf, type Draft, draftFor, gigabytes, parseChoice, patchFromDraft, pickerGroups, pullFor, ROLE_INFO, sharedProvider, sightOf } from "../lib/settings.ts";
import { isActive, jobsStore, upsertJob, useStore } from "../lib/store.ts";

type KeyKind = "anthropic" | "openai" | "ollama";
const KEY_ENV = { anthropic: "ANTHROPIC_API_KEY", openai: "OPENAI_API_KEY", ollama: "OLLAMA_API_KEY" } as const;
const KEY_LABEL = { anthropic: "Anthropic API key", openai: "OpenAI API key", ollama: "Ollama API key" } as const;
const KEY_FIELD = { anthropic: "anthropicKey", openai: "openaiKey", ollama: "ollamaKey" } as const;
const KEY_SENT_TO: Record<KeyKind, string> = { anthropic: "the provider", openai: "the provider", ollama: "https://ollama.com" };
const BILLING_TAG = { "per-call": "Billed per use", plan: "Uses your plan", free: "Free, on this computer" } as const;

export function ModelSettings() {
  const [settings, setSettings] = useState<LLMSettings | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [lists, setLists] = useState<Record<string, LLMModelList>>({});
  const [refresh, setRefresh] = useState(0);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [checking, setChecking] = useState(false);
  const [note, setNote] = useState<{ ok: boolean; text: string } | null>(null);
  const [testing, setTesting] = useState(false);
  const [callToo, setCallToo] = useState(false);
  const [test, setTest] = useState<LLMTestReport | null>(null);
  const jobs = useStore(jobsStore);

  useEffect(() => {
    api.llmSettings().then(
      (s) => {
        setSettings(s);
        setDraft(draftFor(s));
      },
      (err) => setLoadError(describeError(err)),
    );
  }, []);

  const finishedPulls = useMemo(() => jobs.filter((j) => j.kind === JOB_KIND_OLLAMA_PULL && j.state === "succeeded").length, [jobs]);
  // Every provider's models at once: one picker offers them all. Asked again when something that changes them did.
  useEffect(() => {
    let live = true;
    api.llmModels().then(
      (r) => live && setLists(r.lists),
      () => undefined,
    );
    return () => {
      live = false;
    };
  }, [refresh, finishedPulls]);

  if (loadError) return <p className="cap-note" role="alert">{loadError}</p>;
  if (!settings || !draft) return <div className="page-skel" aria-hidden="true"><span className="skeleton" /></div>;

  const patch = patchFromDraft(settings, draft);
  const dirty = Object.keys(patch).length > 0;
  const set = (over: Partial<Draft>) => setDraft((d) => (d ? { ...d, ...over } : d));
  const setAgent = (role: LLMRoleId, choice: AgentDraft) => setDraft((d) => (d ? { ...d, agents: { ...d.agents, [role]: choice } } : d));
  const shared = sharedProvider(draft);

  /** `keep`: a quick save (one connection, one key removed) leaves what is still being typed and chosen untouched. The full save clears it: it was all sent. */
  async function save(body: Record<string, unknown>, done: string, keep = false) {
    setSaving(true);
    setNote(null);
    try {
      const next = await api.saveLLMSettings(body);
      setSettings(next);
      setDraft((d) => (keep && d ? { ...draftFor(next, d), agents: d.agents } : draftFor(next)));
      setTest(null);
      setRefresh((n) => n + 1);
      setNote({ ok: true, text: done });
    } catch (err) {
      setNote({ ok: false, text: describeError(err) });
    } finally {
      setSaving(false);
    }
  }

  /** Ask every provider again (a login finished, Ollama started), without touching what the user is editing. */
  async function recheck() {
    setChecking(true);
    try {
      setSettings(await api.llmSettings());
      setRefresh((n) => n + 1);
    } catch (err) {
      setNote({ ok: false, text: describeError(err) });
    } finally {
      setChecking(false);
    }
  }

  async function runTest() {
    setTesting(true);
    setTest(null);
    try {
      setTest(await api.testLLM(callToo));
    } catch (err) {
      setTest({ ok: false, detail: describeError(err), results: [] });
    } finally {
      setTesting(false);
    }
  }

  return (
    <section aria-labelledby="llm-title">
      <div className="sec-head">
        <div className="sec-title">
          <h2 id="llm-title">AI models</h2>
          <span className="sec-meta">{settings.file ? `Saved in ${settings.file}, readable only by you` : "Kept in memory only"}</span>
        </div>
      </div>
      {settings.config_error ? <p className="cap-note" role="alert">{settings.config_error}</p> : null}

      <h3 className="llm-sub llm-sub-first">Connections</h3>
      <p className="llm-note">Connect the companies whose models you want to use. Every connected one is offered to every agent below, so one edit can use several.</p>
      <ul className="llm-cards" aria-label="Providers">
        {settings.providers.map((p) => (
          <ProviderCard key={p.id} info={p} settings={settings} draft={draft} set={set} lists={lists} busy={saving} checking={checking} onRecheck={recheck} onSave={save} onRefresh={() => setRefresh((n) => n + 1)} onUseEverywhere={(model) => setDraft((d) => (d ? { ...d, agents: Object.fromEntries(LLM_ROLE_IDS.map((r) => [r, { provider: p.id, model }])) as Draft["agents"] } : d))} />
        ))}
      </ul>

      <h3 className="llm-sub">Agents</h3>
      <p className="llm-note">Each agent has its own model, from any provider that is ready.</p>
      <div className="field llm-all">
        <label className="field-label" htmlFor="llm-all">Use one provider for every agent</label>
        <select id="llm-all" className="select" value={shared ?? ""} onChange={(e) => e.target.value && setDraft(allOnProvider(settings, draft, e.target.value))}>
          <option value="">{shared ? "Choose another provider" : "Mixed: each agent has its own"}</option>
          {settings.providers.map((p) => (
            <option key={p.id} value={p.id} disabled={blockedReason(settings, p.id) !== null}>{p.label}{blockedReason(settings, p.id) !== null ? " (not ready)" : ""}</option>
          ))}
        </select>
        <span className="llm-note">Puts all four agents on that provider's default models. Change any one below afterward.</span>
      </div>
      <ul className="llm-roles" aria-label="Provider and model per agent">
        {LLM_ROLE_IDS.map((r) => (
          <RoleRow key={r} role={r} settings={settings} draft={draft} lists={lists} onChange={(c) => setAgent(r, c)} />
        ))}
      </ul>

      <div className="llm-actions">
        <button type="button" className="btn-plain" disabled={!dirty || saving} onClick={() => save(patch, "Saved. The next edit uses it.")}>
          <Icon name="check" />
          {saving ? "Saving" : "Save changes"}
        </button>
        <button type="button" className="btn-ghost" disabled={!dirty || saving} onClick={() => setDraft(draftFor(settings))}>
          Discard
        </button>
        {note ? <span className={`llm-note-inline ${note.ok ? "is-ok" : "is-bad"}`} role={note.ok ? "status" : "alert"}>{note.text}</span> : null}
      </div>

      <h3 className="llm-sub">Test it</h3>
      <div className="box llm-test">
        <div className="llm-test-row">
          <button type="button" className="btn-plain" disabled={testing || dirty} onClick={runTest}>
            <Icon name="zap" />
            {testing ? "Testing" : "Test connections"}
          </button>
          <label className="llm-check">
            <input type="checkbox" checked={callToo} onChange={(e) => setCallToo(e.target.checked)} />
            <span>
              Also send one tiny message to each provider in use
              <small className="muted">Proves the model answers. On Claude and OpenAI it costs a fraction of a cent. On ChatGPT subscription and Ollama Cloud it uses a little of your plan's allowance. On Ollama Cloud direct it also sends your key to ollama.com, to prove the key works.</small>
            </span>
          </label>
        </div>
        {dirty ? <p className="llm-note">Save your changes first. The test uses what is saved.</p> : null}
        {test ? <TestReport report={test} settings={settings} /> : null}
      </div>
    </section>
  );
}

/** One provider: what it is, whether it is ready, and what connecting it takes (a key, an address, a login, downloads). */
function ProviderCard({ info, settings, draft, set, lists, busy, checking, onRecheck, onSave, onRefresh, onUseEverywhere }: {
  info: LLMProviderInfo;
  settings: LLMSettings;
  draft: Draft;
  set: (o: Partial<Draft>) => void;
  lists: Record<string, LLMModelList>;
  busy: boolean;
  checking: boolean;
  onRecheck: () => void;
  onSave: (body: Record<string, unknown>, done: string, keep: boolean) => void;
  onRefresh: () => void;
  onUseEverywhere: (model: string) => void;
}) {
  const conn = connectionOf(info, settings);
  const keyKind: KeyKind | null = conn ? conn.key : info.key;
  const users = LLM_ROLE_IDS.filter((r) => draft.agents[r].provider === info.id).map((r) => ROLE_INFO[r].label);
  return (
    <li className="box llm-card" aria-label={info.label}>
      <div className="llm-card-head">
        <strong>{info.label}</strong>
        <span className="llm-tag">{BILLING_TAG[info.billing]}</span>
        {users.length ? <span className="llm-tag is-ok">Runs {users.join(", ")}</span> : null}
      </div>
      <p className="llm-note">{info.blurb}</p>
      <Readiness r={settings.readiness[info.id]} busy={checking} onRecheck={onRecheck} />
      <div className="llm-panel">
        {info.connections ? <ConnectionChoice info={info} settings={settings} busy={busy} onChoose={(id) => onSave({ ollama_connection: id }, "Saved. The next edit uses it.", true)} /> : null}
        {keyKind ? <KeyField kind={keyKind} state={settings.connections.keys[keyKind]} value={draft[KEY_FIELD[keyKind]]} onChange={(v) => set({ [KEY_FIELD[keyKind]]: v })} onRemove={() => onSave({ [`${keyKind}_key`]: null }, "Key removed.", true)} busy={busy} /> : null}
        {conn?.address ? <FixedAddress address={conn.address} /> : null}
        {info.ollama && !conn?.address ? <HostField id={info.id} settings={settings} draft={draft} set={set} local={info.ollama === "local"} /> : null}
        {conn && !conn.address ? <p className="llm-note">Ollama has to be running and signed in to your Ollama account (<code>ollama signin</code>). Hosted models are the ones whose names end in <code>-cloud</code> or <code>:cloud</code>.</p> : null}
        {conn?.address ? <p className="llm-note">Hosted models are listed from ollama.com. Their names carry no <code>-cloud</code> or <code>:cloud</code> ending here; one pasted with it still works.</p> : null}
        {info.ollama === "local" ? <LocalModels info={info} settings={settings} list={lists[info.id] ?? null} draft={draft} onRefresh={onRefresh} onUseEverywhere={onUseEverywhere} /> : null}
        {info.id === "pi" ? <p className="llm-note">Leave an agent on "Pi's own model" to use whatever Pi picks, or choose one of the models Pi lists. Log in to more of them with <code>pi auth login</code>.</p> : null}
      </div>
    </li>
  );
}

/** Whether the provider can be used now, in a word, with the reason and a way to ask again. */
function Readiness({ r, busy, onRecheck }: { r: LLMReadiness | undefined; busy: boolean; onRecheck: () => void }) {
  if (!r) return null;
  return (
    <div className="llm-ready">
      <span className={`llm-tag ${r.ok ? "is-ok" : "is-wait"}`}>{r.ok ? "Ready" : "Not ready"}</span>
      <span className="llm-note">{r.detail}</span>
      {!r.ok ? (
        <button type="button" className="btn-ghost" disabled={busy} onClick={onRecheck}>
          <Icon name="restart" />
          {busy ? "Checking" : "Check again"}
        </button>
      ) : null}
    </div>
  );
}

function ConnectionChoice({ info, settings, busy, onChoose }: { info: LLMProviderInfo; settings: LLMSettings; busy: boolean; onChoose: (id: string) => void }) {
  const env = settings.connections.ollama_connection.source === "env";
  return (
    <fieldset className="llm-connections" disabled={env || busy}>
      <legend className="field-label">How should Concierto reach Ollama Cloud?</legend>
      {info.connections!.map((c) => (
        <label key={c.id} className={`llm-choice${settings.connections.ollama_connection.value === c.id ? " is-on" : ""}`}>
          <input type="radio" name="llm-connection" value={c.id} checked={settings.connections.ollama_connection.value === c.id} onChange={() => onChoose(c.id)} />
          <span className="llm-choice-body">
            <strong>{c.label}</strong>
          </span>
        </label>
      ))}
      {env ? <p className="llm-note">Set by <code>OLLAMA_CLOUD_VIA</code> in your environment, which wins over this page.</p> : <p className="llm-note">Choosing one saves it at once.</p>}
    </fieldset>
  );
}

function FixedAddress({ address }: { address: string }) {
  return (
    <div className="field">
      <label className="field-label" htmlFor="llm-address">Ollama address</label>
      <input id="llm-address" className="input" type="text" readOnly value={address} />
      <span className="llm-note">Fixed. Your key is only ever sent to this address.</span>
    </div>
  );
}

function KeyField({ kind, state, value, onChange, onRemove, busy }: { kind: KeyKind; state: "env" | "saved" | null; value: string; onChange: (v: string) => void; onRemove: () => void; busy: boolean }) {
  const id = `llm-key-${kind}`;
  return (
    <div className="field">
      <label className="field-label" htmlFor={id}>{KEY_LABEL[kind]}</label>
      <div className="llm-key-row">
        <input id={id} className="input" type="password" autoComplete="off" spellCheck={false} disabled={state === "env"} value={value} onChange={(e) => onChange(e.target.value)} placeholder={state === "saved" ? "Paste a new key to replace the saved one" : "Paste your key"} />
        {state === "saved" ? (
          <button type="button" className="btn-plain" onClick={onRemove} disabled={busy}>
            <Icon name="trash" />
            Remove saved key
          </button>
        ) : null}
      </div>
      <span className="llm-note">
        {state === "env" ? <>Set by <code>{KEY_ENV[kind]}</code> in your environment. That wins over anything saved here.</> : state === "saved" ? "A key is saved on this computer. For safety it is never shown again." : `It is saved on this computer in a file only you can read, and sent only to ${KEY_SENT_TO[kind]}.`}
      </span>
      {kind === "ollama" ? (
        <a className="llm-note" href="https://ollama.com/settings/keys" target="_blank" rel="noreferrer noopener">Create a key at ollama.com → Settings → Keys</a>
      ) : null}
    </div>
  );
}

function HostField({ id, settings, draft, set, local }: { id: string; settings: LLMSettings; draft: Draft; set: (o: Partial<Draft>) => void; local: boolean }) {
  const env = settings.connections.ollama_host.source === "env";
  const changed = draft.host.trim() !== settings.connections.ollama_host.value;
  return (
    <div className="field">
      <label className="field-label" htmlFor={`llm-host-${id}`}>Ollama address</label>
      <input id={`llm-host-${id}`} className="input" type="text" spellCheck={false} disabled={env} value={draft.host} onChange={(e) => set({ host: e.target.value })} />
      <span className="llm-note">
        {env ? <>Set by <code>OLLAMA_HOST</code> in your environment.</> : local ? "Must be this computer, such as http://127.0.0.1:11434 (with or without /v1)." : "Usually http://127.0.0.1:11434, the Ollama on this computer. With or without /v1."} The local model and Ollama Cloud through the app share this address.
      </span>
      {changed && !local && !env ? (
        <label className="llm-check">
          <input type="checkbox" checked={draft.allowRemote} onChange={(e) => set({ allowRemote: e.target.checked })} />
          <span>This address is on another computer. I understand my prompts and video frames will be sent there.</span>
        </label>
      ) : null}
    </div>
  );
}

function LocalModels({ info, settings, list, draft, onRefresh, onUseEverywhere }: { info: LLMProviderInfo; settings: LLMSettings; list: LLMModelList | null; draft: Draft; onRefresh: () => void; onUseEverywhere: (model: string) => void }) {
  const jobs = useStore(jobsStore);
  const [error, setError] = useState<string | null>(null);
  const installed = list?.models ?? [];
  const m = settings.machine;
  // Downloads and the list talk to the saved address, not one still being typed.
  const hostDirty = draft.host.trim() !== settings.connections.ollama_host.value;

  const download = useCallback(async (model: string) => {
    setError(null);
    try {
      const { job } = await api.enqueueJob({ kind: JOB_KIND_OLLAMA_PULL, input: { model } });
      jobsStore.update((all) => upsertJob(all, job));
    } catch (err) {
      setError(describeError(err));
    }
  }, []);

  return (
    <div className="llm-local">
      <p className="llm-note">
        Runs on this computer through Ollama, with no internet and no cost. This one has {m.memory_gb} GB of memory (about {m.free_gb} GB free right now) and {m.cpus} CPU cores. Without a strong graphics card the model runs on the CPU, so expect each answer to take minutes, and a whole edit to take a long while. It works; it is slow.
      </p>

      <div className="llm-local-head">
        <h4>Installed on this computer</h4>
        <button type="button" className="btn-ghost" onClick={onRefresh}>
          <Icon name="restart" />
          Refresh
        </button>
      </div>
      {list?.error ? <p className="cap-note" role="alert">{list.error}</p> : null}
      {!list ? <p className="llm-note">Looking for models.</p> : null}
      {list && !list.error && installed.length === 0 ? <p className="llm-note">No local model is installed yet.{list.other_count ? ` Ollama has ${list.other_count} hosted (cloud) models, which need the internet. Use "Ollama Cloud" for those.` : ""}</p> : null}
      <ul className="llm-installed">
        {installed.map((o) => (
          <li key={o.id}>
            <span className="mono">{o.id}</span>
            <span className="llm-tag">{o.size ? gigabytes(o.size) : "size unknown"}</span>
            <span className={`llm-tag ${o.vision ? "is-ok" : ""}`}>{o.vision === true ? "Sees images" : o.vision === false ? "Text only" : "Images unknown"}</span>
            <button type="button" className="btn-ghost" onClick={() => onUseEverywhere(o.id)}>
              Use for every agent
            </button>
          </li>
        ))}
      </ul>

      <h4>{installed.length ? "Download another model" : "Download a model"}</h4>
      <ul className="llm-recommend">
        {info.recommend.map((r, i) => {
          const have = installed.some((o) => o.id === r.model);
          const job = pullFor(jobs, r.model);
          const busy = job !== null && isActive(job);
          return (
            <li key={r.model} className="box">
              <div className="llm-recommend-head">
                <span className="mono">{r.model}</span>
                <span className="llm-tag">{r.size}</span>
                {i === 0 ? <span className="llm-tag is-ok">Recommended</span> : null}
                {have ? <span className="llm-tag is-ok">Installed</span> : null}
              </div>
              <p className="llm-note">{r.note}</p>
              {busy ? (
                <div className="llm-pull">
                  <div className="job-bar" role="progressbar" aria-label={`Downloading ${r.model}`} aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(job.progress * 100)}>
                    <span style={{ width: `${Math.round(job.progress * 100)}%` }} />
                  </div>
                  <span className="job-line">{job.progress_label ?? "Waiting to start"}</span>
                  <button type="button" className="btn-ghost" onClick={() => void api.cancelJob(job.id).then((r2) => jobsStore.update((all) => upsertJob(all, r2.job)))}>Cancel</button>
                </div>
              ) : (
                <button type="button" className="btn-plain" disabled={have || hostDirty} title={hostDirty ? "Save the new Ollama address first" : undefined} onClick={() => void download(r.model)}>
                  <Icon name="download" />
                  {have ? "Already downloaded" : job?.state === "failed" ? "Try again" : `Download ${r.size}`}
                </button>
              )}
              {!busy && job?.state === "failed" ? <p className="cap-note" role="alert">{job.error}</p> : null}
            </li>
          );
        })}
      </ul>
      {hostDirty ? <p className="llm-note">Save the new Ollama address to download or list models there.</p> : null}
      {error ? <p className="cap-note" role="alert">{error}</p> : null}

    </div>
  );
}

function RoleRow({ role, settings, draft, lists, onChange }: { role: LLMRoleId; settings: LLMSettings; draft: Draft; lists: Record<string, LLMModelList>; onChange: (c: AgentDraft) => void }) {
  const agent = settings.agents[role];
  const locked = agent.source === "env";
  const current = draft.agents[role];
  const groups = pickerGroups(settings, lists, current);
  const down = blockedReason(settings, current.provider);
  const sight = role === "critic" ? sightOf(lists[current.provider] ?? null, current.model) : null;
  const id = `llm-role-${role}`;
  return (
    <li className="llm-role">
      <div>
        <div className="crew-role"><Portrait actor={role} /><label className="field-label" htmlFor={id}>{ROLE_INFO[role].label}</label></div>
        <p className="llm-note">{ROLE_INFO[role].does}</p>
      </div>
      <div className="llm-role-pick">
        <select id={id} className="select" value={choiceValue(current)} disabled={locked} onChange={(e) => onChange(parseChoice(e.target.value))}>
          {groups.map((g) => (
            <optgroup key={g.provider} label={g.blocked ? `${g.label} (not ready)` : g.label} disabled={g.blocked !== null}>
              {g.options.map((o) => (
                <option key={o.value} value={o.value}>{o.label}</option>
              ))}
              {g.options.length === 0 ? <option disabled value={`${g.provider}:none`}>{g.blocked ? "Not ready" : "No models listed"}</option> : null}
            </optgroup>
          ))}
        </select>
        {locked ? <span className="llm-note">Set in your environment (<code>{agent.env_var}</code>), which wins.</span> : null}
        {down ? <span className="llm-note" role="alert">{PROVIDER_LABEL(settings, current.provider)} is not ready: {down}</span> : null}
        {sight ? (
          <span className={`llm-tag ${sight.sees === true ? "is-ok" : sight.sees === false ? "is-bad" : ""}`}>
            {sight.sees === true ? "Can see images" : sight.sees === false ? "Cannot see images" : "Images: unknown"}
          </span>
        ) : null}
        {sight && sight.sees !== true ? <span className="llm-note">{sight.why}</span> : null}
      </div>
    </li>
  );
}

const PROVIDER_LABEL = (s: LLMSettings, id: string): string => s.providers.find((p) => p.id === id)?.label ?? id;

function TestReport({ report, settings }: { report: LLMTestReport; settings: LLMSettings }) {
  return (
    <div className="llm-result" role="status">
      {report.results.length === 0 ? (
        <p className="llm-line is-bad">
          <Icon name="close" />
          <span><strong>Not ready.</strong> {report.detail}</span>
        </p>
      ) : null}
      {report.results.map((r) => (
        <TestResultLine key={r.provider} r={r} label={PROVIDER_LABEL(settings, r.provider)} />
      ))}
    </div>
  );
}

function TestResultLine({ r, label }: { r: LLMTestResult; label: string }) {
  return (
    <>
      <p className={`llm-line ${r.ok ? "is-ok" : "is-bad"}`}>
        <Icon name={r.ok ? "checkCircle" : "close"} />
        <span><strong>{label}: {r.ok ? "Ready." : "Not ready."}</strong> {r.detail}</span>
      </p>
      {r.call ? (
        <p className={`llm-line ${r.call.ok ? "is-ok" : "is-bad"}`}>
          <Icon name={r.call.ok ? "checkCircle" : "close"} />
          <span><strong>{r.call.ok ? `${r.call.model} answered in ${(r.call.ms / 1000).toFixed(1)} s.` : `${r.call.model} did not answer well.`}</strong> {r.call.ok ? "" : r.call.detail}</span>
        </p>
      ) : null}
    </>
  );
}
