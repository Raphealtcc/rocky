const json = (data, status = 200, origin = "*") => new Response(JSON.stringify(data), { status, headers: { "content-type": "application/json; charset=utf-8", "access-control-allow-origin": origin, "access-control-allow-methods": "GET,POST,OPTIONS", "access-control-allow-headers": "content-type" } });
function corsOrigin(request) { const origin = request.headers.get("Origin") || ""; return origin.startsWith("chrome-extension://") || origin.startsWith("http://localhost") ? origin : "*"; }
export default {
 async fetch(request, env) {
  const origin = corsOrigin(request);
  if (request.method === "OPTIONS") return new Response(null,{headers:{"access-control-allow-origin":origin,"access-control-allow-methods":"GET,POST,OPTIONS","access-control-allow-headers":"content-type"}});
  const url = new URL(request.url);
  try {
   if (url.pathname === "/api/health" && request.method === "GET") return json({ok:true,service:"kinetik-fantasy-sentinel",mode:"candidate-and-visit-tracking"},200,origin);
   if (url.pathname === "/api/candidates" && request.method === "GET") {
    const status=url.searchParams.get("status")||"queued";
    const {results}=await env.DB.prepare("SELECT id,url,title,source,media_type,classification,confidence,published_at,status,discovered_at,visited_at FROM candidates WHERE status=? ORDER BY discovered_at DESC LIMIT 100").bind(status).all();
    return json({candidates:results},200,origin);
   }
   if (url.pathname === "/api/candidates" && request.method === "POST") {
    const body=await request.json(); if(!body.url||typeof body.url!=="string") return json({error:"A URL is required"},400,origin);
    let parsed; try{parsed=new URL(body.url)}catch{return json({error:"Invalid URL"},400,origin)}
    if(!["http:","https:"].includes(parsed.protocol)) return json({error:"Only HTTP(S) URLs are accepted"},400,origin);
    const result=await env.DB.prepare("INSERT INTO candidates (url,title,source,media_type,classification,confidence,published_at) VALUES (?,?,?,?,?,?,?) ON CONFLICT(url) DO NOTHING").bind(parsed.toString(),body.title||null,body.source||parsed.hostname,body.media_type||"unknown",body.classification||"unclassified",Math.max(0,Math.min(1,Number(body.confidence)||0)),body.published_at||null).run();
    return json({ok:true,inserted:result.meta?.changes===1},201,origin);
   }
   if (url.pathname === "/api/visits" && request.method === "POST") {
    const body=await request.json(); if(!Number.isInteger(body.candidate_id)) return json({error:"candidate_id is required"},400,origin);
    await env.DB.prepare("UPDATE candidates SET status='visited',visited_at=CURRENT_TIMESTAMP WHERE id=?").bind(body.candidate_id).run();
    await env.DB.prepare("INSERT INTO activity_records (candidate_id,event_type,details) VALUES (?,'user_confirmed_visit',?)").bind(body.candidate_id,JSON.stringify({source:"browser-companion"})).run();
    return json({ok:true,note:"Visit recorded; this is not a KINETK scan or points confirmation."},200,origin);
   }
   if(url.pathname==="/api/activity"&&request.method==="GET"){const {results}=await env.DB.prepare("SELECT id,candidate_id,event_type,details,created_at FROM activity_records ORDER BY created_at DESC LIMIT 100").all();return json({activity:results},200,origin)}
   return json({error:"Not found"},404,origin);
  } catch(error){return json({error:"Internal error",message:error.message},500,origin)}
 },
 async scheduled(controller,env,ctx){ctx.waitUntil(Promise.resolve())}
};
