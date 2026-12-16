const API_BASE = "https://v3.football.api-sports.io";
const NEWS_BASE = "https://news.google.com/rss/search";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type",
  "Content-Type": "application/json; charset=utf-8",
  "Cache-Control": "no-store"
};

function reply(data, status = 200) {
  return new Response(JSON.stringify(data), { status, headers: corsHeaders });
}
function cleanText(value) {
  return String(value || "")
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1")
    .replace(/<[^>]*>/g, " ")
    .replace(/&amp;/g, "&").replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">").replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'").replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)))
    .replace(/\s+/g, " ").trim();
}
function tagValue(xml, tag) {
  const match = xml.match(new RegExp("<" + tag + "(?:\\s[^>]*)?>([\\s\\S]*?)</" + tag + ">", "i"));
  return match ? cleanText(match[1]) : "";
}
function parseRss(xml) {
  const blocks = [...xml.matchAll(/<item\b[\s\S]*?<\/item>/gi)].map(x => x[0]);
  return blocks.map(block => {
    const sourceMatch = block.match(/<source\b[^>]*>([\s\S]*?)<\/source>/i);
    const urlMatch = sourceMatch && sourceMatch[0].match(/\burl=["']([^"']+)["']/i);
    const link = tagValue(block, "link");
    const title = tagValue(block, "title");
    const publisher = sourceMatch ? cleanText(sourceMatch[1]) : (new URL(link || "https://unknown.invalid").hostname.replace(/^www\./, ""));
    return {
      title, url: link, publisher,
      publisherUrl: urlMatch ? urlMatch[1] : "",
      publishedAt: tagValue(block, "pubDate"),
      summary: tagValue(block, "description")
    };
  }).filter(x => x.title && x.url);
}
function tokens(text) {
  const stop = new Set(["the","a","an","to","of","in","on","for","with","and","or","is","are","from","at","by","after","before","will","could","would","transfer","transfers","news","report","reports","rumour","rumours","rumor","rumors","football","club","fc"]);
  return new Set(String(text || "").toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g,"").replace(/[^a-z0-9\s]/g," ").split(/\s+/).filter(x => x.length > 2 && !stop.has(x)));
}
function similarity(a, b) {
  const A=tokens(a), B=tokens(b);
  if (!A.size || !B.size) return 0;
  let common=0; A.forEach(x => { if(B.has(x)) common++; });
  return common/(A.size+B.size-common);
}
function stableId(value) {
  return "r-" + btoa(unescape(encodeURIComponent(value))).replace(/[^a-z0-9]/gi,"").slice(0,40);
}
async function cachedApi(path, params, env, ttlSeconds = 21600) {
  if (!env.API_FOOTBALL_KEY) throw new Error("API_KEY_MISSING");
  const url = new URL(API_BASE + "/" + path);
  Object.entries(params || {}).forEach(([k,v]) => { if(v !== undefined && v !== null && v !== "") url.searchParams.set(k,String(v)); });
  const cacheKey = url.pathname + url.search;
  if (env.DB) {
    const cached = await env.DB.prepare("SELECT value, expires_at FROM api_cache WHERE cache_key = ?").bind(cacheKey).first();
    if (cached && Number(cached.expires_at) > Math.floor(Date.now()/1000)) return JSON.parse(cached.value);
  }
  const response = await fetch(url.toString(), { headers: { "x-apisports-key": env.API_FOOTBALL_KEY } });
  if (!response.ok) throw new Error("API_FOOTBALL_HTTP_" + response.status);
  const data = await response.json();
  if (data.errors && Object.keys(data.errors).length) throw new Error("API_FOOTBALL_ERROR");
  if (env.DB) {
    await env.DB.prepare("INSERT OR REPLACE INTO api_cache (cache_key, value, expires_at) VALUES (?, ?, ?)")
      .bind(cacheKey, JSON.stringify(data), Math.floor(Date.now()/1000)+ttlSeconds).run();
  }
  return data;
}
async function collectNews(query, env) {
  const url = new URL(NEWS_BASE);
  url.searchParams.set("q", query + " transfer");
  url.searchParams.set("hl", "en-GB");
  url.searchParams.set("gl", "GB");
  url.searchParams.set("ceid", "GB:en");
  const response = await fetch(url.toString(), { headers: { "User-Agent": "ComingFootballTransfers/0.1 (RSS reader)" } });
  if (!response.ok) throw new Error("NEWS_FEED_HTTP_" + response.status);
  const xml = await response.text();
  let articles = parseRss(xml);
  const now = Date.now();
  articles = articles.map((article, index) => {
    const time = Date.parse(article.publishedAt);
    return { ...article, publishedAt: Number.isFinite(time) ? new Date(time).toISOString() : null, _time: Number.isFinite(time) ? time : now-index };
  }).sort((a,b) => b._time-a._time);

  if (env.DB && articles.length) {
    const cutoff = new Date(now - 5*86400000).toISOString();
    const recent = await env.DB.prepare("SELECT title, cluster_id, published_at FROM rumours WHERE published_at >= ? ORDER BY published_at DESC LIMIT 250").bind(cutoff).all();
    const existing = recent.results || [];
    const inserts = [];
    for (const article of articles) {
      let clusterId = stableId(article.title + "|" + article.publisher);
      let best = null, bestScore = 0;
      for (const old of existing) {
        const oldTime = Date.parse(old.published_at || "");
        if (Number.isFinite(oldTime) && Math.abs(oldTime-article._time) > 4*86400000) continue;
        const score = similarity(article.title, old.title);
        if (score > bestScore) { bestScore=score; best=old; }
      }
      let match = bestScore >= 0.62 ? best : null;
      if (match) clusterId = match.cluster_id;
      const id = stableId(article.url);
      inserts.push(env.DB.prepare(
        "INSERT OR IGNORE INTO rumours (id, query_text, title, article_url, publisher, publisher_url, published_at, summary, cluster_id, cluster_confidence, verdict) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending')"
      ).bind(id, query, article.title, article.url, article.publisher, article.publisherUrl, article.publishedAt, article.summary, clusterId, match ? bestScore : 1));
      existing.push({title:article.title,cluster_id:clusterId,published_at:article.publishedAt});
    }
    if (inserts.length) await env.DB.batch(inserts);
    const rows = await env.DB.prepare(
      "SELECT r.id, r.title, r.article_url AS url, r.publisher, r.publisher_url AS publisherUrl, r.published_at AS publishedAt, r.summary, r.cluster_id AS clusterId, r.cluster_confidence AS clusterConfidence, (SELECT COUNT(*) FROM rumours x WHERE x.cluster_id = r.cluster_id) AS reportsInStory FROM rumours r WHERE r.query_text = ? ORDER BY r.published_at DESC LIMIT 40"
    ).bind(query).all();
    return (rows.results || []).map(r => ({
      ...r,
      likelyOriginal: true
    }));
  }
  const groups=[];
  for(const a of articles){
    let group=groups.find(g => similarity(g.title,a.title)>=0.62 && Math.abs(g._time-a._time)<=4*86400000);
    if(!group) groups.push({...a,clusterId:stableId(a.title),reportsInStory:1,likelyOriginal:true});
    else { group.reportsInStory++; if(a._time<group._time){group.title=a.title;group.url=a.url;group.publisher=a.publisher;group.publishedAt=a.publishedAt;group._time=a._time;} }
  }
  return groups;
}
async function playerDetails(id, env) {
  const season = Number(env.SEASON || new Date().getUTCFullYear());
  const [profile, transfers] = await Promise.all([
    cachedApi("players", {id,season}, env, 21600),
    cachedApi("transfers", {player:id}, env, 86400)
  ]);
  const player = profile.response && profile.response[0] ? profile.response[0].player : null;
  const name = player && player.name ? player.name : "";
  const news = name ? await collectNews('"' + name + '"', env) : [];
  return { player, statistics: profile.response && profile.response[0] ? profile.response[0].statistics : [], transfers: transfers.response || [], news, source:"API-Football + Google News RSS", predictionStatus:"not_calibrated" };
}
async function clubDetails(id, env) {
  const [team, squad, transfers] = await Promise.all([
    cachedApi("teams", {id}, env, 86400),
    cachedApi("players/squads", {team:id}, env, 21600),
    cachedApi("transfers", {team:id}, env, 86400)
  ]);
  const teamData = team.response && team.response[0] ? team.response[0].team : null;
  const name = teamData && teamData.name ? teamData.name : "";
  const news = name ? await collectNews('"' + name + '"', env) : [];
  return { team:teamData, venue:team.response && team.response[0] ? team.response[0].venue : null, squad:squad.response || [], transfers:transfers.response || [], news, source:"API-Football + Google News RSS", predictionStatus:"not_calibrated" };
}
export default {
  async fetch(request, env) {
    if (request.method === "OPTIONS") return new Response(null,{status:204,headers:corsHeaders});
    const url = new URL(request.url);
    try {
      if (url.pathname === "/api/health") return reply({ok:true,service:"Coming football transfers API",apiKeyConfigured:Boolean(env.API_FOOTBALL_KEY),databaseConfigured:Boolean(env.DB)});
      if (url.pathname === "/api/search") {
        const type=url.searchParams.get("type");
        const q=(url.searchParams.get("q")||"").trim();
        if (!["player","club"].includes(type)) return reply({error:"Choose player or club."},400);
        if (q.length < (type==="player"?4:2) || q.length>70) return reply({error:type==="player"?"Enter at least 4 characters for a player search.":"Enter at least 2 characters for a club search."},400);
        const data = type==="player"
          ? await cachedApi("players/profiles",{search:q,page:1},env,86400)
          : await cachedApi("teams",{search:q},env,86400);
        return reply({type,query:q,results:data.response||[],remainingInfo:"API-Football free plans have a daily request allowance. Results are cached to reduce requests."});
      }
      if (url.pathname === "/api/player") {
        const id=Number(url.searchParams.get("id"));
        if (!Number.isInteger(id)||id<=0) return reply({error:"A valid player id is required."},400);
        return reply(await playerDetails(id,env));
      }
      if (url.pathname === "/api/club") {
        const id=Number(url.searchParams.get("id"));
        if (!Number.isInteger(id)||id<=0) return reply({error:"A valid club id is required."},400);
        return reply(await clubDetails(id,env));
      }
      if (url.pathname === "/api/news") {
        const q=(url.searchParams.get("q")||"").trim();
        if(q.length<2||q.length>100) return reply({error:"Enter a search term between 2 and 100 characters."},400);
        return reply({query:q,articles:await collectNews(q,env)});
      }
      return reply({error:"Endpoint not found."},404);
    } catch (error) {
      const message=String(error && error.message || error);
      if(message==="API_KEY_MISSING") return reply({error:"The API-Football key has not been added to the Worker secrets yet."},503);
      if(message.startsWith("API_FOOTBALL_HTTP_")) return reply({error:"The football data provider returned an error. Check the API key, daily limit and data coverage."},502);
      if(message==="API_FOOTBALL_ERROR") return reply({error:"The football data provider reported an API error or a plan restriction."},502);
      return reply({error:"The data service could not complete this search.",details:message.slice(0,180)},502);
    }
  },
  async scheduled(controller, env, ctx) {
    if (!env.DB) return;
    ctx.waitUntil(collectNews("football transfer",env).catch(()=>null));
  }
};