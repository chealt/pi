-- A user's issue tracker settings (README: Issue trackers): one row per
-- tracker, its token sealed like runner secrets.
CREATE TABLE issue_sources (
  owner TEXT NOT NULL,
  source TEXT NOT NULL,
  config TEXT NOT NULL,
  secret TEXT NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (owner, source)
);
