import { fork, type ChildProcess } from "node:child_process";
import type { Args } from "./engine.js";
export class Runner {
  private child?: ChildProcess;
  private busy = false;
  constructor(private timeout = 10000) {}
  async call(
    name: string,
    args: Args,
    signal?: AbortSignal,
  ): Promise<Record<string, unknown>> {
    if (this.busy) throw Error("Busy. Send one operation at a time.");
    if (signal?.aborted) throw Error("Cancelled");
    this.busy = true;
    try {
      const child = (this.child ??= fork(
        new URL("./child.js", import.meta.url),
        [],
        {
          stdio: ["ignore", "ignore", "ignore", "ipc"],
          execArgv: ["--max-old-space-size=128", "--wasm-max-mem-pages=2048"],
          env: {},
          windowsHide: true,
        },
      ));
      return await new Promise((resolve, reject) => {
        const cleanup = () => {
          clearTimeout(timer);
          signal?.removeEventListener("abort", abort);
          child.off("message", receive);
          child.off("error", failed);
          child.off("exit", failed);
        };
        const stop = (reason: string) => {
          cleanup();
          this.dispose();
          reject(
            Error(
              reason + ". All local databases in this session were discarded.",
            ),
          );
        };
        const failed = () => stop("Engine exited");
        const abort = () => stop("Operation cancelled");
        const timer = setTimeout(
          () => stop("Operation timed out"),
          this.timeout,
        );
        function receive(reply: {
          error?: string;
          result: Record<string, unknown>;
        }) {
          cleanup();
          if (reply.error) reject(Error(reply.error));
          else resolve(reply.result);
        }
        child.once("message", receive);
        child.once("error", failed);
        child.once("exit", failed);
        signal?.addEventListener("abort", abort, { once: true });
        child.send({ name, args }, (e) => {
          if (e && child.connected) failed();
        });
      });
    } finally {
      this.busy = false;
    }
  }
  dispose() {
    this.child?.kill();
    this.child = undefined;
  }
}
