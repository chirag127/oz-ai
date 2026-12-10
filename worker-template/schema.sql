-- Daily counters for the oriz-ai Worker router (createAiRouter, binding name DB).
-- Apply with: wrangler d1 execute oriz-ai --remote --file=schema.sql
-- One row per UTC day and provider. `count` = answers served, `off` = 1 after a 401, 402 or 403.
CREATE TABLE IF NOT EXISTS ai_usage (
  day TEXT NOT NULL,
  provider TEXT NOT NULL,
  count INTEGER NOT NULL DEFAULT 0,
  off INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (day, provider)
);
