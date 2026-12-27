// Только синтетические ответы. Сеть не используется.
import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {readFile} from "node:fs/promises";
import vm from "node:vm";

globalThis.fetch = async () => { throw new Error("offline test"); };
const source = await readFile(new URL("../worker.js", import.meta.url), "utf8");
const worker = (await import("data:text/javascript;base64," +
  Buffer.from(source).toString("base64"))).default;
const origin = "https://laralion.amolkanov95.workers.dev";
const adminOrigin = "https://admin.laralion.duckdns.org";
const env = {ADMIN_ORIGIN:adminOrigin, GITHUB_CLIENT_ID:"mock",
  GITHUB_CLIENT_SECRET:"fixture", GITHUB_APP_ID:"123"};
const get = (path, cookie, host=origin, bindings=env) =>
  worker.fetch(new Request(host + path, {headers:cookie ? {cookie} : {}}), bindings);
const owner = {id:251777225, login:"amolkanov95"};
const repo = {id:1257429811, full_name:"amolkanov95/laralion"};
const install = {account:owner, app_id:123, id:5, repository_selection:"selected",
  permissions:{contents:"write", metadata:"read"}};
const testToken = "ghu_" + "synthetic-only";
const stages = {owner:"G07",app:"G10",extra:"G14",repo:"G14",access:"G12",
  scope:"G04",all:"G11",pages:"G13",missing:"G09",expiry:"G05",
  credentials:"G03",exchange:"G02-OTHER",uri:"G02-URI",expired:"G02-CODE",
  verifier:"G02-PKCE",email:"G02-EMAIL",http:"G02-HTTP403",invalid:"G02-JSON",
  network:"G02-NET",redirect:"G02-HTTP302",apiRedirect:"G06"};

for (const scenario of ["ok", ...Object.keys(stages)]) {
  const start = await get("/api/auth?scope=repo");
  assert.equal(start.status, 302, scenario + " auth status");
  const qs = new URL(start.headers.get("location")).searchParams;
  assert.equal(qs.get("scope"), null);
  assert.equal(qs.get("redirect_uri"), origin + "/api/callback");
  assert.equal(qs.get("code_challenge_method"), "S256");
  const cookie = start.headers.get("set-cookie").split(";")[0];
  const cb = "/api/callback?code=mock&state=" + qs.get("state");
  let bad = false;
  globalThis.fetch = async (url,opt) => {
    if (scenario === "network") throw new Error("never-to-browser");
    try {
      assert.equal(opt.redirect, "manual");
      if (url === "https://github.com/login/oauth/access_token") {
        assert.equal(opt.headers["Content-Type"], "application/x-www-form-urlencoded");
        const req = Object.fromEntries(new URLSearchParams(opt.body));
        if (scenario === "redirect") return Response.redirect("https://example.invalid/");
        assert.equal(req.code, "mock");
        assert.equal(req.redirect_uri, qs.get("redirect_uri"));
        assert.equal(req.client_secret, env.GITHUB_CLIENT_SECRET);
        assert.equal(req.client_id, env.GITHUB_CLIENT_ID);
        const errors = {uri:"redirect_uri_mismatch",expired:"bad_verification_code",
          verifier:"incorrect_code_verifier",email:"unverified_user_email"};
        if (errors[scenario]) return Response.json({error:errors[scenario]}, {status:400});
        if (scenario === "http") return new Response("never-to-browser", {status:403});
        if (scenario === "invalid") return new Response("never-to-browser");
        assert.equal(createHash("sha256").update(req.code_verifier).digest("base64url"),
          qs.get("code_challenge"));
        if (scenario === "credentials" || scenario === "exchange")
          return Response.json({error:scenario === "credentials" ?
            "incorrect_client_credentials" : "never-to-browser",
            error_description:"never-to-browser"});
        return Response.json({scope:scenario === "scope" ? "repo" : "",
          access_token:testToken, expires_in:scenario === "expiry" ? 0 : 28800,
          refresh_token:"never-to-browser"});
      }
      assert.equal(opt.headers.Authorization, "Bearer " + testToken);
      if (scenario === "apiRedirect") return Response.redirect("https://example.invalid/");
      if (url === "https://api.github.com/user")
        return Response.json(scenario === "owner" ? {id:1} : owner);
      if (url === "https://api.github.com/user/installations") {
        if (scenario === "missing") return Response.json({installations:[],total_count:0});
        const i = structuredClone(install);
        if (scenario === "app") i.app_id++;
        if (scenario === "access") i.permissions.issues = "write";
        if (scenario === "all") i.repository_selection = "all";
        return Response.json({installations:[i],total_count:1});
      }
      assert.equal(url, "https://api.github.com/user/installations/5/repositories");
      return Response.json({repositories:[scenario === "repo" ? {...repo,id:2} : repo],
        total_count: scenario === "extra" ? 2 : 1},
        scenario === "pages" ? {headers:{link:"next"}} : {});
    } catch (e) {bad = true; throw e}
  };
  assert.equal((await get(cb + "x", cookie)).status, 400);
  const res = await get(cb, cookie);
  assert.equal(bad, false, scenario + " fetch contract");
  assert.equal(res.status, scenario === "ok" ? 200 : 401, scenario + " result status");
  const body = await res.text();
  if (scenario !== "ok") assert.ok(body.includes(stages[scenario]), scenario + " stage");
  assert.equal(body.includes(testToken), scenario === "ok");
  assert.equal(body.includes("never-to-browser"), false);
}

