import { describe, expect, it } from "vite-plus/test";
import {
  autoSettleDaysField,
  type AutoSettleDaysField,
  commitAutoSettleDaysField,
  editAutoSettleDaysField,
  syncAutoSettleDaysField,
  telemetrySettingLocks,
} from "./SettingsPanels.logic";

describe("auto-settle days field", () => {
  const type = (field: AutoSettleDaysField, ...drafts: string[]) =>
    drafts.reduce(editAutoSettleDaysField, field);

  it("saves only the finished edit, never a value typed on the way", () => {
    const typed = type(autoSettleDaysField(14), "1", "", "3", "30");
    expect(typed.pending).toBeNull();

    const committed = commitAutoSettleDaysField(typed);
    expect(committed.submit).toBe(30);
    expect(commitAutoSettleDaysField(committed.field).submit).toBeNull();

    const confirmed = syncAutoSettleDaysField(committed.field, 30);
    expect(confirmed).toMatchObject({ saved: 30, draft: "30", pending: null });
  });

  it.each(["0", "91"])("restores the saved value for %j", (draft) => {
    const committed = commitAutoSettleDaysField(type(autoSettleDaysField(14), draft));
    expect(committed.submit).toBeNull();
    expect(committed.field.draft).toBe("14");
  });
});

describe("telemetry setting locks", () => {
  const observability = (telemetryEnabledByEnvironment?: boolean) => ({
    logsDirectoryPath: "/logs",
    localTracingEnabled: false,
    otlpTracesEnabled: false,
    otlpMetricsEnabled: false,
    otlpLogsEnabled: false,
    ...(telemetryEnabledByEnvironment === undefined ? {} : { telemetryEnabledByEnvironment }),
  });
  const policy = (telemetry: boolean) => ({
    organization: "Example Corp",
    lockedSettings: [],
    limits: { telemetry },
  });

  it("leaves the setting in charge where neither a policy nor the variable decides", () => {
    expect(
      telemetrySettingLocks([
        { label: "Laptop", serverConfig: { observability: observability() } },
      ]),
    ).toEqual([]);
  });

  it("reports the variable's value with its environment", () => {
    expect(
      telemetrySettingLocks([
        { label: "Laptop", serverConfig: { observability: observability(false) } },
      ]),
    ).toEqual([
      {
        value: false,
        reason: "Set by T3CODE_TELEMETRY_ENABLED=false on Laptop.",
        managed: false,
        environmentLabel: "Laptop",
      },
    ]);
  });

  it("lets a policy that turns telemetry off win over the variable", () => {
    expect(
      telemetrySettingLocks([
        {
          label: "Laptop",
          serverConfig: { observability: observability(true), managedPolicy: policy(false) },
        },
      ]),
    ).toEqual([
      { value: false, reason: "Example Corp turned off anonymous usage data.", managed: true },
    ]);
  });

  it("ignores a policy that allows telemetry", () => {
    expect(
      telemetrySettingLocks([
        {
          label: "Laptop",
          serverConfig: { observability: observability(), managedPolicy: policy(true) },
        },
      ]),
    ).toEqual([]);
  });
});
