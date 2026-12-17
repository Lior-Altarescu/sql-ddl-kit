CREATE TABLE editions (
 id BIGINT PRIMARY KEY,
 payload JSON NOT NULL DEFAULT (JSON_OBJECT('profile', JSON_OBJECT('items', JSON_ARRAY(JSON_OBJECT('sku','sample','qty',1))))),
 first_sku VARCHAR(80) GENERATED ALWAYS AS (JSON_UNQUOTE(JSON_EXTRACT(payload,'$.profile.items[0].sku'))) STORED,
 fingerprint BINARY(32) GENERATED ALWAYS AS (UNHEX(SHA2(CAST(payload AS CHAR CHARACTER SET utf8mb4),256))) STORED,
 CONSTRAINT valid_doc CHECK (JSON_SCHEMA_VALID('{"type":"object","required":["profile"],"properties":{"profile":{"type":"object","required":["items"],"properties":{"items":{"type":"array","minItems":1,"items":{"type":"object","required":["sku","qty"],"properties":{"sku":{"type":"string"},"qty":{"type":"integer","minimum":1}}}}}}}}',payload)) ENFORCED,
 UNIQUE KEY doc_hash (fingerprint),
 KEY sku_lookup (first_sku)
);
