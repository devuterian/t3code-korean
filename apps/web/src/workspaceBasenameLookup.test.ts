import { describe, expect, it } from "vite-plus/test";

import {
  agentWorkingDirectories,
  findAgentDirectoryMatch,
  findLiteralWorkspaceLink,
  findBroaderWorkspaceLink,
  broaderWorkspaceLinkQuery,
  pickProjectLinkMatch,
  pickWorkspaceBasenameMatch,
  pickWorkspaceLinkMatch,
  searchWorkspaceLinkRoot,
} from "@t3tools/client-runtime/workspace-basename-lookup";

describe("pickWorkspaceBasenameMatch", () => {
  const entries = [
    { path: "apps/web/src/components/ChatView.test.tsx", kind: "file" as const },
    { path: "apps/web/src/components/ChatView.tsx", kind: "file" as const },
  ];

  it("takes the first exact filename match, not the closest fuzzy one", () => {
    expect(pickWorkspaceBasenameMatch("ChatView.tsx", entries)).toBe(
      "apps/web/src/components/ChatView.tsx",
    );
  });
});

describe("chat file links an agent shortened", () => {
  const cwd = "/home/user/acme";
  const entries = [
    { path: "packages/server/src/cloud/http.ts", kind: "file" as const },
    { path: "packages/server/src/cloud", kind: "directory" as const },
    { path: "packages/web/src/api/http.ts", kind: "file" as const },
    { path: "packages/server/src/index.ts", kind: "file" as const },
    { path: "packages/web/src/index.ts", kind: "file" as const },
  ];

  it("opens the one file a package-relative path is the suffix of", () => {
    expect(pickWorkspaceLinkMatch("cloud/http.ts", cwd, entries)).toBe(
      "packages/server/src/cloud/http.ts",
    );
    expect(pickWorkspaceLinkMatch("acme/packages/web/src/index.ts", cwd, entries)).toBe(
      "packages/web/src/index.ts",
    );
  });

  it("opens nothing when the suffix names several files or splits a segment", () => {
    expect(pickWorkspaceLinkMatch("src/index.ts", cwd, entries)).toBeNull();
    expect(pickWorkspaceLinkMatch("ud/http.ts", cwd, entries)).toBeNull();
  });
});

describe("chat file links into another project", () => {
  const appB = {
    root: "/home/user/app-b",
    entries: [{ path: "src/api/rules/categories.ts", kind: "file" as const }],
  };

  // regression: #10553 a path the agent cited inside another registered project
  it("resolves to the absolute path in the one project that has the file", () => {
    expect(
      pickProjectLinkMatch("rules/categories.ts", [
        { root: "/home/user/app-c", entries: [] },
        appB,
      ]),
    ).toBe("/home/user/app-b/src/api/rules/categories.ts");
  });
});

// regression: #35337 a path the agent cited inside a checkout no project is rooted at
describe("agentWorkingDirectories", () => {
  const directories = (...commands: ReadonlyArray<string>) =>
    agentWorkingDirectories(
      [...commands, "the reply", "cd /work/later"].map((input, index) => ({
        sourceThreadId: "thread",
        sourceItemId: `item-${index}`,
        item: { type: "command_execution", input },
      })),
      { sourceThreadId: "thread", sourceItemId: `item-${commands.length}` },
    );

  it("lists the folders commands above the reply changed into, the latest first", () => {
    expect(
      directories(
        "cd /work/repo-c && cd /work/repo-b && git diff",
        "git status",
        `/bin/zsh -lc "cd '/work/my repo'; ls"`,
        'bash -ce "cd /work/repo-d && ls"',
        'sh -cl -- "cd /work/repo-e && ls"',
        'bash -- -ce "cd /work/ignored-after-dd"',
        'bash -co "cd /work/ignored-co"',
        "cd -P /work/repo-a # not this; cd /work/commented",
        'cat <<< "text"; cd /work/repo-c\npwd',
      ),
    ).toEqual([
      "/work/repo-c",
      "/work/repo-a",
      "/work/repo-e",
      "/work/repo-d",
      "/work/my repo",
      "/work/repo-b",
    ]);
  });
});

// regression: #35337 a bare file name the agent cited from a subfolder of an unregistered checkout
describe("findAgentDirectoryMatch", () => {
  const search = (found: Record<string, ReadonlyArray<string>>) => (root: string) =>
    Promise.resolve({
      root,
      entries: (found[root] ?? []).map((path) => ({ path, kind: "file" as const })),
    });

  it("opens the one file of that name in the latest folder the agent worked in", async () => {
    expect(
      await findAgentDirectoryMatch(
        "config.test.yaml",
        ["/work/repo-b/server", "/work/repo-b", "/work/repo-c"],
        search({
          "/work/repo-b/server": ["config.test.yaml"],
          "/work/repo-b": ["server/config.test.yaml"],
          "/work/repo-c": ["config.test.yaml"],
        }),
      ),
    ).toBe("/work/repo-b/server/config.test.yaml");
  });
});

