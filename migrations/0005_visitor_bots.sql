-- Automated visitors (headless browsers in data centres) that run the page's script slip past the
-- User-Agent check. They are kept but flagged, and the admin page leaves them out of its counts.
ALTER TABLE visitors ADD COLUMN bot INTEGER NOT NULL DEFAULT 0;
ALTER TABLE visitors ADD COLUMN asn INTEGER;   -- network (autonomous system) number, from Cloudflare

-- Existing visitors: no browser language, or a single page view from a data-centre city.
UPDATE visitors SET bot = 1
WHERE lang IS NULL
   OR (city IN ('Council Bluffs', 'Ashburn', 'Reston', 'Boardman', 'The Dalles', 'Beauharnois', 'Falkenstein',
                'Dallas', 'Dublin', 'Amsterdam', 'Singapore', 'Zhengzhou', 'Vancouver', 'Buffalo', 'Santa Clara', 'San Jose')
       AND (SELECT COUNT(*) FROM events e WHERE e.visitor_id = visitors.id) <= 1);
