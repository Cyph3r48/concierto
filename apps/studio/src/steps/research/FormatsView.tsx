/**
 * UGC Formats: real brand posts from ugcformats.com, to get ideas and hooks from. Read live,
 * nothing is saved, and every post links back to its page there.
 */
import { useEffect, useRef, useState, type FormEvent } from "react";
import { CopyButton, Empty } from "../../components/bits.tsx";
import { Icon } from "../../components/Icon.tsx";
import { api, describeError } from "../../lib/api.ts";
import type { FormatPost, FormatQuery, FormatScript, FormatSort, FormatsResponse } from "../../lib/contract.ts";
import { compact, mmss } from "../../lib/format.ts";
import { Choice, type Option } from "./FeedFrame.tsx";

const SORTS: ReadonlyArray<Option<FormatSort>> = [
  { value: "reach", label: "Top reach" },
  { value: "views", label: "Views" },
  { value: "saves", label: "Saves" },
  { value: "newest", label: "Newest" },
];

/** "Any …" first, then what the library offers; the picked value stays even if it is no longer listed. */
function choices(any: string, values: readonly string[], picked: string): Option<string>[] {
  const all = picked && !values.includes(picked) ? [picked, ...values] : values;
  return [{ value: "", label: any }, ...all.map((v) => ({ value: v, label: v }))];
}

