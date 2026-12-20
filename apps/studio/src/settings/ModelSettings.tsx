/** The AI model section: provider, a key or an Ollama address, a model per agent, a test, and local downloads. */
import { useCallback, useEffect, useMemo, useState } from "react";
import { Icon } from "../components/Icon.tsx";
import { api, describeError } from "../lib/api.ts";
import { LLM_ROLE_IDS, type LLMModelList, type LLMProviderInfo, type LLMRoleId, type LLMSettings, type LLMTestResult, JOB_KIND_OLLAMA_PULL } from "../lib/contract.ts";
import { connectionOf, type Draft, defaultsOf, draftFor, gigabytes, patchFromDraft, pullFor, ROLE_INFO, sightOf } from "../lib/settings.ts";
import { isActive, jobsStore, upsertJob, useStore } from "../lib/store.ts";

type KeyKind = "anthropic" | "openai" | "ollama";
const KEY_ENV = { anthropic: "ANTHROPIC_API_KEY", openai: "OPENAI_API_KEY", ollama: "OLLAMA_API_KEY" } as const;
const KEY_LABEL = { anthropic: "Anthropic API key", openai: "OpenAI API key", ollama: "Ollama API key" } as const;
const KEY_FIELD = { anthropic: "anthropicKey", openai: "openaiKey", ollama: "ollamaKey" } as const;
const KEY_SENT_TO: Record<KeyKind, string> = { anthropic: "the provider", openai: "the provider", ollama: "https://ollama.com" };

