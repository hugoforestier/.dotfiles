import { execFile } from "node:child_process";
import { constants as fsConstants } from "node:fs";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { chromium, type BrowserContext, type Page } from "playwright-core";
import { z } from "zod";
import {
  AuthMeSchema,
  BudgetResponseSchema,
  ExtensionResponseSchema,
  decideExtensionAction,
  formatBarText,
  parsePortalOrigin,
  type CachedBudget,
  type CliOutcome,
  type GithubLogin,
} from "./portal.ts";

const execFileAsync = promisify(execFile);

const CHROME_CANDIDATES = [
  "/usr/bin/google-chrome",
  "/usr/bin/google-chrome-stable",
  "/usr/bin/chromium",
  "/snap/bin/chromium",
] as const;

const AUTH_NOTIFY_COOLDOWN_MS = 6 * 60 * 60 * 1_000;
const INTERACTIVE_LOGIN_COOLDOWN_MS = 30 * 60 * 1_000;
const HEADLESS_SETTLE_TIMEOUT_MS = 15_000;
const INTERACTIVE_LOGIN_TIMEOUT_MS = 5 * 60 * 1_000;

const PersistedStateSchema = z.object({
  lastAuthNotifyAt: z.number().optional(),
  lastInteractivePromptAt: z.number().optional(),
  lastExtendedAt: z.number().optional(),
});

type PersistedState = z.infer<typeof PersistedStateSchema>;

export interface StoragePaths {
  readonly rootDir: string;
  readonly profileDir: string;
  readonly lockFile: string;
  readonly stateFile: string;
  readonly logFile: string;
  readonly budgetFile: string;
  readonly barFile: string;
  readonly portalUrlFile: string;
}

export function getStoragePaths(): StoragePaths {
  const xdgData = process.env.XDG_DATA_HOME;
  const baseDir =
    xdgData && xdgData.length > 0 ? xdgData : path.join(os.homedir(), ".local", "share");
  const rootDir = path.join(baseDir, "legrand-ai-extender");
  return {
    rootDir,
    profileDir: path.join(rootDir, "chrome-profile"),
    lockFile: path.join(rootDir, "run.lock"),
    stateFile: path.join(rootDir, "state.json"),
    logFile: path.join(rootDir, "extender.log"),
    budgetFile: path.join(rootDir, "budget.json"),
    barFile: path.join(rootDir, "bar.txt"),
    portalUrlFile: path.join(rootDir, "portal-url"),
  };
}

async function resolvePortalOrigin(paths: StoragePaths): Promise<string> {
  const envUrl = process.env.COPILOT_PORTAL_URL;
  if (envUrl && envUrl.trim().length > 0) {
    return parsePortalOrigin(envUrl);
  }
  try {
    const fileUrl = await fs.readFile(paths.portalUrlFile, "utf8");
    return parsePortalOrigin(fileUrl);
  } catch {
    throw new Error(`Missing portal URL: set COPILOT_PORTAL_URL or write ${paths.portalUrlFile}`);
  }
}

async function writeFileAtomic(filePath: string, content: string): Promise<void> {
  const tmpPath = `${filePath}.${process.pid}.tmp`;
  await fs.writeFile(tmpPath, content, { mode: 0o600 });
  await fs.rename(tmpPath, filePath);
}

async function signalWaybar(): Promise<void> {
  try {
    await execFileAsync("pkill", ["-RTMIN+8", "waybar"]);
  } catch {
  }
}

async function writeBudgetCache(paths: StoragePaths, snapshot: CachedBudget): Promise<void> {
  await fs.mkdir(paths.rootDir, { recursive: true, mode: 0o700 });
  await writeFileAtomic(paths.budgetFile, `${JSON.stringify(snapshot, null, 2)}\n`);
  await writeFileAtomic(paths.barFile, `${formatBarText(snapshot)}\n`);
  await signalWaybar();
}

async function writeAuthRequiredBarText(paths: StoragePaths): Promise<void> {
  await fs.mkdir(paths.rootDir, { recursive: true, mode: 0o700 });
  await writeFileAtomic(paths.barFile, "🤖 sign in\n");
  await signalWaybar();
}

