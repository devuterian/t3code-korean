import { mSource } from "gt-react";
import { describe, expect, it } from "vite-plus/test";

import { resolveWizardNavigation, validateInstanceId } from "./AddProviderInstanceDialog.logic";

describe("resolveWizardNavigation", () => {
  const invalidId = { instanceIdError: "Instance ID is required." };

  // regression: #2813 the wizard advanced past an invalid instance id
  it("blocks Next from Identity to Config while the instance id is invalid", () => {
    expect(resolveWizardNavigation(1, 2, 3, invalidId)).toEqual({
      kind: "blocked",
      step: 1,
      error: "Instance ID is required.",
    });
  });
});

describe("validateInstanceId", () => {
  it("accepts a free slug and rejects duplicates", () => {
    expect(validateInstanceId("claudeAgent_work", new Set(), mSource)).toBeNull();
    expect(validateInstanceId("claudeAgent_work", new Set(["claudeAgent_work"]), mSource)).toBe(
      "An instance named 'claudeAgent_work' already exists.",
    );
  });

  it("refuses ids that account pools reserve", () => {
    expect(validateInstanceId("pool_claudeAgent", new Set(), mSource)).toBe(
      "Instance IDs starting with 'pool_' are reserved for account pools.",
    );
    expect(validateInstanceId("pool_anything", new Set(), mSource)).not.toBeNull();
  });
});
