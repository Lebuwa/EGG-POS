CREATE TABLE IF NOT EXISTS requests (
  code TEXT PRIMARY KEY,
  size TEXT NOT NULL,
  count INTEGER NOT NULL CHECK (count > 0),
  created INTEGER NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending'
);
