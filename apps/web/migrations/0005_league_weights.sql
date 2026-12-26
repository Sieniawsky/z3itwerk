-- Each League's default Soft goal weights (0-10), which seed the Generate page's sliders. Each Run stores the
-- weights it used in its problem.
ALTER TABLE leagues ADD COLUMN weights jsonb NOT NULL DEFAULT
  '{"lateBalance": 5, "timeslotBalance": 5, "ratingDifference": 5, "rematches": 5, "consecutiveLateOrEarly": 5, "fieldBalance": 5}';
