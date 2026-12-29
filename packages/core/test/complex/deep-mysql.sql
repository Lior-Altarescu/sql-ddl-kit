CREATE TABLE edition_labels (
 id int primary key,
 attributes JSON,
 label_code CHAR(64) AS (SHA2(LOWER(attributes ->> '$.printing.labels[0].name'), 256)) STORED,
 qty INT AS (CAST(attributes ->> '$.printing.qty' AS UNSIGNED)) VIRTUAL,
 INDEX label_by_id (id, (CAST(attributes ->> '$.printing.labels[0].name' AS CHAR(128))) DESC)
);
