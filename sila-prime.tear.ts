// Prompt hooks prime each session at most once in a process, even when two
// prompts arrive together, and /sila forwards output.
import { mock } from "bun:test";
import { assert, choice, host, test } from "@anomaly/tear/mbt";

mock.module("@opencode/plugin", () => ({
  Plugin: { define: <T>(value: T): T => value },
}));
const silaModule = await import("./sila-prime.ts");
const plugin = silaModule.default;

type Session = "ses_1" | "ses_2";
type Act =
  | { op: "prompt"; session: Session; location: "/work" | "/other" }
  | { op: "command"; text?: string };
type Reply = { ok: boolean; text?: string; calls?: number; error?: string };
interface Snap { calls: string[]; stored: string[]; prompts: number }
interface State { likely: string[]; commands: number }

const primeHost = host<
  { store: Map<string, unknown>; hook?: any; command?: any; calls: string[][]; prompts: any[] },
  Act,
  Reply,
  Snap
>({
  async open() {
    silaModule.resetPrimed();
    const store = new Map<string, unknown>();
    const calls: string[][] = [];
    const prompts: any[] = [];
    let hook: any;
    let command: any;
    const ctx: any = {
      location: { directory: "/work" },
      storage: {
        get: async (key: string) => {
          await Promise.resolve();
          return store.get(key);
        },
        set: async (key: string, value: unknown) => {
          await Promise.resolve();
          store.set(key, value);
        },
      },
      session: {
        hook: async (_name: string, cb: any) => void (hook = cb),
        prompt: async (input: any) => void prompts.push(input),
      },
      command: { transform: (cb: any) => cb({ add: (def: any) => (command = def) }) },
      silaRunner: async (args: string[]) => {
        await Promise.resolve();
        calls.push(args);
        return { ok: true, output: args[0] === "prime" ? "BRIEFING" : `OUT:${args.join(" ")}` };
      },
    };
    await (plugin as any).setup(ctx);
    return { store, hook, command, calls, prompts };
  },
  async act(app, action) {
    if (action.op === "command") {
      try {
        await app.command.execute({ sessionID: "ses_1", prompt: { text: action.text ?? "" } });
        return { ok: true, calls: app.calls.length };
      } catch (error) {
        return { ok: false, error: String(error), calls: app.calls.length };
      }
    }
    const event: any = {
      sessionID: action.session,
      location: { directory: action.location },
      prompt: { text: "hello" },
    };
    await app.hook(event);
    return { ok: true, text: event.prompt.text, calls: app.calls.length };
  },
  observe(app) {
    return {
      calls: app.calls.map((args) => args[0]),
      stored: [...app.store.keys()].sort(),
      prompts: app.prompts.length,
    };
  },
});

export default test<Act, State, { prime: typeof primeHost }>({
  id: "sila-prime-dedupe",
  description: "one prime per session under concurrent prompts; /sila runs once per call",
  maxSteps: 10,
  concurrency: 2,
  hosts: { prime: primeHost },
  state: () => ({ likely: [], commands: 0 }),
  choices(w) {
    return [
      choice<Act>({ op: "prompt", session: "ses_1", location: "/work" }, 2),
      choice<Act>({ op: "prompt", session: "ses_2", location: "/work" }, 2),
      choice<Act>({ op: "prompt", session: "ses_1", location: "/other" }),
      choice<Act>({ op: "command" }, 2),
      choice<Act>({ op: "command", text: "status" }),
    ];
  },
  act(w, a) {
    w.hosts.prime.send(a);
  },
  reply(w, sent, reply) {
    const r = reply as Reply;
    assert(r.ok, "prime-action-ok", r.error ?? "");
    if (sent.action.op === "prompt" && sent.action.location === "/work" && !w.state.likely.includes(sent.action.session)) {
      w.state.likely.push(sent.action.session);
    }
    if (sent.action.op === "command") w.state.commands += 1;
  },
  check(w) {
    assert(
      w.snapshots.prime.calls.length === w.state.likely.length + w.state.commands,
      "one-run-per-session-and-command",
      `sessions=${w.state.likely.length}, commands=${w.state.commands}, calls=${w.snapshots.prime.calls.length}`,
    );
    assert(
      w.snapshots.prime.prompts === w.state.commands,
      "command-posts-output",
      `commands=${w.state.commands}, prompts=${w.snapshots.prime.prompts}`,
    );
    assert(
      w.snapshots.prime.stored.length === w.state.likely.length,
      "one-stored-mark-per-session",
      `sessions=${w.state.likely.length}, marks=${w.snapshots.prime.stored.length}`,
    );
  },
});
