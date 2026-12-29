-- The pull request that adds a GitHub Actions runner's workflow (README:
-- Setting up the repository), until the workflow is on the default branch.
ALTER TABLE runners ADD COLUMN setup_pull_request TEXT;
