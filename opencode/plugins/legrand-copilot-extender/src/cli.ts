import { runPortalCommand } from "./browser.ts";
import { parseGithubLogin, type CliOutcome } from "./portal.ts";

interface CliArgs {
  readonly command: "login" | "status" | "extend";
  readonly login: string;
  readonly interactive: boolean;
  readonly json: boolean;
  readonly notify: boolean;
}

function parseArgs(argv: readonly string[]): CliArgs {
  const commandArg = argv[0];
  if (commandArg !== "login" && commandArg !== "status" && commandArg !== "extend") {
    throw new Error("Usage: legrand-copilot-extender <login|status|extend> [--login <user>] [--interactive] [--json] [--no-notify]");
  }

  let login = process.env.LEGRAND_GITHUB_LOGIN ?? "hugoforestier";
  let interactive = false;
  let json = false;
  let notify = true;

  for (let i = 1; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--interactive") {
      interactive = true;
    } else if (arg === "--json") {
      json = true;
    } else if (arg === "--no-notify") {
      notify = false;
    } else if (arg === "--login") {
      const next = argv[i + 1];
      if (!next) {
        throw new Error("--login requires a value");
      }
      login = next;
      i += 1;
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }

  return { command: commandArg, login, interactive, json, notify };
}

function formatOutcome(outcome: CliOutcome): string {
  switch (outcome.kind) {
    case "extended":
      return `Extended Copilot budget from ${outcome.previousAmount} to ${outcome.newAmount} AI Credits (${Math.round(outcome.remaining)} remaining).`;
    case "not_eligible":
      return `Budget: ${Math.round(outcome.currentUsage)} / ${Math.round(outcome.amount)} AI Credits (${outcome.remaining === null ? "unknown" : Math.round(outcome.remaining)} remaining). Not eligible yet (${outcome.reason ?? "threshold"}).`;
    case "eligible_dry_run":
      return `Budget: ${Math.round(outcome.currentUsage)} / ${Math.round(outcome.amount)} AI Credits (${outcome.remaining === null ? "unknown" : Math.round(outcome.remaining)} remaining). Eligible for +6,000 extension.`;
    case "auth_required":
      return `Entra ID sign-in required (${outcome.reason}). Run: legrand-copilot-extender login`;
    case "busy":
      return "Another legrand-copilot-extender check is already running.";
    case "error":
      return `Error: ${outcome.message}`;
    default: {
      const _exhaustive: never = outcome;
      return _exhaustive;
    }
  }
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  const githubLogin = parseGithubLogin(args.login);
  const outcome = await runPortalCommand({
    mode: args.command,
    githubLogin,
    interactiveFallback: args.interactive,
    notify: args.notify,
  });

  if (args.json) {
    process.stdout.write(`${JSON.stringify(outcome)}\n`);
  } else {
    process.stdout.write(`${formatOutcome(outcome)}\n`);
  }

  if (outcome.kind === "error" || outcome.kind === "auth_required") {
    process.exitCode = 1;
  }
}

main().catch((error) => {
  const message = error instanceof Error ? error.message : String(error);
  process.stderr.write(`${message}\n`);
  process.exitCode = 1;
});
