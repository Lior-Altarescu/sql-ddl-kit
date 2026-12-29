CREATE TABLE editions (
    id INT AUTO_INCREMENT PRIMARY KEY,
    attributes JSON NOT NULL,
    edition_code CHAR(64) GENERATED ALWAYS AS (
        SHA2(LOWER(attributes ->> '$.format'), 256)
    ) VIRTUAL,
    INDEX idx_edition_code (edition_code)
);
