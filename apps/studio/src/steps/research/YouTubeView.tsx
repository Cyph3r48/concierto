/**
 * YouTube: find long videos that already have an audience, and start clipping one. Official search, read live, nothing saved.
 * Concierto does not download from YouTube: Clip this opens Maestro, where the user adds a file they have the right to use.
 */
import { type FormEvent, useEffect, useRef, useState } from "react";
import { Empty } from "../../components/bits.tsx";
import { Icon } from "../../components/Icon.tsx";
import { ApiFailure, api, describeError } from "../../lib/api.ts";
import type { YouTubeLength, YouTubeQuery, YouTubeSort, YouTubeVideo } from "../../lib/contract.ts";
import { ago, compact, mmss } from "../../lib/format.ts";
import { clipHref, youtubeUrl } from "../../lib/maestro.ts";
import { linkClick, SETTINGS_HREF } from "../../lib/router.ts";
import { Choice, type Option } from "./FeedFrame.tsx";

const SORTS: ReadonlyArray<Option<YouTubeSort>> = [
  { value: "views", label: "Most views" },
  { value: "relevance", label: "Best match" },
  { value: "newest", label: "Newest" },
];
const LENGTHS: ReadonlyArray<Option<YouTubeLength | "">> = [
  { value: "", label: "Any length" },
  { value: "long", label: "Over 20 minutes" },
  { value: "medium", label: "4 to 20 minutes" },
];
const RIGHTS: ReadonlyArray<Option<"" | "1">> = [
  { value: "", label: "Any licence" },
  { value: "1", label: "Free to reuse with credit" },
];

function Card({ video }: { video: YouTubeVideo }) {
  const [broken, setBroken] = useState(false);
  const clip = clipHref(video);
  return (
    <article className="card">
      <div className="format-cover yt-cover">
        {broken ? (
          <span className="card-meta">
            <Icon name="image" /> No picture
          </span>
        ) : (
          <img src={`/api/youtube/covers/${video.id}`} alt="" loading="lazy" onError={() => setBroken(true)} />
        )}
      </div>
      <div className="card-body">
        <p className="card-note">{video.title}</p>
        <span className="card-meta">{video.channel}</span>
        <span className="card-meta num">
          {[video.views === null ? null : `${compact(video.views)} views`, video.duration_s === null ? null : mmss(video.duration_s), video.published_at ? ago(video.published_at) : null].filter(Boolean).join(" · ")}
        </span>
        {video.reusable ? <span className="badge is-ok">Free to reuse with credit</span> : null}
        <a className="btn-plain" href={clip} onClick={linkClick(clip)} aria-label={`Clip this: ${video.title}`}>
          <Icon name="wand" />
          Clip this
        </a>
        <a className="ext" href={youtubeUrl(video.id)} target="_blank" rel="noopener noreferrer" aria-label={`Watch on YouTube: ${video.title}`}>
          <span>Watch on YouTube</span>
          <Icon name="external" />
        </a>
      </div>
    </article>
  );
}

export function YouTubeView() {
  const box = useRef<HTMLInputElement>(null);
  const [text, setText] = useState("");
  // A new object is a new search. Empty words search nothing: each search uses one of the day's free ones.
  const [query, setQuery] = useState<YouTubeQuery>({ q: "", sort: "views", length: "", reusable: false });
  const [videos, setVideos] = useState<YouTubeVideo[] | null>(null);
  const [problem, setProblem] = useState<{ text: string; noKey: boolean } | null>(null);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    if (!query.q) return;
    const stale = new AbortController();
    setLoading(true);
    setProblem(null);
    api.youtube(query, stale.signal).then(
      (res) => {
        if (stale.signal.aborted) return;
        setVideos(res.videos);
        setLoading(false);
      },
      (err) => {
        if (stale.signal.aborted) return;
        setProblem({ text: describeError(err), noKey: err instanceof ApiFailure && err.status === 409 });
        setLoading(false);
      },
    );
    return () => stale.abort();
  }, [query]);

  const submit = (e: FormEvent) => {
    e.preventDefault();
    setQuery({ ...query, q: text.trim() });
  };
  const pick = (patch: Partial<YouTubeQuery>) => setQuery({ ...query, q: text.trim(), ...patch });

  return (
    <div>
      <form className="feed-bar" role="search" onSubmit={submit}>
        <label className="feed-search">
          <Icon name="search" />
          <input ref={box} type="search" value={text} maxLength={100} placeholder="A creator, a video title or a phrase" aria-label="Search YouTube" onChange={(e) => setText(e.target.value)} />
        </label>
        <button type="submit" className="btn-plain">
          Search
        </button>
        <div className="feed-picks">
          <Choice label="Sort" icon="sliders" value={query.sort ?? "views"} options={SORTS} onChange={(sort) => pick({ sort })} />
          <Choice label="Length" icon="clock" value={query.length ?? ""} options={LENGTHS} onChange={(length) => pick({ length })} />
          <Choice label="Licence" icon="check" value={query.reusable ? "1" : ""} options={RIGHTS} onChange={(v) => pick({ reusable: v === "1" })} />
        </div>
        <span className="feed-count num" role="status">
          {loading ? "Loading" : problem || !videos ? "" : `${videos.length} ${videos.length === 1 ? "video" : "videos"}`}
        </span>
      </form>
      <p className="card-note">Clip videos you have the right to use: your own, a client's, a clipping campaign's, or ones marked free to reuse. YouTube does not pay for plain reposts, so add your own hook or commentary.</p>
      {problem ? (
        <Empty icon={problem.noKey ? "search" : "x"} title={problem.noKey ? "YouTube search needs a key" : "YouTube search did not work"}>
          <p role="alert">{problem.text}</p>
          {problem.noKey ? (
            <a className="btn-plain" href={SETTINGS_HREF} onClick={linkClick(SETTINGS_HREF)}>
              Open Settings
            </a>
          ) : (
            <button
              type="button"
              className="btn-plain"
              onClick={() => {
                box.current?.focus();
                setQuery({ ...query });
              }}
            >
              <Icon name="restart" />
              Try again
            </button>
          )}
        </Empty>
      ) : loading ? (
        <div className="grid formats" aria-busy="true">
          {Array.from({ length: 8 }, (_, i) => (
            <span key={i} className="format-cover yt-cover skeleton" />
          ))}
        </div>
      ) : videos?.length ? (
        <div className="grid formats">
          {videos.map((v) => (
            <Card key={v.id} video={v} />
          ))}
        </div>
      ) : (
        <Empty icon="search" title={videos ? "Nothing found" : "Search for a video to clip"}>
          <p>{videos ? "Try other words, or set the pickers back to Any." : "Type a creator, a video title or a phrase. The most watched videos come first."}</p>
        </Empty>
      )}
    </div>
  );
}
