-- Each Field the Sync snapshot's schedule uses, as TUC names it (e.g. LAM B).
CREATE TABLE snapshot_fields (
  snapshot_id bigint NOT NULL REFERENCES sync_snapshots,
  tuc_field_id bigint NOT NULL,
  name text NOT NULL,
  PRIMARY KEY (snapshot_id, tuc_field_id)
);

CREATE TRIGGER snapshot_fields_unchangeable BEFORE UPDATE OR DELETE ON snapshot_fields
  FOR EACH ROW EXECUTE FUNCTION refuse_snapshot_change();

-- Playoff pins: each fixes a Placement game of the final Playoff week to a Field (by TUC name) and Timeslot.
-- The engine's PlayoffPin, as a Run's problem carries it (ADR-0009).
ALTER TABLE leagues ADD COLUMN playoff_pins jsonb NOT NULL DEFAULT
  '[{"placement": 1, "field": "LAM B", "timeslot": "20:00"}, {"placement": 9, "field": "LAM B", "timeslot": "21:00"}]';
