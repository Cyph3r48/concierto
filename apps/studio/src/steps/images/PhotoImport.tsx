/** Add your own photos of a product or prop: each becomes a version that can be locked as the hero. */
import { useRef, useState } from "react";
import { useStudio } from "../../app/studio.tsx";
import { Icon } from "../../components/Icon.tsx";

export function PhotoImport({ projectKey, assetId }: { projectKey: string; assetId: string }) {
  const { importPhoto } = useStudio();
  const input = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);

  const add = async (files: File[]) => {
    setBusy(true);
    for (const photo of files) await importPhoto(projectKey, assetId, photo);
    setBusy(false);
    if (input.current) input.current.value = "";
  };

  return (
    <>
      <input ref={input} type="file" hidden multiple accept="image/jpeg,image/png,image/webp" aria-label={`Photos of ${assetId}`} onChange={(e) => void add([...(e.target.files ?? [])])} />
      <button type="button" className="btn-plain" disabled={busy} onClick={() => input.current?.click()} title="Free. The copy kept here has its location and camera details removed.">
        <Icon name={busy ? "clock" : "upload"} className={busy ? "spin-slow" : undefined} />
        {busy ? "Adding" : "Add your photos"}
      </button>
    </>
  );
}
