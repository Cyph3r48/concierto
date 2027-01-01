/**
 * `clip-find`: listen to one long imported video and name the moments worth a short clip each (`packages/editor`, `moments`).
 *
 * It cuts nothing. The user ticks the moments they want, and each becomes an `edit-run` on the same footage with that `range`.
 * Like an edit, `simulate` (the default) calls no model: it still listens, then picks by position.
 */
import { mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { type ClipFindResult, type ClipLength, JOB_KIND_CLIP_FIND, MAESTRO_LIVE_ESTIMATE_USD, YOUTUBE_ID_RE } from "../../../../apps/studio/src/lib/contract.ts";
import { liveSpeech } from "../../../../packages/editor/setup/speech-fetch.ts";
import { JobFailure, type JobKind } from "../jobs.ts";
import { billingOf, editorEnv, type EditServices, FOOTAGE_ID_RE, footageFile, jobFolder, lengthArgs, liveProblem, MAX_BRIEF, parseLength, parseTitle, runEditorCli } from "./edit-run.ts";
import { onlyFields } from "./generation.ts";

export interface ClipFindInput {
  footage: string;
  /** What to look for, in the user's words. Empty: the best moments of any kind. */
  brief: string;
  simulate: boolean;
  approved_usd: number | null;
  /** A name for the lists. */
  title: string | null;
  /** The YouTube video the footage is of, for the credit. Never fetched. */
  youtube: string | null;
  /** How long the finished clips should be. Null: any length. */
  length: ClipLength | null;
}

/** Listening is nearly all of the time a search takes. */
const LISTEN_SHARE = 0.9;

export function createClipFindKind(services: EditServices): JobKind<ClipFindInput> {
  const env = () => services.env?.() ?? process.env;
  const speech = services.speech ?? liveSpeech;
  const moments = services.moments ?? runEditorCli;
  return {
    kind: JOB_KIND_CLIP_FIND,
    step: null,
    lane: "maestro",

    parse(input) {
      onlyFields(input, ["footage", "brief", "simulate", "approved_usd", "title", "youtube", "length"]);
      const { footage, approved_usd: approved = null } = input;
      if (typeof footage !== "string" || !FOOTAGE_ID_RE.test(footage)) throw new Error("footage must be an id from POST /api/maestro/footage");
      const brief = input.brief ?? "";
      if (typeof brief !== "string" || brief.length > MAX_BRIEF || brief.includes("\0")) throw new Error(`brief must be plain text of at most ${MAX_BRIEF} characters`);
      if (input.simulate !== undefined && typeof input.simulate !== "boolean") throw new Error("simulate must be true or false");
      const simulate = input.simulate !== false;
      if (approved !== null && (typeof approved !== "number" || !Number.isFinite(approved) || approved < 0)) throw new Error("approved_usd must be a non-negative number");
      if (!simulate && billingOf(env()) === "per-call" && !(approved !== null && approved >= MAESTRO_LIVE_ESTIMATE_USD)) {
        throw new Error(`A live search calls a paid model and is estimated at up to $${MAESTRO_LIVE_ESTIMATE_USD.toFixed(2)}. Send approved_usd of at least that to approve it, or run it with simulate.`);
      }
      const youtube = input.youtube ?? null;
      if (youtube !== null && (typeof youtube !== "string" || !YOUTUBE_ID_RE.test(youtube))) throw new Error("youtube must be a YouTube video id");
      return { footage, brief: brief.trim(), simulate, approved_usd: approved, title: parseTitle(input.title), youtube, length: parseLength(input.length) };
    },

    quote(input) {
      const usd = !input.simulate && billingOf(env()) === "per-call" ? MAESTRO_LIVE_ESTIMATE_USD : 0;
      return { estimate_usd: usd, breakdown: [{ label: usd ? "One question per half hour of video, rough ceiling" : "No per-call charge", usd }] };
    },

    async run({ input, job, signal, progress }) {
      const source = footageFile(services.editsDir, input.footage);
      if (!input.simulate) {
        const problem = await liveProblem(env());
        if (problem) throw new JobFailure(`The search cannot start. ${problem}`, true);
      }
      const missing = await speech.problem(editorEnv(false, env()));
      if (missing) throw new JobFailure(`The search cannot start. ${missing}`, true);

      const dir = jobFolder(services.editsDir, job.id);
      mkdirSync(dir, { recursive: true });
      const out = join(dir, "moments.json");
      progress(0.01, "Listening to the video");
      await moments(["moments", source, "--out", out, `--brief=${input.brief}`, ...lengthArgs(input.length), ...(input.simulate ? ["--simulate"] : [])], {
        cwd: dir,
        env: editorEnv(input.simulate, env()),
        signal,
        onLine(line) {
          const share = Number(/^progress ([\d.]+)$/.exec(line)?.[1] ?? Number.NaN);
          if (share >= 1) progress(LISTEN_SHARE, "Picking the best moments");
          else if (share > 0) progress(share * LISTEN_SHARE, `Listening to the video: ${Math.round(share * 100)}%`);
        },
      });
      const result: ClipFindResult = { moments: (JSON.parse(readFileSync(out, "utf8")) as ClipFindResult).moments, simulated: input.simulate };
      return { result, cost_usd: 0 };
    },
  };
}
