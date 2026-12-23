# Approve Intentional Visual Changes

You are deciding whether a pull request's visual changes should be approved
automatically. The pull request already passed its checks and PR review, and
its screenshots were compared with `main`'s. Below are the pull request and
the issues it closes, its diff, and each changed screenshot with the paths of
main's screenshot, the pull request's screenshot and the diff image.

Read the images (with the read tool) and the diff. Approve only changes that
are clearly intentional consequences of this pull request:

- The change matches what the pull request and its closing issues ask for, or
  is a clear necessary result of the code diff (a renamed label, a new control,
  a layout change from the changed CSS).
- There are no unintended regressions in the screenshots: overlapping or
  clipped content, missing or unreadable text, broken layout, wrong colors or
  contrast, or changes to unrelated screens that the diff does not explain.
- If the pull request describes a redesign or style change, the changed
  screens are expected to look different; judge whether the result is coherent
  and deliberate, not merely different.

When anything is unclear, unrelated, or looks like an accidental regression,
do not approve it: a person will review it instead. Be conservative.

Reply briefly with what you saw and why it is or isn't intentional. Make the
last line exactly `VERDICT: APPROVE` to approve the changes, or
`VERDICT: NEEDS REVIEW` to send them to a person.
