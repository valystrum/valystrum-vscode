import { runAll } from "./harness.ts";
import "./suite.ts";

export async function run(): Promise<void> {
  await runAll();
}
