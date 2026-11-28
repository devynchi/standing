import { pathToFileURL } from "node:url";
import { SimFailureError, runSimulation } from "./sim.js";

export { Mulberry32Prng, createPrng } from "./prng.js";
export {
  SimFailureError,
  runSimulation,
  type SimActionLogEntry,
  type SimConfig,
  type SimMetrics,
  type SimStateSnapshot,
} from "./sim.js";

function parseEnvInt(name: string, fallback: number): number {
  const raw = process.env[name];
  if (raw === undefined || raw.trim().length === 0) {
    return fallback;
  }
  const parsed = Number.parseInt(raw, 10);
  if (!Number.isInteger(parsed)) {
    throw new Error(`Invalid integer for ${name}: ${raw}`);
  }
  return parsed;
}

async function main(): Promise<void> {
  const seed = parseEnvInt("SIM_SEED", 1337);
  const steps = parseEnvInt("SIM_STEPS", 10_000);
  const actors = parseEnvInt("SIM_ACTORS", 50);

  try {
    const metrics = await runSimulation({ seed, steps, actors });
    process.stdout.write(JSON.stringify(metrics, null, 2) + "\n");
  } catch (err: unknown) {
    if (err instanceof SimFailureError) {
      const payload = {
        error: err.message,
        SIM_SEED: err.seed,
        failingStep: err.step,
        invariant: err.invariantName,
        snapshot: err.snapshot,
        actionLog: err.actionLog,
      };
      process.stderr.write(JSON.stringify(payload, null, 2) + "\n");
    } else {
      process.stderr.write(
        JSON.stringify(
          {
            error: err instanceof Error ? err.message : String(err),
            SIM_SEED: seed,
          },
          null,
          2
        ) + "\n"
      );
    }
    process.exit(1);
  }
}

const isEntrypoint =
  process.argv[1] !== undefined &&
  import.meta.url === pathToFileURL(process.argv[1]).href;

if (isEntrypoint) {
  void main();
}
