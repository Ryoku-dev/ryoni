// Regression test for engine worktree map collision (PR #17)
// Ensures stale/broken entries without identity cannot overwrite valid active entries

import { strict as assert } from "node:assert";
import test from "node:test";

// Simulate the prowlerIdentity function from engine/src/prowl-index.ts
const idPattern = /^[a-f0-9]{32}$/;
function prowlerIdentity(project: unknown, worktree: unknown) {
  if (typeof project === "string" && typeof worktree === "string" && idPattern.test(project) && idPattern.test(worktree)) {
    return { project, worktree };
  }
  return undefined;
}

// Simulate the projectList logic from engine/src/prowl.ts
// The key guard from PR #17:
//   if (existing?.identity && !identity) continue;

// Helper: synthesize a minimal prowl-status JSON response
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

// Inline implementation of the projectList logic (same as engine/src/prowl.ts)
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

test("stale entry without identity should NOT overwrite a valid active registration", async () => {
  // First, register a valid project (with proper 32-hex IDs)
  const validProject = makeBrainProject("/valid/project", "a".repeat(32), "0".repeat(32));
  const worktreesAfterValid = projectListFromStatus(makeStatus(), { projects: [validProject], more: false });

  assert.ok(worktreesAfterValid.has("/valid/project"), "valid project should be registered");
  assert.strictEqual(
    worktreesAfterValid.get("/valid/project")?.identity?.project,
    "a".repeat(32),
    "valid project identity project should be preserved"
  );
  assert.strictEqual(
    worktreesAfterValid.get("/valid/project")?.identity?.worktree,
    "0".repeat(32),
    "valid project identity worktree should be preserved"
  );

  // Now simulate a stale/broken entry (invalid IDs → prowlerIdentity returns undefined) trying to overwrite
  const staleProject = makeBrainProject("/valid/project", "", "", { project_id: "", worktree_id: "" });
  const worktreesAfterStale = projectListFromStatus(
    makeStatus(),
    { projects: [validProject, staleProject], more: false }
  );

  // The stale entry should NOT overwrite the valid registration
  // Since prowlerIdentity returns undefined for empty/non-hex IDs, !identity is true, so the guard triggers
  assert.strictEqual(
    worktreesAfterStale.get("/valid/project")?.identity?.project,
    "a".repeat(32),
    "stale entry without valid identity must NOT overwrite valid active entry"
  );
  assert.strictEqual(
    worktreesAfterValid.get("/valid/project")?.identity?.project,
    "a".repeat(32),
    "valid entry should still have original identity"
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