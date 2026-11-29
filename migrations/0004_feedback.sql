-- Feedback visitors send from the form in the footer. Shown on the admin page.
CREATE TABLE IF NOT EXISTS feedback (
  id INTEGER PRIMARY KEY,
  at INTEGER NOT NULL,
  user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,   -- signed in at the time
  visitor_id TEXT,              -- the "vid" cookie, links to the activity log
  rating INTEGER,               -- 1 to 5, or null when skipped
  message TEXT NOT NULL,
  contact TEXT,                 -- email a guest left for a reply
  path TEXT,                    -- page the form was opened on
  site TEXT,                    -- 'he' or 'en'
  device TEXT, browser TEXT, os TEXT, country TEXT
);
CREATE INDEX IF NOT EXISTS feedback_at ON feedback(at);
