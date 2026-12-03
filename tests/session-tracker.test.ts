import { afterEach, beforeEach, expect, test } from "bun:test";
import { chmodSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";

// Sandboxed sessions share the tracker folder with the host, so any of them can plant a symlink there.
const HOOK = join(import.meta.dir, "..", "session-tracker", "hooks", "session-tracker.ts");
const SESSION = "11111111-2222-3333-4444-555555555555";

let root: string, home: string, tracker: string, project: string, victim: string;

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "session-tracker-test-")));
  home = join(root, "home");
  tracker = join(home, ".claude", "session-tracker");
  project = join(root, "project");
  victim = join(root, "victim");
  for (const dir of [tracker, project, join(root, "tmp"), join(root, "bin")]) mkdirSync(dir, { recursive: true });
  writeFileSync(join(home, ".claude", "settings.json"), JSON.stringify({ sessionTracker: { pocketbaseUrl: "http://127.0.0.1:9" } }));
  writeFileSync(victim, "precious");
  const claude = join(root, "bin", "claude");
  writeFileSync(claude, `#!/bin/sh\ncat >/dev/null\necho '{"structured_output":{"title":"T","summary":"S","topics":"t","status":"in-progress","done":[]}}'\n`);
  chmodSync(claude, 0o755);
});

afterEach(() => rmSync(root, { recursive: true, force: true }));

async function runHook(): Promise<void> {
  const transcript = join(root, "transcript.jsonl");
  writeFileSync(transcript, JSON.stringify({ type: "user", message: { content: "hello" } }) + "\n");
  const env = { ...process.env, HOME: home, TMPDIR: join(root, "tmp"), PATH: `${join(root, "bin")}:${process.env.PATH}` };
  const input = JSON.stringify({ session_id: SESSION, transcript_path: transcript, cwd: project });
  await Bun.spawn(["bun", HOOK], { env, stdin: new Blob([input]) }).exited;
  // The hook detaches its work: wait until no process has named this test's folder for half a second.
  let quiet = 0;
  for (let i = 0; i < 150 && quiet < 5; i++) {
    quiet = Bun.spawnSync(["pgrep", "-f", root]).exitCode === 0 ? 0 : quiet + 1;
    await Bun.sleep(100);
  }
  if (quiet < 5) throw new Error("the background run did not finish");
}

test("never writes through a symlink planted in the tracker folder or the project", async () => {
  for (const link of [join(tracker, "index.html"), join(tracker, "session-end.log"), join(project, "SESSION_SUMMARIES.md")]) {
    symlinkSync(victim, link);
  }
  await runHook();
  expect(readFileSync(victim, "utf8")).toBe("precious");
  expect(lstatSync(join(tracker, "index.html")).isFile()).toBe(true);
  expect(readFileSync(join(tracker, "sessions-data.js"), "utf8")).toContain(SESSION);
});

test("never loads a symlinked sessions file", async () => {
  writeFileSync(victim, 'window.SESSIONS_DATA = [{"id":"secret","status":"completed"}];\n');
  symlinkSync(victim, join(tracker, "sessions-data.js"));
  await runHook();
  expect(lstatSync(join(tracker, "sessions-data.js")).isSymbolicLink()).toBe(true);
});

test("still writes the summaries file and the log, and keeps the hook input out of the shared folder", async () => {
  await runHook();
  expect(readFileSync(join(project, "SESSION_SUMMARIES.md"), "utf8")).toContain("### T");
  expect(readFileSync(join(tracker, "session-end.log"), "utf8")).toContain("Session snapshot saved");
  expect(readdirSync(tracker).filter(name => name.endsWith(".json"))).toEqual([]);
});
