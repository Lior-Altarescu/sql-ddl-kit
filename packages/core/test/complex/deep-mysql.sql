CREATE TABLE edition_labels (
 id int primary key,
 metadata JSON,
 label_code CHAR(64) AS (SHA2(LOWER(metadata ->> '$.profile.tags[0].path'), 256)) STORED,
 qty INT AS (CAST(metadata ->> '$.profile.qty' AS UNSIGNED)) VIRTUAL,
 INDEX label_by_id (id, (CAST(metadata ->> '$.profile.tags[0].path' AS CHAR(128))) DESC)
);
