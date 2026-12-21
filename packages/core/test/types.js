export function casesFor({ dialect, version }) {
  const mysql = dialect === "mysql";
  const basic = mysql
    ? "TINYINT SMALLINT MEDIUMINT MIDDLEINT INT INTEGER BIGINT INT1 INT2 INT3 INT4 INT8 BOOL BOOLEAN SERIAL FLOAT FLOAT4 FLOAT8 DOUBLE REAL DEC DECIMAL NUMERIC FIXED YEAR DATE TIME TIMESTAMP DATETIME BIT CHAR CHARACTER NCHAR BINARY TINYTEXT TEXT MEDIUMTEXT LONGTEXT TINYBLOB BLOB MEDIUMBLOB LONGBLOB LONG JSON GEOMETRY POINT POLYGON LINESTRING MULTIPOINT MULTILINESTRING MULTIPOLYGON GEOMCOLLECTION GEOMETRYCOLLECTION"
    : 'SMALLINT INTEGER BIGINT INT REAL SMALLSERIAL SERIAL BIGSERIAL SERIAL2 SERIAL4 SERIAL8 BOOLEAN DEC DECIMAL FLOAT CHARACTER VARCHAR NCHAR aclitem bit bool box bpchar bytea "char" cid cidr circle date datemultirange daterange float4 float8 gtsvector inet int2 int2vector int4 int4multirange int4range int8 int8multirange int8range interval json jsonb jsonpath line lseg macaddr macaddr8 money name numeric nummultirange numrange oid oidvector path pg_brin_bloom_summary pg_brin_minmax_multi_summary pg_dependencies pg_lsn pg_mcv_list pg_ndistinct pg_node_tree pg_snapshot point polygon refcursor regclass regcollation regconfig regdictionary regnamespace regoper regoperator regproc regprocedure regrole regtype text tid time timestamp timestamptz timetz tsmultirange tsquery tsrange tstzmultirange tstzrange tsvector txid_snapshot uuid varbit varchar xid xid8 xml';
  const extra = mysql
    ? "INT(11) ZEROFILL|INT SIGNED|INT UNSIGNED|FLOAT(8,2)|DOUBLE PRECISION|DEC(9,2) UNSIGNED|YEAR(4)|NATIONAL CHAR(5)|NATIONAL VARCHAR(5)|NCHAR(4)|NVARCHAR(6)|NCHAR VARYING(5)|CHAR VARYING(5)|VARCHAR(10) BINARY|CHAR ASCII|CHAR UNICODE|VARCHAR(5) BYTE|TEXT(30)|LONG VARCHAR|LONG VARBINARY|CHARACTER VARYING(8)|VARBINARY(8)|POINT SRID 4326|FLOAT(53)|BIT(64)|BLOB(80000)|TIMESTAMP(6)|DOUBLE(8,2)|DECIMAL(65,30)|NUMERIC(2,1)|SET('a','b')|ENUM('x,y','z')|NATIONAL CHARACTER VARYING(6)|VARCHARACTER(8)|VARCHAR(10) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin"
    : 'DOUBLE PRECISION|CHARACTER VARYING(20)|NATIONAL CHARACTER VARYING(6)|BIT VARYING(16)|TIME(7) WITH TIME ZONE|TIMESTAMP WITHOUT TIME ZONE|INTEGER ARRAY[3]|TEXT ARRAY|INT[][]|NUMERIC(4,-2)|NUMERIC(2,4)|INTERVAL YEAR TO MONTH|INTERVAL DAY TO SECOND(3)|INTERVAL SECOND(2)|INTERVAL(4)|FLOAT(42)|TEXT COLLATE "C"|pg_catalog.int4|NCHAR VARYING(8)';
  const valid = [...basic.split(" "), ...extra.split("|")];
  if (version === "19") valid.push("oid8", "regdatabase");
  const invalid = mysql
    ? [
        "UUID",
        "INET",
        "VARCHAR",
        "VARBINARY",
        "YEAR(2)",
        "TIME(7)",
        "DECIMAL(4,5)",
        "VECTOR(16384)",
        "BIT(65)",
        "ENUM(1)",
        "INT[]",
        "INT(4,2)",
        "INT WITH TIME ZONE",
      ]
    : [
        "INTEGER(10)",
        "BIT(0)",
        "NUMERIC(1001,0)",
        "FLOAT(54)",
        "INTERVAL YEAR TO DAY",
        "INT UNSIGNED",
        "VARCHAR(0)",
        "INT WITH TIME ZONE",
        "DOUBLE",
        "TEXT(5)",
      ];
  if (mysql) (version === "8.4" ? invalid : valid).push("VECTOR", "VECTOR(32)");
  return { valid, invalid };
}
