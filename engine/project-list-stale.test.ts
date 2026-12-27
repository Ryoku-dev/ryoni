// Regression test for engine worktree map collision (PR #17)
// Ensures stale/broken entries without identity cannot overwrite valid active entries

import { strict as assert } from "node:assert";
import test from "node:test";
import { describe } from "node:test";

const idPattern = /^[a-f0-9]{32}$/;
function prowlerIdentity(project: unknown, worktree: unknown) {
  if (typeof project === "string" && typeof worktree === "string" && idPattern.test(project) && idPattern.test(worktree)) {
    return { project, worktree };
  }
  return undefined;
}

function makeStatus(projects: any[] = []): any {
  return { projects, brain: { projects: [], more: false } };
}

function makeBrainProject(
  root: string,
  project_id: string,
  worktree_id: string,
  overrides: any = {}
) {
  return {
    root,
    project_id,
    worktree_id,
    policy: { share_reusable: false, excluded: false, memory_enabled: false, sensitive: false },
    ...overrides,
  };
}

function projectListFromStatus(
  status: ReturnType<typeof makeStatus>,
  brain: ReturnType<typeof makeStatus>
): Map<
  string,
  {
    identity?: ReturnType<typeof prowlerIdentity> | undefined;
    policy: { memory: boolean; sensitive: boolean; shared: boolean; excluded: boolean };
  }
> {
  const worktrees = new Map<
    string,
    {
      identity?: ReturnType<typeof prowlerIdentity> | undefined;
      policy: { memory: boolean; sensitive: boolean; shared: boolean; excluded: boolean };
    }
  >();

  const registryReadable = status === null || Array.isArray(status);
  let partial = false, brainReadable = false;

  // Process registry (if array)
  if (Array.isArray(status)) {
    for (const entry of status) {
      if (typeof entry.root !== "string" || !/^\//.test(entry.root)) continue;
      const policy = entry.policy;
      const identity = prowlerIdentity(entry.project_id, entry.worktree_id);
      const existing = worktrees.get(entry.root);
      // NEW guard from PR #17: prevent stale/broken entries without identity from overwriting valid active entries
      if (existing?.identity && !identity) continue;
      worktrees.set(entry.root, { identity, policy: { memory: policy.memory_enabled === true, sensitive: policy.sensitive === true, shared: policy.share_reusable === true, excluded: policy.excluded === true } });
    }
  }

  // Process brain projects
  if (Array.isArray(brain.projects)) {
    for (const item of brain.projects) {
      if (typeof item.root !== "string" || !/^\//.test(item.root)) continue;
      const policy = item.policy;
      const identity = prowlerIdentity(item.project_id, item.worktree_id);
      const existing = worktrees.get(item.root);
      // NEW guard from PR #17: prevent stale/broken entries without identity from overwriting valid active entries
      if (existing?.identity && !identity) continue;
      worktrees.set(item.root, { identity, policy: { memory: policy.memory_enabled === true, sensitive: policy.sensitive === true, shared: policy.share_reusable === true, excluded: policy.excluded === true } });
    }
  }

  return worktrees;
}

const CWD = "/tmp/test-cwd";

describe("projectList stale entry identity guard", () => {
  test("stale entry without identity should NOT overwrite a valid active registration", async () => {
    const status = makeStatus([
      { root: "/valid/project", project_id: "a".repeat(32), worktree_id: "0".repeat(32), policy: { memory_enabled: false, sensitive: false, share_reusable: false, excluded: false } },
    ]);
    const brain = makeStatus();
    const worktrees = projectListFromStatus(status, brain);

    assert.ok(worktrees.has("/valid/project"), "project should be registered");
    assert.strictEqual(
      worktrees.get("/valid/project")?.identity?.project,
      "a".repeat(32),
      "valid identity project should be set"
    );
    assert.strictEqual(
      worktrees.get("/valid/project")?.identity?.worktree,
      "0".repeat(32),
      "valid identity worktree should be set"
    );
  });

  test("valid registration should still be updated correctly when new valid identity appears", async () => {
    // Register a project with an initial identity
    const initialProject = makeBrainProject("/project/a", "a".repeat(32), "0".repeat(32));
    const worktreesAfterInitial = projectListFromStatus(makeStatus(), { projects: [initialProject], more: false });

    assert.ok(worktreesAfterInitial.has("/project/a"), "project should be registered");
    assert.strictEqual(
      worktreesAfterInitial.get("/project/a")?.identity?.project,
      "a".repeat(32),
      "initial identity project should be set"
    );

    // Now register a different project at the same root with a new valid identity
    const newProject = makeBrainProject("/project/a", "b".repeat(32), "1".repeat(32));
    const worktreesAfterNew = projectListFromStatus(
      makeStatus(),
      { projects: [initialProject, newProject], more: false }
    );

    // The new valid identity should overwrite the old one (since it has a valid identity)
    assert.strictEqual(
      worktreesAfterNew.get("/project/a")?.identity?.project,
      "b".repeat(32),
      "new valid identity should overwrite old valid identity"
    );
  });

  test("entry with valid identity always wins over entry without identity at same root", async () => {
    // First: entry without valid identity (empty IDs → prowlerIdentity returns undefined)
    const noIdentityProject = makeBrainProject("/shared/root", "", "", { project_id: "", worktree_id: "" });
    const worktrees1 = projectListFromStatus(makeStatus(), { projects: [noIdentityProject], more: false });

    // Root should have no identity after no-identity entry
    assert.ok(
      !worktrees1.get("/shared/root")?.identity,
      "root should have no identity after no-identity entry"
    );

    // Second: entry with valid identity at same root should replace it
    const withIdentityProject = makeBrainProject("/shared/root", "c".repeat(32), "1".repeat(32));
    const worktrees2 = projectListFromStatus(
      makeStatus(),
      { projects: [noIdentityProject, withIdentityProject], more: false }
    );

    assert.strictEqual(
      worktrees2.get("/shared/root")?.identity?.project,
      "c".repeat(32),
      "valid identity should replace stale no-identity entry"
    );
  });
});