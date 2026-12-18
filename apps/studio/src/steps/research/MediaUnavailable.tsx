/**
 * Shown where an item's media should be when a public fetch was refused or failed. It says why
 * (the server's own `media_note`, which already names the next step) and offers the way
 * forward: import a local file you are authorized to use. The file goes to this machine's
 * server and nowhere else.
 */
import { useId, useRef, useState } from "react";
import { Icon } from "../../components/Icon.tsx";
import { api, describeError } from "../../lib/api.ts";
import type { LibraryItem } from "../../lib/contract.ts";
import { emitLibrary } from "../../lib/store.ts";

export function MediaUnavailable({ item, className }: { item: LibraryItem; className?: string }) {
  const input = useRef<HTMLInputElement>(null);
  const noteId = useId();
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const note = item.media_unavailable;
  if (!note) return null;

  const pick = async (file: File | undefined) => {
    if (!file) return;
    setBusy(true);
    setProblem(null);
    try {
      await api.importMedia(item.id, file);
      // The server tells open feeds too; this covers a stream that is not connected.
      emitLibrary({ scrape_id: null, added: 0, item_id: item.id });
    } catch (err) {
      setProblem(describeError(err));
    } finally {
      setBusy(false);
      if (input.current) input.current.value = "";
    }
  };

  return (
    <div className={`media-na${className ? ` ${className}` : ""}`} role="group" aria-label="Media unavailable" aria-describedby={noteId}>
      <h4 className="media-na-title">
        <Icon name="x" />
        Media unavailable
      </h4>
      {/* The platform's refusal, in words the server wrote: text only. */}
      <p id={noteId} className="media-na-note">
        {note.message}
      </p>
      <input ref={input} type="file" hidden accept={item.media === "image" ? "image/*" : "video/*"} onChange={(e) => void pick(e.target.files?.[0])} />
      <button type="button" className="btn-plain media-na-import" disabled={busy} onClick={() => input.current?.click()}>
        <Icon name={busy ? "clock" : "upload"} className={busy ? "spin-slow" : undefined} />
        {busy ? "Importing" : "Import a local file"}
      </button>
      {problem ? (
        <p className="media-na-problem" role="alert">
          {problem}
        </p>
      ) : null}
    </div>
  );
}