export async function appendLog(input: {
  readonly paths: StoragePaths;
  readonly level: "info" | "warn" | "error";
  readonly event: string;
  readonly data?: Record<string, unknown>;
}): Promise<void> {
  try {
    await fs.mkdir(input.paths.rootDir, { recursive: true, mode: 0o700 });
    const entry = JSON.stringify({
      ts: new Date().toISOString(),
      level: input.level,
      event: input.event,
      ...input.data,
    });
    await fs.appendFile(input.paths.logFile, `${entry}\n`, { mode: 0o600 });
  } catch {
  }
}

async function readState(paths: StoragePaths): Promise<PersistedState> {
  try {
    const raw = await fs.readFile(paths.stateFile, "utf8");
    return PersistedStateSchema.parse(JSON.parse(raw));
  } catch {
    return {};
  }
}

async function writeState(paths: StoragePaths, state: PersistedState): Promise<void> {
  await fs.mkdir(paths.rootDir, { recursive: true, mode: 0o700 });
  await fs.writeFile(paths.stateFile, JSON.stringify(state, null, 2), { mode: 0o600 });
}

async function sendDesktopNotification(input: {
  readonly title: string;
  readonly body: string;
  readonly urgency?: "low" | "normal" | "critical";
}): Promise<void> {
  try {
    await execFileAsync("notify-send", [
      "-u",
      input.urgency ?? "normal",
      "-a",
      "Legrand AI Extender",
      input.title,
      input.body,
    ]);
  } catch {
  }
}

async function resolveChromeExecutable(): Promise<string> {
  for (const candidate of CHROME_CANDIDATES) {
    try {
      await fs.access(candidate, fsConstants.X_OK);
      return candidate;
    } catch {
    }
  }
  throw new Error("No Chrome or Chromium binary found");
}

function isProcessAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) {
    return false;
  }
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

async function acquireLock(paths: StoragePaths): Promise<(() => Promise<void>) | null> {
  await fs.mkdir(paths.rootDir, { recursive: true, mode: 0o700 });
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      const handle = await fs.open(paths.lockFile, "wx", 0o600);
      await handle.writeFile(String(process.pid), "utf8");
      await handle.close();
      return async () => {
        try {
          await fs.unlink(paths.lockFile);
        } catch {
        }
      };
    } catch (error) {
      const code =
        typeof error === "object" && error !== null && "code" in error ? error.code : undefined;
      if (code !== "EEXIST") {
        throw error;
      }
      try {
        const content = await fs.readFile(paths.lockFile, "utf8");
        const existingPid = Number.parseInt(content.trim(), 10);
        if (isProcessAlive(existingPid)) {
          return null;
        }
        await fs.unlink(paths.lockFile);
      } catch {
        return null;
      }
    }
  }
  return null;
}

const FetchResultSchema = z.object({
  status: z.number(),
  body: z.unknown(),
});

async function fetchJsonInPage(input: {
  readonly page: Page;
  readonly urlPath: string;
  readonly method: "GET" | "POST";
  readonly body?: Record<string, unknown>;
}): Promise<{ readonly status: number; readonly body: unknown }> {
  const raw = await input.page.evaluate(
    async (args) => {
      const response = await fetch(args.urlPath, {
        method: args.method,
        headers: args.body ? { "Content-Type": "application/json" } : undefined,
        body: args.body ? JSON.stringify(args.body) : undefined,
      });
      const text = await response.text();
      let parsed: unknown = text;
      try {
        parsed = JSON.parse(text);
      } catch {
      }
      return { status: response.status, body: parsed };
    },
    {
      urlPath: input.urlPath,
      method: input.method,
      body: input.body,
    },
  );
  return FetchResultSchema.parse(raw);
}

function isPortalAppUrl(url: string, portalOrigin: string): boolean {
  if (!url.startsWith(portalOrigin)) {
    return false;
  }
  return !url.startsWith(`${portalOrigin}/api/auth/`);
}

async function waitForPortalAuth(input: {
  readonly page: Page;
  readonly portalOrigin: string;
  readonly timeoutMs: number;
}): Promise<boolean> {
  const deadline = Date.now() + input.timeoutMs;
  while (Date.now() < deadline) {
    const currentUrl = input.page.url();
    if (isPortalAppUrl(currentUrl, input.portalOrigin)) {
      try {
        const me = await fetchJsonInPage({
          page: input.page,
          urlPath: "/api/auth/me",
          method: "GET",
        });
        const parsed = AuthMeSchema.safeParse(me.body);
        if (parsed.success && parsed.data.authenticated) {
          return true;
        }
      } catch {
      }
    }
    await input.page.waitForTimeout(500);
  }
  return false;
}

