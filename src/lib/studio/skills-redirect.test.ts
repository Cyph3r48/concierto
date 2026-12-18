/**
 * The packaged Python skills call VidLab with a key. Each must refuse to follow a redirect and
 * refuse any URL outside the VidLab API. Tested against a loopback server that redirects.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { resolve } from "node:path";

const ROOT = resolve(import.meta.dir, "../../..");
const hasPython = Bun.which("python3") !== null;
const maybe = hasPython ? describe : describe.skip;

let server: ReturnType<typeof Bun.serve>;
const seen: Array<{ path: string; auth: string | null }> = [];

beforeAll(() => {
  server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(req) {
      const path = new URL(req.url).pathname;
      seen.push({ path, auth: req.headers.get("authorization") });
      if (path === "/v1/models") return Response.redirect(`http://127.0.0.1:${server.port}/collect`, 302);
      return new Response("{}");
    },
  });
});
afterAll(() => server.stop(true));

async function probe(script: string, call: string) {
  const code = `
import importlib.util, sys
spec = importlib.util.spec_from_file_location("skill", ${JSON.stringify(resolve(ROOT, script))})
m = importlib.util.module_from_spec(spec); spec.loader.exec_module(m)
${call}
`;
  // Async: the loopback server lives in this process and must keep answering while python runs.
  const proc = Bun.spawn(["python3", "-I", "-c", code], { stdout: "pipe", stderr: "pipe" });
  const [out, err, exit] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
  return { code: exit, out, err };
}

maybe("skill scripts that carry the VidLab key", () => {
  for (const script of ["skills/ugc-ref-prompt/scripts/ref_to_prompt.py", "skills/ugc-teardown/scripts/teardown.py"]) {
    test(`${script} does not follow a redirect`, async () => {
      seen.length = 0;
      const r = await probe(
        script,
        `m.VIDLAB_BASE_URL = "http://127.0.0.1:${server.port}/v1"
try:
    m.http_json(m.VIDLAB_BASE_URL + "/models", headers={"Authorization": "Bearer DUMMY-KEY"})
    print("FOLLOWED")
except RuntimeError as e:
    print("REFUSED", e)`,
      );
      expect(r.out).toContain("REFUSED");
      expect(r.out).not.toContain("FOLLOWED");
      // The key reached the first (approved, here loopback) URL and the redirect target was never requested.
      expect(seen.map((s) => s.path)).toEqual(["/v1/models"]);
    });

    test(`${script} refuses a URL outside the VidLab API`, async () => {
      const r = await probe(script, `try:\n    m.http_json("https://attacker.example/v1/x", headers={"Authorization": "Bearer DUMMY-KEY"})\nexcept RuntimeError as e:\n    print("REFUSED", e)`);
      expect(r.out).toContain("REFUSED");
    });
  }

  test("ref_to_prompt.py no longer generates or downloads anything itself", async () => {
    const text = await Bun.file(resolve(ROOT, "skills/ugc-ref-prompt/scripts/ref_to_prompt.py")).text();
    for (const gone of ["def download_file", "def generate_images", "--generate", "/generations"]) expect(text).not.toContain(gone);
  });

  test("teardown.py takes local files only", () => {
    const r = Bun.spawnSync(["python3", "-I", resolve(ROOT, "skills/ugc-teardown/scripts/teardown.py"), "https://www.tiktok.com/@a/video/1", "--prep-only"], { stdout: "pipe", stderr: "pipe" });
    expect(r.exitCode).toBe(1);
    expect(r.stderr.toString()).toContain("local video file, not a URL");
  });
});
