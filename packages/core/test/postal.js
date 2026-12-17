export const installPostal = `cd "$(pg_config --sharedir)/extension"
cat > ddl_postal.control <<'EXT'
default_version='1.0'
relocatable=true
EXT
cat > ddl_postal--1.0.sql <<'EXT'
CREATE DOMAIN postal_code AS text CHECK(length(VALUE)=5);
CREATE FUNCTION postal_label(postal_code) RETURNS text LANGUAGE sql IMMUTABLE AS 'SELECT upper($1::text)';
EXT`;
