import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import { ProviderInstanceId } from "@t3tools/contracts";
import * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";
import * as McpProviderSessions from "@t3tools/provider-core/server/McpProviderSessions";
import * as ProviderEventLoggers from "@t3tools/provider-core/server/ProviderEventLoggers";
import * as ProviderLatestVersions from "@t3tools/provider-core/server/ProviderLatestVersions";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Stream from "effect/Stream";
import { HttpClient } from "effect/http";

import * as ServerSecretStore from "../../auth/ServerSecretStore.ts";
import * as BackgroundPolicy from "../../background/BackgroundPolicy.ts";
import * as HostPowerMonitor from "../../background/HostPowerMonitor.ts";
import * as ServerConfig from "../../config.ts";
import * as ClaudeAdapterSupport from "../../orchestration-v2/Adapters/ClaudeAdapterSupport.ts";
import * as PortScanner from "../../preview/PortScanner.ts";
import * as ServerSettings from "../../serverSettings.ts";
import { claudeCliFixtureSource } from "../ClaudeCliAuth.testkit.ts";
import * as ModelManifest from "../ModelManifest.ts";
import * as ProviderHostLive from "../ProviderHostLive.ts";
import * as ProviderInstallationGate from "../ProviderInstallationGate.ts";
import * as ResetCreditCoordinator from "../resetCreditCoordinator.ts";
import { ClaudeDriver } from "./ClaudeDriver.ts";

const driverFixture = String.raw`
if (process.argv.includes('stream-json')) {
  const fs = require('node:fs');
  const path = require('node:path');
  const profile = process.env.CLAUDE_CONFIG_DIR;
  const lines = require('node:readline').createInterface({ input: process.stdin });
  lines.on('line', (line) => {
    const frame = JSON.parse(line);
    if (frame.type !== 'control_request') return;
    let response = {};
    if (frame.request.subtype === 'initialize') {
      const { email } = JSON.parse(fs.readFileSync(path.join(profile, 'account.json'), 'utf8'));
      fs.appendFileSync(path.join(profile, 'probes.txt'), email + '\n');
      response = {
        commands: [], agents: [], models: [], output_style: 'default', available_output_styles: [],
        account: { email, subscriptionType: 'pro', tokenSource: 'oauth', apiProvider: 'firstParty' },
      };
    } else if (frame.request.subtype === 'get_usage') {
      response = { rate_limits_available: false, rate_limits: null };
    }
    process.stdout.write(JSON.stringify({
      type: 'control_response',
      response: { subtype: 'success', request_id: frame.request_id, response },
    }) + '\n');
  });
} else {
  ${claudeCliFixtureSource}
}
`;

const layerTest = Layer.merge(ProviderHostLive.layer, ClaudeAdapterSupport.layerQueryRunner).pipe(
  Layer.provideMerge(Layer.merge(BackgroundPolicy.layer, ServerSecretStore.layer)),
  Layer.provideMerge(
    Layer.mergeAll(
      ServerConfig.layerTest(process.cwd(), { prefix: "t3-claude-driver-" }),
      IdAllocator.layer,
      McpProviderSessions.layer,
      ServerSettings.layerTest(),
      ModelManifest.layerTest,
      ProviderInstallationGate.layer,
      ResetCreditCoordinator.layerTest,
      ProviderLatestVersions.layer,
      PortScanner.layerTest,
      Layer.effect(HostPowerMonitor.HostPowerMonitor, HostPowerMonitor.make()),
      Layer.succeed(
        ProviderEventLoggers.ProviderEventLoggers,
        ProviderEventLoggers.NoOpProviderEventLoggers,
      ),
      Layer.succeed(
        HttpClient.HttpClient,
        HttpClient.make(() => Effect.die("Fixture must not send HTTP")),
      ),
    ),
  ),
  Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
);

it.effect(
  "invalidates the populated Claude account cache after native sign-in and guards text generation",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const { stateDir } = yield* ServerConfig.ServerConfig;
      const root = yield* fs.makeTempDirectoryScoped({ prefix: "t3-claude-driver-binary-" });
      const binaryPath = path.join(root, "claude");
      yield* fs.writeFileString(binaryPath, `#!${process.execPath}\n${driverFixture}`, {
        mode: 0o755,
      });
      const instanceId = ProviderInstanceId.make("private");
      const configDir = path.join(stateDir, "providers", "claude", instanceId, "cli");
      yield* fs.makeDirectory(configDir, { recursive: true });
      yield* fs.writeFileString(
        path.join(configDir, "account.json"),
        '{"loggedIn":true,"authMethod":"claude.ai","apiProvider":"firstParty","email":"before@example.test"}',
      );
      const instance = yield* ClaudeDriver.create({
        instanceId,
        enabled: true,
        displayName: "Private",
        environment: [{ name: "T3_TEST_EMAIL", value: "after@example.test", sensitive: false }],
        config: { ...ClaudeDriver.defaultConfig(), setupMode: "cli", binaryPath },
      });
      expect((yield* instance.snapshot.refresh).auth.email).toBe("before@example.test");
      expect((yield* instance.snapshot.refresh).auth.email).toBe("before@example.test");
      const auth = instance.auth!;
      yield* auth.start("owner");
      const waiting = yield* auth.subscribe("owner").pipe(
        Stream.filter((state) => state.phase === "waiting"),
        Stream.runHead,
        Effect.map(Option.getOrThrow),
      );
      expect(
        (yield* instance.textGeneration
          .generateThreadTitle({
            cwd: root,
            message: "Title",
            modelSelection: { instanceId, model: "claude-sonnet-4-6" },
          })
          .pipe(Effect.flip)).detail,
      ).toBe("Provider sign-in is changing. Try again after it finishes.");
      const refreshed = yield* instance.snapshot.streamChanges.pipe(
        Stream.filter((snapshot) => snapshot.auth.email === "after@example.test"),
        Stream.runHead,
        Effect.map(Option.getOrThrow),
        Effect.forkScoped,
      );
      yield* auth.complete!("owner", { flowId: waiting.flowId!, callbackUrl: "fixture-code" });
      expect((yield* Fiber.join(refreshed)).auth).toMatchObject({
        status: "authenticated",
        email: "after@example.test",
      });
      expect(yield* fs.readFileString(path.join(configDir, "probes.txt"))).toBe(
        "before@example.test\nafter@example.test\n",
      );
    }).pipe(Effect.scoped, Effect.provide(layerTest)),
);