describe("searchWorkspaceLinkRoot", () => {
  it("bounds overlapping searches and skips superseded queued clicks", async () => {
    let active = 0;
    let maxActive = 0;
    const started: number[] = [];
    const release: Array<() => void> = [];
    let revision = 0;
    let latestStarted!: () => void;
    const latest = new Promise<void>((resolve) => {
      latestStarted = resolve;
    });
    const clicks = Array.from({ length: 10 }, (_, i) => {
      revision = i;
      return searchWorkspaceLinkRoot(
        "test-env",
        "/repo",
        async () => {
          started.push(i);
          active++;
          maxActive = Math.max(maxActive, active);
          await new Promise<void>((resolve) => {
            release.push(resolve);
            if (i === 9) latestStarted();
          });
          active--;
          return { root: "/repo", entries: [] };
        },
        () => revision === i,
      );
    });
    expect(started).toEqual([0, 1]);
    release[0]!();
    release[1]!();
    // The newest click starts after the obsolete queued work is skipped.
    await latest;
    await Promise.all(clicks.slice(0, 9));
    expect(started).toEqual([0, 1, 9]);
    release[2]!();
    await clicks[9];
    expect(maxActive).toBe(2);
  });

  it("preserves all current searches, and releases permits on failure", async () => {
    const roots = ["/a", "/b", "/c", "/d"];
    const results = await Promise.allSettled(
      roots.map((root) =>
        searchWorkspaceLinkRoot(
          "test-env",
          root,
          async () => {
            if (root === "/a") throw new Error("failed");
            return { root, entries: [{ path: "file.ts", kind: "file" }] };
          },
          () => true,
        ),
      ),
    );
    expect(results.map((result) => result.status)).toEqual([
      "rejected",
      "fulfilled",
      "fulfilled",
      "fulfilled",
    ]);
    expect(
      await searchWorkspaceLinkRoot(
        "test-env",
        "/e",
        async () => ({
          root: "/e",
          entries: [],
        }),
        () => true,
      ),
    ).toEqual({ root: "/e", entries: [] });
  });
});

describe("narrow file link lookup", () => {
  const resolve = (files: string[], relativePath = "src/file.ts", roots = ["/other"]) => {
    const reads: string[][] = [];
    return {
      reads,
      result: findLiteralWorkspaceLink({
        relativePath,
        cwd: "/repo",
        otherRoots: roots,
        agentRoots: ["/agent"],
        isCurrent: () => true,
        metadata: async (paths) => {
          reads.push([...paths]);
          return paths.map((path) => (files.includes(path) ? { kind: "file" } : null));
        },
      }),
    };
  };
  it("prefers an existing literal path and checks no other roots", async () => {
    const lookup = resolve(["/repo/src/file.ts", "/other/src/file.ts"]);
    expect(await lookup.result).toBeNull();
    expect(lookup.reads).toEqual([["/repo/src/file.ts"]]);
  });
  it("checks a repeated repository prefix without indexing", async () => {
    const lookup = resolve(["/repo/src/file.ts"], "repo/src/file.ts");
    expect(await lookup.result).toBe("src/file.ts");
    expect(lookup.reads).toEqual([["/repo/repo/src/file.ts"], ["/repo/src/file.ts"]]);
  });
  it("checks exact alternatives in a single batch, and rejects ambiguity", async () => {
    const lookup = resolve(["/agent/src/file.ts"]);
    expect(await lookup.result).toBe("/agent/src/file.ts");
    expect(lookup.reads).toEqual([
      ["/repo/src/file.ts"],
      ["/other/src/file.ts", "/agent/src/file.ts"],
    ]);
    expect(await resolve(["/agent/src/file.ts", "/other/src/file.ts"]).result).toBeNull();
  });
  it("does not search beyond the metadata batch limit", async () => {
    const lookup = resolve(
      [],
      "file.ts",
      Array.from({ length: 65 }, (_, i) => `/repo${i}`),
    );
    expect(await lookup.result).toBeNull();
    expect(lookup.reads).toEqual([["/repo/file.ts"]]);
  });
  it("stops after the metadata check if the click is superseded", async () => {
    let current = true;
    const reads: string[][] = [];
    expect(
      await findLiteralWorkspaceLink({
        relativePath: "file.ts",
        cwd: "/repo",
        otherRoots: ["/other"],
        agentRoots: [],
        isCurrent: () => current,
        metadata: async (paths) => {
          reads.push([...paths]);
          current = false;
          return [null];
        },
      }),
    ).toBeNull();
    expect(reads).toEqual([["/repo/file.ts"]]);
  });
});

describe("explicit broader file search", () => {
  it("finds an exact suffix in the current workspace before searching others", async () => {
    const calls: string[] = [];
    const match = await findBroaderWorkspaceLink({
      relativePath: "src/file.ts",
      cwd: "/repo",
      roots: ["/other"],
      environmentId: "test",
      isCurrent: () => true,
      search: async (root) => {
        calls.push(root);
        return [{ path: "packages/a/src/file.ts", kind: "file" }];
      },
    });
    expect(match).toBe("packages/a/src/file.ts");
    expect(calls).toEqual(["/repo"]);
  });
  it("finds a cross-project path or leaves ambiguous matches unresolved", async () => {
    const resolve = (roots: string[]) =>
      findBroaderWorkspaceLink({
        relativePath: "src/file.ts",
        cwd: "/repo",
        roots,
        environmentId: "test",
        isCurrent: () => true,
        search: async (root) =>
          root === "/repo" ? [] : [{ path: "packages/a/src/file.ts", kind: "file" }],
      });
    expect(await resolve(["/other", "/other"])).toBe("/other/packages/a/src/file.ts");
    expect(await resolve(["/other", "/third"])).toBeNull();
  });
  it("permits explicit recovery of an absolute filename", () => {
    expect(broaderWorkspaceLinkQuery("/old/repo/file.ts", "/repo")).toBe("file.ts");
    expect(broaderWorkspaceLinkQuery("src/file.ts", "/repo")).toBe("src/file.ts");
    expect(broaderWorkspaceLinkQuery("/old/repo/", "/repo")).toBeNull();
  });
});
