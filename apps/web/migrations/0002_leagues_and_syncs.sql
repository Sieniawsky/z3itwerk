CREATE TABLE leagues (
  id bigserial PRIMARY KEY,
  tuc_url text NOT NULL UNIQUE,
  team_count integer NOT NULL CHECK (team_count > 0),
  field_count integer NOT NULL CHECK (field_count > 0),
  timeslots text[] NOT NULL CHECK (cardinality(timeslots) > 0),
  season_length integer NOT NULL CHECK (season_length > 0),
  blowout_threshold integer NOT NULL CHECK (blowout_threshold > 0),
  rating_window integer NOT NULL CHECK (rating_window > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (team_count = 2 * field_count * cardinality(timeslots))
);

-- The status record a running Sync updates and the UI polls.
CREATE TABLE syncs (
  id bigserial PRIMARY KEY,
  league_id bigint NOT NULL REFERENCES leagues ON DELETE CASCADE,
  status text NOT NULL CHECK (status IN ('running', 'succeeded', 'failed', 'login_required')),
  error text,
  started_at timestamptz NOT NULL DEFAULT now(),
  finished_at timestamptz
);

CREATE UNIQUE INDEX syncs_one_running_per_league ON syncs (league_id) WHERE status = 'running';

CREATE TABLE sync_snapshots (
  id bigserial PRIMARY KEY,
  sync_id bigint NOT NULL UNIQUE REFERENCES syncs,
  league_id bigint NOT NULL REFERENCES leagues,
  previous_snapshot_id bigint REFERENCES sync_snapshots,
  league_name text NOT NULL,
  captured_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE snapshot_teams (
  snapshot_id bigint NOT NULL REFERENCES sync_snapshots,
  tuc_team_id bigint NOT NULL,
  name text NOT NULL,
  rating integer NOT NULL,
  PRIMARY KEY (snapshot_id, tuc_team_id)
);

-- A game without a score (not entered, or not yet played) has a null result.
CREATE TABLE snapshot_games (
  snapshot_id bigint NOT NULL REFERENCES sync_snapshots,
  tuc_game_id bigint NOT NULL,
  week integer NOT NULL,
  date date NOT NULL,
  timeslot text NOT NULL,
  field text NOT NULL,
  home_team_id bigint NOT NULL,
  away_team_id bigint NOT NULL,
  home_score integer,
  away_score integer,
  is_default boolean,
  home_rating_points integer,
  PRIMARY KEY (snapshot_id, tuc_game_id)
);

CREATE FUNCTION refuse_snapshot_change() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'Sync snapshots are unchangeable (%.%)', TG_TABLE_NAME, TG_OP;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER sync_snapshots_unchangeable BEFORE UPDATE OR DELETE ON sync_snapshots
  FOR EACH ROW EXECUTE FUNCTION refuse_snapshot_change();
CREATE TRIGGER snapshot_teams_unchangeable BEFORE UPDATE OR DELETE ON snapshot_teams
  FOR EACH ROW EXECUTE FUNCTION refuse_snapshot_change();
CREATE TRIGGER snapshot_games_unchangeable BEFORE UPDATE OR DELETE ON snapshot_games
  FOR EACH ROW EXECUTE FUNCTION refuse_snapshot_change();
