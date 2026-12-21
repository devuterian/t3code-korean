import { resolveProviderProbeTimeoutMs } from "@t3tools/provider-core/server/snapshotProbe";
import { CodexSettings, ProviderDriverKind, TextGenerationError } from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Digest from "effect/crypto/Digest";
import * as SecureRandom from "effect/crypto/SecureRandom";
import type * as Signature from "effect/crypto/Signature";
import { resolveCommandPath } from "@t3tools/shared/shell";
import * as Deferred from "effect/Deferred";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import type * as PlatformError from "effect/PlatformError";
import * as Schedule from "effect/Schedule";
import * as Scope from "effect/Scope";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import type { CodexEffectiveRuntime } from "../CodexManagedRuntime.ts";
import { HttpClient, HttpClientResponse } from "effect/http";
import { ChildProcessSpawner } from "effect/process";

import type * as CodexUsageHistory from "../../usage/CodexUsageHistory.ts";
import { makeCodexTextGeneration } from "../../textGeneration/CodexTextGeneration.ts";
import * as ProviderLatestVersions from "@t3tools/provider-core/server/ProviderLatestVersions";
import * as ProviderHost from "@t3tools/provider-core/server/ProviderHost";
import * as ServerConfig from "../../config.ts";
import { expandHomePath } from "@t3tools/provider-core/server/pathExpansion";
import * as ProviderEventLoggers from "@t3tools/provider-core/server/ProviderEventLoggers";
import { makeLazyProviderAdapter } from "@t3tools/provider-core/server/lazyAdapter";
import { turnScopedSelectionTransition } from "@t3tools/provider-core/server/selectionTransition";
import {
  codexViewedIdlePolicy,
  CodexProviderCapabilities,
  type CodexAdapterDriverEnv,
} from "../../orchestration-v2/Adapters/CodexAdapterSupport.ts";
import { ProviderDriverError } from "../Errors.ts";
import * as ResetCreditCoordinator from "../resetCreditCoordinator.ts";
import {
  checkCodexProviderStatus,
  makeCodexAppServerHelper,
  makePendingCodexProvider,
  makeCodexSkillsProbe,
  probeCodexSkillsForCwd,
  probeCodexUsageLimits,
  shouldRefreshCodexProviderOnInterval,
  withCodexAppServerClient,
} from "../CodexProvider.ts";
import { resolveCodexLaunchArgs } from "../codexLaunchArgs.ts";
import {
  watchDirectoryEntry,
  watchDirectoryReplacements,
} from "../../watchDirectoryReplacements.ts";
import { makeManagedServerProvider } from "@t3tools/provider-core/server/managedProvider";
import * as ModelCatalog from "@t3tools/provider-core/server/ModelCatalog";
import { applyCodexModelCatalog } from "../codexModelCatalog.ts";
import type { ProviderDriver, ProviderInstance } from "@t3tools/provider-core/server/driver";
import { withInstanceIdentity } from "@t3tools/provider-core/server/instanceIdentity";
import {
  mergeProviderInstanceEnvironment,
  withVendorCliInstallPath,
} from "@t3tools/provider-core/server/instanceEnvironment";
import {
  enrichProviderSnapshotWithVersionAdvisory,
  makeCachedProviderMaintenanceResolution,
  makePackageManagedProviderMaintenanceResolver,
  resolveProviderMaintenanceCapabilitiesEffect,
  type ProviderMaintenanceCapabilities,
  type ProviderMaintenanceCapabilitiesResolver,
} from "@t3tools/provider-core/server/maintenanceResolver";
import {
  haveProviderSnapshotSettingsChanged,
  makeProviderSnapshotSettingsSource,
  type ProviderSnapshotSettings,
} from "@t3tools/provider-core/server/snapshotSettings";
import {
  codexContinuationIdentity,
  codexHomeLaunchArgs,
  materializeCodexShadowHome,
  withCodexSqliteHome,
} from "./CodexHomeLayout.ts";
import { resolveCodexRuntime } from "./CodexRuntime.ts";
import { makeManagedCodexProvider } from "./CodexManagedProvider.ts";
import { makeCodexAccountAuth, makeCodexCliAuth } from "../CodexCliAuth.ts";
import { codexUsageReader } from "./codexUsage.ts";
import * as CodexInstallation from "../CodexInstallation.ts";
import * as CodexManagedTokenBroker from "../CodexManagedTokenBroker.ts";
import * as ServerSecretStore from "../../auth/ServerSecretStore.ts";
import * as ServerEnvironment from "../../environment/ServerEnvironment.ts";
import * as HostProcess from "@t3tools/shared/HostProcess";
const decodeCodexSettings = Schema.decodeSync(CodexSettings);

