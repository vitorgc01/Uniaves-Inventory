
const endpoint = "https://rgwglwafpzxekxwadedn.supabase.co";
const apiKey = "sb_publishable_yo_UaXHtQHX_hMF2SCsF-w_JKtAVIau";
const adminId = "97c1060e-0c1e-498a-adbe-03e0e29d8d59";
const cookie = "uniaves_supabase";
const reply = (body, status = 200, headers = {}) => Response.json(body, {
  status, headers: { "Cache-Control": "no-store", ...headers }
});
const refreshCookie = "uniaves_refresh";
const persistentAge = 30 * 24 * 60 * 60;
const sessionCookie = (name, value, age) => `${name}=${value}; Path=/; HttpOnly; Secure; SameSite=Strict${age === undefined ? "" : "; Max-Age=" + age}`;
function readCookie(request, name) {
  return request.headers.get("cookie")?.split(";").map(x => x.trim()).find(x => x.startsWith(name + "="))?.slice(name.length + 1);
}
async function supabase(path, {token, body} = {}) {
  const headers = {apikey:apiKey};
  if (token) headers.Authorization = "Bearer " + token;
  if (body) headers["Content-Type"] = "application/json";
  return fetch(endpoint + path, {headers, cache:"no-store", method:body ? "POST" : "GET", body:body ? JSON.stringify(body) : undefined});
}
async function readJson(request, limit) {
  const reader = request.body?.getReader();
  if (!reader) throw Error("Corpo ausente");
  const chunks = [];
  let size = 0;
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    size += value.length;
    if (size > limit) { await reader.cancel(); throw Error("Corpo excede o limite"); }
    chunks.push(value);
  }
  return JSON.parse(Buffer.concat(chunks).toString("utf8"));
}
function validRecords(records) {
  if (!Array.isArray(records) || records.length > 2000) return false;
  const ids = new Set(), hosts = new Set();
  for (const row of records) {
    if (!row || typeof row.review !== "boolean" || !["active", "off"].includes(row.activity)) return false;
    for (const [field, limit] of Object.entries({id: 150, host: 120, person: 200, sector: 120, provider: 120, notes: 4000, source: 10000})) {
      if (typeof row[field] !== "string" || row[field].length > limit) return false;
    }
    if (row.assetId !== undefined && (typeof row.assetId !== "string" || row.assetId.length > 120)) return false;
    const host = row.host.normalize("NFD").replace(/\p{Diacritic}/gu, "").trim().toLowerCase();
    if (!host || !row.id || ids.has(row.id) || hosts.has(host)) return false;
    ids.add(row.id);
    hosts.add(host);
  }
  return true;
}

