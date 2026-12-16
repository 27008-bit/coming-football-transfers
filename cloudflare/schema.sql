CREATE TABLE IF NOT EXISTS api_cache (
  cache_key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  expires_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_api_cache_expiry ON api_cache(expires_at);

CREATE TABLE IF NOT EXISTS rumours (
  id TEXT PRIMARY KEY,
  query_text TEXT NOT NULL,
  title TEXT NOT NULL,
  article_url TEXT NOT NULL UNIQUE,
  publisher TEXT NOT NULL,
  publisher_url TEXT,
  published_at TEXT,
  summary TEXT,
  cluster_id TEXT NOT NULL,
  cluster_confidence REAL NOT NULL DEFAULT 1,
  verdict TEXT NOT NULL DEFAULT 'pending'
);
CREATE INDEX IF NOT EXISTS idx_rumours_query_date ON rumours(query_text, published_at);
CREATE INDEX IF NOT EXISTS idx_rumours_cluster ON rumours(cluster_id);
CREATE INDEX IF NOT EXISTS idx_rumours_source ON rumours(publisher);