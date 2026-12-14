import {setTimeout as delay} from "node:timers/promises";
import {listKaitenLocations} from "./kaiten.js";
import {makeEnrichmentApi} from "./enrichment-api.js";
import {HISTORY_LOCK} from "./history.js";

export async function inspectKaitenIncident({pool,config,fetcher=fetch,signal=AbortSignal.timeout(25000)}){
 const db=await pool.connect();
 let locked=false,discard=false;
 try {
  await db.query("BEGIN READ ONLY");
  await db.query("SET LOCAL statement_timeout='5s'");
  const {rows:[lock]}=await db.query("SELECT pg_try_advisory_lock($1) AS free",[HISTORY_LOCK]);
  locked=lock.free;
  if (!locked) throw Object.assign(new Error("Загрузчик занят"),{status:409});
  const space=config.spaceId;
  const {rows:[summary]}=await db.query(`WITH run AS (
   SELECT started_at,finished_at FROM kaiten_reliability_runs WHERE space_id=$1 AND kind='manual'
  ), compared AS (
   SELECT e.source,e.result,e.http_status,e.last_attempt_at,
    CASE e.source WHEN 'children' THEN c.data->'children_ids'
     WHEN 'tags' THEN c.data->'tag_ids' WHEN 'links' THEN c.data->'external_links' END AS raw_values,
    e.payload, confirmed.subject IS NOT NULL AS confirmed, e.source_version=COALESCE(extract(epoch FROM c.updated_at)::text,'') AS same_version
   FROM kaiten_enrichment_sources e JOIN kaiten_cards c ON c.space_id=e.space_id AND c.id::text=e.subject
   LEFT JOIN kaiten_enrichment_sources confirmed ON confirmed.space_id=e.space_id AND confirmed.subject=e.subject
    AND confirmed.source=e.source||'_confirmed' AND confirmed.source_version=e.source_version AND confirmed.last_success_at=e.last_success_at
   WHERE e.space_id=$1 AND e.source NOT IN ('children_confirmed','tags_confirmed')
  ), expected AS (
   SELECT DISTINCT v.source,v.id FROM kaiten_cards c CROSS JOIN LATERAL (VALUES
    ('boards',board_id::text),('types',data->>'type_id'),('select-values:428033',
     COALESCE(data->'properties'->>'id_428033',data->'properties'->>'428033'))) v(source,id)
   WHERE c.space_id=$1 AND v.id ~ '^[1-9][0-9]*$'
   UNION SELECT 'users', m.id FROM kaiten_cards c
    CROSS JOIN LATERAL jsonb_array_elements_text(c.member_ids) m(id) WHERE c.space_id=$1
   UNION SELECT 'users',owner_id::text FROM kaiten_cards WHERE space_id=$1 AND owner_id IS NOT NULL
   UNION SELECT 'tags', m.id FROM kaiten_cards c CROSS JOIN LATERAL
    jsonb_array_elements_text(CASE WHEN jsonb_typeof(c.data->'tag_ids')='array' THEN c.data->'tag_ids' ELSE '[]' END) m(id)
    WHERE c.space_id=$1 AND m.id ~ '^[1-9][0-9]*$'
   UNION SELECT 'properties',regexp_replace(k.name,'^id_','') FROM kaiten_cards c CROSS JOIN LATERAL
    jsonb_object_keys(CASE WHEN jsonb_typeof(c.data->'properties')='object' THEN c.data->'properties' ELSE '{}' END) k(name)
    WHERE c.space_id=$1 AND k.name ~ '^(id_)?[1-9][0-9]*$'
  )
  SELECT (SELECT row_to_json(run) FROM run) AS window,
   (SELECT jsonb_agg(t) FROM (SELECT source,result,http_status,count(*)::int AS records
    FROM compared,run WHERE last_attempt_at BETWEEN started_at AND finished_at GROUP BY 1,2,3) t) AS source_results,
   (SELECT jsonb_agg(t) FROM (SELECT result,http_status,count(*)::int AS records
    FROM kaiten_history_loads h,run WHERE h.space_id=$1 AND h.last_attempt_at BETWEEN started_at AND finished_at GROUP BY 1,2) t)
   AS history_results,
   (SELECT jsonb_agg(t) FROM (SELECT e.source,count(*)::int AS expected,
    count(*) FILTER(WHERE d.entity_id IS NULL)::int AS missing,
    count(*) FILTER(WHERE d.entity_id IS NOT NULL AND COALESCE(d.value->>'name',d.value->>'title',d.value->>'value','')='')::int AS without_name
    FROM expected e LEFT JOIN LATERAL (
     SELECT entity_id,value FROM kaiten_dictionary_versions d WHERE d.space_id=$1 AND d.entity_id=e.id
      AND d.replaced_at IS NULL AND (d.source=e.source OR e.source='properties' AND d.source='property:'||e.id
       OR e.source='select-values:428033' AND d.source='catalog-values:428033')
     ORDER BY (d.source=e.source) DESC LIMIT 1
    ) d ON TRUE GROUP BY 1) t) AS dictionary_coverage,
   (SELECT jsonb_agg(t) FROM (SELECT source,count(*)::int AS records,
    count(*) FILTER(WHERE NOT same_version)::int AS stale,
    count(*) FILTER(WHERE raw_values IS NULL)::int AS raw_missing,
    count(*) FILTER(WHERE same_version AND raw_values IS NOT NULL AND payload='[]' AND NOT confirmed AND source IN ('children','tags'))::int AS legacy_ambiguous,
    count(*) FILTER(WHERE same_version AND jsonb_typeof(raw_values)='array'
     AND jsonb_typeof(payload)='array' AND (payload<>'[]' OR source='links' OR confirmed)
     AND (SELECT array_agg(DISTINCT COALESCE(x->>'id',x#>>'{}') ORDER BY COALESCE(x->>'id',x#>>'{}'))
          FROM jsonb_array_elements(CASE WHEN jsonb_typeof(raw_values)='array' THEN raw_values ELSE '[]' END) x)
       IS DISTINCT FROM (SELECT array_agg(DISTINCT COALESCE(x->>'id',x#>>'{}') ORDER BY COALESCE(x->>'id',x#>>'{}'))
          FROM jsonb_array_elements(CASE WHEN jsonb_typeof(payload)='array' THEN payload ELSE '[]' END) x))::int AS different_ids
    FROM compared WHERE source IN ('children','links','tags') GROUP BY 1) t) AS comparisons`,[space]);
  const {rows:sample}=await db.query(`WITH candidates AS (
   SELECT c.id,c.board_id,h.last_attempt_at,EXISTS (SELECT FROM kaiten_location_events e
    WHERE e.space_id=c.space_id AND e.card_id=c.id AND e.author_id IS NULL AND e.author_checked_at IS NULL
     AND e.author_field_present) AS invalid_authors,h.result='error' AS failed
   FROM kaiten_history_loads h JOIN kaiten_cards c ON c.space_id=h.space_id AND c.id=h.card_id
   WHERE h.space_id=$1
  ), ranked AS (
   SELECT *,row_number() OVER(PARTITION BY invalid_authors,board_id ORDER BY last_attempt_at DESC,id) AS position
   FROM candidates WHERE invalid_authors OR failed
  )
  SELECT id,invalid_authors FROM ranked ORDER BY invalid_authors DESC,position,id LIMIT 6`,[space]);
  const {rows:checklists}=await db.query(`SELECT c.id FROM kaiten_enrichment_sources e JOIN kaiten_cards c
   ON c.space_id=e.space_id AND c.id::text=e.subject WHERE e.space_id=$1 AND e.source='checklists'
   AND e.result IN ('error','empty') ORDER BY e.last_attempt_at DESC,c.id LIMIT 3`,[space]);
  await db.query("COMMIT");
  const historyProbe=[];
  let requests=0;
  for (const {id,invalid_authors} of sample) {
   if (requests) await delay(250,undefined,{signal}).catch(()=>{});
   if (signal.aborted) break;
   try {
    const rows=await listKaitenLocations({base:config.kaitenBase,token:config.kaitenToken,cardId:id,
     maxAttempts:1,
     fetcher:(url,options)=>{
      requests++;
      return fetcher(url,{...options,signal:AbortSignal.any([options.signal,signal,AbortSignal.timeout(3500)])});
     }});
    const authorIssues={};
    for (const row of rows) if(row.author_issue) authorIssues[row.author_issue]=(authorIssues[row.author_issue]??0)+1;
    historyProbe.push({cohort:invalid_authors?"invalid_author":"failed_history",http:200,authorIssues,events:rows.length,invalidAuthors:rows.filter(r=>r.author_invalid).length,
     missingAuthorField:rows.filter(r=>!r.author_field_present).length});
   } catch(error) {
    historyProbe.push({http:error.status??null,reason:error.reason??"http"});
    if ([401,403,429].includes(error.status)) break;
   }
  }
  const checklistProbe=[];
  const api=makeEnrichmentApi({config,fetcher,signal,maxRequests:3,maxAttempts:1});
  if (!historyProbe.some(row=>[401,403,429].includes(row.http))) {
   for (const {id} of checklists) {
    if (signal.aborted) break;
    try {
     const {data,status}=await api.get("/cards/"+id,{broken_api:false});
     const arrays=Array.isArray(data?.checklists);
     checklistProbe.push({http:status,result:arrays?(data.checklists.length?"present":"empty"):
      !data||!Object.hasOwn(data,"checklists")?"missing":data.checklists===null?"null":"invalid"});
    } catch(error) {
     checklistProbe.push({http:error.status??null,reason:error.reason??"http"});
     if ([401,403,429].includes(error.status)) break;
    }
   }
  }
  return {...summary,probe:{plannedHistory:sample.length,plannedChecklists:checklists.length,
   requests:requests+api.count(),history:historyProbe,checklists:checklistProbe}};
 } catch(error) {
  await db.query("ROLLBACK").catch(()=>{});
  throw error;
 } finally {
  if(locked) try {await db.query("SELECT pg_advisory_unlock($1)",[HISTORY_LOCK]);} catch {discard=true;}
  db.release(discard);
 }
}