const DRIVER_KIND = ProviderDriverKind.make("codex");
const CODEX_STANDALONE_HOME_PATTERN = /^(.*)\/packages\/standalone\//is;

function codexStandaloneHome(commandPath: string): string | null {
  // Slash replacement preserves indices; Unicode lowercasing can change the path length.
  const match = CODEX_STANDALONE_HOME_PATTERN.exec(commandPath.replaceAll("\\", "/"));
  if (!match) {
    return null;
  }
  const home = match[1]!;
  // Keep root separators: `C:` is drive-relative, and an empty home is not `/`.
  const isRoot = home === "" || /^[a-z]:$/i.test(home);
  return commandPath.slice(0, home.length + (isRoot ? 1 : 0));
}

// Standalone updates locate their install through CODEX_HOME. Account and auth-overlay
// homes can share an executable, so only the updater uses the executable's owning home.
function makeCodexMaintenanceResolver(
  sharedHomePath: string,
  managedDirectory: string,
): ProviderMaintenanceCapabilitiesResolver {
  const resolver = makePackageManagedProviderMaintenanceResolver({
    provider: DRIVER_KIND,
    npmPackageName: "@openai/codex",
    mise: { tool: "codex" },
    nativeUpdate: {
      args: ["update"],
      isCommandPath: (commandPath) => codexStandaloneHome(commandPath) !== null,
      requiresCommandPath: true,
      env: (context) => ({
        CODEX_HOME:
          codexStandaloneHome(context.realCommandPath) ??
          codexStandaloneHome(context.resolvedCommandPath) ??
          sharedHomePath,
      }),
    },
  });
  return {
    resolve: Effect.fn("CodexDriver.resolveMaintenance")(function* (context) {
      if (context) {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const realManaged = yield* fs
          .realPath(managedDirectory)
          .pipe(Effect.orElseSucceed(() => managedDirectory));
        // T3 owns this versioned package; Codex's self-updater only handles its own installs.
        if (context.realCommandPath.startsWith(`${realManaged}${path.sep}`)) {
          return { provider: DRIVER_KIND, packageName: null, update: null };
        }
      }
      const capabilities = yield* resolver.resolve(context);
      return context && capabilities.update
        ? { ...capabilities, installPath: context.resolvedCommandPath }
        : capabilities;
    }),
  };
}

// `codex update` installs this channel's release, which can lag npm's latest tag.
const CODEX_NATIVE_CHANNEL = "https://releases.openai.com/codex/channels/latest";
const CodexNativeRelease = Schema.Struct({ tag_name: Schema.String });

function withCodexNativeLatestVersion(
  capabilities: ProviderMaintenanceCapabilities,
  http: HttpClient.HttpClient,
): ProviderMaintenanceCapabilities {
  if (capabilities.update?.lockKey !== `${DRIVER_KIND}-native`) return capabilities;
  return {
    ...capabilities,
    latestVersion: null,
    latestVersionCacheKey: CODEX_NATIVE_CHANNEL,
    lookupLatestVersion: http.get(CODEX_NATIVE_CHANNEL).pipe(
      Effect.flatMap(HttpClientResponse.filterStatusOk),
      Effect.flatMap((response) => response.json),
      Effect.flatMap(Schema.decodeUnknownEffect(CodexNativeRelease)),
      Effect.map((release) => /^rust-v(\d+\.\d+\.\d+)$/.exec(release.tag_name)?.[1] ?? null),
      Effect.timeoutOption("4 seconds"),
      Effect.map(Option.getOrNull),
      Effect.orElseSucceed(() => null),
    ),
  };
}

