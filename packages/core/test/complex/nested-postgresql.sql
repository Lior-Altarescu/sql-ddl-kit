CREATE EXTENSION IF NOT EXISTS pgcrypto;
CREATE TABLE editions (
 id BIGINT PRIMARY KEY,
 payload JSONB NOT NULL DEFAULT $doc${"profile":{"items":[{"sku":"sample","qty":1}]}}$doc$::jsonb,
 first_sku TEXT GENERATED ALWAYS AS (payload #>> '{profile,items,0,sku}') STORED,
 fingerprint BYTEA GENERATED ALWAYS AS (digest(payload::text, 'sha256')) STORED UNIQUE,
 CONSTRAINT valid_doc CHECK ((payload #> '{profile,items}') IS NOT NULL AND jsonb_typeof(payload #> '{profile,items}') = 'array' AND jsonb_array_length(payload #> '{profile,items}') > 0 AND payload @? '$.profile.items[*] ? (@.qty >= 1 && @.sku.type() == "string")' AND NOT (payload @? '$.profile.items[*] ? (!exists(@.sku) || !exists(@.qty) || @.qty.type() != "number" || @.qty < 1 || @.sku.type() != "string")') AND payload ? 'profile')
);
CREATE INDEX sku_lookup ON editions ((payload['profile']['items'][0]->>'sku'));
CREATE INDEX json_search ON editions USING gin(payload jsonb_path_ops);
