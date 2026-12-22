CREATE TABLE game_daily (
  game TEXT NOT NULL,
  platform TEXT NOT NULL,
  day TEXT NOT NULL,
  metrics TEXT NOT NULL CHECK(json_valid(metrics)),
  PRIMARY KEY (day, game, platform)
) WITHOUT ROWID;

CREATE TABLE game_sync (
  source TEXT PRIMARY KEY,
  checked TEXT NOT NULL,
  state TEXT NOT NULL
);