export type CodexDriverEnv =
  | CodexAdapterDriverEnv
  | ProviderHost.ProviderHost
  | ChildProcessSpawner.ChildProcessSpawner
  | ResetCreditCoordinator.ResetCreditCoordinator
  | Digest.Digest
  | SecureRandom.SecureRandom
  | Signature.Signature
  | FileSystem.FileSystem
  | HttpClient.HttpClient
  | ProviderLatestVersions.ProviderLatestVersions
  | ModelCatalog.ModelCatalog
  | Path.Path
  | ProviderEventLoggers.ProviderEventLoggers
  | ServerConfig.ServerConfig
  | ServerSecretStore.ServerSecretStore
  | ServerEnvironment.ServerEnvironmentIdentity
  | CodexInstallation.CodexInstallation
  | CodexManagedTokenBroker.CodexManagedTokenBroker;

export const CodexHomeParentWatcher = Context.Reference<
  (path: string, ready: Deferred.Deferred<void>) => Stream.Stream<unknown, unknown>
>("t3/provider/Drivers/CodexDriver/CodexHomeParentWatcher", {
  defaultValue: () => watchDirectoryEntry,
});

export const CodexDriver: ProviderDriver<
  CodexSettings,
  CodexDriverEnv,
  Path.Path | CodexUsageHistory.CodexUsageHistory | ServerConfig.ServerConfig
