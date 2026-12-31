import { Worker } from "node:worker_threads";
import { join } from "node:path";
import type { Args } from "./engine.js";
export class EditorRunner {
  private worker?: Worker;
  private queue = Promise.resolve();
  private closed = false;
  constructor(private onReset: () => void = () => {}) {}
  call<T>(name: string, args: Args): Promise<T> {
    const task = this.queue.then(() => this.run<T>(name, args));
    this.queue = task.then(
      () => {},
      () => {},
    );
    return task;
  }
  private run<T>(name: string, args: Args): Promise<T> {
    return new Promise((resolve, reject) => {
      if (this.closed) throw Error("Extension stopped");
      if (Object.values(args).some((s) => s.length > 128000))
        throw Error("Limit of 128,000 characters per SQL input");
      const worker = (this.worker ??= new Worker(
        join(__dirname, "worker.cjs"),
        { resourceLimits: { maxOldGenerationSizeMb: 192 } },
      ));
      const cleanup = () => {
        clearTimeout(timer);
        worker.off("message", receive);
        worker.off("error", fail);
        worker.off("exit", fail);
      };
      const fail = () => {
        cleanup();
        void worker.terminate();
        this.worker = undefined;
        this.onReset();
        reject(
          Error("SQL worker stopped or timed out. Worker state was discarded."),
        );
      };
      const timer = setTimeout(fail, 10000);
      function receive({ error, result }: { error?: string; result: T }) {
        cleanup();
        if (error) reject(Error(error));
        else resolve(result);
      }
      worker.once("message", receive);
      worker.once("error", fail);
      worker.once("exit", fail);
      worker.postMessage({ name, args });
    });
  }
  dispose() {
    this.closed = true;
    void this.worker?.terminate();
  }
}
