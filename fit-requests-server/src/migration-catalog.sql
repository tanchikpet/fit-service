SELECT c.relname AS name, c.relkind AS kind,
 ARRAY(SELECT jsonb_build_array(a.attname,format_type(a.atttypid,a.atttypmod),a.attnotnull,
   a.attidentity,pg_get_expr(d.adbin,d.adrelid)) FROM pg_attribute a
   LEFT JOIN pg_attrdef d ON d.adrelid=a.attrelid AND d.adnum=a.attnum
   WHERE a.attrelid=c.oid AND a.attnum>0 AND NOT a.attisdropped ORDER BY a.attname) AS columns,
 ARRAY(SELECT pg_get_constraintdef(x.oid) FROM pg_constraint x
   WHERE x.conrelid=c.oid AND x.contype<>'n' AND x.convalidated ORDER BY pg_get_constraintdef(x.oid)) AS constraints,
 ARRAY(SELECT jsonb_build_array(ci.relname,i.indisunique,i.indisprimary,
    substring(pg_get_indexdef(i.indexrelid) from ' USING .*')) FROM pg_index i
   JOIN pg_class ci ON ci.oid=i.indexrelid WHERE i.indrelid=c.oid AND i.indisvalid AND i.indisready
   ORDER BY ci.relname) AS indexes
FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
WHERE n.nspname=current_schema() AND c.relname=ANY($1::text[])
ORDER BY c.relname;
