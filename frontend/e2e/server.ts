import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import path from "node:path";

export const ROOT = path.resolve(process.cwd(), "..");
const BACKEND = path.join(ROOT, "backend");
const DIST = path.join(ROOT, "frontend", "dist");

let python: string | undefined;

function pythonExecutable() {
  if (!python) {
    const r = spawnSync("uv", ["run", "--locked", "python", "-c", "import sys; print(sys.executable)"],
      { cwd: BACKEND, encoding: "utf-8" });
    if (r.status !== 0) throw new Error(`backend environment: ${r.error ?? r.stderr}`);
    python = r.stdout.trim();
  }
  return python;
}

export interface Server { url: string; proc: ChildProcess; dataDir: string; port: number }

export async function startServer(dataDir: string, port: number): Promise<Server> {
  // 測試一律離線、確定性：即使開發者自己的 shell 設了 PAPERREAD_CLOUD_REPO，e2e 也不該連真的 GitHub。
  const { PAPERREAD_CLOUD_REPO: _unused1, PAPERREAD_CLOUD_BRANCH: _unused2, ...env } = process.env;
  const proc = spawn(pythonExecutable(), ["-m", "app.cli", "serve", "--port", String(port),
    "--data-dir", dataDir, "--llm", "fake", "--static", DIST],
    { cwd: BACKEND, stdio: ["ignore", "pipe", "pipe"], env });
  let log = "";
  proc.stdout!.on("data", (d) => { log += d; });
  proc.stderr!.on("data", (d) => { log += d; });
  const url = `http://127.0.0.1:${port}`;
  let spawnError: Error | undefined;
  proc.once("error", (err) => { spawnError = err; });
  for (let i = 0; i < 200; i++) {
    if (spawnError) throw spawnError;
    try {
      const r = await fetch(`${url}/api/health`);
      if (r.ok) {
        const health = await r.json();
        if (health.data_dir === dataDir && health.provider === "fake") return { url, proc, dataDir, port };
      }
    } catch { /* not yet */ }
    if (proc.exitCode !== null) throw new Error(`server exited: ${log}`);
    await new Promise((r) => setTimeout(r, 100));
  }
  proc.kill();
  throw new Error(`server did not start: ${log}`);
}

export async function stopServer(s: Server) {
  if (s.proc.exitCode !== null) return;
  const done = new Promise((r) => s.proc.once("exit", r));
  s.proc.kill("SIGTERM");
  await done;
}

export function cli(...args: string[]): string {
  const r = spawnSync(pythonExecutable(), ["-m", "app.cli", ...args], { cwd: BACKEND, encoding: "utf-8" });
  if (r.status !== 0) throw new Error(`cli ${args.join(" ")} failed: ${r.stderr}`);
  return r.stdout;
}
