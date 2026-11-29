import { cpSync, readFileSync, readdirSync, mkdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { join } from "node:path";
const root = fileURLToPath(new URL("../../../", import.meta.url));
const dest = join(root, "packages/ts/assets");
const check = process.argv.includes("--check");
function copy(source, target) {
  for (const item of readdirSync(source, { withFileTypes: true })) {
    const from = join(source, item.name),
      to = join(target, item.name);
    if (item.isDirectory()) copy(from, to);
    else if (check) {
      if (!readFileSync(from).equals(readFileSync(to)))
        throw new Error("Stale asset: " + to);
    } else {
      mkdirSync(target, { recursive: true });
      cpSync(from, to);
    }
  }
}
copy(join(root, "gotoquill/static"), join(dest, "static"));
copy(join(root, "web"), join(dest, "web"));
