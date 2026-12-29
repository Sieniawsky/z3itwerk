-- A playoff Game's label in TUC: its bracket position (e.g. A-1) or, in the final Playoff week, its placement (e.g. 1st).
-- Null for Regular season games and for snapshots taken before labels were captured.
ALTER TABLE snapshot_games ADD COLUMN label text;
