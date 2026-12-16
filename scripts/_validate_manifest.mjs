// Runs the REAL viewer validator (portals/cgm/js/vizdata.js) on a manifest read from stdin. Prints "ok" or the first problem; warnings go to stderr.
import { validateManifestV2 } from "../portals/cgm/js/vizdata.js";

let txt = "";
for await (const c of process.stdin) txt += c;
try {
  validateManifestV2(JSON.parse(txt));
  console.log("ok");
} catch (e) {
  console.log(String(e.message || e));
  process.exit(1);
}
