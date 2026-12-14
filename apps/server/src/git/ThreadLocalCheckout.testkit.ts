import { vi } from "@effect/vitest";
import { CommandId, ProjectId, ProviderInstanceId, RunId, ThreadId } from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Ref from "effect/Ref";
import {
  type CapturedTurn,
  makeCapturingCodexAdapter,
} from "../orchestration-v2/testkit/CapturingCodexAdapter.ts";

import * as BackgroundPolicy from "../background/BackgroundPolicy.ts";
import * as HostPowerMonitor from "../background/HostPowerMonitor.ts";
import * as Orchestrator from "../orchestration-v2/Orchestrator.ts";
import * as ProviderAdapterRegistry from "../orchestration-v2/ProviderAdapterRegistry.ts";
import * as RuntimeLayer from "../orchestration-v2/runtimeLayer.ts";
import * as ProviderReplayHarness from "../orchestration-v2/testkit/ProviderReplayHarness.ts";
import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ProjectEnrichmentService from "../project/ProjectEnrichmentService.ts";
import * as ProjectFaviconResolver from "../project/ProjectFaviconResolver.ts";
import * as ProjectService from "../project/ProjectService.ts";
import * as RepositoryIdentityResolver from "../project/RepositoryIdentityResolver.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as GitVcsDriver from "../vcs/GitVcsDriver.ts";
import * as VcsDriverRegistry from "../vcs/VcsDriverRegistry.ts";
import * as VcsProcess from "../vcs/VcsProcess.ts";
import * as VcsStatusBroadcaster from "../vcs/VcsStatusBroadcaster.ts";
import * as WorkspacePaths from "../workspace/WorkspacePaths.ts";
import * as GitWorkflowService from "./GitWorkflowService.ts";
import * as ThreadLocalCheckout from "./ThreadLocalCheckout.ts";

export const threadId = ThreadId.make("thread-move-to-local");

export interface OtherThread {
  readonly id: string;
  readonly title: string;
  readonly worktreePath: string | null;
  readonly archived?: boolean;
  readonly running?: boolean;
  readonly projectId?: string;
}

interface HarnessOptions {
  readonly fixture: { readonly local: string; readonly worktree: string };
  readonly id?: string;
  readonly project?: string;
  readonly projectRoots?: Readonly<Record<string, string>>;
  readonly threadBranch?: string | null;
  readonly threadWorktreePath?: string | null;
  readonly selfRunning?: boolean;
  readonly others?: ReadonlyArray<OtherThread>;
  readonly dispatchFails?: boolean;
  readonly dispatchGate?: Effect.Effect<void>;
}

const projectsLayer = RuntimeLayer.layerProjectService.pipe(
  Layer.provide(ProjectEnrichmentService.layer),
  Layer.provide(WorkspacePaths.layer),
  Layer.provide(
    Layer.succeed(RepositoryIdentityResolver.RepositoryIdentityResolver, {
      resolve: () => Effect.succeed(null),
    }),
  ),
  Layer.provide(
    Layer.succeed(ProjectFaviconResolver.ProjectFaviconResolver, {
      invalidate: () => Effect.void,
      resolvePath: () => Effect.succeed(null),
    }),
  ),
  Layer.provide(SqlitePersistence.layerMemory),
);

const workflowLayer = Layer.effect(
  GitWorkflowService.GitWorkflowService,
  Effect.gen(function* () {
    const workflow = yield* GitWorkflowService.GitWorkflowService;
    const git = yield* GitVcsDriver.GitVcsDriver;
    return GitWorkflowService.GitWorkflowService.of({
      ...workflow,
      localStatus: (input) => git.status(input),
      remoteStatus: () => Effect.succeed(null),
    });
  }),
).pipe(
  Layer.provide(GitWorkflowService.layerGitOnly),
  Layer.provide(VcsDriverRegistry.layer),
  Layer.provide(VcsProcess.layer),
);

const statusLayer = VcsStatusBroadcaster.layer.pipe(
  Layer.provide(BackgroundPolicy.layer),
  Layer.provide(Layer.effect(HostPowerMonitor.HostPowerMonitor, HostPowerMonitor.make())),
  Layer.provideMerge(workflowLayer),
);

const modelSelection = { instanceId: ProviderInstanceId.make("codex"), model: "test" };
const replayLayer = ProviderReplayHarness.layerWithRegistry(
  { name: "move-to-local" },
  ProviderAdapterRegistry.layerFromAdaptersEffect(
    Ref.make<ReadonlyArray<CapturedTurn>>([]).pipe(
      Effect.map((turns) => [makeCapturingCodexAdapter(turns, { response: "", modelSelection })]),
    ),
  ),
  { runEffectWorker: false, databaseLayer: SqlitePersistence.layerMemory },
);

