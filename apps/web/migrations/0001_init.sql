CREATE TABLE app_meta (
  id integer PRIMARY KEY,
  schema_version text NOT NULL
);

INSERT INTO app_meta (id, schema_version) VALUES (1, '1');
