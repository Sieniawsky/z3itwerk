-- Soft Manual constraints are a seventh Soft goal with their own weight.
UPDATE leagues SET weights = weights || '{"manualConstraints": 5}';
ALTER TABLE leagues ALTER COLUMN weights SET DEFAULT
  '{"lateBalance": 5, "timeslotBalance": 5, "ratingDifference": 5, "rematches": 5, "consecutiveLateOrEarly": 5, "fieldBalance": 5, "manualConstraints": 5}';