> = {
  driverKind: DRIVER_KIND,
  metadata: {
    displayName: "Codex",
    supportsMultipleInstances: true,
  },
  configSchema: CodexSettings,
  defaultConfig: (): CodexSettings => decodeCodexSettings({}),
  usage: codexUsageReader,
  create: Effect.fn("CodexDriver.create")(function* ({
    instanceId,
    displayName,
    accentColor,
    environment,
    enabled,
    config,
  }) {
    if (config.setupMode === "managed")
      return yield* makeManagedCodexProvider({
        instanceId,
        displayName,
        accentColor,
        environment,
        enabled,
        config,
      });
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
    const resetCreditCoordinator = yield* ResetCreditCoordinator.ResetCreditCoordinator;
    const fileSystem = yield* FileSystem.FileSystem;
    const pathService = yield* Path.Path;
    const host = yield* ProviderHost.ProviderHost;
    const providerScope = yield* Scope.Scope;
    const httpClient = yield* HttpClient.HttpClient;
    const latestVersions = yield* ProviderLatestVersions.ProviderLatestVersions;
    const installation = yield* CodexInstallation.CodexInstallation;
    const modelCatalog = yield* ModelCatalog.ModelCatalog;
    const currentCatalog = modelCatalog.current(DRIVER_KIND);
    const instanceEnvironment = yield* withVendorCliInstallPath(
      yield* mergeProviderInstanceEnvironment(environment, yield* HostProcess.Environment),
    );
    const cliAccount = config.setupMode === "cli";
    const binaryPath =
      expandHomePath(config.binaryPath, yield* HostProcess.HomeDirectory) || "codex";
    const runtime = yield* resolveCodexRuntime({
      instanceId,
      config,
      environment: instanceEnvironment,
      stateDir: (yield* ServerConfig.ServerConfig).stateDir,
    });
    const { homeLayout } = runtime;
    const processEnv = withCodexSqliteHome(homeLayout, runtime.environment);
    // The auth.json directory. Auth overlays use effectiveHomePath; the continuation key would
    // conflate them with shared homes.
    const accountKey = homeLayout.effectiveHomePath ?? homeLayout.sharedHomePath;
    const runtimePaths = {
      homePath: homeLayout.sharedHomePath,
      shadowHomePath: accountKey,
    };
    let login = { changed: Deferred.makeUnsafe<void>(), account: "" };
    const continuationIdentity = codexContinuationIdentity(homeLayout);
    const stampInstance = withInstanceIdentity({
      instanceId,
      driverKind: DRIVER_KIND,
      displayName,
      accentColor,
      continuationGroupKey: continuationIdentity.continuationKey,
    });
    const stampIdentity: typeof stampInstance = (draft) => ({
      ...stampInstance(draft),
      // The vendor installer puts `codex` on PATH, so it cannot fill a custom binary path.
      setup: {
        canAuthenticate: true,
        canInstall: ["", "codex"].includes(config.binaryPath.trim()),
      },
    });
    yield* materializeCodexShadowHome(homeLayout).pipe(
      Effect.mapError(
        (cause) =>
          new ProviderDriverError({
            driver: DRIVER_KIND,
            instanceId,
            detail: cause.message,
            cause,
          }),
      ),
    );
    const effectiveConfig = {
      ...runtime.config,
      enabled,
      binaryPath,
      launchArgs: codexHomeLaunchArgs(pathService, homeLayout, runtime.config.launchArgs),
    } satisfies CodexSettings;
    const resolveRuntime = Effect.gen(function* () {
      const resolvedBinaryPath =
        enabled && (cliAccount || binaryPath === "codex")
          ? yield* resolveCommandPath(binaryPath, { env: processEnv })
          : undefined;
      const executablePath =
        enabled && binaryPath === "codex" && !resolvedBinaryPath
          ? yield* installation.acquire({ managedOnly: true }).pipe(
              Effect.map((executable) => executable.executablePath),
              Effect.catchTags({ CodexInstallationError: () => Effect.succeed(binaryPath) }),
            )
          : cliAccount
            ? (resolvedBinaryPath ?? binaryPath)
            : binaryPath;
      return {
        config: { ...effectiveConfig, binaryPath: executablePath },
        environment: processEnv,
        revision: executablePath,
      } satisfies CodexEffectiveRuntime;
    }).pipe(
      Effect.provideService(FileSystem.FileSystem, fileSystem),
      Effect.provideService(Path.Path, pathService),
    );
    const accountAuth = cliAccount
      ? yield* makeCodexAccountAuth({ instanceId, homePath: accountKey, resolveRuntime })
      : undefined;
    const withAccess = <A, E, R>(task: Effect.Effect<A, E, R>) =>
      accountAuth?.withAccess ? accountAuth.withAccess(task) : task;
    const stampSnapshot = (draft: Parameters<typeof stampIdentity>[0]) =>
      stampIdentity({
        ...draft,
        ...(cliAccount
          ? {
              ...(draft.auth.status === "unauthenticated"
                ? { message: "Sign in with Codex CLI in provider settings." }
                : {}),
              runtimePaths: {
                ...draft.runtimePaths,
                ...runtimePaths,
              },
            }
          : {}),
      });
    const resolveInstallation = yield* makeCachedProviderMaintenanceResolution(
      resolveRuntime.pipe(
        Effect.flatMap((runtime) =>
          resolveProviderMaintenanceCapabilitiesEffect(
            makeCodexMaintenanceResolver(homeLayout.sharedHomePath, installation.managedDirectory),
            {
              binaryPath: runtime.config.binaryPath,
              env: runtime.environment,
              npmCacheDir: pathService.join(host.paths.providerStatusCacheDir, "npm"),
            },
          ),
        ),
        Effect.scoped,
        Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
        Effect.provideService(FileSystem.FileSystem, fileSystem),
        Effect.provideService(Path.Path, pathService),
      ),
    );
    const resolveMaintenance: typeof resolveInstallation = (options) =>
      resolveInstallation(options).pipe(
        Effect.map((capabilities) => withCodexNativeLatestVersion(capabilities, httpClient)),
      );

    const orchestrationAdapter = yield* makeLazyProviderAdapter({
      instanceId,
      driver: DRIVER_KIND,
      checksVersionAtHandshake: true,
      requiresInstallationWhileRunning: true,
      viewedIdlePolicy: () => codexViewedIdlePolicy(Deferred.await(login.changed)),
      getCapabilities: () => Effect.succeed(CodexProviderCapabilities),
      planSelectionTransition: () => Effect.succeed(turnScopedSelectionTransition()),
      loadModule: () => import("../../orchestration-v2/Adapters/CodexAdapter.ts"),
      create: ({ createCodexAdapter }) =>
        createCodexAdapter(
          {
            instanceId,
            displayName,
            accentColor,
            environment,
            enabled,
            config,
          },
          {
            onUsageLimits: (update) => snapshot.applyUsageLimits(update),
            usageLogin: () => login,
            resolveRuntime,
            models: Effect.suspend(() => snapshot.getSnapshot).pipe(
              Effect.map((value) => value.models),
            ),
            compatibility: installation.compatibility,
          },
        ),
    });

    // Kick the TTL-gated manifest refresh in the background and classify with the in-memory
    // manifest, so a slow or hung fetch never delays the provider check.
    const checkProvider = modelCatalog.refreshInBackground.pipe(
      Effect.andThen(
        Effect.zipWith(
          withAccess(
            resolveRuntime.pipe(
              Effect.flatMap((runtime) =>
                checkCodexProviderStatus(runtime.config, undefined, runtime.environment).pipe(
                  Effect.map((draft) =>
                    cliAccount && pathService.isAbsolute(runtime.config.binaryPath)
                      ? {
                          ...draft,
                          runtimePaths: {
                            ...runtimePaths,
                            binaryPath: runtime.config.binaryPath,
                          },
                        }
                      : draft,
                  ),
                ),
              ),
            ),
          ).pipe(
            Effect.provideService(Scope.Scope, providerScope),
            Effect.catchTags({
              ProviderSetupError: () => makePendingCodexProvider(effectiveConfig),
            }),
          ),
          currentCatalog,
          (draft, catalog) => stampSnapshot(applyCodexModelCatalog(draft, catalog)),
          { concurrent: true },
        ),
      ),
      Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
      Effect.provideService(FileSystem.FileSystem, fileSystem),
      Effect.provideService(Path.Path, pathService),
    );
    const codexHelper = yield* makeCodexAppServerHelper().pipe(
      Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
    );
    // CLI accounts keep their own sign-in, so the shared helper (which inherits the host env) stays
    // out of it; their usage comes from the status probe.
    const checkUsageLimits = cliAccount
      ? Effect.undefined
      : resolveRuntime.pipe(
          Effect.flatMap((runtime) =>
            probeCodexUsageLimits({
              helper: codexHelper,
              codexSettings: runtime.config,
              environment: runtime.environment,
            }),
          ),
          Effect.scoped,
          Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
        );
    const snapshotSettings = yield* makeProviderSnapshotSettingsSource(effectiveConfig);
    const snapshot = yield* makeManagedServerProvider<ProviderSnapshotSettings<CodexSettings>>({
      resolveMaintenance,
      getSettings: snapshotSettings.getSettings,
      streamSettings: snapshotSettings.streamSettings,
      haveSettingsChanged: haveProviderSnapshotSettingsChanged,
      refreshOnInterval: shouldRefreshCodexProviderOnInterval,
      initialSnapshot: (settings) =>
        Effect.zipWith(
          makePendingCodexProvider(settings.provider),
          currentCatalog,
          (draft, catalog) => stampSnapshot(applyCodexModelCatalog(draft, catalog)),
        ),
      checkProvider: Effect.gen(function* () {
        const checked = login;
        const provider = yield* checkProvider;
        const { email, workspaceId } = provider.auth;
        // An auth.json rewrite can renew the same login. Only trust a probe from this generation.
        if (checked === login && email && workspaceId) {
          login.account = `${email}\0${workspaceId}`;
        }
        return provider;
      }),
      checkUsageLimits,
      awaitEnrichmentOnRefresh: true,
      enrichSnapshot: ({ settings, snapshot, publishSnapshot }) =>
        resolveMaintenance().pipe(
          Effect.tap(() =>
            settings.enableProviderUpdateChecks
              ? installation.refresh().pipe(Effect.ignore)
              : Effect.void,
          ),
          Effect.flatMap((maintenanceCapabilities) =>
            enrichProviderSnapshotWithVersionAdvisory(snapshot, maintenanceCapabilities, {
              enableProviderUpdateChecks: settings.enableProviderUpdateChecks,
            }),
          ),
          Effect.provideService(HttpClient.HttpClient, httpClient),
          Effect.provideService(ProviderLatestVersions.ProviderLatestVersions, latestVersions),
          Effect.flatMap((enrichedSnapshot) => publishSnapshot(enrichedSnapshot)),
        ),
    }).pipe(
      Effect.mapError(
        (cause) =>
          new ProviderDriverError({
            driver: DRIVER_KIND,
            instanceId,
            detail: `Failed to build Codex snapshot: ${cause.message ?? String(cause)}`,
            cause,
          }),
      ),
    );
    if (accountAuth) {
      yield* accountAuth.subscribe("codex-cli-snapshot").pipe(
        Stream.filter(
          (state) =>
            ["succeeded", "failed", "cancelled"].includes(state.phase) ||
            (state.phase === "idle" && state.message !== null),
        ),
        Stream.runForEach(() => snapshot.refresh.pipe(Effect.ignoreCause)),
        Effect.forkScoped,
      );
    }
    const auth =
      accountAuth ??
      (yield* makeCodexCliAuth({
        instanceId,
        credentialKey: `codex:${accountKey}`,
        launch: {
          binaryPath: effectiveConfig.binaryPath,
          homePath: effectiveConfig.homePath,
          launchArgs: resolveCodexLaunchArgs(effectiveConfig.launchArgs, processEnv),
          environment: processEnv,
        },
        onChanged: codexHelper.invalidateAll.pipe(
          Effect.andThen(snapshot.refresh),
          Effect.ignoreCause({ log: true }),
        ),
      }).pipe(Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner)));
    const nativeGeneration = yield* makeCodexTextGeneration(
      effectiveConfig,
      processEnv,
      snapshot.getSnapshot,
      resolveRuntime,
    );
    const protect = <A>(operation: string, task: Effect.Effect<A, TextGenerationError>) =>
      withAccess(task).pipe(
        Effect.scoped,
        Effect.mapError(
          (cause) =>
            new TextGenerationError({
              operation,
              detail: cause.detail,
            }),
        ),
      );
    const textGeneration: ProviderInstance["textGeneration"] = accountAuth
      ? {
          generateCommitMessage: (input) =>
            protect("generateCommitMessage", nativeGeneration.generateCommitMessage(input)),
          generatePrContent: (input) =>
            protect("generatePrContent", nativeGeneration.generatePrContent(input)),
          generateBranchName: (input) =>
            protect("generateBranchName", nativeGeneration.generateBranchName(input)),
          generateThreadTitle: (input) =>
            protect("generateThreadTitle", nativeGeneration.generateThreadTitle(input)),
          generateReviewGuide: (input) =>
            protect("generateReviewGuide", nativeGeneration.generateReviewGuide(input)),
          generateTranscriptionPostProcessing: (input) =>
            protect(
              "generateTranscriptionPostProcessing",
              nativeGeneration.generateTranscriptionPostProcessing(input),
            ),
        }
      : nativeGeneration;
    const probeSkills = yield* makeCodexSkillsProbe(codexHelper).pipe(
      Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
    );
    const snapshotForCwd = (cwd: string) =>
      !effectiveConfig.enabled
        ? snapshot.getSnapshot
        : Effect.all([
            snapshot.getSnapshot,
            withAccess(
              resolveRuntime.pipe(
                Effect.flatMap((runtime) => {
                  const input = {
                    binaryPath: runtime.config.binaryPath,
                    homePath: runtime.config.homePath,
                    launchArgs: resolveCodexLaunchArgs(
                      runtime.config.launchArgs,
                      runtime.environment,
                    ),
                    cwd,
                    environment: runtime.environment,
                  };
                  // CLI accounts keep their own sign-in, so the helper never inherits the host env.
                  return cliAccount
                    ? probeCodexSkillsForCwd({ ...input, extendEnv: false })
                    : probeSkills(input);
                }),
              ),
            ).pipe(
              Effect.scoped,
              Effect.timeout(resolveProviderProbeTimeoutMs("codex", 20_000, processEnv)),
              Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
            ),
          ]).pipe(
            Effect.map(([machineSnapshot, skills]) => ({ ...machineSnapshot, skills })),
            Effect.mapError(
              (cause) =>
                new ProviderDriverError({
                  driver: DRIVER_KIND,
                  instanceId,
                  detail: `Failed to probe Codex skills for '${cwd}'`,
                  cause,
                }),
            ),
          );

    // Redemption spends account credit; serialize by the auth.json directory, keep one idempotency key
    // until the outcome, and bound the wait so a hung app-server cannot hold the account lock.
    const consumeResetCredit: NonNullable<ProviderInstance["consumeResetCredit"]> = () =>
      resetCreditCoordinator
        .redeem(accountKey, (idempotencyKey) =>
          withAccess(
            Effect.gen(function* () {
              const runtime = yield* resolveRuntime;
              const { client } = yield* withCodexAppServerClient({
                binaryPath: runtime.config.binaryPath,
                homePath: runtime.config.homePath,
                launchArgs: resolveCodexLaunchArgs(runtime.config.launchArgs, runtime.environment),
                cwd: process.cwd(),
                environment: runtime.environment,
                ...(cliAccount ? { extendEnv: false } : {}),
              });
              const response = yield* client.request("account/rateLimitResetCredit/consume", {
                idempotencyKey,
              });
              return response.outcome;
            }),
          ).pipe(Effect.scoped, Effect.timeout("20 seconds")),
        )
        .pipe(
          Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
          Effect.mapError(
            (cause) =>
              new ProviderDriverError({
                driver: DRIVER_KIND,
                instanceId,
                detail: "Codex could not redeem the reset credit.",
                cause,
              }),
          ),
          Effect.tap((outcome) =>
            ResetCreditCoordinator.refreshAfterRedemption({
              outcome,
              getSnapshot: snapshot.getSnapshot,
              refresh: snapshot.refresh,
            }).pipe(
              Effect.filterOrFail(
                (confirmed) => confirmed,
                () =>
                  new ProviderDriverError({
                    driver: DRIVER_KIND,
                    instanceId,
                    detail:
                      "The reset was applied, but Codex could not confirm the new limits. Refresh to check.",
                  }),
              ),
            ),
          ),
        );

    // `codex login` and `codex logout` rewrite auth.json outside T3.
    // A missing home cannot be watched, so wait for it, watch it, and recheck once that watch
    // is ready: a login written before then produces no event.
    const authChanges = (
      recheckWhenReady: boolean,
    ): Stream.Stream<unknown, PlatformError.PlatformError> =>
      Stream.unwrap(
        Effect.gen(function* () {
          const ready = yield* Deferred.make<void>();
          const changes = fileSystem
            .watch(accountKey, { onReady: () => Deferred.doneUnsafe(ready, Exit.void) })
            .pipe(Stream.filter((event) => pathService.basename(event.path) === "auth.json"));
          return recheckWhenReady
            ? Stream.merge(changes, Stream.fromEffect(Deferred.await(ready)))
            : changes;
        }),
      ).pipe(
        Stream.catchReason("PlatformError", "NotFound", () =>
          Stream.fromEffect(
            fileSystem
              .exists(accountKey)
              .pipe(Effect.repeat({ until: Boolean, schedule: Schedule.spaced("1 second") })),
          ).pipe(Stream.drain, Stream.concat(Stream.suspend(() => authChanges(true)))),
        ),
      );
    const watchHomeParent = yield* CodexHomeParentWatcher;
    // A watch follows the folder it opened, so when the home is replaced, watch the new one.
    let homeWatched = false;
    const homeChanges = watchDirectoryReplacements(
      (ready) => watchHomeParent(pathService.resolve(accountKey), ready),
      Stream.suspend(() => {
        const replaced = homeWatched;
        homeWatched = true;
        return authChanges(replaced).pipe(Stream.as(undefined), Stream.ignoreCause({ log: true }));
      }),
    );
    if (effectiveConfig.enabled) {
      yield* homeChanges.pipe(
        // A running app-server can keep using the previous login after auth.json changes.
        Stream.tap(() =>
          Effect.sync(() => {
            const previous = login.changed;
            login = { changed: Deferred.makeUnsafe<void>(), account: "" };
            Deferred.doneUnsafe(previous, Exit.void);
          }),
        ),
        Stream.debounce(Duration.millis(250)),
        Stream.runForEach(() =>
          codexHelper.invalidateAll.pipe(
            Effect.andThen(snapshot.refresh),
            Effect.ignoreCause({ log: true }),
          ),
        ),
        Effect.ignoreCause({ log: true }),
        Effect.forkScoped,
      );
    }
    return {
      instanceId,
      driverKind: DRIVER_KIND,
      continuationIdentity,
      displayName,
      accentColor,
      enabled,
      snapshot: {
        ...snapshot,
        refresh: enabled
          ? installation
              .refresh({ fresh: true })
              .pipe(Effect.ignore, Effect.andThen(snapshot.refresh))
          : snapshot.refresh,
      },
      snapshotForCwd,
      consumeResetCredit,
      auth,
      invalidateCaches: codexHelper.invalidateAll,
      // On Windows the idle helper locks the executable the updater must replace.
      beforeUpdate: codexHelper.invalidateAll,
      orchestrationAdapter,
      textGeneration,
      investigatesCheckout: true,
    } satisfies ProviderInstance;
  }),
};
