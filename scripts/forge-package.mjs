import { cpSync, mkdirSync, mkdtempSync } from "node:fs";
import { resolve } from "node:path";

// Forge webpack resolves explicit NodeNext .js imports only after TypeScript emits them.
export function stage() {
  mkdirSync(".forge", {recursive: true});
  const dir = mkdtempSync(resolve(".forge/build-"));
  for (const file of ["manifest.yml", "package.json", "package-lock.json", "ui/dist"]) {
    cpSync(file, resolve(dir, file), {recursive:true});
  }
  cpSync("dist", resolve(dir, "src"), {recursive:true});
  return dir;
}

if (import.meta.main) console.log(stage());
