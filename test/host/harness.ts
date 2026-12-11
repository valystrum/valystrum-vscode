/** A small test runner for the extension host: sequential, with a clear report. (The host has no test framework of its own.) */
interface Case { name: string; fn: () => Promise<void> | void }
const cases: Case[] = [];

export const test = (name: string, fn: Case["fn"]) => { cases.push({ name, fn }); };

export async function runAll(): Promise<void> {
  const failed: string[] = [];
  for (const c of cases) {
    const t0 = Date.now();
    try {
      await c.fn();
      console.log(`  ok   ${c.name} (${Date.now() - t0} ms)`);
    } catch (e) {
      failed.push(c.name);
      console.log(`  FAIL ${c.name}\n       ${(e as Error).stack?.split("\n").slice(0, 6).join("\n       ")}`);
    }
  }
  console.log(`\n${cases.length - failed.length} passed, ${failed.length} failed`);
  if (failed.length) throw new Error(`${failed.length} extension host test(s) failed:\n${failed.join("\n")}`);
}

export async function waitFor<T>(what: string, read: () => T | undefined | false | Promise<T | undefined | false>, ms = 8000): Promise<T> {
  const end = Date.now() + ms;
  for (;;) {
    const v = await read();
    if (v) return v;
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 50));
  }
}
