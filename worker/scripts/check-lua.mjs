import { readdir, readFile } from "node:fs/promises";
import luaparse from "luaparse";

const dir = new URL("../../device/", import.meta.url);
const files = (await readdir(dir)).filter((f) => f.endsWith(".lua"));
let failed = 0;
for (const file of files) {
  const text = (await readFile(new URL(file, dir), "utf8")).replace(/^\uFEFF/, "");
  try {
    luaparse.parse(text, { luaVersion: "5.3", comments: false, scope: false });
    console.log(`OK   ${file}`);
  } catch (err) {
    failed++;
    console.error(`FAIL ${file}: ${err.message}`);
  }
}
if (failed) process.exit(1);