type Threads = ThreadManagementService.ThreadManagementService["Service"];

export const makeHarness = (options: HarnessOptions) => {
  const { fixture } = options;
  const id = options.id ? ThreadId.make(options.id) : threadId;
  const projectId = ProjectId.make(options.project ?? "project-move-to-local");
  const thread = {
    branch: options.threadBranch === undefined ? "feature" : options.threadBranch,
    worktreePath:
      options.threadWorktreePath === undefined ? fixture.worktree : options.threadWorktreePath,
  };
  const dispatch = vi.fn<(command: Parameters<Threads["dispatch"]>[0]) => void>();
  const sendToThread = vi.fn<(input: Parameters<Threads["sendToThread"]>[0]) => void>();
  const threadsLayer = Layer.effect(
    ThreadManagementService.ThreadManagementService,
    Effect.gen(function* () {
      const threads = yield* ThreadManagementService.ThreadManagementService;
      const projects = yield* ProjectService.ProjectService;
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      for (const [key, workspaceRoot] of Object.entries({
        [projectId]: fixture.local,
        ...options.projectRoots,
      })) {
        yield* projects.create({
          commandId: CommandId.make(`create:${key}`),
          projectId: ProjectId.make(key),
          title: "Project",
          workspaceRoot,
        });
      }
      yield* orchestrator.dispatch({
        type: "thread.create",
        commandId: CommandId.make(`create-thread:${id}`),
        threadId: id,
        projectId,
        title: "Moving thread",
        modelSelection,
        runtimeMode: "full-access",
        interactionMode: "default",
        createdBy: "user",
        creationSource: "web",
        ...thread,
      });
      return ThreadManagementService.ThreadManagementService.of({
        ...threads,
        getShellSnapshot: (query) =>
          threads.getShellSnapshot(query).pipe(
            Effect.map((snapshot) => {
              const self = snapshot.threads.find((item) => item.id === id);
              if (!self) return snapshot;
              // The race tests can add another writer between two reads of the same checkout.
              const others = (options.others ?? []).map((other) => ({
                ...self,
                id: ThreadId.make(other.id),
                projectId: other.projectId ? ProjectId.make(other.projectId) : projectId,
                title: other.title,
                worktreePath: other.worktreePath,
                archivedAt: other.archived ? DateTime.makeUnsafe(0) : null,
                activeRunId: other.running ? RunId.make(`run:${other.id}`) : null,
              }));
              return {
                ...snapshot,
                threads: [
                  options.selfRunning ? { ...self, activeRunId: RunId.make("run:self") } : self,
                  ...others.filter((other) => other.archivedAt === null),
                ],
                archivedThreads: others.filter((other) => other.archivedAt !== null),
              };
            }),
          ),
        dispatch: (command) => {
          dispatch(command);
          return (options.dispatchGate ?? Effect.void).pipe(
            Effect.andThen(
              options.dispatchFails
                ? Effect.fail(
                    new Orchestrator.OrchestratorDispatchError({
                      commandId: command.commandId,
                      commandType: command.type,
                      cause: "worktree changed",
                    }),
                  )
                : threads.dispatch(command),
            ),
            Effect.tap(
              Effect.gen(function* () {
                const updated = yield* threads.getThreadRecords(id, []);
                thread.worktreePath = updated.thread.worktreePath;
              }),
            ),
          );
        },
        sendToThread: (input) => {
          sendToThread(input);
          return threads.sendToThread(input);
        },
      });
    }),
  ).pipe(Layer.provide(replayLayer), Layer.provideMerge(projectsLayer));

  const layer = Layer.merge(threadsLayer, statusLayer).pipe(
    Layer.provideMerge(ServerSettings.layerTest()),
  );
  const move = (input: Partial<ThreadLocalCheckout.MoveThreadToLocalCheckoutInput> = {}) =>
    ThreadLocalCheckout.moveThreadToLocalCheckout({ threadId: id, ...input }).pipe(
      Effect.provide(layer),
    );
  const preview = () =>
    ThreadLocalCheckout.previewMoveThreadToLocalCheckout({ threadId: id }).pipe(
      Effect.provide(layer),
    );

  return { thread, dispatch, move, preview, layer, sendToThread, workspaceRoot: fixture.local };
};
