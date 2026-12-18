import { execFile } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { Plugin } from "@opencode/plugin";
import {
  CliOutcomeSchema,
  isQuotaFailure,
  parsePluginConfig,
  type CliOutcome,
  type PluginConfig,
} from "./portal.ts";

const execFileAsync = promisify(execFile);

const CLI_SCRIPT_PATH = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "cli.ts",
);

async function invokeExtenderCli(input: {
  readonly config: PluginConfig;
  readonly interactive: boolean;
}): Promise<CliOutcome> {
  const args = [
    CLI_SCRIPT_PATH,
    "extend",
    "--login",
    input.config.githubLogin,
    "--json",
  ];
  if (input.interactive) {
    args.push("--interactive");
  }
  try {
    const { stdout } = await execFileAsync("node", args, {
      timeout: input.interactive ? 330_000 : 60_000,
    });
    const lastLine = stdout.trim().split("\n").at(-1) ?? "";
    return CliOutcomeSchema.parse(JSON.parse(lastLine));
  } catch (error) {
    if (
      typeof error === "object" &&
      error !== null &&
      "stdout" in error &&
      typeof error.stdout === "string"
    ) {
      const lastLine = error.stdout.trim().split("\n").at(-1) ?? "";
      const parsed = CliOutcomeSchema.safeParse(safeJsonParse(lastLine));
      if (parsed.success) {
        return parsed.data;
      }
    }
    const message = error instanceof Error ? error.message : String(error);
    return { kind: "error", message };
  }
}

function safeJsonParse(value: string): unknown {
  try {
    return JSON.parse(value);
  } catch {
    return null;
  }
}

export default Plugin.define({
  id: "legrand.copilot-extender",
  async setup(ctx) {
    const config = parsePluginConfig(ctx.options);
    if (!config.enabled) {
      return;
    }

    let inFlight: Promise<CliOutcome> | null = null;
    let lastAttemptAt = 0;

    const triggerCheck = (input: {
      readonly interactive: boolean;
      readonly force: boolean;
    }): Promise<CliOutcome | null> => {
      if (inFlight) {
        return inFlight;
      }
      const now = Date.now();
      if (!input.force && now - lastAttemptAt < config.triggerCooldownMs) {
        return Promise.resolve(null);
      }
      lastAttemptAt = now;
      const run = invokeExtenderCli({
        config,
        interactive: input.interactive,
      }).finally(() => {
        inFlight = null;
      });
      inFlight = run;
      return run;
    };

    const retryRegistration = await ctx.session.hook(
      "retry",
      async (event) => {
        if (
          !isQuotaFailure({
            status: event.error.status,
            type: event.error.type,
            message: event.error.message,
            responseBody: event.error.response?.body,
          })
        ) {
          return;
        }
        const outcome = await triggerCheck({
          interactive: config.interactiveOnQuotaError,
          force: event.attempt === 1,
        });
        if (outcome?.kind === "extended") {
          event.decision = { retry: true, delay: 5_000 };
        }
      },
      { providerID: "github-copilot" },
    );

    return async () => {
      await retryRegistration.dispose();
    };
  },
});
