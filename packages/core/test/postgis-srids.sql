CREATE FUNCTION pg_temp.accepts_geography(s int) RETURNS boolean LANGUAGE plpgsql AS $$
BEGIN
  PERFORM geography_typmod_in(ARRAY['Point'::cstring,s::text::cstring]);
  RETURN true;
EXCEPTION WHEN OTHERS THEN
  IF SQLERRM NOT LIKE 'Only lon/lat%' THEN RAISE; END IF;
  RETURN false;
END $$;
SELECT srid, pg_temp.accepts_geography(srid) FROM spatial_ref_sys ORDER BY srid;
