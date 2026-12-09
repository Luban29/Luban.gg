// Luban.GG pro builds from pros.lol. Run it in a pros.lol tab (Claude pastes it through the built-in browser).
//   await PROS.meta()       champion names and pros.lol slugs
//   PROS.run(queue)         pro games for [[name, lane], ...]  -> PROS.out.pro
//   PROS.status(), PROS.put(name, text) / PROS.get(name, i) as in lolalytics.js
// Line per champion and lane: pro games, games used for item stats, items as id:% of games,
// three latest games as pro,team,win,k/d/a,vs champion,finished items, newest and oldest game timestamp.
(() => {
const P = window.PROS = Object.assign(window.PROS || {}, {job: null});
P.out = P.out || {}; P.xfer = P.xfer || {};
const CHUNK = 200000;
const sleep = ms => new Promise(r => setTimeout(r, ms));
async function json(url) {
  let err;
  for (let t = 0; t < 4; t++) {
    try {
      const r = await fetch(url);
      if (!r.ok) throw new Error("HTTP " + r.status);
      return await r.json();
    } catch (e) { err = e; await sleep(800 * (t + 1)); }
  }
  throw err;
}
P.fnv = s => { let h = 0x811c9dc5; for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0; } return h.toString(16); };
P.put = (name, s) => { P.xfer[name] = s; return {name, len: s.length, fnv: P.fnv(s), chunks: Math.ceil(s.length / CHUNK)}; };
P.get = (name, i) => "CHUNK|" + name + "|" + i + "|" + P.xfer[name].slice(i * CHUNK, (i + 1) * CHUNK) + "|END";
P.status = () => P.job && {job: P.job.name, done: P.job.done, total: P.job.total, finished: !!P.job.t1,
  secs: Math.round(((P.job.t1 || Date.now()) - P.job.t0) / 1000), errors: P.job.errs.length, firstErrors: P.job.errs.slice(0, 5)};
// pros.lol runs Qwik 2 (since 12/2026): route data comes from q-loader-<id>.<manifestHash>.json in Qwik 2 serialization.
// The loader ids and the manifest hash change with every pros.lol deploy, P.meta() reads them from the page.
P.qj = function (j) {             // Qwik 2 serialization: flat list of [type, value] roots, root 0 is the result
  const C = [undefined, null, true, false, "", undefined, undefined, undefined, undefined, undefined, NaN, Infinity, -Infinity];
  const memo = new Map();
  function root(v) {
    if (memo.has(v)) return memo.get(v);
    let t = j[2 * v], x = j[2 * v + 1], r;
    if (t === 1 && typeof x === "string") {   // path into another root: "root i j ..." (indexes of [type, value] pairs)
      const p = x.split(" ").map(Number);
      let tt = j[2 * p[0]], xx = j[2 * p[0] + 1];
      for (const k of p.slice(1)) { const nt = xx[2 * k], nx = xx[2 * k + 1]; tt = nt; xx = nx; }
      r = dec(tt, xx);
    } else r = dec(t, x);
    memo.set(v, r);
    return r;
  }
  function dec(t, v) {
    if (t === 0) return v;
    if (t === 1) return root(v);
    if (t === 3) return C[v];
    if (t === 4) { const a = []; for (let i = 0; i + 1 < v.length; i += 2) a.push(dec(v[i], v[i + 1])); return a; }
    if (t === 5) { const o = {}; for (let i = 0; i + 3 < v.length; i += 4) o[dec(v[i], v[i + 1])] = dec(v[i + 2], v[i + 3]); return o; }
    throw new Error("unknown Qwik type " + t);
  }
  return dec(j[0], j[1]);
};
P.loaders = async () => {
  const r = await fetch("/champion/aatrox/probuilds/?lane=top");
  if (!r.ok) throw new Error("HTTP " + r.status);
  const h = await r.text();
  const hash = (h.match(/q:manifest-hash="([^"]+)"/) || [])[1];
  const st = JSON.parse(new DOMParser().parseFromString(h, "text/html").querySelector('script[type="qwik/state"]').textContent);
  const raw = JSON.stringify(st);
  const lp = (raw.match(/"loaderPaths",5,\[([^\]]*)\]/) || [])[1];
  if (!hash || !lp) throw new Error("pros.lol page format changed (no manifest hash or loaderPaths)");
  const pairs = JSON.parse("[" + lp + "]"), ids = [];
  for (let i = 0; i + 1 < pairs.length; i += 4) {   // keys of loaderPaths = loader ids (inline or root refs)
    const t = pairs[i], v = pairs[i + 1];
    ids.push(t === 0 ? v : st[2 * v + 1]);
  }
  P.hash = hash; P.ids = ids;
  return {hash, ids};
};
P.meta = async () => {
  await P.loaders();
  let g = null;
  for (const id of P.ids) {
    const d = P.qj(await json(`/champion/aatrox/probuilds/q-loader-${id}.${P.hash}.json?lane=top`)).d;
    if (d && d.champ && d.champPath) { g = d; P.gid = id; } else P.pid = id;
  }
  if (!g) throw new Error("pros.lol: champion list not found");
  if (!P.pid) throw new Error("pros.lol: probuilds loader not found");
  P.champ = g.champ;               // champion id -> name
  P.slug = {};                     // name -> pros.lol slug (nunu, renata, wukong, ...)
  for (const id in g.champ) P.slug[g.champ[id]] = g.champPath[id];
  return {champions: Object.keys(g.champ).length, patch: g.patch, hash: P.hash, loader: P.pid};
};
const clean = s => String(s == null ? "" : s).replace(/[,|\t\n]/g, " ").trim();
P.run = queue => {
  const pro = P.out.pro = {};
  const job = P.job = {name: "pros", done: 0, total: queue.length, errs: [], t0: Date.now()};
  const work = [...queue];
  Promise.all(Array.from({length: 3}, async () => {
    while (work.length) {
      const [n, lane] = work.shift();
      try {
        const slug = P.slug[n];
        if (!slug) throw new Error("unknown champion");
        const D = (P.qj(await json(`/champion/${slug}/probuilds/q-loader-${P.pid}.${P.hash}.json?lane=${lane}`)).d || {}).data || {};
        const ms = D.matches || [];
        if (!D.count) { pro[n + "|" + lane] = "0\t0\t\t\t\t"; }
        else {
          const items = ((D.stats && D.stats.items) || []).map(([id, p]) => id + ":" + p).join(";");
          const games = ms.slice(0, 3).map(m => [clean(m.proName), clean(m.teamTag || m.teamName), m.win ? 1 : 0,
            `${m.kills}/${m.deaths}/${m.assists}`, clean(P.champ[m.vsChampion]), (m.fullItems || []).join("_")].join(",")).join("|");
          const ts = ms.map(m => m.timestamp).filter(Boolean);
          pro[n + "|" + lane] = [D.count, (D.stats && D.stats.statsCount) || 0, items, games,
            ts.length ? Math.max(...ts) : "", ts.length ? Math.min(...ts) : ""].join("\t");
        }
      } catch (e) { job.errs.push(n + "|" + lane + ": " + e.message); }
      job.done++;
    }
  })).then(() => { job.t1 = Date.now(); });
  return {job: "pros", queued: queue.length};
};
return "PROS ready";
})();