for (const path of ["/", "/admin/", "/products.json", "/api/other"]) {
  assert.equal((await get(path)).status, 404, path + " denied");
}
assert.equal((await get("/api/auth", undefined, "https://foreign.example")).status, 404);
assert.equal((await get("/api/auth", undefined, origin,
  {...env, ADMIN_ORIGIN:"http://admin.laralion.duckdns.org"})).status, 503);
const {GITHUB_APP_ID:ignored,...withoutAppId} = env;
assert.equal((await get("/api/auth", undefined, origin, withoutAppId)).status, 503);

async function checkPopup(scenario, expectedStatus, expectedMessage) {
  const start = await get("/api/auth");
  const state = new URL(start.headers.get("location")).searchParams.get("state");
  const cookie = start.headers.get("set-cookie").split(";")[0];
  const params = scenario === "cancel" ? "error=access_denied&state=" + state :
    "code=mock&state=" + state;
  if (scenario !== "cancel") {
    globalThis.fetch = async () => Response.json({error:"never-to-browser"});
  }
  const response = await get("/api/callback?" + params, cookie);
  assert.equal(response.status, expectedStatus);
  const html = await response.text();
  if (expectedMessage) assert.ok(html.includes(expectedMessage));
  const [, nonce, script] = html.match(/<script nonce="([^"]+)">([\s\S]*?)<\/script>/);
  assert.ok(response.headers.get("content-security-policy").includes("'nonce-" + nonce + "'"));

  const messages = [];
  const opener = {closed:false,postMessage:(data,target) => {
    assert.equal(target, adminOrigin); messages.push(data);
  }};
  let listener;
  const window = {opener,addEventListener:(name,fn) => {assert.equal(name,"message");listener=fn;},
    removeEventListener:(name) => {assert.equal(name,"message");listener=null;}};
  vm.runInNewContext(script,{window},{timeout:500});
  assert.deepEqual(messages,["authorizing:github"]);
  const handler = listener;
  handler({origin:adminOrigin,source:{},data:"authorizing:github"});
  handler({origin:"https://foreign.example",source:opener,data:"authorizing:github"});
  handler({origin:adminOrigin,source:opener,data:"wrong"});
  assert.equal(messages.length,1);
  handler({origin:adminOrigin,source:opener,data:"authorizing:github"});
  assert.equal(listener,null);
  assert.match(messages[1],/^authorization:github:error:/);
}
await checkPopup("cancel",401,"G01");
await checkPopup("exchange",401,"G02-OTHER");

console.log("OK: 22 OAuth scenarios, strict 404/503 guards and popup origin checks");
