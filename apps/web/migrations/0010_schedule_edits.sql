-- A hand-edited Schedule is a new row with its parent's problem and the engine's score of the edited games; the
-- parent row is never changed.
ALTER TABLE runs ADD COLUMN parent_id bigint REFERENCES runs ON DELETE CASCADE;
