/* Ocorrências Postais — API (cadastro/login por matrícula + ocorrências no D1) */

const JSON_HEADERS = { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" };
const COOKIE = "sessao_op";
const SESSAO_DIAS = 30;
const ITERACOES = 100000;
const MOTIVOS = ["ausente", "endereco", "mudou", "recusado", "area", "falecido"];

const json = (data, status = 200, extra = {}) =>
  new Response(JSON.stringify(data), { status, headers: { ...JSON_HEADERS, ...extra } });

const enc = new TextEncoder();
const b64 = (buf) => btoa(String.fromCharCode(...new Uint8Array(buf)));
const fromB64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

async function hashSenha(senha, salt, iteracoes) {
  const key = await crypto.subtle.importKey("raw", enc.encode(senha), "PBKDF2", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits(
    { name: "PBKDF2", salt: fromB64(salt), iterations: iteracoes, hash: "SHA-256" },
    key,
    256
  );
  return b64(bits);
}

async function sha256Hex(text) {
  const digest = await crypto.subtle.digest("SHA-256", enc.encode(text));
  return Array.from(new Uint8Array(digest)).map((b) => b.toString(16).padStart(2, "0")).join("");
}

/* ---------------- banco ---------------- */
let schemaPronto = null;

function ensureSchema(db) {
  if (!schemaPronto) {
    schemaPronto = db
      .batch([
        db.prepare(
          `CREATE TABLE IF NOT EXISTS usuarios (
             matricula TEXT PRIMARY KEY,
             salt TEXT NOT NULL,
             hash TEXT NOT NULL,
             iteracoes INTEGER NOT NULL,
             criado_em TEXT NOT NULL
           )`
        ),
        db.prepare(
          `CREATE TABLE IF NOT EXISTS sessoes (
             token_hash TEXT PRIMARY KEY,
             matricula TEXT NOT NULL,
             criado_em TEXT NOT NULL,
             expira_em TEXT NOT NULL
           )`
        ),
        db.prepare(
          `CREATE TABLE IF NOT EXISTS ocorrencias (
             id TEXT PRIMARY KEY,
             matricula TEXT NOT NULL,
             codigo TEXT NOT NULL DEFAULT '',
             cep TEXT NOT NULL DEFAULT '',
             destinatario TEXT NOT NULL DEFAULT '',
             endereco TEXT NOT NULL,
             motivo TEXT NOT NULL,
             observacao TEXT NOT NULL DEFAULT '',
             entregador TEXT NOT NULL DEFAULT '',
             quando TEXT NOT NULL,
             tentativa INTEGER NOT NULL,
             criado_em TEXT NOT NULL,
             atualizado_em TEXT
           )`
        ),
        db.prepare(`CREATE INDEX IF NOT EXISTS idx_ocorrencias_matricula ON ocorrencias (matricula)`),
        db.prepare(`CREATE INDEX IF NOT EXISTS idx_sessoes_matricula ON sessoes (matricula)`)
      ])
      .catch((err) => {
        schemaPronto = null;
        throw err;
      });
  }
  return schemaPronto;
}

/* ---------------- sessão ---------------- */
const novoToken = () => {
  const bytes = new Uint8Array(32);
  crypto.getRandomValues(bytes);
  return Array.from(bytes).map((b) => b.toString(16).padStart(2, "0")).join("");
};

function lerCookie(request) {
  const raw = request.headers.get("cookie") || "";
  for (const part of raw.split(";")) {
    const idx = part.indexOf("=");
    if (idx < 0) continue;
    if (part.slice(0, idx).trim() === COOKIE) return part.slice(idx + 1).trim();
  }
  return null;
}

async function criarSessao(env, matricula) {
  const token = novoToken();
  const agora = new Date();
  const expira = new Date(agora.getTime() + SESSAO_DIAS * 24 * 3600 * 1000);
  await env.DB.prepare(
    "INSERT INTO sessoes (token_hash, matricula, criado_em, expira_em) VALUES (?, ?, ?, ?)"
  )
    .bind(await sha256Hex(token), matricula, agora.toISOString(), expira.toISOString())
    .run();
  return token;
}

const cookieSessao = (token, maxAge) =>
  `${COOKIE}=${token}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${maxAge}`;

/* o token pode vir do cabeçalho (funciona mesmo quando o navegador bloqueia
   cookies, como dentro de painéis de visualização incorporados) ou do cookie */
function lerToken(request) {
  const auth = (request.headers.get("authorization") || "").trim();
  const m = /^Bearer\s+(.+)$/i.exec(auth);
  if (m && m[1].trim()) return m[1].trim();
  return lerCookie(request);
}

async function usuarioDaSessao(request, env) {
  const token = lerToken(request);
  if (!token) return null;
  const hash = await sha256Hex(token);
  const row = await env.DB.prepare("SELECT matricula, expira_em FROM sessoes WHERE token_hash = ?")
    .bind(hash)
    .first();
  if (!row) return null;
  if (new Date(row.expira_em).getTime() <= Date.now()) {
    await env.DB.prepare("DELETE FROM sessoes WHERE token_hash = ?").bind(hash).run();
    return null;
  }
  return row.matricula;
}

function origemPermitida(request) {
  const origin = request.headers.get("origin");
  if (!origin) return true;
  try {
    return new URL(origin).host === new URL(request.url).host;
  } catch {
    return false;
  }
}

/* ---------------- utilidades ---------------- */
const normTexto = (s) =>
  String(s || "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();

const normCodigo = (s) => String(s || "").replace(/[^a-zA-Z0-9]/g, "").toUpperCase();

/* dia (fuso de Brasília) de uma data — usado para saber se é o mesmo dia */
const diaBR = (iso) => {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/Sao_Paulo",
    year: "numeric",
    month: "2-digit",
    day: "2-digit"
  }).format(d);
};

const toItem = (r) => ({
  id: r.id,
  code: r.codigo,
  cep: r.cep,
  recipient: r.destinatario,
  address: r.endereco,
  reason: r.motivo,
  notes: r.observacao,
  agent: r.entregador,
  when: r.quando,
  attempt: r.tentativa,
  createdAt: r.criado_em,
  updatedAt: r.atualizado_em || null
});

async function calcularTentativa(db, matricula, codigo, endereco, excetoId) {
  const rows = await db
    .prepare("SELECT id, codigo, endereco FROM ocorrencias WHERE matricula = ?")
    .bind(matricula)
    .all();
  const c = normCodigo(codigo);
  const a = normTexto(endereco);
  let total = 0;
  for (const row of rows.results || []) {
    if (excetoId && row.id === excetoId) continue;
    if ((c && normCodigo(row.codigo) === c) || (a && normTexto(row.endereco) === a)) total++;
  }
  return total + 1;
}

/* procura uma ocorrência igual já salva na conta: mesmo motivo, mesmo objeto
   (ou mesma pessoa/endereço) e mesmo dia. Assim um cadastro repetido é barrado. */
async function acharDuplicada(db, matricula, dados, excetoId) {
  const rows = await db
    .prepare("SELECT * FROM ocorrencias WHERE matricula = ? ORDER BY quando DESC LIMIT 5000")
    .bind(matricula)
    .all();

  const codigo = normCodigo(dados.codigo);
  const destinatario = normTexto(dados.destinatario);
  const endereco = normTexto(dados.endereco);
  const dia = diaBR(dados.quando);

  for (const row of rows.results || []) {
    if (excetoId && row.id === excetoId) continue;
    if (row.motivo !== dados.motivo) continue;
    if (dia && diaBR(row.quando) !== dia) continue;

    const mesmoObjeto = Boolean(codigo) && normCodigo(row.codigo) === codigo;
    const mesmoEndereco = Boolean(endereco) && normTexto(row.endereco) === endereco;
    const mesmaPessoa = Boolean(destinatario) && normTexto(row.destinatario) === destinatario;
    const mesmoLocal = mesmoEndereco && (destinatario ? mesmaPessoa : !normTexto(row.destinatario));

    if (mesmoObjeto || mesmoLocal) return row;
  }
  return null;
}

/* quantas vezes um destinatário (mesmo nome) já aparece no banco, na conta toda */
async function contarDestinatario(db, matricula, nome) {
  const alvo = normTexto(nome);
  if (alvo.length < 3) return null;

  const rows = await db
    .prepare("SELECT * FROM ocorrencias ORDER BY quando DESC LIMIT 5000")
    .all();

  const achadas = (rows.results || []).filter((row) => normTexto(row.destinatario) === alvo);
  if (!achadas.length) return null;

  const minhas = achadas.filter((row) => row.matricula === matricula);
  const outra = achadas.find((row) => row.matricula !== matricula) || null;
  const ultima = achadas[0];

  return {
    nome: ultima.destinatario,
    total: achadas.length,
    meus: minhas.length,
    deOutro: Boolean(outra),
    ultimaEm: ultima.quando,
    ultimoMotivo: ultima.motivo,
    ultimoEndereco: ultima.endereco,
    ultimaTentativa: ultima.tentativa
  };
}

async function lerJson(request) {
  try {
    const data = await request.json();
    return data && typeof data === "object" ? data : {};
  } catch {
    return {};
  }
}

function validarOcorrencia(body) {
  const endereco = String(body.address || "").trim();
  const motivo = String(body.reason || "").trim();
  if (endereco.length < 4) return { erro: "Informe o endereço de entrega." };
  if (!MOTIVOS.includes(motivo)) return { erro: "Motivo inválido." };

  const quando = new Date(String(body.when || ""));
  return {
    dados: {
      codigo: String(body.code || "").slice(0, 20),
      cep: String(body.cep || "").slice(0, 9),
      destinatario: String(body.recipient || "").slice(0, 80),
      endereco: endereco.slice(0, 200),
      motivo,
      observacao: String(body.notes || "").slice(0, 500),
      entregador: String(body.agent || "").slice(0, 60),
      quando: Number.isNaN(quando.getTime()) ? new Date().toISOString() : quando.toISOString()
    }
  };
}

/* ---------------- rotas da API ---------------- */
async function handleApi(request, env, url) {
  const db = env.DB;
  if (!db) return json({ erro: "Banco de dados indisponível." }, 500);
  await ensureSchema(db);

  const path = url.pathname;
  const method = request.method;

  if (path === "/api/cadastro" && method === "POST") {
    if (!origemPermitida(request)) return json({ erro: "Origem não permitida." }, 403);
    const body = await lerJson(request);
    const matricula = String(body.matricula || "").replace(/\D/g, "");
    const senha = String(body.senha || "");

    if (matricula.length < 4 || matricula.length > 12) {
      return json({ erro: "Matrícula inválida. Use de 4 a 12 números." }, 400);
    }
    if (senha.length < 4) return json({ erro: "A senha precisa ter pelo menos 4 caracteres." }, 400);

    const existe = await db
      .prepare("SELECT matricula FROM usuarios WHERE matricula = ?")
      .bind(matricula)
      .first();
    if (existe) return json({ erro: "Essa matrícula já tem cadastro." }, 409);

    const saltBytes = new Uint8Array(16);
    crypto.getRandomValues(saltBytes);
    const salt = b64(saltBytes);
    const hash = await hashSenha(senha, salt, ITERACOES);

    await db
      .prepare("INSERT INTO usuarios (matricula, salt, hash, iteracoes, criado_em) VALUES (?, ?, ?, ?, ?)")
      .bind(matricula, salt, hash, ITERACOES, new Date().toISOString())
      .run();

    const token = await criarSessao(env, matricula);
    return json({ matricula, token }, 201, { "set-cookie": cookieSessao(token, SESSAO_DIAS * 24 * 3600) });
  }

  if (path === "/api/login" && method === "POST") {
    if (!origemPermitida(request)) return json({ erro: "Origem não permitida." }, 403);
    const body = await lerJson(request);
    const matricula = String(body.matricula || "").replace(/\D/g, "");
    const senha = String(body.senha || "");

    const usuario = matricula
      ? await db
          .prepare("SELECT matricula, salt, hash, iteracoes FROM usuarios WHERE matricula = ?")
          .bind(matricula)
          .first()
      : null;

    if (!usuario) return json({ erro: "Matrícula ou senha incorretos." }, 401);

    const hash = await hashSenha(senha, usuario.salt, usuario.iteracoes);
    if (hash !== usuario.hash) return json({ erro: "Matrícula ou senha incorretos." }, 401);

    const token = await criarSessao(env, usuario.matricula);
    const rows = await db
      .prepare("SELECT * FROM ocorrencias WHERE matricula = ? ORDER BY quando DESC")
      .bind(usuario.matricula)
      .all();

    return json(
      { matricula: usuario.matricula, token, itens: (rows.results || []).map(toItem) },
      200,
      { "set-cookie": cookieSessao(token, SESSAO_DIAS * 24 * 3600) }
    );
  }

  if (path === "/api/logout" && method === "POST") {
    const token = lerToken(request);
    if (token) {
      await db.prepare("DELETE FROM sessoes WHERE token_hash = ?").bind(await sha256Hex(token)).run();
    }
    return json({ ok: true }, 200, { "set-cookie": cookieSessao("", 0) });
  }

  const matricula = await usuarioDaSessao(request, env);

  if (path === "/api/sessao" && method === "GET") {
    return matricula ? json({ matricula }) : json({ erro: "Não autenticado." }, 401);
  }

  // confere antes de gravar: destinatário já cadastrado e/ou ocorrência repetida
  if (path === "/api/verificar" && method === "GET") {
    if (!matricula) return json({ erro: "Não autenticado." }, 401);

    const q = url.searchParams;
    const ignorar = q.get("ignorar") || "";
    const destinatario = await contarDestinatario(db, matricula, q.get("destinatario") || "");

    let duplicada = null;
    const motivo = String(q.get("motivo") || "").trim();
    if (MOTIVOS.includes(motivo)) {
      const quando = new Date(String(q.get("quando") || ""));
      const row = await acharDuplicada(
        db,
        matricula,
        {
          codigo: String(q.get("codigo") || ""),
          destinatario: String(q.get("destinatario") || ""),
          endereco: String(q.get("endereco") || ""),
          motivo,
          quando: Number.isNaN(quando.getTime()) ? new Date().toISOString() : quando.toISOString()
        },
        ignorar || null
      );
      if (row) duplicada = toItem(row);
    }

    return json({ destinatario, duplicada });
  }

  if (path.startsWith("/api/ocorrencias")) {
    if (!matricula) return json({ erro: "Não autenticado." }, 401);
    if (method !== "GET" && !origemPermitida(request)) {
      return json({ erro: "Origem não permitida." }, 403);
    }

    // lista
    if (path === "/api/ocorrencias" && method === "GET") {
      const rows = await db
        .prepare("SELECT * FROM ocorrencias WHERE matricula = ? ORDER BY quando DESC")
        .bind(matricula)
        .all();
      return json({ itens: (rows.results || []).map(toItem) });
    }

    // cria
    if (path === "/api/ocorrencias" && method === "POST") {
      const { dados, erro } = validarOcorrencia(await lerJson(request));
      if (erro) return json({ erro }, 400);

      const repetida = await acharDuplicada(db, matricula, dados, null);
      if (repetida) {
        return json(
          {
            erro: "Esta ocorrência já está registrada: mesmo motivo, mesmo objeto/endereço e mesma data.",
            existente: toItem(repetida)
          },
          409
        );
      }

      const id = crypto.randomUUID();
      const tentativa = await calcularTentativa(db, matricula, dados.codigo, dados.endereco, null);

      await db
        .prepare(
          `INSERT INTO ocorrencias
             (id, matricula, codigo, cep, destinatario, endereco, motivo, observacao, entregador, quando, tentativa, criado_em, atualizado_em)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL)`
        )
        .bind(
          id,
          matricula,
          dados.codigo,
          dados.cep,
          dados.destinatario,
          dados.endereco,
          dados.motivo,
          dados.observacao,
          dados.entregador,
          dados.quando,
          tentativa,
          new Date().toISOString()
        )
        .run();

      const row = await db.prepare("SELECT * FROM ocorrencias WHERE id = ?").bind(id).first();
      return json({ item: toItem(row) }, 201);
    }

    // apaga tudo do usuário
    if (path === "/api/ocorrencias" && method === "DELETE") {
      await db.prepare("DELETE FROM ocorrencias WHERE matricula = ?").bind(matricula).run();
      return json({ ok: true });
    }

    const id = decodeURIComponent(path.slice("/api/ocorrencias/".length));
    if (id && !id.includes("/")) {
      const dono = await db
        .prepare("SELECT id FROM ocorrencias WHERE id = ? AND matricula = ?")
        .bind(id, matricula)
        .first();
      if (!dono) return json({ erro: "Ocorrência não encontrada." }, 404);

      if (method === "PUT") {
        const { dados, erro } = validarOcorrencia(await lerJson(request));
        if (erro) return json({ erro }, 400);

        const repetida = await acharDuplicada(db, matricula, dados, id);
        if (repetida) {
          return json(
            {
              erro: "Esta ocorrência já está registrada: mesmo motivo, mesmo objeto/endereço e mesma data.",
              existente: toItem(repetida)
            },
            409
          );
        }

        const tentativa = await calcularTentativa(db, matricula, dados.codigo, dados.endereco, id);
        await db
          .prepare(
            `UPDATE ocorrencias
                SET codigo = ?, cep = ?, destinatario = ?, endereco = ?, motivo = ?,
                    observacao = ?, entregador = ?, quando = ?, tentativa = ?, atualizado_em = ?
              WHERE id = ? AND matricula = ?`
          )
          .bind(
            dados.codigo,
            dados.cep,
            dados.destinatario,
            dados.endereco,
            dados.motivo,
            dados.observacao,
            dados.entregador,
            dados.quando,
            tentativa,
            new Date().toISOString(),
            id,
            matricula
          )
          .run();

        const row = await db.prepare("SELECT * FROM ocorrencias WHERE id = ?").bind(id).first();
        return json({ item: toItem(row) });
      }

      if (method === "DELETE") {
        await db.prepare("DELETE FROM ocorrencias WHERE id = ? AND matricula = ?").bind(id, matricula).run();
        return json({ ok: true });
      }
    }
  }

  return json({ erro: "Rota não encontrada." }, 404);
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname.startsWith("/api/")) {
      try {
        return await handleApi(request, env, url);
      } catch (err) {
        return json({ erro: "Erro interno no servidor." }, 500);
      }
    }
    return env.ASSETS.fetch(request);
  }
};