export function ModelSettings() {
  const [settings, setSettings] = useState<LLMSettings | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [lists, setLists] = useState<Record<string, LLMModelList>>({});
  const [refresh, setRefresh] = useState(0);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [note, setNote] = useState<{ ok: boolean; text: string } | null>(null);
  const [testing, setTesting] = useState(false);
  const [callToo, setCallToo] = useState(false);
  const [test, setTest] = useState<LLMTestResult | null>(null);
  const jobs = useStore(jobsStore);

  useEffect(() => {
    api.llmSettings().then(
      (s) => {
        setSettings(s);
        setDraft(draftFor(s, s.provider.id));
      },
      (err) => setLoadError(describeError(err)),
    );
  }, []);

  const provider = draft?.provider ?? null;
  const connection = settings?.ollama_connection.value ?? null;
  const finishedPulls = useMemo(() => jobs.filter((j) => j.kind === JOB_KIND_OLLAMA_PULL && j.state === "succeeded").length, [jobs]);
  useEffect(() => {
    if (!provider) return;
    let live = true;
    api.llmModels(provider).then(
      (l) => live && setLists((all) => ({ ...all, [provider]: l })),
      (err) => live && setLists((all) => ({ ...all, [provider]: { provider, source: "live", error: describeError(err), models: [], other_count: 0 } })),
    );
    return () => {
      live = false;
    };
  }, [provider, connection, refresh, finishedPulls]);

  if (loadError) return <p className="cap-note" role="alert">{loadError}</p>;
  if (!settings || !draft) return <div className="page-skel" aria-hidden="true"><span className="skeleton" /></div>;

  const info = settings.providers.find((p) => p.id === draft.provider)!;
  const list = lists[draft.provider] ?? null;
  const patch = patchFromDraft(settings, draft);
  const dirty = Object.keys(patch).length > 0;
  const envProvider = settings.provider.source === "env";
  const set = (over: Partial<Draft>) => setDraft((d) => (d ? { ...d, ...over } : d));
  const setModel = (role: LLMRoleId, model: string) => set({ models: { ...draft.models, [role]: model } });

  async function save(body: Record<string, unknown>, done: string) {
    setSaving(true);
    setNote(null);
    try {
      const next = await api.saveLLMSettings(body);
      setSettings(next);
      setDraft((d) => draftFor(next, d && body.provider === undefined ? d.provider : next.provider.id));
      setTest(null);
      setNote({ ok: true, text: done });
    } catch (err) {
      setNote({ ok: false, text: describeError(err) });
    } finally {
      setSaving(false);
    }
  }

  async function runTest() {
    setTesting(true);
    setTest(null);
    try {
      setTest(await api.testLLM(callToo));
    } catch (err) {
      setTest({ provider: draft!.provider, ok: false, detail: describeError(err) });
    } finally {
      setTesting(false);
    }
  }

  const choose = (id: string) => setDraft(draftFor(settings, id, draft));
  const conn = connectionOf(info, settings);
  const keyKind: KeyKind | null = conn ? conn.key : info.key;
  const defaults = defaultsOf(info, settings);

  return (
    <section aria-labelledby="llm-title">
      <div className="sec-head">
        <div className="sec-title">
          <h2 id="llm-title">AI model</h2>
          <span className="sec-meta">{settings.file ? `Saved in ${settings.file}, readable only by you` : "Kept in memory only"}</span>
        </div>
      </div>
      {settings.config_error ? <p className="cap-note" role="alert">{settings.config_error}</p> : null}

      <fieldset className="llm-choices" disabled={envProvider}>
        <legend className="field-label">Which AI should edit?</legend>
        {settings.providers.map((p) => (
          <label key={p.id} className={`llm-choice${draft.provider === p.id ? " is-on" : ""}`}>
            <input type="radio" name="llm-provider" value={p.id} checked={draft.provider === p.id} onChange={() => choose(p.id)} />
            <span className="llm-choice-body">
              <strong>{p.label}</strong>
              <span>{p.blurb}</span>
              <Readiness p={p} settings={settings} />
            </span>
          </label>
        ))}
      </fieldset>
      {envProvider ? <p className="llm-note">The provider is set by <code>MAESTRO_LLM</code> in your environment, so it wins over this page. Unset it to choose here.</p> : null}

      <div className="box llm-panel" aria-label={`${info.label} settings`}>
        {info.connections ? <ConnectionChoice info={info} settings={settings} busy={saving} onChoose={(id) => save({ ollama_connection: id }, "Saved. The next edit uses it.")} /> : null}
        {keyKind ? <KeyField kind={keyKind} state={settings.keys[keyKind]} value={draft[KEY_FIELD[keyKind]]} onChange={(v) => set({ [KEY_FIELD[keyKind]]: v })} onRemove={() => save({ [`${keyKind}_key`]: null }, "Key removed.")} busy={saving} /> : null}
        {conn?.address ? <FixedAddress address={conn.address} /> : null}
        {info.ollama && !conn?.address ? <HostField settings={settings} draft={draft} set={set} local={info.ollama === "local"} /> : null}
        {conn && !conn.address ? <p className="llm-note">Ollama has to be running and signed in to your Ollama account (<code>ollama signin</code>). Hosted models are the ones whose names end in <code>-cloud</code> or <code>:cloud</code>.</p> : null}
        {conn?.address ? <p className="llm-note">Hosted models are listed from ollama.com. Their names carry no <code>-cloud</code> or <code>:cloud</code> ending here; one pasted with it still works.</p> : null}
        {info.ollama === "local" ? <LocalModels info={info} settings={settings} list={list} draft={draft} set={set} onRefresh={() => setRefresh((n) => n + 1)} /> : null}
        {info.pi ? <PiLogin key={info.id} info={info} /> : null}
        {info.id === "pi" ? <p className="llm-note">Pi uses the models you are logged in to in Pi (<code>pi auth login</code>). Leave an agent on "Pi's own model" to use Pi's default, or pick one.</p> : null}
      </div>

      <h3 className="llm-sub">Which model does each agent use?</h3>
      <ul className="llm-roles" aria-label="Models per agent">
        {LLM_ROLE_IDS.map((r) => (
          <RoleRow key={r} role={r} fallback={defaults[r]} settings={settings} draft={draft} list={list} onChange={(m) => setModel(r, m)} />
        ))}
      </ul>

      <div className="llm-actions">
        <button type="button" className="btn-plain" disabled={!dirty || saving} onClick={() => save(patch, "Saved. The next edit uses it.")}>
          <Icon name="check" />
          {saving ? "Saving" : "Save changes"}
        </button>
        <button type="button" className="btn-ghost" disabled={!dirty || saving} onClick={() => setDraft(draftFor(settings, settings.provider.id))}>
          Discard
        </button>
        {note ? <span className={`llm-note-inline ${note.ok ? "is-ok" : "is-bad"}`} role={note.ok ? "status" : "alert"}>{note.text}</span> : null}
      </div>

      <h3 className="llm-sub">Test it</h3>
      <div className="box llm-test">
        <div className="llm-test-row">
          <button type="button" className="btn-plain" disabled={testing || dirty} onClick={runTest}>
            <Icon name="zap" />
            {testing ? "Testing" : "Test connection"}
          </button>
          <label className="llm-check">
            <input type="checkbox" checked={callToo} onChange={(e) => setCallToo(e.target.checked)} />
            <span>
              Also send one tiny message to the model
              <small className="muted">Proves the model answers. On Claude and OpenAI it costs a fraction of a cent. On ChatGPT subscription and Ollama Cloud it uses a little of your plan's allowance. On Ollama Cloud direct it also sends your key to ollama.com, to prove the key works.</small>
            </span>
          </label>
        </div>
        {dirty ? <p className="llm-note">Save your changes first. The test uses what is saved.</p> : null}
        {test ? <TestResult r={test} /> : null}
      </div>
    </section>
  );
}

/** A Pi-backed provider limited to one login (ChatGPT): says at once whether Pi is signed in, and how to sign in if not. */
function PiLogin({ info }: { info: LLMProviderInfo }) {
  const [status, setStatus] = useState<LLMTestResult | null>(null);
  const [again, setAgain] = useState(0);
  useEffect(() => {
    let live = true;
    setStatus(null);
    api.testLLM(false, info.id).then(
      (s) => live && setStatus(s),
      (err) => live && setStatus({ provider: info.id, ok: false, detail: describeError(err) }),
    );
    return () => {
      live = false;
    };
  }, [info.id, again]);
  return (
    <div className="llm-login">
      <p className="llm-note">This runs on your ChatGPT plan through the Pi coding agent, so there is no key to paste and no per-call charge. Every edit counts against your plan's usage limits.</p>
      {!status ? <p className="llm-note">Checking your Pi sign-in.</p> : status.ok ? <span className="llm-tag is-ok">Signed in to ChatGPT</span> : <p className="cap-note" role="alert">{status.detail}</p>}
      {status ? (
        <button type="button" className="btn-ghost" onClick={() => setAgain((n) => n + 1)}>
          <Icon name="restart" />
          Check again
        </button>
      ) : null}
    </div>
  );
}

function Readiness({ p, settings }: { p: LLMProviderInfo; settings: LLMSettings }) {
  const kind = p.connections ? connectionOf(p, settings)?.key : p.key;
  if (!kind) return null;
  const has = settings.keys[kind];
  return <span className={`llm-tag ${has ? "is-ok" : "is-wait"}`}>{has ? (has === "env" ? "Key set in the environment" : "Key saved") : "Needs a key"}</span>;
}

function ConnectionChoice({ info, settings, busy, onChoose }: { info: LLMProviderInfo; settings: LLMSettings; busy: boolean; onChoose: (id: string) => void }) {
  const env = settings.ollama_connection.source === "env";
  return (
    <fieldset className="llm-connections" disabled={env || busy}>
      <legend className="field-label">How should Concierto reach Ollama Cloud?</legend>
      {info.connections!.map((c) => (
        <label key={c.id} className={`llm-choice${settings.ollama_connection.value === c.id ? " is-on" : ""}`}>
          <input type="radio" name="llm-connection" value={c.id} checked={settings.ollama_connection.value === c.id} onChange={() => onChoose(c.id)} />
          <span className="llm-choice-body">
            <strong>{c.label}</strong>
          </span>
        </label>
      ))}
      {env ? <p className="llm-note">Set by <code>OLLAMA_CLOUD_VIA</code> in your environment, which wins over this page.</p> : <p className="llm-note">Choosing one saves it at once. Unsaved model changes on this page are dropped.</p>}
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

function HostField({ settings, draft, set, local }: { settings: LLMSettings; draft: Draft; set: (o: Partial<Draft>) => void; local: boolean }) {
  const env = settings.ollama_host.source === "env";
  const changed = draft.host.trim() !== settings.ollama_host.value;
  return (
    <div className="field">
      <label className="field-label" htmlFor="llm-host">Ollama address</label>
      <input id="llm-host" className="input" type="text" spellCheck={false} disabled={env} value={draft.host} onChange={(e) => set({ host: e.target.value })} />
      <span className="llm-note">
        {env ? <>Set by <code>OLLAMA_HOST</code> in your environment.</> : local ? "Must be this computer, such as http://127.0.0.1:11434 (with or without /v1)." : "Usually http://127.0.0.1:11434, the Ollama on this computer. With or without /v1."}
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

function LocalModels({ info, settings, list, draft, set, onRefresh }: { info: LLMProviderInfo; settings: LLMSettings; list: LLMModelList | null; draft: Draft; set: (o: Partial<Draft>) => void; onRefresh: () => void }) {
  const jobs = useStore(jobsStore);
  const [error, setError] = useState<string | null>(null);
  const installed = list?.models ?? [];
  const m = settings.machine;
  const critic = draft.models.critic || info.defaults.critic;
  // Downloads and the list talk to the saved address, not one still being typed.
  const hostDirty = draft.host.trim() !== settings.ollama_host.value;
  const sight = sightOf(list, critic);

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
            <button type="button" className="btn-ghost" onClick={() => set({ models: { storyEditor: o.id, cutter: o.id, captioner: o.id, critic: o.id } })}>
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

      <p className="llm-vision">
        <Icon name={sight.sees === true ? "eye" : "close"} />
        <span>
          <strong>The Critic needs a model that can see images.</strong>{" "}
          {sight.sees === true ? `${critic} can, so the Critic works.` : sight.sees === false ? `${critic} cannot, so the Critic cannot judge the frames. Pick a model marked "Sees images".` : sight.why}
        </span>
      </p>
    </div>
  );
}

function RoleRow({ role, fallback, settings, draft, list, onChange }: { role: LLMRoleId; fallback: string | null; settings: LLMSettings; draft: Draft; list: LLMModelList | null; onChange: (m: string) => void }) {
  const locked = draft.provider === settings.provider.id && settings.models[role].source === "env";
  const value = draft.models[role];
  const options = list?.models ?? [];
  const listed = value === "" || options.some((o) => o.id === value);
  const sight = role === "critic" ? sightOf(list, value || fallback) : null;
  const id = `llm-role-${role}`;
  return (
    <li className="llm-role">
      <div>
        <label className="field-label" htmlFor={id}>{ROLE_INFO[role].label}</label>
        <p className="llm-note">{ROLE_INFO[role].does}</p>
      </div>
      <div className="llm-role-pick">
        <select id={id} className="select" value={value} disabled={locked} onChange={(e) => onChange(e.target.value)}>
          <option value="">{fallback ? `Default: ${fallback}` : "Pi's own model"}</option>
          {options.map((o) => (
            <option key={o.id} value={o.id}>
              {o.id}{o.vision ? " · sees images" : ""}
            </option>
          ))}
          {!listed ? <option value={value}>{value} (not in the list)</option> : null}
        </select>
        {locked ? <span className="llm-note">Set in your environment (<code>MAESTRO_MODEL</code>), which wins.</span> : null}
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

function TestResult({ r }: { r: LLMTestResult }) {
  return (
    <div className="llm-result" role="status">
      <p className={`llm-line ${r.ok ? "is-ok" : "is-bad"}`}>
        <Icon name={r.ok ? "checkCircle" : "close"} />
        <span><strong>{r.ok ? "Ready." : "Not ready."}</strong> {r.detail}</span>
      </p>
      {r.call ? (
        <p className={`llm-line ${r.call.ok ? "is-ok" : "is-bad"}`}>
          <Icon name={r.call.ok ? "checkCircle" : "close"} />
          <span><strong>{r.call.ok ? `${r.call.model} answered in ${(r.call.ms / 1000).toFixed(1)} s.` : `${r.call.model} did not answer well.`}</strong> {r.call.ok ? "" : r.call.detail}</span>
        </p>
      ) : null}
    </div>
  );
}
