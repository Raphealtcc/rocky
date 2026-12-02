import {liveBuy,liveSell} from "./live";
interface Env {
 DB:D1Database; AI:Ai; BOT_ENABLED?:string; TRADING_MODE?:string; LIVE_TRADING_ENABLED?:string; LIVE_KILL_SWITCH?:string;
 TRADE_SIZE_USDC?:string; MAX_OPEN_POSITIONS?:string; MAX_DAILY_LOSS_USDC?:string; MIN_LIQUIDITY_USD?:string;
 MIN_VOLUME_1H_USD?:string; MIN_MOMENTUM_SCORE?:string; MIN_TOKEN_AGE_MINUTES?:string; MAX_TOKEN_AGE_MINUTES?:string;
 PAPER_GAS_USD?:string; STOP_LOSS_PCT?:string; TAKE_PROFIT_PCT?:string; TRAILING_STOP_PCT?:string;
 TRAILING_ACTIVATION_PCT?:string; MAX_HOLD_MINUTES?:string; GOPLUS_API_KEY?:string;
 TELEGRAM_ALERT_BOT_TOKEN?:string; TELEGRAM_ALERT_CHAT_ID?:string; ETH_RPC_URL?:string; TRADING_PRIVATE_KEY?:string; ZEROX_API_KEY?:string; PAPER_START_USDC?:string; QWEN_MODEL?:string; QWEN_MAX_REVIEWS_PER_DAY?:string; QWEN_REVIEW_INTERVAL_SECONDS?:string; QWEN_CACHE_MINUTES?:string;
}
type Candidate={address:string;symbol:string;name:string;pool:string;dex:string;price:number;liquidity:number;volume:number;change:number;change5:number;buys:number;sells:number;buys5:number;sells5:number;age:number;marketCap:number};
function marketCapBand(v:number){return v<=0?"unknown":v<100000?"micro":v<1000000?"low":v<10000000?"mid":v<100000000?"high":"large";}
const json=(x:unknown,s=200)=>new Response(JSON.stringify(x),{status:s,headers:{"content-type":"application/json","cache-control":"no-store"}});
const num=(x:any)=>Number.isFinite(Number(x))?Number(x):0;
const val=(x:string|undefined,d:number)=>x&&Number.isFinite(Number(x))?Number(x):d;
async function setting(e:Env,k:string,d:string){const x=await e.DB.prepare("SELECT value FROM bot_settings WHERE key=?").bind(k).first<{value:string}>();return x?.value??d;}
async function set(e:Env,k:string,v:string){await e.DB.prepare("INSERT INTO bot_settings(key,value,updated_at) VALUES(?,?,CURRENT_TIMESTAMP) ON CONFLICT(key) DO UPDATE SET value=excluded.value,updated_at=CURRENT_TIMESTAMP").bind(k,v).run();}
async function notify(e:Env,t:string){const icon=/failed|error|unavailable|429/i.test(t)?"⚠️":"🛰️";await notifyHtml(e,icon+" <b>KINETIK SYSTEM</b>\n"+escapeHtml(t));}
function escapeHtml(value:any){return String(value??"").replace(/&/g,"&amp;").replace(/</g,"&lt;").replace(/>/g,"&gt;").replace(/"/g,"&quot;");}
async function notifyHtml(e:Env,t:string){
 if(!e.TELEGRAM_ALERT_BOT_TOKEN||!e.TELEGRAM_ALERT_CHAT_ID)return;
 const r=await fetch("https://api.telegram.org/bot"+e.TELEGRAM_ALERT_BOT_TOKEN+"/sendMessage",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({chat_id:e.TELEGRAM_ALERT_CHAT_ID,text:t,parse_mode:"HTML",disable_web_page_preview:true})});
 if(!r.ok)throw new Error("Telegram HTML send failed: "+r.status);
}
function addr(id:string){return id.includes("_")?id.slice(id.indexOf("_")+1):id;}


async function discoverDexPaprika():Promise<Candidate[]>{
 const base="https://api.dexpaprika.com/networks/ethereum/pools/search";
 const since=Math.floor(Date.now()/1000)-30*86400;
 const urls=[
  base+"?liquidity_usd_min=1500&liquidity_usd_max=500000&volume_usd_24h_min=100&txns_24h_min=2&order_by=volume_usd_24h&sort=desc&limit=20",
  base+"?liquidity_usd_min=1500&liquidity_usd_max=500000&txns_24h_min=2&price_change_percentage_1h_min=-8&order_by=price_change_percentage_1h&sort=desc&limit=20",
  base+"?liquidity_usd_min=1500&liquidity_usd_max=500000&txns_24h_min=2&created_after="+since+"&order_by=created_at&sort=desc&limit=30",
  base+"?liquidity_usd_min=1500&liquidity_usd_max=500000&txns_24h_min=2&order_by=liquidity_usd&sort=desc&limit=30"
 ];
 const lists=await Promise.allSettled(urls.map(async url=>{
  const r=await fetch(url,{headers:{accept:"application/json","user-agent":"Kinetik/3.1"}});
  if(!r.ok)throw new Error("DexPaprika pools "+r.status);
  const j=await r.json() as any;return Array.isArray(j.results)?j.results:[];
 }));
 const pools=new Map<string,any>();
 for(let i=0;i<lists.length;i++){
  const x=lists[i];if(x.status!=="fulfilled")continue;
  const take=3;
  for(const p of x.value.slice(0,take))if(p?.id&&String(p.id).startsWith("0x")&&!pools.has(String(p.id).toLowerCase()))pools.set(String(p.id).toLowerCase(),p);
 }
 const ranked=[...pools.values()].slice(0,12);
 const stable=new Set(["0xc02aaa39b223fe8d0a0e5c4f27ead9083c756cc2","0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48","0xdac17f958d2ee523a2206206994597c13d831ec7","0x6b175474e89094c44da98b954eedeac495271d0f"]);
 const details=await Promise.allSettled(ranked.map(async p=>{
  const r=await fetch("https://api.dexpaprika.com/networks/ethereum/pools/"+p.id,{headers:{accept:"application/json","user-agent":"Kinetik/3.1"}});
  if(!r.ok)throw new Error("DexPaprika pool detail "+r.status);
  return {pool:p,detail:await r.json() as any};
 }));
 const out=new Map<string,Candidate>();
 for(const item of details){
  if(item.status!=="fulfilled")continue;
  const {pool:p,detail:d}=item.value;
  const tokens=Array.isArray(d.tokens)?d.tokens:[];
  const baseId=String(d.base_token_id??"").toLowerCase(),zero="0x0000000000000000000000000000000000000000";
  const updated=Date.parse(d.last_updated??d.price_time??"");
  if(!updated||Date.now()-updated>10*60*1000)continue;
  const token=tokens.filter((t:any)=>{
   const id=String(t.id??"").toLowerCase(),cap=num(t.fdv??t.market_cap_usd);
   return /^0x[a-f0-9]{40}$/.test(id)&&!stable.has(id)&&id!==zero&&cap>0&&cap<=1000000;
  }).sort((a:any,b:any)=>num(a.fdv??a.market_cap_usd)-num(b.fdv??b.market_cap_usd))[0];
  if(!token)continue;
  const address=String(token.id??"").toLowerCase(),isBase=address===baseId;
  const cap=num(token.fdv??token.market_cap_usd),supply=num(token.total_supply)/Math.pow(10,num(token.decimals));
  const h=d["1h"]??{},m=d["5m"]??{},created=Date.parse(d.created_at??p.created_at??"");
  const invert=(x:number)=>x<=-99?0:(1/(1+x/100)-1)*100;
  const price=isBase?num(d.last_price_usd??d.last_price):(supply>0?cap/supply:0);
  const liquidity=num(p.liquidity_usd);
  const c:Candidate={
   address,symbol:String(token.symbol??"UNKNOWN").slice(0,24),name:String(token.name??"Unknown").slice(0,64),
   pool:String(d.id??p.id),dex:String(d.dex_id??p.dex_id??"dexpaprika"),
   price,liquidity,volume:num(h.volume_usd)||num(p.volume_usd_24h)/24,
   change:isBase?num(h.last_price_usd_change):invert(num(h.last_price_usd_change)),
   change5:isBase?num(m.last_price_usd_change):invert(num(m.last_price_usd_change)),
   buys:isBase?num(h.buys):num(h.sells),sells:isBase?num(h.sells):num(h.buys),
   buys5:isBase?num(m.buys):num(m.sells),sells5:isBase?num(m.sells):num(m.buys),
   age:created?(Date.now()-created)/60000:999999,marketCap:cap
  };
  if(!price||liquidity<=0)continue;
  const old=out.get(address);if(!old||c.liquidity>old.liquidity)out.set(address,c);
 }
 return [...out.values()].sort((a,b)=>b.volume-a.volume);
}

async function discoverDexScreener(e:Env):Promise<Candidate[]>{
 const headers={accept:"application/json","user-agent":"KinetikLowCapScanner/3.0"};
 const terms=["pepe","meme","inu","frog","wojak","dog","cat","shib","floki","mog","degen","based"];
 const requests=terms.map(async term=>{
  const r=await fetch("https://api.dexscreener.com/latest/dex/search?q="+encodeURIComponent(term),{headers});
  if(!r.ok)throw new Error("DEX Screener search "+term+" "+r.status);
  const j=await r.json() as any;return Array.isArray(j.pairs)?j.pairs:[];
 });
 const settled=await Promise.allSettled(requests);
 const pairs:any[]=[];
 for(const x of settled)if(x.status==="fulfilled")pairs.push(...x.value);
 // Refresh previously vetted low-cap watchlist tokens even when discovery feeds fail.
 const watched=await e.DB.prepare("SELECT t.address,t.market_cap_usd,t.market_cap_band FROM tokens t WHERE t.market_cap_usd>0 AND t.market_cap_usd<=1000000 ORDER BY t.last_seen_at DESC LIMIT 30").all<any>();
 const watchAddresses=(watched.results??[]).map((x:any)=>String(x.address).toLowerCase()).filter((x:string)=>/^0x[a-f0-9]{40}$/.test(x));
 for(let i=0;i<watchAddresses.length;i+=30){
  const batch=watchAddresses.slice(i,i+30);
  if(!batch.length)continue;
  try{const r=await fetch("https://api.dexscreener.com/tokens/v1/ethereum/"+batch.join(","),{headers});if(r.ok){const j=await r.json() as any;pairs.push(...(Array.isArray(j)?j:[]));}}catch{}
 }
 const now=Date.now(),out=new Map<string,Candidate>();
 for(const p of pairs){
  if(String(p.chainId).toLowerCase()!=="ethereum"||!p.baseToken)continue;
  const token=String(p.baseToken.address??"").toLowerCase(),price=num(p.priceUsd),liquidity=num(p.liquidity?.usd);
  const cap=num(p.marketCap??p.fdv??0);
  if(!/^0x[a-f0-9]{40}$/.test(token)||!price||!p.pairAddress||cap<=0||cap>1000000)continue;
  const tx=p.txns??{},tx1=tx.h1??{},tx5=tx.m5??{},created=num(p.pairCreatedAt);
  const c:Candidate={address:token,symbol:String(p.baseToken.symbol??"UNKNOWN").slice(0,24),name:String(p.baseToken.name??"Unknown").slice(0,64),pool:String(p.pairAddress),dex:String(p.dexId??"unknown"),price,liquidity,volume:num(p.volume?.h1),change:num(p.priceChange?.h1),change5:num(p.priceChange?.m5),buys:num(tx1.buys),sells:num(tx1.sells),buys5:num(tx5.buys),sells5:num(tx5.sells),age:created?(now-created)/60000:999999,marketCap:cap};
  const old=out.get(token);if(!old||c.liquidity>old.liquidity)out.set(token,c);
 }
 const paprika=await discoverDexPaprika().catch(()=>[]);
 for(const candidate of paprika){const old=out.get(candidate.address);if(!old||candidate.volume>old.volume)out.set(candidate.address,candidate);}
 return [...out.values()].filter(x=>x.marketCap>0&&x.marketCap<=1000000).sort((a,b)=>b.volume-a.volume).slice(0,60);
}
async function discover(e:Env):Promise<Candidate[]>{
 const now=Math.floor(Date.now()/1000);
 const cached=await e.DB.prepare("SELECT payload_json,fetched_at,retry_after,failure_count FROM discovery_cache WHERE id=1").first<any>();
 const parseCache=():Candidate[]=>{try{return cached?.payload_json?JSON.parse(cached.payload_json):[];}catch{return[];}};
 const stale=parseCache().filter(c=>c.marketCap>0&&c.marketCap<=1000000);
 // Reuse the shared feed for five minutes. During an upstream cooldown, serve stale
 // candidates for up to 30 minutes instead of hammering GeckoTerminal every cron tick.
 if(cached?.payload_json&&now-num(cached.fetched_at)<300)return stale;
 if(cached?.retry_after&&now<num(cached.retry_after)){
  if(now-num(cached.fetched_at)<300)return stale;
  try{
   const fallback=await discoverDexScreener(e);
   if(fallback.length){
    await e.DB.prepare("INSERT INTO discovery_cache(id,payload_json,fetched_at,retry_after,failure_count,last_error) VALUES(1,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET payload_json=excluded.payload_json,fetched_at=excluded.fetched_at,retry_after=excluded.retry_after,failure_count=excluded.failure_count,last_error=excluded.last_error")
     .bind(JSON.stringify(fallback),now,num(cached.retry_after),num(cached.failure_count),"GeckoTerminal cooldown; DexPaprika + DEX Screener fallback active").run();
    return fallback;
   }
  }catch{}
  return now-num(cached.fetched_at)<1800?stale:[];
 }
 const sources=["trending_pools","new_pools","pools?sort=h24_volume_usd_desc"];
 const source=sources[Math.floor(now/300)%sources.length];
 const headers={accept:"application/json","user-agent":"KinetikLowCapScanner/3.0"};
 const url="https://api.geckoterminal.com/api/v2/networks/eth/"+source+(source.includes("?")?"&":"?")+"page=1&include=base_token,quote_token,dex";
 try{
  const r=await fetch(url,{headers:{accept:"application/json;version=20230203","user-agent":"KinetikPaperTrader/2.0"}});
  if(!r.ok){
   if(r.status===429){
    const retryHeader=Number(r.headers.get("retry-after")??0);
    const failures=Math.min(8,num(cached?.failure_count)+1);
    const cooldown=Math.max(retryHeader,Math.min(1800,60*Math.pow(2,failures-1)));
    try{
     const fallback=await discoverDexScreener(e);
     if(fallback.length){
      await e.DB.prepare("INSERT INTO discovery_cache(id,payload_json,fetched_at,retry_after,failure_count,last_error) VALUES(1,?,?,?,? ,?) ON CONFLICT(id) DO UPDATE SET payload_json=excluded.payload_json,fetched_at=excluded.fetched_at,retry_after=excluded.retry_after,failure_count=excluded.failure_count,last_error=excluded.last_error")
       .bind(JSON.stringify(fallback),now,now+cooldown,failures,"GeckoTerminal 429; using DEX Screener fallback").run();
      return fallback;
     }
    }catch(fallbackError){
     await e.DB.prepare("INSERT INTO discovery_cache(id,payload_json,fetched_at,retry_after,failure_count,last_error) VALUES(1,?,?,?,? ,?) ON CONFLICT(id) DO UPDATE SET retry_after=excluded.retry_after,failure_count=excluded.failure_count,last_error=excluded.last_error")
      .bind(cached?.payload_json??"[]",num(cached?.fetched_at),now+cooldown,failures,"GeckoTerminal 429; DEX Screener fallback: "+String(fallbackError).slice(0,160)).run();
     return now-num(cached?.fetched_at)<1800?stale:[];
    }
    await e.DB.prepare("INSERT INTO discovery_cache(id,payload_json,fetched_at,retry_after,failure_count,last_error) VALUES(1,?,?,?,? ,?) ON CONFLICT(id) DO UPDATE SET retry_after=excluded.retry_after,failure_count=excluded.failure_count,last_error=excluded.last_error")
     .bind(cached?.payload_json??"[]",num(cached?.fetched_at),now+cooldown,failures,"GeckoTerminal 429; DEX Screener fallback returned no Ethereum candidates").run();
    return now-num(cached?.fetched_at)<1800?stale:[];
   }
   throw new Error("GeckoTerminal "+r.status);
  }
  const body=await r.json() as any;
  const stable=new Set(["0xc02aaa39b223fe8d0a0e5c4f27ead9083c756cc2","0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48","0xdac17f958d2ee523a2206206994597c13d831ec7","0x6b175474e89094c44da98b954eedeac495271d0f"]),out=new Map<string,Candidate>();
  const included=new Map<string,any>((body.included??[]).map((x:any)=>[x.id,x]));
  for(const p of body.data??[]){
   const a=p.attributes??{},rel=p.relationships??{},bi=rel.base_token?.data?.id??"",qi=rel.quote_token?.data?.id??"",b=included.get(bi),q=included.get(qi),ba=addr(bi).toLowerCase(),flip=stable.has(ba),token=(flip?qi:bi).includes("_")?addr(flip?qi:bi).toLowerCase():(flip?qi:bi).toLowerCase(),meta=flip?q:b,price=num(flip?a.quote_token_price_usd:a.base_token_price_usd),created=Date.parse(a.pool_created_at??""),tx=a.transactions?.h1??{},tx5=a.transactions?.m5??{},age=created?(Date.now()-created)/60000:999999;
   if(!/^0x[a-f0-9]{40}$/.test(token)||stable.has(token)||!price||!meta)continue;
   const c={address:token,symbol:String(meta.attributes?.symbol??"UNKNOWN").slice(0,24),name:String(meta.attributes?.name??"Unknown").slice(0,64),pool:addr(p.id),dex:String(rel.dex?.data?.id??"unknown"),price,liquidity:num(a.reserve_in_usd),volume:num(a.volume_usd?.h1),change:num(a.price_change_percentage?.h1),change5:num(a.price_change_percentage?.m5),buys:num(tx.buys),sells:num(tx.sells),buys5:num(tx5.buys),sells5:num(tx5.sells),age,marketCap:num(meta.attributes?.market_cap_usd??meta.attributes?.fdv_usd??a.market_cap_usd??a.fdv_usd)};
   const old=out.get(token);if(!old||c.liquidity>old.liquidity)out.set(token,c);
  }
  const candidates=[...out.values()].sort((a,b)=>b.volume-a.volume).slice(0,25);
  try{const mr=await fetch("https://api.dexscreener.com/tokens/v1/ethereum/"+candidates.map(x=>x.address).join(","),{headers});if(mr.ok){const mp=await mr.json() as any[],byAddress=new Map(candidates.map(x=>[x.address,x]));for(const pair of Array.isArray(mp)?mp:[]){const token=String(pair.baseToken?.address??"").toLowerCase(),candidate=byAddress.get(token),cap=num(pair.marketCap??pair.fdv);if(candidate&&cap>candidate.marketCap)candidate.marketCap=cap;}}}catch{}
  const paprikaCandidates=await discoverDexPaprika().catch(()=>[]);
  for(const candidate of paprikaCandidates){const old=out.get(candidate.address);if(!old||candidate.volume>old.volume)out.set(candidate.address,candidate);}
  const lowCaps=[...out.values()].filter(c=>c.marketCap>0&&c.marketCap<=1000000).sort((a,b)=>b.volume-a.volume).slice(0,60);
  if(cached?.last_error)await notify(e,"KINETIK feed recovered: GeckoTerminal discovery is responding again. Low-cap scanner resumed.").catch(()=>{});
  await e.DB.prepare("INSERT INTO discovery_cache(id,payload_json,fetched_at,retry_after,failure_count,last_error) VALUES(1,?,?,0,0,NULL) ON CONFLICT(id) DO UPDATE SET payload_json=excluded.payload_json,fetched_at=excluded.fetched_at,retry_after=0,failure_count=0,last_error=NULL")
   .bind(JSON.stringify(lowCaps),now).run();
  return lowCaps;
 }catch(err){
  const failures=Math.min(8,num(cached?.failure_count)+1),cooldown=Math.min(1800,60*Math.pow(2,failures-1));
  await e.DB.prepare("INSERT INTO discovery_cache(id,payload_json,fetched_at,retry_after,failure_count,last_error) VALUES(1,?,?,?, ?,?) ON CONFLICT(id) DO UPDATE SET retry_after=excluded.retry_after,failure_count=excluded.failure_count,last_error=excluded.last_error")
   .bind(cached?.payload_json??"[]",num(cached?.fetched_at),now+cooldown,failures,String(err).slice(0,240)).run();
  if(now-num(cached?.fetched_at)<1800)return stale;
  throw err;
 }
}
async function rpcCall(e:Env,to:string,data:string){
 if(!e.ETH_RPC_URL)throw new Error("ETH_RPC_URL is not configured");
 const r=await fetch(e.ETH_RPC_URL,{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({jsonrpc:"2.0",id:1,method:"eth_call",params:[{to,data},"latest"]})});
 if(!r.ok)throw new Error("Ethereum RPC "+r.status);
 const j=await r.json() as any;if(j.error||typeof j.result!=="string"||j.result==="0x")throw new Error("Ethereum RPC eth_call failed");
 return j.result as string;
}
async function rpcV2PoolPrice(e:Env,address:string,pool:string){
 if(!e.ETH_RPC_URL||!pool||!/^0x[a-f0-9]{40}$/i.test(pool))return 0;
 const [reserves,token0Raw,token1Raw]=await Promise.all([
  rpcCall(e,pool,"0x0902f1ac"),rpcCall(e,pool,"0x0dfe1681"),rpcCall(e,pool,"0xd21220a7")
 ]);
 const words=reserves.slice(2),reserve0=BigInt("0x"+words.slice(0,64)),reserve1=BigInt("0x"+words.slice(64,128));
 const token0=("0x"+token0Raw.slice(-40)).toLowerCase(),token1=("0x"+token1Raw.slice(-40)).toLowerCase(),target=address.toLowerCase();
 if(target!==token0&&target!==token1)return 0;
 const quote=target===token0?token1:token0,quoteDecimals:Record<string,number>={
  "0xc02aaa39b223fe8d0a0e5c4f27ead9083c756cc2":18,
  "0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48":6,
  "0xdac17f958d2ee523a2206206994597c13d831ec7":6,
  "0x6b175474e89094c44da98b954eedeac495271d0f":18
 };
 if(!(quote in quoteDecimals))return 0;
 const tokenDecRaw=await rpcCall(e,target,"0x313ce567"),tokenDecimals=Number(BigInt(tokenDecRaw));
 if(tokenDecimals<0||tokenDecimals>36)return 0;
 let quoteUsd=1;
 if(quote==="0xc02aaa39b223fe8d0a0e5c4f27ead9083c756cc2"){
  const feed="0x5f4eC3Df9cbd43714FE2740f5E3616155c5b8419";
  const [round,dec]=await Promise.all([rpcCall(e,feed,"0xfeaf968c"),rpcCall(e,feed,"0x313ce567")]);
  const data=round.slice(2),answer=BigInt("0x"+data.slice(64,128)),updatedAt=Number(BigInt("0x"+data.slice(192,256))),feedDecimals=Number(BigInt(dec));
  if(answer<=0n||!updatedAt||Date.now()/1000-updatedAt>7200||feedDecimals>18)return 0;
  quoteUsd=Number(answer)/Math.pow(10,feedDecimals);
 }
 const tokenReserve=target===token0?reserve0:reserve1,quoteReserve=target===token0?reserve1:reserve0;
 if(tokenReserve<=0n||quoteReserve<=0n)return 0;
 const tokenUnits=Number(tokenReserve)/Math.pow(10,tokenDecimals),quoteUnits=Number(quoteReserve)/Math.pow(10,quoteDecimals[quote]);
 const result=(quoteUnits/tokenUnits)*quoteUsd;
 return Number.isFinite(result)&&result>0?result:0;
}
async function price(e:Env,address:string,pool?:string,referencePrice=0){
 const target=String(address||"").toLowerCase(),poolAddress=String(pool||"").toLowerCase();
 const quotes:{source:string;price:number}[]=[],errors:string[]=[];
 const add=(source:string,value:number)=>{if(Number.isFinite(value)&&value>0&&!quotes.some(q=>q.source===source))quotes.push({source,price:value});};
 const validPoolAddress=/^0x[a-f0-9]{40}$/.test(poolAddress);
 const validPoolId=/^0x[a-f0-9]{40,64}$/.test(poolAddress);
 const dexTokenPrice=(pair:any)=>{
  const base=String(pair?.baseToken?.address??"").toLowerCase(),quote=String(pair?.quoteToken?.address??"").toLowerCase();
  const baseUsd=num(pair?.priceUsd),baseInQuote=num(pair?.priceNative);
  return base===target?baseUsd:quote===target&&baseInQuote>0?baseUsd/baseInQuote:0;
 };
 // Prefer the recorded DEX pair when it is an ordinary 20-byte pair address.
 // GeckoTerminal can also supply a 32-byte v4 pool ID; in that case, use the
 // most liquid live pair for this token instead of treating the ID as an address.
 try{
  const r=await fetch("https://api.dexscreener.com/token-pairs/v1/ethereum/"+target);
  if(!r.ok)throw new Error("DEX Screener "+r.status);
  const pairs=await r.json() as any[];
  const eligible=(Array.isArray(pairs)?pairs:[]).filter((x:any)=>x.chainId==="ethereum"&&
   (String(x.baseToken?.address??"").toLowerCase()===target||String(x.quoteToken?.address??"").toLowerCase()===target)&&num(x.liquidity?.usd)>0)
   .sort((a:any,b:any)=>num(b.liquidity?.usd)-num(a.liquidity?.usd));
  const exact=validPoolAddress?eligible.find((x:any)=>String(x.pairAddress??"").toLowerCase()===poolAddress):null;
  const selected=exact&&dexTokenPrice(exact)>0?exact:eligible.find((x:any)=>dexTokenPrice(x)>0);
  if(selected){
   const value=dexTokenPrice(selected);
   add(exact===selected?"DEXSCREENER_EXACT_POOL":"DEXSCREENER_TOKEN_MARKET",value);
  }else errors.push("DEX Screener returned no usable Ethereum pair quote for this token");
 }catch(err){errors.push(String(err).slice(0,120));}
 const loadRpc=async()=>{
  if(!validPoolAddress||quotes.some(q=>q.source==="ETHEREUM_RPC"))return;
  try{const value=await rpcV2PoolPrice(e,target,poolAddress);if(value>0)add("ETHEREUM_RPC",value);else errors.push("exact-pool on-chain V2 quote unavailable");}
  catch(err){errors.push(String(err).slice(0,120));}
 };
 const loadPaprikaPool=async()=>{
  if(!validPoolId||quotes.some(q=>q.source==="DEXPAPRIKA_POOL"))return;
  try{
   const r=await fetch("https://api.dexpaprika.com/networks/ethereum/pools/"+poolAddress,{headers:{accept:"application/json","user-agent":"Kinetik/3.1"}});
   if(!r.ok)throw new Error("DexPaprika pool "+r.status);
   const j=await r.json() as any,updated=Date.parse(j.price_time??j.last_updated??"");
   if(!updated||Date.now()-updated>10*60*1000)throw new Error("DexPaprika pool price is stale");
   const tokens=Array.isArray(j.tokens)?j.tokens:[];
   const base=addr(String(tokens[0]?.id??"")).toLowerCase(),quote=addr(String(tokens[1]?.id??"")).toLowerCase();
   const last=num(j.last_price),lastUsd=num(j.last_price_usd);
   const value=base===target?lastUsd:quote===target&&last>0?lastUsd/last:0;
   if(value>0)add("DEXPAPRIKA_POOL",value);
   else errors.push("DexPaprika pool did not identify the requested token's price orientation");
  }catch(err){errors.push(String(err).slice(0,120));}
 };
 const loadPaprikaToken=async()=>{
  if(quotes.some(q=>q.source==="DEXPAPRIKA_TOKEN"))return;
  try{
   const r=await fetch("https://api.dexpaprika.com/networks/ethereum/tokens/"+target,{headers:{accept:"application/json","user-agent":"Kinetik/3.1"}});
   if(!r.ok)throw new Error("DexPaprika token "+r.status);
   const j=await r.json() as any,updated=Date.parse(j.last_updated??"");
   if(!updated||Date.now()-updated>10*60*1000)throw new Error("DexPaprika token price is stale");
   const value=num(j.summary?.price_usd??j.price_usd);
   if(value>0)add("DEXPAPRIKA_TOKEN",value);
   else errors.push("DexPaprika token endpoint returned no USD price");
  }catch(err){errors.push(String(err).slice(0,120));}
 };
 const ref=num(referencePrice),first=quotes[0];
 const largeMove=!!first&&ref>0&&Math.abs(first.price/ref-1)>=0.30;
 if(!quotes.length||largeMove){
  await loadRpc();
  await loadPaprikaPool();
  await loadPaprikaToken();
 }
 if(!quotes.length)throw new Error("No fresh USD market price from DEX Screener, on-chain V2, or DexPaprika: "+errors.join("; "));
 const initial=quotes[0];
 if(ref>0&&Math.abs(initial.price/ref-1)>=0.30){
  let corroboration:{a:string;b:string;price:number;gap:number}|null=null;
  for(let i=0;i<quotes.length;i++)for(let j=i+1;j<quotes.length;j++){
   const a=quotes[i],b=quotes[j],gap=Math.max(a.price,b.price)/Math.min(a.price,b.price)-1;
   if(a.source!==b.source&&gap<=0.08&&(!corroboration||gap<corroboration.gap)){
    corroboration={a:a.source,b:b.source,price:(a.price+b.price)/2,gap};
   }
  }
  if(!corroboration)throw new Error("PRICE_MOVE_UNCONFIRMED: token price moved 30%+ from its last trusted mark without two providers agreeing within 8%");
  return corroboration.price;
 }
 return initial.price;
}
async function security(e:Env,c:Candidate){
 const now=Math.floor(Date.now()/1000);
 const cached=await e.DB.prepare("SELECT result_json FROM security_cache WHERE token_address=? AND checked_at>?").bind(c.address,now-300).first<any>();
 if(cached?.result_json){try{return JSON.parse(cached.result_json);}catch{}}
 const headers:Record<string,string>={accept:"application/json"};
 if(e.GOPLUS_API_KEY)headers.authorization="Bearer "+e.GOPLUS_API_KEY;
 const [gr,hr]=await Promise.all([
  fetch("https://api.gopluslabs.io/api/v1/token_security/1?contract_addresses="+c.address,{headers}).catch(()=>null),
  fetch("https://api.honeypot.is/v2/IsHoneypot?address="+c.address+"&chainID=1",{headers:{accept:"application/json"}}).catch(()=>null)
 ]);
 let raw:any=null,hp:any=null;
 if(gr?.ok){try{const gj=await gr.json() as any;raw=gj.result?.[c.address.toLowerCase()]??gj.result?.[c.address]??null;}catch{}}
 if(hr?.ok){try{hp=await hr.json() as any;}catch{}}
 const hpStatus=hr?.status??0,hpAvailable=!!hp&&!!(hp.honeypotResult||hp.summary);
 const hpHoneypot=hp?.honeypotResult?.isHoneypot===true||String(hp?.honeypotResult?.isHoneypot??"").toLowerCase()==="true";
 const hpSimulationFailed=hpAvailable&&hp.simulationSuccess===false;
 const reasons:string[]=[],flag=(k:string)=>!!raw&&String(raw[k]??"0")==="1";
 if(!raw)reasons.push("GoPlus record unavailable");
 if(flag("is_honeypot"))reasons.push("honeypot");
 if(flag("cannot_sell_all"))reasons.push("cannot sell all");
 if(flag("cannot_buy"))reasons.push("buy blocked");
 if(flag("is_blacklisted"))reasons.push("blacklist");
 if(flag("hidden_owner"))reasons.push("hidden owner");
 if(flag("selfdestruct"))reasons.push("selfdestruct");
 if(flag("owner_change_balance"))reasons.push("owner can change balances");
 if(flag("transfer_pausable"))reasons.push("transfer can be paused");
 if(flag("trading_cooldown"))reasons.push("trading cooldown");
 if(flag("slippage_modifiable"))reasons.push("modifiable slippage");
 const buyTax=num(raw?.buy_tax),sellTax=num(raw?.sell_tax);
 if(raw&&(buyTax>.08||sellTax>.08))reasons.push("tax above 8%");
 if(raw&&String(raw.is_open_source??"0")!=="1")reasons.push("unverified source");
 if(flag("is_proxy"))reasons.push("upgradeable proxy");
 if(flag("is_mintable"))reasons.push("mintable supply");
 const lpNft=/uniswap[_-]?v[34]/i.test(c.dex),lp=Array.isArray(raw?.lp_holders)?raw.lp_holders:[],lpKnown=lp.length>0&&!lpNft;
 const lockedShare=lp.reduce((sum:number,x:any)=>sum+(String(x.is_locked)==="1"?num(x.percent):0),0);
 const locked=lpKnown&&lockedShare>=.8;
 if(lpKnown&&!locked)reasons.push("less than 80% LP verified locked");
 if(!lpKnown)reasons.push("LP lock data unavailable");
 const excluded=new Set([c.pool.toLowerCase(),"0x0000000000000000000000000000000000000000","0x000000000000000000000000000000000000dead"]);
 const holders=Array.isArray(raw?.holders)?raw.holders.filter((x:any)=>!excluded.has(String(x.address??"").toLowerCase())&&!/\b(pool|pair|lp token|liquidity)/i.test(String(x.tag??""))).sort((a:any,b:any)=>num(b.percent)-num(a.percent)):[];
 const top10=holders.slice(0,10).reduce((sum:number,x:any)=>sum+num(x.percent),0);
 if(top10>.8)reasons.push("top-ten holder concentration above 80%");
 else if(top10>.65)reasons.push("top-ten holder concentration above 65%");
 if(hpHoneypot)reasons.push("Honeypot.is flagged honeypot");
 if(hpSimulationFailed)reasons.push("Honeypot.is simulation failed");
 const hard=reasons.some(x=>["honeypot","cannot sell all","buy blocked","blacklist","hidden owner","selfdestruct","owner can change balances","Honeypot.is flagged honeypot","Honeypot.is simulation failed"].includes(x))||top10>.8||(raw&&(buyTax>.15||sellTax>.15));
 const mode=await setting(e,"mode","paper");
 const totalTrades=c.buys+c.sells,buyRatio=totalTrades?c.buys/totalTrades:0;
 const paperUnknownAllowed=mode==="paper"&&!raw&&!hpAvailable&&c.liquidity>=3000&&c.volume>=250&&c.buys>=2&&totalTrades>=4&&buyRatio>=.45;
 const paperEvidence=!!raw||!!(hpAvailable&&hp.simulationSuccess===true)||paperUnknownAllowed;
 const ok=!hard&&paperEvidence;
 const liveEligible=!hard&&!!raw&&String(raw.is_open_source??"0")==="1"&&buyTax<=.05&&sellTax<=.05&&!flag("is_proxy")&&!flag("is_mintable")&&!flag("transfer_pausable")&&!flag("trading_cooldown")&&!flag("slippage_modifiable")&&hpAvailable&&hp.simulationSuccess===true&&(locked||(!lpKnown&&c.liquidity>=50000&&holders.length>=10&&top10<=.5));
 if(!hpAvailable)reasons.push("Honeypot.is simulation unavailable");
 const result={ok,live:liveEligible,paperUnknownAllowed,penalty:paperUnknownAllowed?8:Math.min(20,(reasons.filter(x=>!x.includes("unavailable")).length*3)+(!raw?8:0)+(!hpAvailable?5:0)+(!lpKnown?1:0)),reasons,top10HolderShare:top10,honeypotSimulation:hpAvailable?"available":("unavailable_"+hpStatus)};
 await e.DB.prepare("INSERT INTO security_cache(token_address,result_json,checked_at) VALUES(?,?,?) ON CONFLICT(token_address) DO UPDATE SET result_json=excluded.result_json,checked_at=excluded.checked_at").bind(c.address,JSON.stringify(result),now).run();
 return result;
}
function score(c:Candidate){
 const liq=Math.min(20,c.liquidity/500),vol=Math.min(20,c.volume/150),chg1=Math.max(0,Math.min(15,(c.change+2)*.8)),chg5=Math.max(0,Math.min(12,(c.change5+1)*2)),total=c.buys+c.sells,ratio=total?c.buys/total:0,pressure=Math.max(0,Math.min(15,(ratio-.35)*40)),total5=c.buys5+c.sells5,pressure5=total5?Math.max(0,Math.min(8,(c.buys5/total5-.35)*25)):0,activity=Math.min(10,total/3),age=c.age<=60?10:c.age<=1440?8:c.age<=43200?5:2;
 return Math.round(Math.min(100,liq+vol+chg1+chg5+pressure+pressure5+activity+age));
}
function scorePullbackBounce(c:Candidate){
 const total=c.buys+c.sells,ratio=total?c.buys/total:0;
 const total5=c.buys5+c.sells5,ratio5=total5?c.buys5/total5:0;
 const liquidity=Math.min(15,c.liquidity/250),volume=Math.min(20,c.volume/100);
 const rebound=Math.min(25,Math.max(0,c.change5)*5);
 const buyPressure=Math.min(20,Math.max(0,(ratio-.35)*45));
 const activity=Math.min(15,total*3),freshActivity=Math.min(10,total5*3);
 const age=c.age<=1440?5:2;
 return Math.round(Math.min(100,liquidity+volume+rebound+buyPressure+activity+freshActivity+age));
}
function exit(entry:number,now:number,high:number,opened:number,e:Env){const p=now/entry-1,peak=high/entry-1;if(p<=-val(e.STOP_LOSS_PCT,.12))return"stop_loss";if(p>=val(e.TAKE_PROFIT_PCT,.25))return"take_profit";if(peak>=val(e.TRAILING_ACTIVATION_PCT,.15)&&now<=high*(1-val(e.TRAILING_STOP_PCT,.12)))return"trailing_stop";if(Date.now()/1000-opened>=val(e.MAX_HOLD_MINUTES,120)*60)return"time_stop";return null;}
async function qwenReview(e:Env,c:Candidate,sec:any,momentum:number){
 const model=e.QWEN_MODEL??"@cf/google/gemma-4-26b-a4b-it";
 const fingerprint=JSON.stringify([c.address,c.price,c.liquidity,c.volume,c.change,c.change5,c.buys,c.sells,c.buys5,c.sells5,momentum,sec.ok,sec.reasons??[],sec.top10HolderShare]);
 if(!e.AI)return {decision:"reject",approved:false,confidence:0,risk_flags:["ai_unavailable"],reason:"Paper reviewer is unavailable; skipping this entry",model,fingerprint};
 const now=Math.floor(Date.now()/1000),day=new Date().toISOString().slice(0,10),cacheMinutes=val(e.QWEN_CACHE_MINUTES,15);
 const cached=await e.DB.prepare("SELECT decision_json FROM ai_reviews WHERE token_address=? AND reviewed_at>?").bind(c.address,now-cacheMinutes*60).first<any>();
 if(cached?.decision_json){
  try{
   const prior=JSON.parse(cached.decision_json);
   if(prior?.model===model&&prior?.fingerprint===fingerprint&&Array.isArray(prior?.risk_flags)&&!prior.risk_flags.includes("review_error"))return prior;
  }catch{}
 }
 const max=Math.max(1,Math.min(30,Math.floor(val(e.QWEN_MAX_REVIEWS_PER_DAY,30))));
 const interval=Math.max(120,Math.floor(val(e.QWEN_REVIEW_INTERVAL_SECONDS,120)));
 const reserved=await e.DB.prepare("INSERT INTO qwen_daily_usage(day_utc,calls,last_reviewed_at) VALUES(?,1,?) ON CONFLICT(day_utc) DO UPDATE SET calls=calls+1,last_reviewed_at=excluded.last_reviewed_at WHERE calls<? AND (last_reviewed_at IS NULL OR last_reviewed_at<=?)").bind(day,now,max,now-interval).run();
 if(!Number(reserved.meta.changes??0))return {decision:"reject",approved:false,confidence:0,risk_flags:["review_quota_or_cooldown"],reason:"Paper reviewer quota or cooldown reached; skipping this entry",model,fingerprint};
 const prompt={token:c.address,symbol:c.symbol,name:c.name,price_usd:c.price,liquidity_usd:c.liquidity,volume_1h_usd:c.volume,change_1h_pct:c.change,change_5m_pct:c.change5,buys_1h:c.buys,sells_1h:c.sells,buys_5m:c.buys5,sells_5m:c.sells5,age_minutes:Math.round(c.age),momentum_score:momentum,security_ok:sec.ok,security_flags:sec.reasons??[],top10_holder_share:sec.top10HolderShare};
 let decision:any;
 try{
  const result:any=await e.AI.run(model,{messages:[
   {role:"system",content:"You are a cautious Ethereum meme-token paper-trading risk reviewer. Assess only supplied evidence. Do not invent facts or promise returns. Reject unclear, contradictory, suspicious, weak-liquidity, concentrated-holder, overheated, or poor-momentum setups. Deterministic security checks remain authoritative. Return ONLY JSON with decision approve/reject, confidence 0..1, risk_flags array, and a short reason. Approve only when the supplied evidence is convincingly clean and the 1h and 5m directions agree with the entry setup."},
   {role:"user",content:JSON.stringify(prompt)}
  ],temperature:0.1,reasoning_effort:"low",response_format:{type:"json_object"}} as any);
  const raw=String(result?.response??result?.choices?.[0]?.message?.content??"");
  const match=raw.match(/\{[\s\S]*\}/);if(!match)throw new Error("Gemma reviewer returned no JSON");
  const parsed=JSON.parse(match[0]),confidence=Math.max(0,Math.min(1,num(parsed.confidence))),flags=Array.isArray(parsed.risk_flags)?parsed.risk_flags.map(String).slice(0,8):["missing_risk_flags"];
  decision={decision:parsed.decision==="approve"?"approve":"reject",approved:parsed.decision==="approve"&&confidence>=0.7&&flags.length===0,confidence,risk_flags:flags,reason:String(parsed.reason??"").slice(0,240),model,fingerprint};
  await e.DB.prepare("UPDATE qwen_daily_usage SET input_tokens=input_tokens+?,output_tokens=output_tokens+? WHERE day_utc=?").bind(num(result?.usage?.prompt_tokens??result?.usage?.input_tokens),num(result?.usage?.completion_tokens??result?.usage?.output_tokens),day).run();
 }catch(err){decision={decision:"reject",approved:false,confidence:0,risk_flags:["review_error"],reason:String(err).slice(0,180),model,fingerprint};}
 await e.DB.prepare("INSERT INTO ai_reviews(token_address,decision_json,reviewed_at) VALUES(?,?,?) ON CONFLICT(token_address) DO UPDATE SET decision_json=excluded.decision_json,reviewed_at=excluded.reviewed_at").bind(c.address,JSON.stringify(decision),now).run();
 return decision;
}
async function record(e:Env,t:any){const now=Math.floor(Date.now()/1000),day=new Date().toISOString().slice(0,10);await e.DB.batch([e.DB.prepare("INSERT INTO trades(mode,token_address,symbol,side,amount_usdc,price_usd,token_quantity,gas_usd,fee_usdc,pnl_usdc,tx_hash,reason,created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)").bind(t.mode,t.address,t.symbol,t.side,t.amount,t.price,t.qty,t.gas,t.fee,t.pnl??null,t.tx??null,t.reason,now),...(t.side==="sell"?[e.DB.prepare("INSERT INTO daily_stats(day_utc,realized_pnl_usdc,trades_count,updated_at) VALUES(?,?,1,?) ON CONFLICT(day_utc) DO UPDATE SET realized_pnl_usdc=realized_pnl_usdc+excluded.realized_pnl_usdc,trades_count=trades_count+1,updated_at=excluded.updated_at").bind(day,t.pnl,now)]:[])]);}
async function run(e:Env){const now=Math.floor(Date.now()/1000),run=await e.DB.prepare("INSERT INTO scan_runs(started_at) VALUES(?)").bind(now).run(),id=Number(run.meta.last_row_id);let found=0,checked=0,bought=0,sold=0,errors=0,prequalified=0,securityChecks=0;const errorNotes:string[]=[];const rejected:Record<string,number>={};try{if(await setting(e,"enabled",e.BOT_ENABLED??"true")!=="true")return;const mode=(await setting(e,"mode",e.TRADING_MODE??"paper")) as "paper"|"live",kill=(await setting(e,"kill_switch","true"))==="true"||e.LIVE_KILL_SWITCH!=="false";const positions=await e.DB.prepare("SELECT * FROM positions WHERE status='open'").all<any>();for(const p of positions.results??[]){try{const previousMark=await e.DB.prepare("SELECT price_usd FROM price_snapshots WHERE token_address=? ORDER BY captured_at DESC LIMIT 1").bind(p.token_address).first<any>();const referencePrice=num(previousMark?.price_usd)||num(p.entry_price_usd);const px=await price(e,p.token_address,p.pool_address,referencePrice),high=Math.max(num(p.highest_price_usd),px);await e.DB.batch([e.DB.prepare("UPDATE positions SET highest_price_usd=? WHERE id=?").bind(high,p.id),e.DB.prepare("INSERT INTO price_snapshots(token_address,price_usd,captured_at) VALUES(?,?,?)").bind(p.token_address,px,now)]);const reason=exit(num(p.entry_price_usd),px,high,num(p.opened_at),e);if(reason){let proceeds=num(p.token_quantity)*px,gas=val(e.PAPER_GAS_USD,2),fee=proceeds*.003,tx=null;if(p.mode==="paper")proceeds=Math.max(0,proceeds-fee-gas);else{const x=await liveSell(e,p.token_address,String(p.token_quantity_raw??""));proceeds=Math.max(0,x.usdcOut-x.gasUsd);gas=x.gasUsd;fee=0;tx=x.tx;}const pnl=proceeds-num(p.cost_usdc);if(p.mode==="paper")await set(e,"paper_balance_usdc",String(Number(await setting(e,"paper_balance_usdc","100"))+proceeds));await e.DB.prepare("UPDATE positions SET status='closed',closed_at=?,exit_price_usd=?,realized_pnl_usdc=?,exit_reason=? WHERE id=?").bind(now,px,pnl,reason,p.id).run();await record(e,{mode:p.mode,address:p.token_address,symbol:p.symbol,side:"sell",amount:proceeds,price:px,qty:p.token_quantity,gas,fee,pnl,tx,reason});await notifyHtml(e,(pnl>=0?"🟢":"🔴")+" <b>KINETIK · "+escapeHtml(String(p.mode).toUpperCase())+" SELL</b>\n━━━━━━━━━━━━━━━━\n🪙 Token: <b>"+escapeHtml(p.symbol)+"</b>\n📌 Exit: "+escapeHtml(reason.replace(/_/g," "))+"\n💵 Exit price: <code>$"+px.toFixed(10)+"</code>\n📈 Realized P/L: <b>"+(pnl>=0?"+":"")+"$"+pnl.toFixed(4)+" USDC</b>\n━━━━━━━━━━━━━━━━");sold++;}}catch(err){errors++;errorNotes.push(String(p.symbol??p.token_address)+": "+String(err).slice(0,160));}}
 const open=await e.DB.prepare("SELECT * FROM positions WHERE status='open' AND mode=?").bind(mode).all<any>(),day=new Date().toISOString().slice(0,10),daily=await e.DB.prepare("SELECT realized_pnl_usdc FROM daily_stats WHERE day_utc=?").bind(day).first<any>(),pnl=num(daily?.realized_pnl_usdc);if((open.results?.length??0)>=val(e.MAX_OPEN_POSITIONS,4)||pnl<=-val(e.MAX_DAILY_LOSS_USDC,.30)||(mode==="live"&&(e.LIVE_TRADING_ENABLED!=="true"||kill)))return;
 const reject=(why:string)=>{rejected[why]=(rejected[why]??0)+1;};
 const discovered=await discover(e);
 found=discovered.length;
 const cacheMeta=await e.DB.prepare("SELECT fetched_at FROM discovery_cache WHERE id=1").first<any>();
 const discoveryAgeSeconds=Math.floor(Date.now()/1000)-num(cacheMeta?.fetched_at);
 const discoveryFresh=discoveryAgeSeconds>=0&&discoveryAgeSeconds<=300;
 const candidates=discoveryFresh?discovered.filter(c=>c.marketCap>0&&c.marketCap<=1000000):[];
 if(!discoveryFresh)reject("stale_discovery_cache");
 // Rotate the cached universe so a small high-volume subset cannot monopolize evaluation.
 const offset=candidates.length?Math.floor(now/60)%candidates.length:0;
 const ordered=offset?[...candidates.slice(offset),...candidates.slice(0,offset)]:candidates;
 const minLiquidity=val(e.MIN_LIQUIDITY_USD,1500),minVolume=val(e.MIN_VOLUME_1H_USD,100);
 const minScore=val(e.MIN_MOMENTUM_SCORE,55);
 const minAge=val(e.MIN_TOKEN_AGE_MINUTES,2);
 for(const c of ordered){
  if(securityChecks>=15)break;
  if((open.results??[]).some((p:any)=>p.token_address===c.address))continue;
  checked++;
  if(c.marketCap<=0||c.marketCap>1000000){reject("outside_low_cap_or_unknown_market_cap");continue;}
  if(c.liquidity<minLiquidity){reject("liquidity_below_minimum");continue;}
  if(c.volume<minVolume){reject("hourly_volume_below_minimum");continue;}
  // Pool age is not token age. Enforce a minimum only when the source provides an age.
  if(c.age!==999999&&c.age<minAge){reject("pool_too_new");continue;}
  prequalified++;
  try{
   securityChecks++;
   const sec=await security(e,c),momentumScore=Math.max(0,score(c)-sec.penalty);
   await e.DB.batch([
    e.DB.prepare("INSERT INTO tokens(address,symbol,name,pool_address,dex_id,first_seen_at,last_seen_at,last_price_usd,momentum_score,security_status,security_json,market_cap_usd,market_cap_band) VALUES(?,?,?,?,?,?,?,?,?,CASE WHEN ? THEN 'paper_unknown' ELSE 'checked' END,?,?,?) ON CONFLICT(address) DO UPDATE SET last_seen_at=excluded.last_seen_at,last_price_usd=excluded.last_price_usd,momentum_score=excluded.momentum_score,security_status=excluded.security_status,security_json=excluded.security_json,market_cap_usd=excluded.market_cap_usd,market_cap_band=excluded.market_cap_band")
     .bind(c.address,c.symbol,c.name,c.pool,c.dex,now,now,c.price,momentumScore,sec.paperUnknownAllowed?1:0,JSON.stringify(sec),c.marketCap,marketCapBand(c.marketCap)),
    e.DB.prepare("INSERT INTO price_snapshots(token_address,price_usd,liquidity_usd,volume_1h_usd,price_change_1h,buys_1h,sells_1h,captured_at) VALUES(?,?,?,?,?,?,?,?)")
     .bind(c.address,c.price,c.liquidity,c.volume,c.change,c.buys,c.sells,now)
   ]);
   const total=c.buys+c.sells,total5=c.buys5+c.sells5;
   const buyRatio=total?c.buys/total:0,buyRatio5=total5?c.buys5/total5:0;
   const momentumEligible=
    c.change>=0.75&&c.change<=150&&c.change5>=0.25&&c.change5<=20&&
    total5>=3&&c.buys5>=2&&buyRatio5>=.55&&
    c.buys>=3&&total>=6&&buyRatio>=.55&&
    momentumScore>=minScore&&sec.ok;
   // A distinct setup: an established drawdown showing a fresh, buy-led 5m rebound.
   const bounceScore=Math.max(0,scorePullbackBounce(c)-sec.penalty);
   const bounceEligible=
    c.change<=-2.5&&c.change>=-18&&c.change5>=1.25&&c.change5<=20&&
    c.buys>=4&&total>=7&&buyRatio>=.55&&
    total5>=3&&c.buys5>=2&&buyRatio5>=.60&&bounceScore>=minScore&&sec.ok;
   if(!momentumEligible&&!bounceEligible){
    if(!sec.ok)reject("security_rejected");
    else if(c.change<=-2.5&&c.change>=-18)reject("pullback_bounce_setup_not_met");
    else if(momentumScore<minScore)reject("momentum_score_below_minimum");
    else if(c.change<0.75||c.change>150)reject("hourly_momentum_not_aligned");
    else if(c.change5<0.25||c.change5>20)reject("five_minute_momentum_not_aligned");
    else if(total5<3||c.buys5<2)reject("five_minute_trade_evidence_missing");
    else if(buyRatio5<.55)reject("five_minute_buy_pressure_low");
    else if(c.buys<3||total<6)reject("insufficient_hourly_activity");
    else if(buyRatio<.55)reject("hourly_buy_pressure_low");
    else reject("strategy_setup_not_met");
    continue;
   }
   if(mode==="live"&&!sec.live){reject("live_security_gate");continue;}
   const strategy=momentumEligible?"momentum":"pullback_bounce";
   const selectedScore=momentumEligible?momentumScore:bounceScore;
   if(mode==="paper"){
    const ai=await qwenReview(e,c,sec,selectedScore);
    if(!ai?.approved){reject("paper_ai_reviewer_veto");continue;}
   }
   let livePrice=0;
   try{livePrice=await price(e,c.address,c.pool,c.price);}catch(err){reject(String(err).includes("PRICE_MOVE_UNCONFIRMED")?"price_move_unconfirmed":"price_source_unavailable");continue;}
   if(Math.abs(livePrice/c.price-1)>.05){reject("price_moved_over_5_percent");continue;}
   c.price=livePrice;
   const amount=val(e.TRADE_SIZE_USDC,.1),paperGas=val(e.PAPER_GAS_USD,0);
   const paperBalance=Number(await setting(e,"paper_balance_usdc",String(val(e.PAPER_START_USDC,1))));
   if(mode==="paper"&&paperBalance<amount+paperGas){reject("insufficient_paper_balance");continue;}
   const live=mode==="live"?await liveBuy(e,c.address,amount):null;
   const fee=mode==="paper"?amount*.003:0,qty=live?.quantity??Math.max(0,(amount-fee)/c.price);
   const gas=live?.gasUsd??paperGas,tx=live?.tx??null;
   await e.DB.prepare("INSERT INTO positions(mode,token_address,symbol,pool_address,entry_price_usd,token_quantity,token_quantity_raw,cost_usdc,highest_price_usd,opened_at,status,entry_tx_hash) VALUES(?,?,?,?,?,?,?,?,?,?,'open',?)")
    .bind(mode,c.address,c.symbol,c.pool,c.price,qty,live?.quantityRaw??null,amount+gas,c.price,now,tx).run();
   if(mode==="paper")await set(e,"paper_balance_usdc",String(paperBalance-amount-paperGas));
   const reason=strategy+" score "+selectedScore;
   await record(e,{mode,address:c.address,symbol:c.symbol,side:"buy",amount,price:c.price,qty,gas,fee,tx,reason});
   await notifyHtml(e,"🟢 <b>KINETIK · "+escapeHtml(mode.toUpperCase())+" BUY</b>\n━━━━━━━━━━━━━━━━\n🪙 Token: <b>"+escapeHtml(c.symbol)+"</b>\n🧭 Strategy: <b>"+escapeHtml(strategy.replace(/_/g," ").toUpperCase())+"</b>\n💵 Entry: <code>$"+c.price.toFixed(10)+"</code>\n📊 Setup score: <b>"+selectedScore+"/100</b>\n💰 Size: <b>$"+amount.toFixed(2)+" USDC</b>\n🏷 Market cap: $"+c.marketCap.toFixed(0)+"\n━━━━━━━━━━━━━━━━\n<i>Ethereum · Low-cap paper execution</i>");
   bought++;
   if((open.results?.length??0)+bought>=val(e.MAX_OPEN_POSITIONS,4))break;
  }catch(err){errors++;errorNotes.push(c.symbol+": "+String(err).slice(0,160));}
 }
 }finally{await e.DB.prepare("UPDATE scan_runs SET completed_at=?,discovered=?,evaluated=?,entries=?,exits=?,errors=?,notes=? WHERE id=?").bind(Math.floor(Date.now()/1000),found,checked,bought,sold,errors,JSON.stringify({errors:errorNotes.slice(0,20),rejections:rejected,funnel:{discovered:found,considered:checked,prequalified,security_checks:securityChecks,entries:bought}}),id).run();}}

const TELEGRAM_HELP = [
 "<b>⚡ KINETIK</b>  <i>Control centre</i>",
 "",
 "📊 /status  — Live bot status",
 "💵 /balance  — Paper funds and sizing",
 "📂 /positions  — Open positions",
 "🧾 /trades  — Recent executions",
 "📡 /scans  — Scanner activity",
 "🔎 /tokens  — Low-cap watchlist",
 "⏸ /pause  — Pause new entries",
 "▶️ /resume  — Resume paper scanning",
 "🧪 /paper  — Force paper mode",
 "🛑 /kill  — Emergency stop",
 "",
 "<i>Live trading remains locked.</i>"
].join("\n");
async function telegramCommand(e:Env,message:any){
 if(!e.TELEGRAM_ALERT_BOT_TOKEN||!e.TELEGRAM_ALERT_CHAT_ID)return;
 const chat=String(message?.chat?.id??"");
 if(!chat||chat!==String(e.TELEGRAM_ALERT_CHAT_ID))return;
 const raw=String(message?.text??"").trim();
 if(!raw.startsWith("/"))return;
 const command=raw.split(/\s+/)[0].split("@")[0].toLowerCase();
 const reply=async(text:string)=>notifyHtml(e,text);
 const money=(x:any)=>"$"+num(x).toFixed(4);
 try{
  if(command==="/start"||command==="/help"){await reply(TELEGRAM_HELP);return;}
  if(command==="/status"){
   const mode=await setting(e,"mode","paper"),enabled=await setting(e,"enabled","true"),kill=await setting(e,"kill_switch","true");
   const open=await e.DB.prepare("SELECT COUNT(*) n FROM positions WHERE status='open'").first<any>();
   const bal=Number(await setting(e,"paper_balance_usdc","1"));
   await reply("<b>⚡ KINETIK STATUS</b>\n━━━━━━━━━━━━━━━━\n"+(enabled==="true"?"🟢":"🔴")+" Scanner: <b>"+(enabled==="true"?"RUNNING":"PAUSED")+"</b>\n🧪 Mode: <b>"+escapeHtml(mode.toUpperCase())+"</b>\n🛡 Live kill switch: <b>"+(kill==="true"?"ON":"OFF")+"</b>\n📂 Open positions: <b>"+num(open?.n)+"</b>\n💵 Paper balance: <b>"+money(bal)+" USDC</b>\n━━━━━━━━━━━━━━━━\n<i>Ethereum · Low caps only · Paper execution</i>");
   return;
  }
  if(command==="/balance"){
   const bal=Number(await setting(e,"paper_balance_usdc","1"));
   await reply("<b>💵 PAPER ACCOUNT</b>\n━━━━━━━━━━━━━━━━\nAvailable: <b>"+money(bal)+" USDC</b>\nStarting balance: "+money(val(e.PAPER_START_USDC,1))+"\nPer-trade size: <b>"+money(val(e.TRADE_SIZE_USDC,.1))+"</b>\n━━━━━━━━━━━━━━━━");
   return;
  }
  if(command==="/positions"){
   const x=await e.DB.prepare("SELECT p.symbol,p.entry_price_usd,p.token_quantity,p.cost_usdc,p.opened_at,p.mode,(SELECT s.price_usd FROM price_snapshots s WHERE s.token_address=p.token_address ORDER BY s.captured_at DESC LIMIT 1) AS current_price,(SELECT s.captured_at FROM price_snapshots s WHERE s.token_address=p.token_address ORDER BY s.captured_at DESC LIMIT 1) AS price_updated_at FROM positions p WHERE p.status='open' ORDER BY p.opened_at DESC LIMIT 10").all<any>();
   const rows=x.results??[];
   if(!rows.length){await reply("<b>📂 OPEN POSITIONS</b>\\n━━━━━━━━━━━━━━━━\\n<i>No open positions right now.</i>");return;}
   const now=Math.floor(Date.now()/1000);
   const priceText=(raw:any)=>{
    const v=num(raw);if(!v)return "Unavailable";
    const decimals=Math.min(14,Math.max(5,Math.ceil(-Math.log10(Math.abs(v)))+4));
    return "$"+v.toFixed(decimals).replace(/0+$/,"").replace(/\\.$/,"");
   };
   await reply("<b>📂 OPEN POSITIONS · "+rows.length+" OPEN</b>\\n<i>Each position is shown separately for readability.</i>");
   for(const p of rows){
    const entry=num(p.entry_price_usd),qty=num(p.token_quantity),cost=num(p.cost_usdc);
    const stamp=num(p.price_updated_at),age=stamp?Math.max(0,now-stamp):Number.MAX_SAFE_INTEGER;
    const fresh=!!p.current_price&&age<=180;
    const mark=fresh?num(p.current_price):0;
    const value=fresh?qty*mark:0;
    const pnl=fresh?value-cost:0;
    const pct=fresh&&cost>0?pnl/cost*100:0;
    const direction=fresh?(pnl>=0?"🟢":"🔴"):"⚪";
    const pnlText=fresh?(pnl>=0?"+":"−")+"$"+Math.abs(pnl).toFixed(6):"Unavailable";
    const pctText=fresh?(pct>=0?"+":"")+pct.toFixed(2)+"%":"Unavailable";
    const freshness=fresh?age+"s ago":"No fresh mark (older than 180s or missing)";
    const message=direction+" <b>"+escapeHtml(p.symbol)+" · "+escapeHtml(String(p.mode).toUpperCase())+"</b>\\n"+
     "━━━━━━━━━━━━━━━━\\n"+
     "<b>📈 UNREALIZED P/L</b>\\n"+
     (fresh?"<b>"+pnlText+"  ("+pctText+")</b>":"⚠️ <b>"+pnlText+"</b>")+
     "\\n\\n💰 <b>Position value:</b> "+(fresh?"$"+value.toFixed(6):"Unavailable")+
     "\\n🎯 <b>Entry:</b> "+priceText(entry)+
     "\\n📍 <b>Current price:</b> "+(fresh?priceText(mark):"Unavailable")+
     "\\n💵 <b>Invested:</b> $"+cost.toFixed(4)+
     "\\n🪙 <b>Token quantity:</b> "+qty.toLocaleString("en-US",{maximumFractionDigits:4})+
     "\\n🕒 <b>Price updated:</b> "+freshness+
     "\\n━━━━━━━━━━━━━━━━";
    await reply(message);
   }
   await reply("<i>Mark-to-market estimate. P/L excludes exit fees, gas and slippage. Stale prices are not used to calculate P/L.</i>");
   return;
  }
  if(command==="/trades"){
   const x=await e.DB.prepare("SELECT symbol,side,amount_usdc,pnl_usdc,reason FROM trades ORDER BY created_at DESC LIMIT 8").all<any>();
   const rows=x.results??[];
   await reply(rows.length?"<b>🧾 RECENT TRADES</b>\n━━━━━━━━━━━━━━━━\n"+rows.map((p:any)=>(p.side==="buy"?"🟢":"🔴")+" <b>"+escapeHtml(String(p.side).toUpperCase())+" "+escapeHtml(p.symbol)+"</b>\nSize: "+money(p.amount_usdc)+(p.pnl_usdc==null?"":" · P/L: "+money(p.pnl_usdc))).join("\n\n"):"<b>🧾 TRADE HISTORY</b>\n\n<i>No trades recorded yet.</i>");
   return;
  }
  if(command==="/scans"){
   const x=await e.DB.prepare("SELECT started_at,discovered,evaluated,entries,exits,errors,notes FROM scan_runs ORDER BY id DESC LIMIT 5").all<any>();
   const rows=x.results??[];
   const summaries=rows.map((p:any)=>{
    let diagnostic:any={};try{diagnostic=JSON.parse(p.notes??"{}");}catch{}
    const funnel=diagnostic.funnel??{};
    const rejects=Object.entries(diagnostic.rejections??{}).sort((a:any,b:any)=>num(b[1])-num(a[1])).slice(0,3).map(([key,value])=>String(key).replace(/_/g," ")+": "+num(value)).join(", ");
    return "🕒 "+new Date(num(p.started_at)*1000).toISOString().slice(11,19)+" UTC · Found <b>"+num(p.discovered)+"</b>\nConsidered "+num(p.evaluated)+" · Passed basic filters "+num(funnel.prequalified)+" · Security checks "+num(funnel.security_checks)+"\nBuys "+num(p.entries)+" · Sells "+num(p.exits)+" · Errors "+num(p.errors)+"\nRejected: "+escapeHtml(rejects||"none recorded");
   });
   await reply(summaries.length?"<b>📡 LATEST SCANS · FUNNEL</b>\n━━━━━━━━━━━━━━━━\n"+summaries.join("\n\n"):"<i>No scan history available.</i>");
   return;
  }
  if(command==="/tokens"){
   const x=await e.DB.prepare("SELECT symbol,market_cap_usd,momentum_score,last_price_usd FROM tokens WHERE market_cap_usd>0 AND market_cap_usd<=1000000 ORDER BY last_seen_at DESC LIMIT 10").all<any>();
   const rows=x.results??[];
   await reply(rows.length?"<b>🔎 LOW-CAP WATCHLIST</b>\n<i>Market cap ≤ $1,000,000</i>\n━━━━━━━━━━━━━━━━\n"+rows.map((p:any)=>"• <b>"+escapeHtml(p.symbol)+"</b> · MC "+money(p.market_cap_usd)+" · Score "+num(p.momentum_score)+"/100").join("\n"):"<b>🔎 LOW-CAP WATCHLIST</b>\n\n<i>No verified low-cap tokens cached yet.</i>");
   return;
  }
  if(command==="/pause"||command==="/stop"){await set(e,"enabled","false");await reply("⏸ <b>KINETIK PAUSED</b>\nNo new scans or entries will run.");return;}
  if(command==="/resume"||command==="/restart"){await set(e,"mode","paper");await set(e,"kill_switch","true");await set(e,"enabled","true");await reply("▶️ <b>KINETIK RESUMED</b>\nMode: <b>PAPER</b>\nLive trading remains locked.");return;}
  if(command==="/paper"){await set(e,"mode","paper");await set(e,"kill_switch","true");await reply("🧪 <b>PAPER MODE ENABLED</b>\nLive trading remains locked.");return;}
  if(command==="/kill"){await set(e,"kill_switch","true");await set(e,"mode","paper");await set(e,"enabled","false");await reply("🛑 <b>EMERGENCY STOP ACTIVE</b>\nForced paper mode and paused the scanner.");return;}
  await reply("Unknown command. Send /help to see the available controls.");
 }catch(err){await notifyHtml(e,"⚠️ <b>COMMAND FAILED</b>\n<code>"+escapeHtml(String(err).slice(0,180))+"</code>").catch(()=>{});}
}
async function telegramWebhookSecret(e:Env){
 const material="kinetik-telegram-webhook-v1:"+String(e.TELEGRAM_ALERT_BOT_TOKEN??"")+":"+String(e.TELEGRAM_ALERT_CHAT_ID??"");
 const digest=await crypto.subtle.digest("SHA-256",new TextEncoder().encode(material));
 return Array.from(new Uint8Array(digest),b=>b.toString(16).padStart(2,"0")).join("");
}
async function configureTelegramWebhook(e:Env){
 if(!e.TELEGRAM_ALERT_BOT_TOKEN||!e.TELEGRAM_ALERT_CHAT_ID)return;
 if(await setting(e,"telegram_webhook_registered","false")==="true")return;
 const base="https://api.telegram.org/bot"+e.TELEGRAM_ALERT_BOT_TOKEN+"/";
 const commands=[
  {command:"start",description:"Show Kinetik command help"},
  {command:"help",description:"List all commands"},
  {command:"status",description:"Bot status and paper balance"},
  {command:"balance",description:"Paper balance and trade size"},
  {command:"positions",description:"Open positions"},
  {command:"trades",description:"Recent trades"},
  {command:"scans",description:"Recent scan results"},
  {command:"tokens",description:"Low-cap watchlist"},
  {command:"pause",description:"Pause scanning"},
  {command:"resume",description:"Resume paper scanning"},
  {command:"paper",description:"Force paper mode"},
  {command:"kill",description:"Emergency stop"}
 ];
 const wr=await fetch(base+"setWebhook",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({url:"https://kinetik.mahoraga6190.workers.dev/telegram/webhook",secret_token:await telegramWebhookSecret(e),allowed_updates:["message"],drop_pending_updates:false})});
 if(!wr.ok)throw new Error("Telegram setWebhook failed: "+wr.status);
 const wj=await wr.json() as any;if(!wj.ok)throw new Error("Telegram rejected webhook registration: "+String(wj.description??"unknown"));
 const cr=await fetch(base+"setMyCommands",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({commands})});
 if(!cr.ok)throw new Error("Telegram setMyCommands failed: "+cr.status);
 const cj=await cr.json() as any;if(!cj.ok)throw new Error("Telegram rejected command menu: "+String(cj.description??"unknown"));
 await set(e,"telegram_webhook_registered","true");
 await set(e,"telegram_commands_registered","true");
}
async function handleTelegramWebhook(r:Request,e:Env,ctx:ExecutionContext){
 if(!e.TELEGRAM_ALERT_BOT_TOKEN||!e.TELEGRAM_ALERT_CHAT_ID||r.headers.get("X-Telegram-Bot-Api-Secret-Token")!==await telegramWebhookSecret(e))return json({error:"Unauthorized"},401);
 let update:any;try{update=await r.json();}catch{return json({error:"Invalid JSON"},400);}
 ctx.waitUntil(telegramCommand(e,update?.message).catch(err=>notify(e,"KINETIK Telegram command failed: "+String(err).slice(0,160)).catch(()=>{})));
 return json({ok:true});
}


