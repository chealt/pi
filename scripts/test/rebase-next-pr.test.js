import { describe, expect, test } from "bun:test";
import { isCandidate, planRebase, requiredState } from "../rebase-next-pr.mjs";

const NOW = Date.parse("2026-12-28T12:00:00Z");

const statuses = (review, visual) => [
  { context: "PR review", state: review },
  { context: "Visual review", state: visual },
];
const PASSED = statuses("SUCCESS", "SUCCESS");
const PENDING = statuses("SUCCESS", "PENDING");
const FAILED = statuses("FAILURE", "PENDING");

const pull = (number, changes) => ({
  number,
  isDraft: false,
  isCrossRepository: false,
  autoMergeRequest: {},
  mergeable: "MERGEABLE",
  stacked: false,
  behindBy: 2,
  headCommittedAt: "2026-12-28T11:50:00Z",
  statusCheckRollup: PASSED,
  ...changes,
});

const numbers = (prs) => planRebase(prs, NOW).queue.map(({ number }) => number);

describe("rebase-next-pr", () => {
  test("reads the state of the required checks only", () => {
    expect(requiredState(PASSED)).toBe("passed");
    expect(requiredState(PENDING)).toBe("pending");
    expect(requiredState(FAILED)).toBe("failed");
    expect(requiredState([])).toBe("pending");
    expect(requiredState(null)).toBe("pending");
    expect(requiredState([...PASSED, { name: "Lint", conclusion: "FAILURE" }])).toBe("passed");
  });

  test("leaves out pull requests that it can't rebase or that can't auto-merge", () => {
    expect(isCandidate(pull(1))).toBe(true);
    expect(isCandidate(pull(1, { mergeable: "UNKNOWN" }))).toBe(true);
    expect(isCandidate(pull(1, { isDraft: true }))).toBe(false);
    expect(isCandidate(pull(1, { isCrossRepository: true }))).toBe(false);
    expect(isCandidate(pull(1, { autoMergeRequest: null }))).toBe(false);
    expect(isCandidate(pull(1, { mergeable: "CONFLICTING" }))).toBe(false);
    expect(isCandidate(pull(1, { stacked: true }))).toBe(false);
  });

  test("puts those that passed first, then the oldest", () => {
    expect(numbers([pull(4), pull(1, { statusCheckRollup: PENDING }), pull(3)])).toEqual([3, 4, 1]);
  });

  test("rebases nothing while an up-to-date pull request waits for its checks", () => {
    const waiting = pull(2, { behindBy: 0, statusCheckRollup: PENDING });
    const plan = planRebase([pull(1), waiting], NOW);
    expect(plan.holder.number).toBe(2);
    expect(plan.queue).toEqual([]);
  });

  test("goes on when the up-to-date pull request failed or waits too long", () => {
    const failed = pull(2, { behindBy: 0, statusCheckRollup: FAILED });
    const old = pull(3, {
      behindBy: 0,
      statusCheckRollup: PENDING,
      headCommittedAt: "2026-12-28T10:30:00Z",
    });
    expect(numbers([pull(1), failed, old])).toEqual([1]);
  });

  test("doesn't rebase a pull request whose required checks failed", () => {
    expect(numbers([pull(1, { statusCheckRollup: FAILED })])).toEqual([]);
  });
});
