-- New Leagues start from the weights docs/soft-goal-weights.md recommends. Existing ones keep theirs until edited.
ALTER TABLE leagues ALTER COLUMN weights SET DEFAULT
  '{"lateBalance": 5, "timeslotBalance": 5, "ratingDifference": 5, "rematches": 8, "consecutiveLateOrEarly": 5, "fieldBalance": 5, "manualConstraints": 5}';