export default {async fetch(r:Request,e:Env,ctx:ExecutionContext){const u=new URL(r.url);if(r.method==="POST"&&u.pathname==="/telegram/webhook")return handleTelegramWebhook(r,e,ctx);if(r.method==="GET"&&u.pathname==="/health")return json({ok:true,service:"kinetik-ethereum-meme-trader",chain:"ethereum"});if(r.method==="GET"&&u.pathname==="/api/status"){const p=await e.DB.prepare("SELECT * FROM positions WHERE status='open'").all();return json({mode:await setting(e,"mode","paper"),enabled:await setting(e,"enabled","true"),killSwitch:await setting(e,"kill_switch","true"),liveConfigured:!!(e.ETH_RPC_URL&&e.TRADING_PRIVATE_KEY&&e.ZEROX_API_KEY),openPositions:p.results??[],paperBalanceUsdc:Number(await setting(e,"paper_balance_usdc",String(val(e.PAPER_START_USDC,1)))),paperStartingBalanceUsdc:val(e.PAPER_START_USDC,1),paperTradeSizeUsdc:val(e.TRADE_SIZE_USDC,0.1),qwenDailyUsage:await e.DB.prepare("SELECT calls,input_tokens,output_tokens,last_reviewed_at FROM qwen_daily_usage WHERE day_utc=?").bind(new Date().toISOString().slice(0,10)).first<any>()});}if(r.method==="GET"&&u.pathname==="/api/positions"){const p=await e.DB.prepare("SELECT * FROM positions ORDER BY opened_at DESC LIMIT 100").all();return json(p.results??[]);}if(r.method==="GET"&&u.pathname==="/api/scans"){const x=await e.DB.prepare("SELECT id,started_at,completed_at,discovered,evaluated,entries,exits,errors,notes FROM scan_runs ORDER BY id DESC LIMIT 50").all();return json(x.results??[]);}if(r.method==="GET"&&u.pathname==="/api/tokens"){const x=await e.DB.prepare("SELECT address,symbol,name,last_price_usd,momentum_score,security_status,market_cap_usd,market_cap_band,last_seen_at,security_json FROM tokens ORDER BY last_seen_at DESC LIMIT 100").all();return json(x.results??[]);}if(r.method==="GET"&&u.pathname==="/api/dashboard"){const [scans,tokens,positions,trades,bands]=await Promise.all([e.DB.prepare("SELECT * FROM scan_runs ORDER BY id DESC LIMIT 20").all(),e.DB.prepare("SELECT address,symbol,name,last_price_usd,momentum_score,security_status,market_cap_usd,market_cap_band,last_seen_at,security_json FROM tokens ORDER BY last_seen_at DESC LIMIT 30").all(),e.DB.prepare("SELECT * FROM positions ORDER BY opened_at DESC LIMIT 50").all(),e.DB.prepare("SELECT * FROM trades ORDER BY created_at DESC LIMIT 50").all(),e.DB.prepare("SELECT market_cap_band,COUNT(*) count FROM tokens GROUP BY market_cap_band").all()]);return json({status:{mode:await setting(e,"mode","paper"),enabled:await setting(e,"enabled","true"),killSwitch:await setting(e,"kill_switch","true"),paperBalanceUsdc:Number(await setting(e,"paper_balance_usdc",String(val(e.PAPER_START_USDC,1)))),startingBalanceUsdc:val(e.PAPER_START_USDC,1),tradeSizeUsdc:val(e.TRADE_SIZE_USDC,.1),qwenDailyUsage:await e.DB.prepare("SELECT calls,input_tokens,output_tokens,last_reviewed_at FROM qwen_daily_usage WHERE day_utc=?").bind(new Date().toISOString().slice(0,10)).first<any>()},scans:scans.results??[],tokens:tokens.results??[],positions:positions.results??[],trades:trades.results??[],marketCapBands:bands.results??[]});}if(r.method==="GET"&&u.pathname==="/api/trades"){const t=await e.DB.prepare("SELECT * FROM trades ORDER BY created_at DESC LIMIT 50").all();return json(t.results??[]);}if(r.method==="POST"&&u.pathname==="/api/mode"){const b=await r.json() as any;if(b.mode!=="paper"&&b.mode!=="live")return json({error:"mode must be paper or live"},400);if(b.mode==="live"&&(e.LIVE_TRADING_ENABLED!=="true"||e.LIVE_KILL_SWITCH!=="false"||!e.ETH_RPC_URL||!e.TRADING_PRIVATE_KEY||!e.ZEROX_API_KEY))return json({error:"Live mode locked; configure secrets and open both environment safety gates"},423);await set(e,"kill_switch",b.mode==="live"?"false":"true");await set(e,"mode",b.mode);return json({ok:true,mode:b.mode});}if(r.method==="POST"&&u.pathname==="/api/kill-switch"){await set(e,"kill_switch","true");await set(e,"mode","paper");return json({ok:true,mode:"paper",killSwitch:true});}if(r.method==="POST"&&u.pathname==="/api/pause"){await set(e,"enabled","false");return json({ok:true,enabled:false});}if(r.method==="POST"&&u.pathname==="/api/resume"){await set(e,"enabled","true");return json({ok:true,enabled:true});}return json({error:"Not found"},404);},async scheduled(_c:ScheduledController,e:Env,ctx:ExecutionContext){ctx.waitUntil((async()=>{await configureTelegramWebhook(e).catch(x=>notify(e,"KINETIK Telegram webhook setup failed: "+String(x).slice(0,160)).catch(()=>{}));await run(e).catch(x=>notify(e,"KINETIK cycle failed: "+String(x).slice(0,200)).catch(()=>{}));})());}};