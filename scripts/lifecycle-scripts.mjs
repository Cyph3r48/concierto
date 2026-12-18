// Lists every installed package that declares an install-time lifecycle script, so a reviewer
// sees what `bun install` would run if it were allowed to. Run after `bun install --ignore-scripts`.
// usage: node scripts/lifecycle-scripts.mjs <dir-with-node_modules> [...]
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

const HOOKS = ["preinstall", "install", "postinstall", "prepare"];

function* packages(dir) {
  for (const name of readdirSync(dir)) {
    if (name.startsWith(".")) continue;
    const path = join(dir, name);
    if (name.startsWith("@")) yield* packages(path);
    else if (existsSync(join(path, "package.json"))) yield path;
  }
}

let found = 0;
for (const root of process.argv.slice(2)) {
  const modules = join(root, "node_modules");
  if (!existsSync(modules)) {
    console.error(`${root}: no node_modules (install first)`);
    process.exitCode = 1;
    continue;
  }
  for (const path of packages(modules)) {
    const pkg = JSON.parse(readFileSync(join(path, "package.json"), "utf8"));
    const hooks = HOOKS.filter((h) => pkg.scripts?.[h]);
    if (!hooks.length && !existsSync(join(path, "binding.gyp"))) continue;
    found++;
    console.log(`${root}: ${pkg.name}@${pkg.version}  ${hooks.map((h) => `${h}: ${pkg.scripts[h]}`).join(" | ") || "binding.gyp (native build)"}`);
  }
}
console.log(`${found} package(s) with install-time scripts. None of them ran: Studio installs with --ignore-scripts.`);
