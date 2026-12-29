/**
 * The closing text: a website or shop name drawn near the top until the video ends. Saved like
 * the caption settings (on blur or Enter) and shown in the preview at once.
 */
import { useEffect, useRef, useState } from "react";
import { useStudio } from "../../app/studio.tsx";
import { Icon } from "../../components/Icon.tsx";
import { type Edit, END_TEXT_DEFAULT_SECONDS, END_TEXT_MAX_CHARS, END_TEXT_MAX_SECONDS, type MontageState } from "../../lib/contract.ts";

const LASTS: ReadonlyArray<[number, string]> = [
  [3, "Last 3 seconds"],
  [5, "Last 5 seconds"],
  [8, "Last 8 seconds"],
  [END_TEXT_MAX_SECONDS, "Whole video"],
];

export function EndingPanel({ edit, template }: { edit: Edit; template: MontageState["overlay"]["template"] | null }) {
  const { updateEdit, holdEditing } = useStudio();
  const saved = edit.end_text;
  const [text, setText] = useState(saved?.text ?? "");
  const [detail, setDetail] = useState(saved?.detail ?? "");
  const [seconds, setSeconds] = useState(saved?.seconds ?? END_TEXT_DEFAULT_SECONDS);
  const release = useRef<(() => void) | null>(null);
  useEffect(() => setText(saved?.text ?? ""), [saved?.text]);
  useEffect(() => setDetail(saved?.detail ?? ""), [saved?.detail]);
  useEffect(() => setSeconds(saved?.seconds ?? END_TEXT_DEFAULT_SECONDS), [saved?.seconds]);
  useEffect(() => () => release.current?.(), []);
  const own = template === "project";

  const save = (next: { seconds?: number } = {}) => {
    const patch = { text: text.trim(), detail: detail.trim(), seconds, ...next };
    // Nothing to keep or remove yet: the second line waits for a main line.
    if (!patch.text && !saved) return;
    if (patch.text === saved?.text && patch.detail === saved.detail && patch.seconds === saved.seconds) return;
    void updateEdit({ end_text: patch });
  };

  const line = (label: string, value: string, set: (v: string) => void) => (
    <label className="field">
      <span className="field-label">
        {label} <span className="num">({value.length}/{END_TEXT_MAX_CHARS})</span>
      </span>
      <input
        className="input"
        value={value}
        maxLength={END_TEXT_MAX_CHARS}
        disabled={own}
        onChange={(e) => set(e.target.value)}
        onFocus={() => {
          release.current?.();
          release.current = holdEditing();
        }}
        onBlur={() => {
          release.current?.();
          release.current = null;
          save();
        }}
        onKeyDown={(e) => {
          if (e.key === "Enter") e.currentTarget.blur();
        }}
      />
    </label>
  );

  return (
    <div className="cap">
      {own ? (
        <p className="cap-note">
          This project has its own overlay file (<span className="mono">{edit.overlay.file}</span>), which draws its own text. Change the closing text there.
        </p>
      ) : (
        <p className="cap-note">A website or shop name near the top until the video ends. It shows in the final cut after the next build.</p>
      )}
      {line("Main line", text, setText)}
      {line("Second line (optional)", detail, setDetail)}
      <label className="field">
        <span className="field-label">Shown for the</span>
        <select className="select" value={seconds} disabled={own} onChange={(e) => {
          const next = Number(e.target.value);
          setSeconds(next);
          save({ seconds: next });
        }}>
          {LASTS.some(([n]) => n === seconds) ? null : <option value={seconds}>Last {seconds} seconds</option>}
          {LASTS.map(([n, label]) => (
            <option key={n} value={n}>
              {label}
            </option>
          ))}
        </select>
      </label>
      {saved ? (
        <div>
          <button
            type="button"
            className="btn-ghost"
            onClick={() => {
              setText("");
              setDetail("");
              void updateEdit({ end_text: { text: "" } }, "End text removed");
            }}
          >
            <Icon name="trash" />
            Remove
          </button>
        </div>
      ) : null}
    </div>
  );
}
