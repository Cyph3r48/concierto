/**
 * Mutation check for the bundle importer: break the validator on purpose, one rule at a time,
 * and confirm the bundle tests notice. A mutant that survives means a rule has no test.
 *
 *   bun run scripts/mutation-check.ts
 *
 * Each mutant is a list of exact text replacements. The source is restored after every run.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";

const SRC = resolve(import.meta.dir, "../packages/bundle/src");
type Edit = [file: string, find: string, replace: string];
interface Mutant {
  name: string;
  edits: Edit[];
}

const noSymlinkInWalk: Edit = ["paths.ts", 'walk.problems.push({ code: "symlink", at, message: "a symbolic link is not allowed anywhere in a bundle" });', ""];
const noSymlinkInOpen: Edit = ["paths.ts", 'if (st.isSymbolicLink()) throw new Fail("symlink", `${rel}: passes through a symbolic link`);', ""];

const MUTANTS: Mutant[] = [
  // containment: the text of a path
  { name: "paths: absolute paths accepted", edits: [["paths.ts", 'if (p.startsWith("/") || /^[A-Za-z]:/.test(p) || p.startsWith("~")) return { code: "escape", reason: "is absolute" };', ""]] },
  { name: "paths: '..' segments accepted", edits: [["paths.ts", 'if (segments.some((s) => s === "..")) return { code: "escape", reason: "contains a \'..\' segment" };', ""], ["paths.ts", "if (!SEGMENT.test(s))", "if (false)"]] },
  { name: "paths: backslashes accepted", edits: [["paths.ts", 'if (p.includes("\\\\")) return { code: "escape", reason: "contains a backslash" };', ""]] },
  { name: "paths: ASCII allowlist off (Unicode look-alikes accepted)", edits: [["paths.ts", "if (!SEGMENT.test(s))", "if (false)"]] },
  { name: "paths: case/Unicode folding off", edits: [["paths.ts", "export const foldKey = (p: string) => p.normalize(\"NFKC\").toLowerCase();", "export const foldKey = (p: string) => p;"]] },
  { name: "paths: path check skipped entirely", edits: [["paths.ts", 'if (typeof p !== "string" || p === "") return', "return null; if (typeof p !== \"string\" || p === \"\") return"]] },
  // containment: the folder on disk
  { name: "disk: symlinks accepted (walk and open)", edits: [noSymlinkInWalk, noSymlinkInOpen] },
  { name: "disk: real path may leave the root", edits: [["paths.ts", "if (real !== realRoot && !real.startsWith(realRoot + sep))", "if (false)"], noSymlinkInWalk, noSymlinkInOpen] },
  { name: "disk: hard links accepted (walk and open)", edits: [["paths.ts", 'if (st.nlink > 1) walk.problems.push({ code: "hardlink", at, message: `a hard link (link count ${st.nlink}) is not allowed` });', ""], ["paths.ts", 'if (st.nlink > 1) throw new Fail("hardlink", `${rel}: a hard link is not allowed`);', ""]] },
  { name: "disk: FIFOs and devices accepted (walk and open)", edits: [["paths.ts", 'walk.problems.push({ code: "special_file", at, message: "a device file, FIFO or socket is not allowed" });', ""], ["paths.ts", 'if (last && !st.isFile()) throw new Fail("special_file", `${rel}: not a regular file`);', ""], ["paths.ts", 'if (!st.isFile()) throw new Fail("special_file", `${rel}: not a regular file`);', ""]] },
  { name: "disk: entry-count cap off", edits: [["paths.ts", "if (++entries > limits.maxFiles)", "if (++entries < 0)"]] },
  { name: "disk: total-size cap off", edits: [["paths.ts", "if (walk.total > limits.maxTotalBytes)", "if (false)"]] },
  { name: "disk: per-file cap off", edits: [["paths.ts", "if (st.size > maxBytes)", "if (false)"]] },
  // bounds, ordering, times
  { name: "bounds: srcOut past asset duration accepted", edits: [["manifest.ts", "else if (srcOut > asset.duration)", "else if (false)"]] },
  { name: "bounds: srcOut <= srcIn accepted", edits: [["manifest.ts", "if (srcOut <= srcIn)", "if (false)"]] },
  { name: "bounds: fades longer than the item accepted", edits: [["manifest.ts", "if ((fadeIn ?? 0) + (fadeOut ?? 0) > length && length > 0)", "if (false)"]] },
  { name: "bounds: cues past the timeline accepted", edits: [["manifest.ts", "if (end > timelineEnd + grace)", "if (false)"]] },
  { name: "order: overlapping or unsorted items accepted", edits: [["manifest.ts", "if (place < prevEnd)", "if (false)"]] },
  { name: "order: overlapping cues accepted", edits: [["manifest.ts", "if (start < prevCueEnd)", "if (false)"]] },
  { name: "times: fractional microseconds accepted", edits: [["manifest.ts", "if (typeof v === \"number\" && Number.isFinite(v) && !Number.isInteger(v)) return", "if (false) return"], ["manifest.ts", "if (!Number.isInteger(v)) return", "if (false) return"]] },
  { name: "times: range check off", edits: [["manifest.ts", "if (v < min || v > max) return this.err(\"out_of_range\", at, `must be between ${min} and ${max}, got ${v}`);\n    return v;\n  }\n\n  micros", "return v;\n  }\n\n  micros"]] },
  { name: "schema: version not checked", edits: [["manifest.ts", "if (raw.schema !== SCHEMA)", "if (false)"]] },
  { name: "schema: missing timebase accepted", edits: [["manifest.ts", 'if (raw.timebase === undefined) r.err("timebase"', 'if (false) r.err("timebase"'], ["manifest.ts", 'else if (raw.timebase !== "us")', "else if (raw.timebase !== undefined && raw.timebase !== \"us\")"]] },
  { name: "schema: wrong timebase accepted", edits: [["manifest.ts", 'else if (raw.timebase !== "us")', "else if (false)"]] },
  { name: "refs: duplicate asset id accepted", edits: [["manifest.ts", "if (id !== undefined && byId.has(id)) r.err(", "if (false) r.err("]] },
  { name: "refs: unknown asset accepted", edits: [["manifest.ts", "if (!asset) {", "if (false) {"]] },
  { name: "refs: path collisions accepted", edits: [["manifest.ts", "if (other) r.err(", "if (false) r.err("]] },
  // content
  { name: "media: kind of the bytes not compared", edits: [["validate.ts", "if (!found || found.kind !== want.kind ||", "if (!found ||"]] },
  { name: "media: magic bytes not checked", edits: [["validate.ts", "if (!found || found.kind !== want.kind || (want.container && found.container !== want.container))", "if (false)"]] },
  { name: "checksum: sha256 not compared", edits: [["validate.ts", "sha256Of(file.fd) !== sha", "false"]] },
  { name: "captions: SRT not compared with the cues", edits: [["validate.ts", "if (Math.abs(start - cue.start) > 1000 || Math.abs(end - cue.end) > 1000 || body !== cue.text)", "if (false)"]] },
];

function run(): { code: number; failed: number } {
  const p = Bun.spawnSync(["bun", "test", "packages/bundle"], { cwd: resolve(SRC, "../../.."), stdout: "pipe", stderr: "pipe" });
  const out = `${p.stdout}${p.stderr}`;
  return { code: p.exitCode ?? 1, failed: Number(/(\d+) fail/.exec(out)?.[1] ?? 0) };
}

const originals = new Map<string, string>();
const read = (f: string) => originals.get(f) ?? (originals.set(f, readFileSync(resolve(SRC, f), "utf8")), originals.get(f)!);
const restore = () => {
  for (const [f, text] of originals) writeFileSync(resolve(SRC, f), text);
};
process.on("SIGINT", () => (restore(), process.exit(130)));

const baseline = run();
if (baseline.code !== 0) {
  console.error("The bundle tests fail before any mutation; fix them first.");
  process.exit(2);
}

let survivors = 0;
try {
  for (const m of MUTANTS) {
    const texts = new Map<string, string>();
    for (const [file, find, replace] of m.edits) {
      const text = texts.get(file) ?? read(file);
      if (text.split(find).length !== 2) throw new Error(`mutant "${m.name}": text to replace not found exactly once in ${file}: ${find.slice(0, 70)}`);
      texts.set(file, text.replace(find, () => replace));
    }
    for (const [file, text] of texts) writeFileSync(resolve(SRC, file), text);
    const result = run();
    restore();
    const killed = result.code !== 0;
    if (!killed) survivors++;
    console.log(`${killed ? "KILLED  " : "SURVIVED"}  ${m.name}${killed ? `  (${result.failed} tests failed)` : ""}`);
  }
} finally {
  restore();
}
console.log(`\n${MUTANTS.length - survivors} of ${MUTANTS.length} mutants killed`);
process.exit(survivors ? 1 : 0);