function Script({ slug, brand }: { slug: string; brand: string }) {
  const toggleRef = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [script, setScript] = useState<FormatScript | null>(null);
  const [problem, setProblem] = useState<string | null>(null);

  const load = async () => {
    if (script || busy) return;
    setBusy(true);
    setProblem(null);
    try {
      setScript(await api.formatScript(slug));
    } catch (err) {
      setProblem(describeError(err));
    }
    setBusy(false);
  };
  const toggle = () => {
    setOpen(!open);
    if (!open) void load();
  };

  return (
    <div className="format-script">
      <button ref={toggleRef} type="button" className="btn-ghost" aria-expanded={open} aria-label={`${open ? "Hide script" : "Show script"}, ${brand}`} onClick={toggle}>
        <Icon name="text" />
        {open ? "Hide script" : "Show script"}
      </button>
      {open ? (
        <div>
          <p className="card-meta" role="status">
            {busy ? "Loading" : script && !script.lines.length ? "No words in this post." : ""}
          </p>
          {problem ? (
            <>
              <p className="feed-error" role="alert">{problem}</p>
              <button
                type="button"
                className="btn-ghost"
                onClick={() => {
                  // This button goes away while it loads; focus must not go with it.
                  toggleRef.current?.focus();
                  void load();
                }}
              >
                <Icon name="restart" />
                Try again
              </button>
            </>
          ) : null}
          {script?.lines.length ? (
            <>
              <ol className="format-lines">
                {script.lines.map((line, i) => (
                  <li key={i}>
                    {line.t === null ? null : <span className="num">{mmss(line.t)}</span>}
                    {line.text}
                  </li>
                ))}
              </ol>
              <CopyButton text={script.lines.map((l) => l.text).join("\n")} label="Copy" title="Copy the script" />
            </>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

function Card({ post }: { post: FormatPost }) {
  const [broken, setBroken] = useState(false);
  const length = post.kind === "carousel" ? (post.slides ? `${post.slides} slides` : "Carousel") : post.duration_s ? `${Math.round(post.duration_s)}s` : null;
  const reach = post.reach === null ? null : `${post.reach >= 10 ? compact(Math.round(post.reach)) : post.reach.toFixed(1)}× followers`;
  return (
    <article className="card">
      <div className="format-cover">
        {post.cover_url && !broken ? (
          <img src={post.cover_url} alt={`${post.brand}: ${post.opening_line || "post cover"}`} loading="lazy" onError={() => setBroken(true)} />
        ) : (
          <span className="card-meta">
            <Icon name="image" /> No cover
          </span>
        )}
      </div>
      <div className="card-body">
        <div className="card-head">
          <span className="card-id">{post.brand}</span>
        </div>
        {post.opening_line ? <p className="card-note">{post.opening_line}</p> : null}
        <span className="card-meta">{[post.hook_type, post.style].filter(Boolean).join(" · ")}</span>
        <span className="card-meta num">{[post.views === null ? null : `${compact(post.views)} views`, reach, length].filter(Boolean).join(" · ")}</span>
        <a className="ext" href={post.page_url} target="_blank" rel="noopener noreferrer" aria-label={`Watch on UGC Formats, ${post.brand}`}>
          <span>Watch on UGC Formats</span>
          <Icon name="external" />
        </a>
        <Script slug={post.slug} brand={post.brand} />
      </div>
    </article>
  );
}

export function FormatsView() {
  const [text, setText] = useState("");
  const searchRef = useRef<HTMLInputElement>(null);
  // A new object is a new search, so Search and Try again run even when nothing changed.
  const [query, setQuery] = useState<FormatQuery>({ q: "", topic: "", hook_type: "", style: "", sort: "reach" });
  const [found, setFound] = useState<FormatsResponse | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [options, setOptions] = useState<FormatsResponse["options"]>({ topics: [], hook_types: [], styles: [] });

  useEffect(() => {
    const stale = new AbortController();
    setLoading(true);
    setProblem(null);
    api.formats(query, stale.signal).then(
      (res) => {
        if (stale.signal.aborted) return;
        setFound(res);
        setOptions(res.options);
        setLoading(false);
      },
      (err) => {
        if (stale.signal.aborted) return;
        setProblem(describeError(err));
        setLoading(false);
      },
    );
    return () => stale.abort();
  }, [query]);

  const submit = (e: FormEvent) => {
    e.preventDefault();
    setQuery({ ...query, q: text.trim() });
  };
  // The words in the box count too, submitted or not.
  const pick = (patch: FormatQuery) => setQuery({ ...query, q: text.trim(), ...patch });
  const posts = loading || problem ? [] : (found?.posts ?? []);

  return (
    <div>
      <form className="feed-bar" role="search" onSubmit={submit}>
        <label className="feed-search">
          <Icon name="search" />
          <input ref={searchRef} type="search" value={text} maxLength={100} placeholder="Search UGC Formats" aria-label="Search UGC Formats" onChange={(e) => setText(e.target.value)} />
        </label>
        <button type="submit" className="btn-plain">
          Search
        </button>
        <div className="feed-picks">
          <Choice label="Topic" icon="layers" value={query.topic ?? ""} options={choices("Any topic", options.topics, query.topic ?? "")} onChange={(topic) => pick({ topic })} />
          <Choice label="Hook" icon="zap" value={query.hook_type ?? ""} options={choices("Any hook", options.hook_types, query.hook_type ?? "")} onChange={(hook_type) => pick({ hook_type })} />
          <Choice label="Style" icon="film" value={query.style ?? ""} options={choices("Any style", options.styles, query.style ?? "")} onChange={(style) => pick({ style })} />
          <Choice label="Sort" icon="sliders" value={query.sort ?? "reach"} options={SORTS} onChange={(sort) => pick({ sort })} />
        </div>
        <span className="feed-count num" role="status">
          {loading ? "Loading" : problem || !found ? "" : found.total > found.posts.length ? `Showing the first ${found.posts.length} of ${found.total.toLocaleString("en-US")}` : `${found.total} ${found.total === 1 ? "result" : "results"}`}
        </span>
      </form>
      <p className="card-note">These posts belong to their creators. Use them for ideas.</p>
      {problem ? (
        <Empty icon="x" title="UGC Formats is not available">
          <p role="alert">{problem}</p>
          <button
            type="button"
            className="btn-plain"
            onClick={() => {
              searchRef.current?.focus();
              setQuery({ ...query });
            }}
          >
            <Icon name="restart" />
            Try again
          </button>
        </Empty>
      ) : !loading && !posts.length ? (
        <Empty icon="search" title="Nothing found">
          <p>Try another word, or set the pickers back to Any.</p>
        </Empty>
      ) : (
        <div className="grid formats" aria-busy={loading}>
          {loading ? Array.from({ length: 8 }, (_, i) => <span key={i} className="format-cover skeleton" />) : posts.map((post) => <Card key={post.slug} post={post} />)}
        </div>
      )}
    </div>
  );
}
