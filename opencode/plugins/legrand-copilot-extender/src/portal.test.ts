import assert from "node:assert/strict";
import test from "node:test";
import {
  AuthMeSchema,
  BudgetResponseSchema,
  CliOutcomeSchema,
  ExtensionResponseSchema,
  decideExtensionAction,
  formatBarText,
  isQuotaFailure,
  parseGithubLogin,
  parsePluginConfig,
} from "./portal.ts";

test("parseGithubLogin validates and trims login", () => {
  assert.equal(parseGithubLogin(" hugoforestier "), "hugoforestier");
  assert.throws(() => parseGithubLogin(""));
  assert.throws(() => parseGithubLogin("-bad"));
  assert.throws(() => parseGithubLogin("bad login"));
});

test("AuthMeSchema parses authenticated and unauthenticated responses", () => {
  const authed = AuthMeSchema.parse({
    authenticated: true,
    user: {
      name: "Example User",
      upn: "user@example.com",
      github_org: "EXAMPLE-ORG",
    },
  });
  assert.equal(authed.authenticated, true);

  const unauthed = AuthMeSchema.parse({ authenticated: false });
  assert.equal(unauthed.authenticated, false);
});

test("BudgetResponseSchema and decideExtensionAction handle eligible and ineligible budgets", () => {
  const ineligible = BudgetResponseSchema.parse({
    extensionEligibility: {
      canRequest: false,
      reason: "remaining_at_least_threshold",
      remaining: 2991.79,
    },
    lastSuccessfulRefreshAt: "2026-12-18T13:00:21.704Z",
    user: {
      amount: 90000,
      currentUsage: 87008.21,
      status: "available",
    },
  });

  assert.deepEqual(decideExtensionAction({ budget: ineligible, dryRun: false }), {
    kind: "skip",
    reason: "remaining_at_least_threshold",
  });

  const eligible = BudgetResponseSchema.parse({
    extensionEligibility: {
      canRequest: true,
      remaining: 420.5,
    },
    user: {
      amount: 90000,
      currentUsage: 89579.5,
    },
  });

  assert.deepEqual(decideExtensionAction({ budget: eligible, dryRun: true }), {
    kind: "dry_run",
  });
  assert.deepEqual(decideExtensionAction({ budget: eligible, dryRun: false }), {
    kind: "request",
  });
});

test("ExtensionResponseSchema and CliOutcomeSchema validate payloads", () => {
  const granted = ExtensionResponseSchema.parse({
    budgetAmount: 96000,
    currentUsage: 89579.5,
    extensionEligibility: {
      canRequest: false,
      reason: "remaining_at_least_threshold",
      remaining: 6420.5,
    },
  });
  assert.equal(granted.budgetAmount, 96000);

  const outcome = CliOutcomeSchema.parse({
    kind: "extended",
    previousAmount: 90000,
    newAmount: 96000,
    currentUsage: 89579.5,
    remaining: 6420.5,
  });
  assert.equal(outcome.kind, "extended");
});

test("isQuotaFailure detects quota statuses and messages without false positives", () => {
  assert.equal(isQuotaFailure({ status: 402 }), true);
  assert.equal(isQuotaFailure({ status: 429 }), true);
  assert.equal(isQuotaFailure({ status: 403, message: "Monthly AI Credits quota exceeded" }), true);
  assert.equal(isQuotaFailure({ status: 400, responseBody: "budget limit reached" }), true);
  assert.equal(isQuotaFailure({ status: 500, message: "Internal server error" }), false);
  assert.equal(isQuotaFailure({ status: 401, message: "Invalid token" }), false);
});

test("parsePluginConfig applies defaults and validates overrides", () => {
  const defaults = parsePluginConfig({});
  assert.equal(defaults.githubLogin, "hugoforestier");
  assert.equal(defaults.triggerCooldownMs, 180_000);
  assert.equal(defaults.interactiveOnQuotaError, true);
  assert.equal(defaults.enabled, true);

  const custom = parsePluginConfig({
    githubLogin: "octocat",
    triggerCooldownSeconds: 60,
    interactiveOnQuotaError: false,
  });
  assert.equal(custom.githubLogin, "octocat");
  assert.equal(custom.triggerCooldownMs, 60_000);
  assert.equal(custom.interactiveOnQuotaError, false);
});

test("formatBarText formats normal and low credit states", () => {
  assert.equal(
    formatBarText({ amount: 90000, currentUsage: 87384, remaining: 2616 }),
    "🤖 2,616 left (97%)",
  );
  assert.equal(
    formatBarText({ amount: 90000, currentUsage: 89580, remaining: 420 }),
    "⚠️ 420 left (100%)",
  );
});
