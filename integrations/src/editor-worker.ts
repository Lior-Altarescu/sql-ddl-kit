import { parentPort } from "node:worker_threads";
import { respond, type Args } from "./engine.js";
import { Session } from "./session.js";
import { catalog, validate, target } from "./schema.js";
const session = new Session();
parentPort!.on("message", ({ name, args }: { name: string; args: Args }) => {
  if (name === "live") {
    try {
      const t = target(args.dialect, args.version);
      const report = validate(args.schema, t);
      const tables = report.valid === false ? [] : catalog(args.schema, t);
      parentPort!.postMessage({ result: { ...report, tables } });
    } catch (e) {
      parentPort!.postMessage({ error: String(e) });
    }
  } else parentPort!.postMessage(respond(session, name, args));
});