export default {
  async fetch(request) {
    const cookies = [];
    const respond = (body, status = 200) => {
      const response = reply(body, status);
      for (const value of cookies) response.headers.append("Set-Cookie", value);
      return response;
    };
    const clearSession = () => {
      cookies.push(sessionCookie(cookie, "", 0), sessionCookie(refreshCookie, "", 0));
    };
    const saveSession = (result, deadline) => {
      const age = deadline ? Math.max(0, Math.floor((deadline - Date.now()) / 1000)) : undefined;
      cookies.push(sessionCookie(cookie, result.access_token, age === undefined ? undefined : Math.min(age, result.expires_in)));
      cookies.push(sessionCookie(refreshCookie, `${deadline || 0}.${result.refresh_token}`, age));
    };
    const method = request.method;
    if (!["GET", "POST", "PUT", "DELETE"].includes(method)) return respond({error:"Método inválido."},405);
    if (method !== "GET" && request.headers.get("origin") !== new URL(request.url).origin) {
      return respond({error:"Origem inválida."},403);
    }
    try {
      let token = readCookie(request, cookie);
      const storedRefresh = readCookie(request, refreshCookie);
      if (method === "DELETE") {
        clearSession();
        if (token) {
          try { await fetch(endpoint + "/auth/v1/logout?scope=local", {method:"POST", headers:{apikey:apiKey, Authorization:"Bearer " + token}}); } catch {}
        }
        return respond({canEdit:false});
      }
      if (method === "POST") {
        let input;
        try { input = await readJson(request, 4096); } catch { return respond({error:"Login inválido."},400); }
        const {email, password} = input || {};
        if (typeof email !== "string" || typeof password !== "string" || password.length > 256) {
          return respond({error:"Login inválido."},400);
        }
        const auth = await supabase("/auth/v1/token?grant_type=password", {body:{email:email.trim(),password}});
        const result = await auth.json();
        if (result.error_code === "email_not_confirmed") return respond({error:"Confirme seu e-mail no Supabase para entrar."},401);
        if (auth.status === 429) return respond({error:"Muitas tentativas. Tente novamente mais tarde."},429);
        if (!auth.ok || result.user?.id !== adminId) return respond({error:"E-mail ou senha inválidos."},401);
        saveSession(result, input.remember === "on" || input.remember === true ? Date.now() + persistentAge * 1000 : 0);
        return respond({canEdit:true});
      }
      let canEdit = false;
      if (token) {
        const auth = await supabase("/auth/v1/user",{token});
        if (auth.ok) canEdit = (await auth.json()).id === adminId;
      }
      if (!canEdit && storedRefresh) {
        const match = /^(\d+)\.([A-Za-z0-9_-]+)$/.exec(storedRefresh);
        if (match && (Number(match[1]) === 0 || Number(match[1]) > Date.now())) {
          const auth = await supabase("/auth/v1/token?grant_type=refresh_token", {body:{refresh_token:match[2]}});
          const result = await auth.json();
          if (auth.ok && result.user?.id === adminId) {
            token = result.access_token;
            canEdit = true;
            saveSession(result, Number(match[1]));
          } else if (auth.status === 400 || auth.status === 401 || auth.status === 403) clearSession();
          else throw Error("Falha de renovação");
        } else clearSession();
      }
      if (method === "GET") {
        if (new URL(request.url).searchParams.get("scanner") === "1") {
          if (!canEdit) return respond({error:"Entre novamente para consultar a senha."},403);
          const password = process.env.SCANNER_PASSWORD;
          if (!password) return respond({error:"Senha do scanner ainda não configurada."},503);
          return respond({password});
        }
        const audience = canEdit ? "admin" : "public";
        const result = await supabase("/rest/v1/uniaves_inventory?select=revision,records&audience=eq." + audience, {token:canEdit ? token : undefined});
        if (!result.ok) throw Error("Falha de consulta");
        const [inventory] = await result.json();
        if (!inventory) throw Error("Inventário ausente");
        if (!canEdit) inventory.records = inventory.records.map(row => ({...row, notes:"", source:""}));
        return respond({...inventory,canEdit});
      }
      if (!canEdit) return respond({error:"Entre com a conta de administrador para salvar."},403);
      let data;
      try { data = await readJson(request, 1000000); } catch { return respond({error:"Arquivo inválido ou grande demais."},400); }
      if (!Number.isSafeInteger(data?.revision) || data.revision < 0 || !validRecords(data.records)) return respond({error:"Inventário inválido."},400);
      const records = data.records.map(({id,host,person,sector,provider,notes,source,review,activity,assetId = ""}) => ({id,host,person,sector,provider,notes,source,review,activity,assetId}));
      const result = await supabase("/rest/v1/rpc/uniaves_save_inventory",{token,body:{expected:data.revision,full_records:records}});
      if (!result.ok) throw Error("Falha de gravação");
      const revision = await result.json();
      return revision === null ? respond({error:"O inventário mudou. Recarregue a página e tente novamente."},409) : respond({revision});
    } catch {
      return respond({error:"Não foi possível acessar o inventário compartilhado."},503);
    }
  }
};