async function launchPortalContext(input: {
  readonly paths: StoragePaths;
  readonly headless: boolean;
}): Promise<BrowserContext> {
  const executablePath = await resolveChromeExecutable();
  await fs.mkdir(input.paths.profileDir, { recursive: true, mode: 0o700 });
  return chromium.launchPersistentContext(input.paths.profileDir, {
    executablePath,
    headless: input.headless,
    viewport: { width: 1280, height: 800 },
    args: ["--no-first-run", "--no-default-browser-check"],
  });
}

async function checkAndMaybeExtendInPage(input: {
  readonly page: Page;
  readonly githubLogin: GithubLogin;
  readonly dryRun: boolean;
  readonly paths: StoragePaths;
  readonly notify: boolean;
}): Promise<CliOutcome> {
  const budgetRes = await fetchJsonInPage({
    page: input.page,
    urlPath: `/api/licenses/@mine/budget?login=${encodeURIComponent(input.githubLogin)}`,
    method: "GET",
  });
  if (budgetRes.status === 401) {
    return { kind: "auth_required", reason: "session_expired" };
  }
  if (budgetRes.status < 200 || budgetRes.status >= 300) {
    return {
      kind: "error",
      message: `Budget check failed with HTTP ${budgetRes.status}`,
    };
  }
  const budget = BudgetResponseSchema.parse(budgetRes.body);
  const currentRemaining =
    budget.extensionEligibility.remaining ?? budget.user.amount - budget.user.currentUsage;
  await writeBudgetCache(input.paths, {
    amount: budget.user.amount,
    currentUsage: budget.user.currentUsage,
    remaining: currentRemaining,
    canRequest: budget.extensionEligibility.canRequest,
    usageByModel: budget.user.usageByModel ?? [],
    updatedAt: budget.lastSuccessfulRefreshAt ?? new Date().toISOString(),
  });
  const decision = decideExtensionAction({ budget, dryRun: input.dryRun });
  switch (decision.kind) {
    case "skip":
      return {
        kind: "not_eligible",
        amount: budget.user.amount,
        currentUsage: budget.user.currentUsage,
        remaining: budget.extensionEligibility.remaining ?? null,
        reason: decision.reason,
      };
    case "dry_run":
      return {
        kind: "eligible_dry_run",
        amount: budget.user.amount,
        currentUsage: budget.user.currentUsage,
        remaining: budget.extensionEligibility.remaining ?? null,
      };
    case "request": {
      const extRes = await fetchJsonInPage({
        page: input.page,
        urlPath: "/api/licenses/@mine/extension",
        method: "POST",
        body: { githubLogin: input.githubLogin },
      });
      if (extRes.status < 200 || extRes.status >= 300) {
        return {
          kind: "error",
          message: `Extension request failed with HTTP ${extRes.status}: ${JSON.stringify(extRes.body)}`,
        };
      }
      const granted = ExtensionResponseSchema.parse(extRes.body);
      const remaining =
        granted.extensionEligibility?.remaining ?? granted.budgetAmount - granted.currentUsage;
      await writeBudgetCache(input.paths, {
        amount: granted.budgetAmount,
        currentUsage: granted.currentUsage,
        remaining,
        canRequest: granted.extensionEligibility?.canRequest ?? false,
        usageByModel: granted.usageByModel ?? budget.user.usageByModel ?? [],
        updatedAt: new Date().toISOString(),
      });
      const state = await readState(input.paths);
      await writeState(input.paths, { ...state, lastExtendedAt: Date.now() });
      if (input.notify) {
        await sendDesktopNotification({
          title: "Copilot budget extended",
          body: `Allowance increased from ${Math.round(budget.user.amount).toLocaleString()} to ${Math.round(granted.budgetAmount).toLocaleString()} AI Credits.`,
        });
      }
      return {
        kind: "extended",
        previousAmount: budget.user.amount,
        newAmount: granted.budgetAmount,
        currentUsage: granted.currentUsage,
        remaining,
      };
    }
    default: {
      const _exhaustive: never = decision;
      return _exhaustive;
    }
  }
}

