interface Env { AI: Ai; DB: D1Database; TELEGRAM_BOT_TOKEN: string; TELEGRAM_WEBHOOK_SECRET: string; TELEGRAM_OWNER_ID: string; AGENT_NAME: string; MODEL_ID: string; MAX_HISTORY_MESSAGES: string; MAX_DAILY_TURNS: string; }
interface Update { message?: { text?: string; chat: { id: number; type?: string }; from?: { id: number } } }
type Role = "system" | "user" | "assistant";
const json = (value: unknown, status=200) => new Response(JSON.stringify(value), {status,headers:{"content-type":"application/json"}});
async function tg(env:Env,method:string,payload:unknown) { const r=await fetch(`https://api.telegram.org/bot${env.TELEGRAM_BOT_TOKEN}/${method}`,{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify(payload)}); if(!r.ok) throw new Error(`Telegram API ${method}: HTTP ${r.status}`); return r.json(); }
async function send(env:Env,chat:number,text:string) { for(const part of (text.match(/[\\s\\S]{1,3900}/g)??["(empty response)"])) await tg(env,"sendMessage",{chat_id:chat,text:part}); }
async function memories(env:Env,id:string) { const r=await env.DB.prepare("SELECT content FROM explicit_memories WHERE telegram_user_id=? ORDER BY id DESC LIMIT 25").bind(id).all<{content:string}>(); return (r.results??[]).reverse().map(x=>x.content); }
async function answer(env:Env,id:string,prompt:string) {
 const day=new Date().toISOString().slice(0,10), cap=Number(env.MAX_DAILY_TURNS||35);
 const used=await env.DB.prepare("SELECT turns FROM daily_usage WHERE day=? AND telegram_user_id=?").bind(day,id).first<{turns:number}>();
 if((used?.turns??0)>=cap) return "Daily free-usage safety cap reached. It resets at 00:00 UTC; no paid fallback is enabled.";
 const mem=await memories(env,id);
 const rows=await env.DB.prepare("SELECT role,content FROM messages WHERE telegram_user_id=? ORDER BY id DESC LIMIT ?").bind(id,Number(env.MAX_HISTORY_MESSAGES||16)).all<{role:"user"|"assistant";content:string}>();
 const messages:{role:Role;content:string}[]=[{role:"system",content:`You are ${env.AGENT_NAME||"Aster"}, a direct and careful personal assistant. Distinguish verified facts from uncertainty. You have no browsing or external-action tools in this phase. Do not claim to browse or execute actions. Only save memories when the user explicitly invokes /remember. Saved memories:\\n${mem.map((m,i)=>`${i+1}. ${m}`).join("\\n")||"(none)"}`},...(rows.results??[]).reverse().map(x=>({role:x.role,content:x.content})),{role:"user",content:prompt}];
 const out=await env.AI.run(env.MODEL_ID||"@cf/qwen/qwen3.8-27b",{messages,max_tokens:900}) as {response?:string};
 const text=String(out?.response??"").trim(); if(!text) throw new Error("Qwen returned an empty response");
 await env.DB.batch([
 env.DB.prepare("INSERT INTO messages (telegram_user_id,role,content) VALUES (?,'user',?)").bind(id,prompt),
 env.DB.prepare("INSERT INTO messages (telegram_user_id,role,content) VALUES (?,'assistant',?)").bind(id,text),
 env.DB.prepare("INSERT INTO daily_usage (day,telegram_user_id,turns) VALUES (?,?,1) ON CONFLICT(day,telegram_user_id) DO UPDATE SET turns=turns+1").bind(day,id),
 env.DB.prepare("INSERT INTO conversations (telegram_user_id) VALUES (?) ON CONFLICT(telegram_user_id) DO UPDATE SET updated_at=CURRENT_TIMESTAMP").bind(id)
 ]);
 return text;
}


// Compatibility export for the existing CielAgent Durable Object namespace.
// Poker behavior is retired. The class remains exported so existing namespace
// metadata and storage are not deleted during the Worker replacement.
export class CielAgent {
  constructor(_state: DurableObjectState, _env: Env) {}
  async fetch(): Promise<Response> {
    return new Response("Legacy poker agent retired", { status: 410 });
  }
  async alarm(): Promise<void> {}
}

export default { async fetch(req:Request,env:Env):Promise<Response> {
 const u=new URL(req.url);
 if(req.method==="GET"&&u.pathname==="/health") return json({ok:true,agent:env.AGENT_NAME||"Aster",phase:1});
 if(req.method!=="POST"||u.pathname!=="/telegram/webhook") return new Response("Not found",{status:404});
 if(req.headers.get("X-Telegram-Bot-Api-Secret-Token")!==env.TELEGRAM_WEBHOOK_SECRET) return new Response("Unauthorized",{status:401});
 let update:Update; try{update=await req.json() as Update}catch{return new Response("Bad request",{status:400})}
 const m=update.message; if(!m?.text||!m.from) return new Response("OK");
 const id=String(m.from.id); if(m.chat.type && m.chat.type!=="private") return new Response("OK"); if(id!==env.TELEGRAM_OWNER_ID) return new Response("OK");
 const t=m.text.trim();
 try {
  let reply:string;
  if(t==="/start") reply=`I'm ${env.AGENT_NAME||"Aster"}. I'm online. Memory is opt-in only. Use /remember <text>, /memory, /forget, /status or /help.`;
  else if(t==="/help") reply="/remember <text> — save a memory explicitly\n/memory — list saved memories\n/forget — delete saved memories\n/status — daily usage";
  else if(t.startsWith("/remember")) { const v=t.replace(/^\\/remember\\s*/,""); if(!v) reply="Usage: /remember <text>"; else {await env.DB.prepare("INSERT INTO explicit_memories (telegram_user_id,content) VALUES (?,?)").bind(id,v.slice(0,1500)).run();reply="Saved. I will only remember information you explicitly ask me to save.";} }
  else if(t==="/memory") {const a=await memories(env,id);reply=a.length?a.map((v,i)=>`${i+1}. ${v}`).join("\\n"):"No saved memories.";}
  else if(t==="/forget") {await env.DB.prepare("DELETE FROM explicit_memories WHERE telegram_user_id=?").bind(id).run();reply="Explicitly saved memories deleted.";}
  else if(t==="/status") {const day=new Date().toISOString().slice(0,10),x=await env.DB.prepare("SELECT turns FROM daily_usage WHERE day=? AND telegram_user_id=?").bind(day,id).first<{turns:number}>();reply=`Agent: ${env.AGENT_NAME||"Aster"}\\nModel: ${env.MODEL_ID}\\nTurns: ${x?.turns??0}/${env.MAX_DAILY_TURNS||35}\\nMemory: explicit-save only`;}
  else reply=await answer(env,id,t);
  await send(env,m.chat.id,reply);
 } catch(e) { await send(env,m.chat.id,`Request failed: ${e instanceof Error?e.message:"unknown error"}`); }
 return new Response("OK");
} };
