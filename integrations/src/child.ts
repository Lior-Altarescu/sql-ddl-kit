import { respond, type Args } from "./engine.js";
import { Session } from "./session.js";
const session = new Session();
process.on("message", ({ name, args }: { name: string; args: Args }) =>
  process.send?.(respond(session, name, args)),
);
process.once("disconnect", () => {
  session.dispose();
  process.exit(0);
});