async function runInContext(input: {
  readonly paths: StoragePaths;
  readonly portalOrigin: string;
  readonly githubLogin: GithubLogin;
  readonly headless: boolean;
  readonly dryRun: boolean;
  readonly notify: boolean;
  readonly authTimeoutMs: number;
}): Promise<CliOutcome> {
  const context = await launchPortalContext({
    paths: input.paths,
    headless: input.headless,
  });
  try {
    const page = context.pages()[0] ?? (await context.newPage());
    await page.goto(input.portalOrigin, {
      waitUntil: "domcontentloaded",
      timeout: 30_000,
    });
    const authenticated = await waitForPortalAuth({
      page,
      portalOrigin: input.portalOrigin,
      timeoutMs: input.authTimeoutMs,
    });
    if (!authenticated) {
      return {
        kind: "auth_required",
        reason: page.url().includes("login.microsoftonline.com")
          ? "entra_sign_in_required"
          : "unauthenticated",
      };
    }
    return await checkAndMaybeExtendInPage({
      page,
      githubLogin: input.githubLogin,
      dryRun: input.dryRun,
      paths: input.paths,
      notify: input.notify,
    });
  } finally {
    await context.close();
  }
}

export async function runPortalCommand(input: {
  readonly mode: "login" | "status" | "extend";
  readonly githubLogin: GithubLogin;
  readonly interactiveFallback: boolean;
  readonly notify: boolean;
}): Promise<CliOutcome> {
  const paths = getStoragePaths();
  const releaseLock = await acquireLock(paths);
  if (!releaseLock) {
    return { kind: "busy" };
  }

  try {
    const portalOrigin = await resolvePortalOrigin(paths);
    if (input.mode === "login") {
      const outcome = await runInContext({
        paths,
        portalOrigin,
        githubLogin: input.githubLogin,
        headless: false,
        dryRun: true,
        notify: false,
        authTimeoutMs: INTERACTIVE_LOGIN_TIMEOUT_MS,
      });
      await appendLog({ paths, level: "info", event: "login", data: { outcome } });
      return outcome;
    }

    const dryRun = input.mode === "status";
    let outcome = await runInContext({
      paths,
      portalOrigin,
      githubLogin: input.githubLogin,
      headless: true,
      dryRun,
      notify: input.notify,
      authTimeoutMs: HEADLESS_SETTLE_TIMEOUT_MS,
    });

    if (outcome.kind === "auth_required" && input.interactiveFallback) {
      const state = await readState(paths);
      const now = Date.now();
      const canPromptInteractive =
        state.lastInteractivePromptAt === undefined ||
        now - state.lastInteractivePromptAt >= INTERACTIVE_LOGIN_COOLDOWN_MS;
      if (canPromptInteractive) {
        await writeState(paths, {
          ...state,
          lastInteractivePromptAt: now,
          lastAuthNotifyAt: now,
        });
        if (input.notify) {
          await sendDesktopNotification({
            title: "AI Portal sign-in required",
            body: "Complete Microsoft Entra MFA in the Chrome window to extend your Copilot budget.",
            urgency: "critical",
          });
        }
        outcome = await runInContext({
          paths,
          portalOrigin,
          githubLogin: input.githubLogin,
          headless: false,
          dryRun,
          notify: input.notify,
          authTimeoutMs: INTERACTIVE_LOGIN_TIMEOUT_MS,
        });
      }
    } else if (outcome.kind === "auth_required" && input.notify) {
      const state = await readState(paths);
      const now = Date.now();
      const shouldNotify =
        state.lastAuthNotifyAt === undefined ||
        now - state.lastAuthNotifyAt >= AUTH_NOTIFY_COOLDOWN_MS;
      if (shouldNotify) {
        await writeState(paths, { ...state, lastAuthNotifyAt: now });
        await sendDesktopNotification({
          title: "AI Portal session expired",
          body: "Run `legrand-copilot-extender login` to refresh your Entra ID session.",
        });
      }
    }

    if (outcome.kind === "auth_required") {
      await writeAuthRequiredBarText(paths);
    }

    await appendLog({
      paths,
      level: outcome.kind === "error" ? "error" : "info",
      event: input.mode,
      data: { outcome },
    });
    return outcome;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    const outcome: CliOutcome = { kind: "error", message };
    await appendLog({ paths, level: "error", event: input.mode, data: { message } });
    return outcome;
  } finally {
    await releaseLock();
  }
}
