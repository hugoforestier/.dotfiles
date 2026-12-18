import { z } from "zod";

export function parsePortalOrigin(raw: string): string {
  const trimmed = raw.trim().replace(/\/+$/, "");
  const parsed = new URL(trimmed);
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
    throw new Error(`Invalid portal URL protocol: ${parsed.protocol}`);
  }
  return parsed.origin;
}

export type GithubLogin = string & { readonly __brand: "GithubLogin" };

const GITHUB_LOGIN_PATTERN = /^[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,37}[a-zA-Z0-9])?$/;

export function isGithubLogin(value: string): value is GithubLogin {
  return GITHUB_LOGIN_PATTERN.test(value);
}

export function parseGithubLogin(value: unknown): GithubLogin {
  if (typeof value !== "string") {
    throw new Error("GitHub login must be a string");
  }
  const trimmed = value.trim();
  if (!isGithubLogin(trimmed)) {
    throw new Error(`Invalid GitHub login: ${trimmed}`);
  }
  return trimmed;
}

export const AuthMeSchema = z.discriminatedUnion("authenticated", [
  z.object({
    authenticated: z.literal(true),
    user: z.object({
      name: z.string(),
      upn: z.string(),
      oid: z.string().optional(),
      github_org: z.string().optional(),
    }),
  }),
  z.object({
    authenticated: z.literal(false),
  }),
]);

export type AuthMe = z.infer<typeof AuthMeSchema>;

export const ExtensionEligibilitySchema = z.object({
  canRequest: z.boolean(),
  reason: z.string().nullable().optional(),
  remaining: z.number().nullable().optional(),
});

export type ExtensionEligibility = z.infer<typeof ExtensionEligibilitySchema>;

export const ModelUsageSchema = z.object({
  amount: z.number(),
  model: z.string(),
});

export type ModelUsage = z.infer<typeof ModelUsageSchema>;

export const BudgetResponseSchema = z.object({
  extensionEligibility: ExtensionEligibilitySchema,
  lastSuccessfulRefreshAt: z.string().nullable().optional(),
  user: z.object({
    amount: z.number(),
    currentUsage: z.number(),
    githubBudgetId: z.string().optional(),
    scope: z.string().optional(),
    status: z.string().optional(),
    usageByModel: z.array(ModelUsageSchema).optional(),
  }),
});

export type BudgetResponse = z.infer<typeof BudgetResponseSchema>;

export const ExtensionResponseSchema = z.object({
  budgetAmount: z.number(),
  currentUsage: z.number(),
  githubBudgetId: z.string().optional(),
  usageByModel: z.array(ModelUsageSchema).optional(),
  extensionEligibility: ExtensionEligibilitySchema.optional(),
});

export type ExtensionResponse = z.infer<typeof ExtensionResponseSchema>;

export const CachedBudgetSchema = z.object({
  amount: z.number(),
  currentUsage: z.number(),
  remaining: z.number(),
  canRequest: z.boolean(),
  usageByModel: z.array(ModelUsageSchema),
  updatedAt: z.string(),
});

export type CachedBudget = z.infer<typeof CachedBudgetSchema>;

export function formatBarText(snapshot: {
  readonly amount: number;
  readonly currentUsage: number;
  readonly remaining: number;
}): string {
  const remainingRounded = Math.max(0, Math.round(snapshot.remaining));
  const percent =
    snapshot.amount > 0
      ? Math.min(100, Math.round((snapshot.currentUsage / snapshot.amount) * 100))
      : 0;
  const icon = remainingRounded < 1000 ? "⚠️" : "🤖";
  return `${icon} ${remainingRounded.toLocaleString("en-US")} left (${percent}%)`;
}

export const CliOutcomeSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("extended"),
    previousAmount: z.number(),
    newAmount: z.number(),
    currentUsage: z.number(),
    remaining: z.number(),
  }),
  z.object({
    kind: z.literal("not_eligible"),
    amount: z.number(),
    currentUsage: z.number(),
    remaining: z.number().nullable(),
    reason: z.string().nullable(),
  }),
  z.object({
    kind: z.literal("eligible_dry_run"),
    amount: z.number(),
    currentUsage: z.number(),
    remaining: z.number().nullable(),
  }),
  z.object({
    kind: z.literal("auth_required"),
    reason: z.string(),
  }),
  z.object({
    kind: z.literal("busy"),
  }),
  z.object({
    kind: z.literal("error"),
    message: z.string(),
  }),
]);

export type CliOutcome = z.infer<typeof CliOutcomeSchema>;

export type ExtensionDecision =
  | { readonly kind: "skip"; readonly reason: string | null }
  | { readonly kind: "dry_run" }
  | { readonly kind: "request" };

export function decideExtensionAction(input: {
  readonly budget: BudgetResponse;
  readonly dryRun: boolean;
}): ExtensionDecision {
  if (!input.budget.extensionEligibility.canRequest) {
    return {
      kind: "skip",
      reason: input.budget.extensionEligibility.reason ?? null,
    };
  }
  if (input.dryRun) {
    return { kind: "dry_run" };
  }
  return { kind: "request" };
}

const QUOTA_MESSAGE_PATTERN =
  /quota|budget|ai credits?|credit limit|usage limit|allowance|rate.?limit|exceeded|exhausted|insufficient/i;

export function isQuotaFailure(input: {
  readonly status?: number;
  readonly type?: string;
  readonly message?: string;
  readonly responseBody?: string;
}): boolean {
  if (input.status === 402 || input.status === 429) {
    return true;
  }
  const combined = [input.type, input.message, input.responseBody]
    .filter((part): part is string => typeof part === "string" && part.length > 0)
    .join(" ");
  if (input.status === 403 && QUOTA_MESSAGE_PATTERN.test(combined)) {
    return true;
  }
  return QUOTA_MESSAGE_PATTERN.test(combined);
}

export const PluginOptionsSchema = z.object({
  githubLogin: z.string().default("hugoforestier"),
  triggerCooldownSeconds: z.number().int().min(10).max(3600).default(180),
  interactiveOnQuotaError: z.boolean().default(true),
  enabled: z.boolean().default(true),
});

export interface PluginConfig {
  readonly githubLogin: GithubLogin;
  readonly triggerCooldownMs: number;
  readonly interactiveOnQuotaError: boolean;
  readonly enabled: boolean;
}

export function parsePluginConfig(raw: unknown): PluginConfig {
  const parsed = PluginOptionsSchema.parse(raw ?? {});
  return {
    githubLogin: parseGithubLogin(parsed.githubLogin),
    triggerCooldownMs: parsed.triggerCooldownSeconds * 1_000,
    interactiveOnQuotaError: parsed.interactiveOnQuotaError,
    enabled: parsed.enabled,
  };
}
