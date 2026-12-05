/* Ocorrências Postais — registro e histórico de motivos de não entrega */
(() => {
  "use strict";

  const MAX_ATTEMPTS = 3;

  // dados e contas ficam no servidor; o app só conversa com a API
  const API = "";

  // o servidor devolve um token de sessão; guardar aqui faz o login continuar
  // valendo em navegadores/painéis que bloqueiam cookies
  const TOKEN_KEY = "ocorrencias_token";
  let tokenMemoria = "";

  function lerToken() {
    if (tokenMemoria) return tokenMemoria;
    try { return localStorage.getItem(TOKEN_KEY) || ""; } catch { return ""; }
  }

  function guardarToken(valor) {
    tokenMemoria = valor || "";
    try {
      if (valor) localStorage.setItem(TOKEN_KEY, valor);
      else localStorage.removeItem(TOKEN_KEY);
    } catch {
      /* sem armazenamento disponível: segue com o token em memória e o cookie */
    }
  }

  const REASONS = [
    {
      id: "ausente",
      icon: "🚪",
      title: "Destinatário ausente",
      tag: "Até 3 tentativas",
      mode: "retry",
      hint: "Não havia ninguém para receber após as tentativas de entrega. O serviço prevê até 3 tentativas quando o motivo anterior é ausência."
    },
    {
      id: "endereco",
      icon: "📍",
      title: "Endereço insuficiente ou inexistente",
      tag: "Devolução ao remetente",
      mode: "return",
      hint: "Dados incompletos, incorretos ou inexistentes no cadastro. O objeto é devolvido ao remetente indicando a causa."
    },
    {
      id: "mudou",
      icon: "📦",
      title: "Mudou-se / Desconhecido",
      tag: "Devolução ao remetente",
      mode: "return",
      hint: "O destinatário não reside mais no local ou é desconhecido no endereço."
    },
    {
      id: "recusado",
      icon: "✋",
      title: "Recusado",
      tag: "Devolução ao remetente",
      mode: "return",
      hint: "O destinatário ou o responsável no endereço recusou o recebimento."
    },
    {
      id: "area",
      icon: "🧭",
      title: "Área sem entrega domiciliar / fora do perímetro urbano",
      tag: "Agência por 7 dias",
      mode: "agency",
      hint: "O objeto fica disponível na agência mais próxima por até 7 dias corridos; se não retirado, é devolvido ao remetente."
    },
    {
      id: "falecido",
      icon: "🕯️",
      title: "Falecido",
      tag: "Devolução ao remetente",
      mode: "return",
      hint: "Informação registrada quando há constatação de óbito do destinatário."
    }
  ];

  const reasonById = (id) => REASONS.find((r) => r.id === id);

  /* ---------------- estado ---------------- */
  let items = [];
  let currentUser = null;   // matrícula logada
  let selectedReason = null;
  let currentTab = "registrar";
  let editingId = null;    // ocorrência em edição (null = novo registro)

  /* estado da consulta de CEP */
  let cepData = null;      // endereço retornado pela consulta
  let cepToken = 0;        // descarta respostas antigas
  let lastComposed = "";   // último endereço montado automaticamente
  const cepCache = new Map();

  /* estado da checagem de destinatário/ocorrência repetida (feita no servidor) */
  let dupInfo = null;
  let dupToken = 0;
  let dupTimer = null;

  /* ---------------- utilidades ---------------- */
  async function api(caminho, opcoes = {}) {
    const cfg = {
      method: opcoes.method || "GET",
      credentials: "same-origin",
      headers: {}
    };
    const token = lerToken();
    if (token) cfg.headers["Authorization"] = `Bearer ${token}`;
    if (opcoes.body !== undefined) {
      cfg.headers["Content-Type"] = "application/json";
      cfg.body = JSON.stringify(opcoes.body);
    }
    const res = await fetch(API + caminho, cfg);
    let dados = null;
    try { dados = await res.json(); } catch { dados = null; }
    if (!res.ok) {
      const err = new Error((dados && dados.erro) || "Falha na comunicação com o servidor.");
      err.status = res.status;
      err.dados = dados;
      throw err;
    }
    return dados || {};
  }

  async function buscarOcorrencias() {
    const dados = await api("/api/ocorrencias");
    return Array.isArray(dados.itens) ? dados.itens : [];
  }

  const norm = (s) =>
    String(s || "")
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "")
      .replace(/\s+/g, " ")
      .trim()
      .toLowerCase();

  const normCode = (s) => String(s || "").replace(/[^a-zA-Z0-9]/g, "").toUpperCase();

  function pad(n) {
    return String(n).padStart(2, "0");
  }

  function nowLocal() {
    const d = new Date();
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
  }

  function toLocalInput(iso) {
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return nowLocal();
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
  }

  function fmtDate(iso) {
    if (!iso) return "—";
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return "—";
    return `${pad(d.getDate())}/${pad(d.getMonth() + 1)}/${d.getFullYear()} · ${pad(d.getHours())}:${pad(d.getMinutes())}`;
  }

  function toast(msg) {
    const el = document.getElementById("toast");
    el.textContent = msg;
    el.classList.add("is-show");
    clearTimeout(toast._t);
    toast._t = setTimeout(() => el.classList.remove("is-show"), 2800);
  }

  /* ---------------- cadastro e acesso (matrícula + senha, no servidor) ---------------- */
  function authMsg(id, text) {
    document.getElementById(id).textContent = text || "";
  }

  function setAuthTab(tab) {
    document.querySelectorAll(".auth-tab").forEach((btn) => {
      const on = btn.dataset.auth === tab;
      btn.classList.toggle("is-active", on);
      btn.setAttribute("aria-selected", on ? "true" : "false");
    });
    document.getElementById("loginForm").hidden = tab !== "entrar";
    document.getElementById("signupForm").hidden = tab !== "cadastro";
    authMsg("loginMsg", "");
    authMsg("signupMsg", "");
  }

  function showGate(show) {
    document.getElementById("authGate").hidden = !show;
    document.getElementById("appShell").hidden = show;
    if (show) {
      setAuthTab("entrar");
      const first = document.getElementById("loginMatricula");
      if (first) setTimeout(() => first.focus(), 50);
    }
  }

  function bloqueado(botao, sim) {
    if (botao) botao.disabled = sim;
  }

  function enterApp(matricula, lista) {
    currentUser = matricula;
    items = Array.isArray(lista) ? lista : [];

    document.getElementById("userMatricula").textContent = matricula;
    document.getElementById("userBar").hidden = false;

    const agent = document.getElementById("agent");
    if (!agent.value.trim()) agent.value = matricula;

    editingId = null;
    document.getElementById("editBanner").hidden = true;
    document.getElementById("submitBtn").textContent = "Registrar ocorrência";
    document.getElementById("result").hidden = true;
    limparDuplicidade();
    document.getElementById("search").value = "";
    document.getElementById("filter").value = "todos";
    document.getElementById("historyList").innerHTML = "";

    showGate(false);
    setTab("registrar");
    refreshCounts();
  }

  function limparDepoisDeSair() {
    currentUser = null;
    items = [];
    cancelEdit();
    document.getElementById("form").reset();
    document.getElementById("when").value = nowLocal();
    document.getElementById("agent").value = "";
    document.getElementById("userBar").hidden = true;
    document.getElementById("userMatricula").textContent = "";
    document.getElementById("historyList").innerHTML = "";
    document.getElementById("emptyState").hidden = true;
    document.getElementById("result").hidden = true;
    document.getElementById("countPill").textContent = "0";
    document.getElementById("statTotal").textContent = "0";
    document.getElementById("statReturned").textContent = "0";
    document.getElementById("statPending").textContent = "0";
    document.getElementById("wipeBtn").hidden = true;
    document.getElementById("loginForm").reset();
    document.getElementById("signupForm").reset();
    setTab("registrar");
    showGate(true);
  }

  async function onSignup(e) {
    e.preventDefault();
    const matricula = onlyDigits(document.getElementById("signupMatricula").value);
    const senha = document.getElementById("signupSenha").value;
    const confirmacao = document.getElementById("signupSenha2").value;

    if (matricula.length < 4 || matricula.length > 12) {
      return authMsg("signupMsg", "Matrícula inválida. Digite de 4 a 12 números, sem pontos.");
    }
    if (senha.length < 4) {
      return authMsg("signupMsg", "A senha precisa ter pelo menos 4 caracteres.");
    }
    if (senha !== confirmacao) {
      return authMsg("signupMsg", "As duas senhas não são iguais.");
    }

    const botao = e.target.querySelector('button[type="submit"]');
    bloqueado(botao, true);
    try {
      const dados = await api("/api/cadastro", { method: "POST", body: { matricula, senha } });
      guardarToken(dados.token || "");
      authMsg("signupMsg", "");
      document.getElementById("signupForm").reset();
      enterApp(dados.matricula || matricula, []);
      toast("Cadastro criado. Bem-vindo!");
    } catch (err) {
      if (err.status === 409) authMsg("signupMsg", "Essa matrícula já tem cadastro. Use a aba Entrar.");
      else if (err.status === 400) authMsg("signupMsg", err.message);
      else authMsg("signupMsg", "Não foi possível falar com o servidor. Verifique a internet.");
    } finally {
      bloqueado(botao, false);
    }
  }

  async function onLogin(e) {
    e.preventDefault();
    const matricula = onlyDigits(document.getElementById("loginMatricula").value);
    const senha = document.getElementById("loginSenha").value;

    if (!matricula) return authMsg("loginMsg", "Informe sua matrícula.");
    if (!senha) return authMsg("loginMsg", "Informe sua senha.");

    const botao = e.target.querySelector('button[type="submit"]');
    bloqueado(botao, true);
    try {
      const dados = await api("/api/login", { method: "POST", body: { matricula, senha } });
      guardarToken(dados.token || "");
      authMsg("loginMsg", "");
      document.getElementById("loginForm").reset();
      enterApp(dados.matricula || matricula, dados.itens || []);
      toast("Bem-vindo de volta!");
    } catch (err) {
      if (err.status === 401) authMsg("loginMsg", "Matrícula ou senha incorretos.");
      else authMsg("loginMsg", "Não foi possível falar com o servidor. Verifique a internet.");
    } finally {
      bloqueado(botao, false);
    }
  }

  async function logout() {
    if (!confirm("Sair da conta da matrícula " + currentUser + "?")) return;
    try {
      await api("/api/logout", { method: "POST" });
    } catch {
      /* se a sessão já tiver expirado, segue para a tela de acesso */
    }
    guardarToken("");
    limparDepoisDeSair();
    toast("Você saiu da conta.");
  }

  async function initAuth() {
    document.querySelectorAll(".auth-tab").forEach((btn) =>
      btn.addEventListener("click", () => setAuthTab(btn.dataset.auth))
    );

    ["loginMatricula", "signupMatricula"].forEach((id) => {
      const el = document.getElementById(id);
      el.addEventListener("input", () => {
        const digits = onlyDigits(el.value).slice(0, 12);
        if (el.value !== digits) el.value = digits;
      });
    });

    document.getElementById("loginForm").addEventListener("submit", onLogin);
    document.getElementById("signupForm").addEventListener("submit", onSignup);
    document.getElementById("logoutBtn").addEventListener("click", logout);

    try {
      const sessao = await api("/api/sessao");
      const lista = await buscarOcorrencias();
      enterApp(sessao.matricula, lista);
    } catch (err) {
      guardarToken("");
      showGate(true);
      if (err.status !== 401) {
        authMsg("loginMsg", "Sem conexão com o servidor. Verifique a internet e recarregue a página.");
      }
    }
  }

  /* ---------------- CEP (ViaCEP / BrasilAPI) ---------------- */
  const onlyDigits = (s) => String(s || "").replace(/\D/g, "");

  function maskCep(value) {
    const d = onlyDigits(value).slice(0, 8);
    return d.length > 5 ? `${d.slice(0, 5)}-${d.slice(5)}` : d;
  }

  function setCepStatus(text, kind) {
    const el = document.getElementById("cepStatus");
    el.textContent = text || "";
    el.className = "cep-status" + (kind ? ` is-${kind}` : "");
  }

  function composeAddress() {
    if (!cepData) return;
    const address = document.getElementById("address");
    const number = document.getElementById("number").value.trim();

    let out = cepData.street || "";
    if (out && number) out += `, ${number}`;
    if (cepData.district) out += (out ? " - " : "") + cepData.district;
    if (cepData.city) out += (out ? ", " : "") + cepData.city + (cepData.state ? ` - ${cepData.state}` : "");
    if (!out) return;

    // não sobrescreve o que o entregador digitou à mão
    const current = address.value.trim();
    if (current && current !== lastComposed) return;

    address.value = out;
    lastComposed = out;
    address.classList.remove("is-error");
    updateMatchPanel();
  }

  function normalizeCep(cep, raw) {
    return {
      cep,
      street: String(raw.logradouro || raw.street || "").trim(),
      district: String(raw.bairro || raw.neighborhood || "").trim(),
      city: String(raw.localidade || raw.city || "").trim(),
      state: String(raw.uf || raw.state || "").trim()
    };
  }

  async function requestCep(cep) {
    try {
      const res = await fetch(`https://viacep.com.br/ws/${cep}/json/`, { cache: "force-cache" });
      if (res.ok) {
        const data = await res.json();
        if (!data.erro) return normalizeCep(cep, data);
        return null;
      }
    } catch {
      /* segue para a alternativa */
    }

    try {
      const res = await fetch(`https://brasilapi.com.br/api/cep/v1/${cep}`);
      if (res.ok) return normalizeCep(cep, await res.json());
      if (res.status === 404) return null;
    } catch {
      /* sem resposta */
    }

    throw new Error("falha na consulta");
  }

  async function lookupCep(value) {
    const cep = onlyDigits(value);
    if (cep.length !== 8) {
      cepData = null;
      setCepStatus("");
      return;
    }
    if (cepData && cepData.cep === cep) return;

    const token = ++cepToken;
    setCepStatus("Buscando endereço do CEP…", "loading");

    let result = cepCache.get(cep) || null;
    if (!result) {
      try {
        result = await requestCep(cep);
      } catch {
        if (token !== cepToken) return;
        cepData = null;
        setCepStatus("Não foi possível consultar o CEP agora. Preencha o endereço manualmente.", "error");
        return;
      }
      if (result) cepCache.set(cep, result);
    }

    if (token !== cepToken) return;

    if (!result) {
      cepData = null;
      setCepStatus("CEP não encontrado. Confira o número ou preencha o endereço manualmente.", "error");
      return;
    }

    cepData = result;
    const place = [result.street, result.district].filter(Boolean).join(" — ");
    setCepStatus(
      `CEP encontrado${place ? `: ${place}` : ""}${result.city ? `, ${result.city}/${result.state}` : ""}`,
      "ok"
    );
    composeAddress();
  }

  function resetCep() {
    cepToken++;
    cepData = null;
    lastComposed = "";
    setCepStatus("");
  }

  /* ---------------- regras ---------------- */
  function statusOf(item) {
    const reason = reasonById(item.reason);
    if (!reason) return { key: "pending", label: "Em análise", cls: "pending" };
    if (reason.mode === "return") return { key: "returned", label: "Devolvido ao remetente", cls: "returned" };
    if (reason.mode === "agency") return { key: "agency", label: "Aguardando retirada (7 dias)", cls: "pending" };
    // ausência
    if (item.attempt >= MAX_ATTEMPTS) {
      return { key: "returned", label: "Devolvido ao remetente", cls: "returned" };
    }
    return { key: "retry", label: `Nova tentativa (${item.attempt} de ${MAX_ATTEMPTS})`, cls: "pending" };
  }

  function relatedItems(code, address) {
    const c = normCode(code);
    const a = norm(address);
    if (!c && !a) return [];
    return items.filter((it) => {
      if (c && normCode(it.code) === c) return true;
      if (a && norm(it.address) === a) return true;
      return false;
    });
  }

  /* ---------------- abas ---------------- */
  function setTab(tab) {
    currentTab = tab;
    document.querySelectorAll(".tab").forEach((btn) => {
      const active = btn.dataset.tab === tab;
      btn.classList.toggle("is-active", active);
      btn.setAttribute("aria-selected", active ? "true" : "false");
    });
    document.querySelectorAll(".view").forEach((view) => {
      view.classList.toggle("is-active", view.id === `view-${tab}`);
    });
    if (tab === "historico") renderHistory();
  }

  /* ---------------- motivos ---------------- */
  function renderReasons() {
    const grid = document.getElementById("reasonGrid");
    grid.innerHTML = "";
    REASONS.forEach((r) => {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "reason";
      btn.dataset.reason = r.id;
      btn.setAttribute("role", "radio");
      btn.setAttribute("aria-checked", "false");
      btn.innerHTML = `
        <span class="reason-mark" aria-hidden="true">${r.icon}</span>
        <span class="reason-text">
          <span class="reason-title">${r.title}</span>
          <span class="reason-tag">${r.tag}</span>
        </span>`;
      btn.addEventListener("click", () => selectReason(r.id));
      grid.appendChild(btn);
    });

    const filter = document.getElementById("filter");
    REASONS.forEach((r) => {
      const opt = document.createElement("option");
      opt.value = r.id;
      opt.textContent = r.title;
      filter.appendChild(opt);
    });
  }

  function selectReason(id) {
    selectedReason = id;
    document.querySelectorAll(".reason").forEach((btn) => {
      const on = btn.dataset.reason === id;
      btn.classList.toggle("is-selected", on);
      btn.setAttribute("aria-checked", on ? "true" : "false");
    });
    const reason = reasonById(id);
    const hint = document.getElementById("reasonHint");
    hint.hidden = false;
    hint.innerHTML = `<strong>${reason.title}</strong>${reason.hint}`;
    updateMatchPanel();
    agendarVerificacao();
  }

  /* ---------------- painel de tentativas ---------------- */
  function readForm() {
    return {
      code: document.getElementById("code").value.trim(),
      cep: document.getElementById("cep").value.trim(),
      recipient: document.getElementById("recipient").value.trim(),
      address: document.getElementById("address").value.trim(),
      notes: document.getElementById("notes").value.trim(),
      agent: document.getElementById("agent").value.trim(),
      when: document.getElementById("when").value
    };
  }

  function updateMatchPanel() {
    const { code, address } = readForm();
    const panel = document.getElementById("matchPanel");
    const list = document.getElementById("matchList");
    const title = document.getElementById("matchTitle");
    const chip = document.getElementById("attemptChip");
    const note = document.getElementById("matchNote");

    // ao editar, a própria ocorrência não conta como anterior
    const related = relatedItems(code, address).filter((it) => it.id !== editingId);

    if (!related.length && !address && !code) {
      panel.hidden = true;
      return;
    }

    const attempt = related.length + 1;
    panel.hidden = false;
    list.innerHTML = "";

    title.textContent = related.length
      ? `${related.length} ocorrência${related.length > 1 ? "s" : ""} anterior${related.length > 1 ? "es" : ""} neste objeto/endereço`
      : "Primeiro registro deste objeto/endereço";

    chip.textContent = `Tentativa ${attempt}`;

    related
      .slice()
      .sort((a, b) => new Date(b.when) - new Date(a.when))
      .slice(0, 4)
      .forEach((it) => {
        const r = reasonById(it.reason);
        const li = document.createElement("li");
        li.innerHTML = `
          <span class="dot" style="background:${r && r.mode === "return" ? "#b3261e" : "#a86500"}"></span>
          <span><b>${r ? r.title : "Motivo removido"}</b><br>
          <span class="when">${fmtDate(it.when)} · tentativa ${it.attempt}${it.agent ? " · " + escapeHtml(it.agent) : ""}</span></span>`;
        list.appendChild(li);
      });

    const reason = selectedReason ? reasonById(selectedReason) : null;

    if (attempt > MAX_ATTEMPTS) {
      note.classList.add("alert");
      note.textContent = "Limite de 3 tentativas já ultrapassado. Registre o motivo da devolução ao remetente.";
    } else if (reason && reason.mode === "return") {
      note.classList.remove("alert");
      note.textContent = `Com este motivo o objeto é devolvido ao remetente (tentativa ${attempt}).`;
    } else if (reason && reason.mode === "agency") {
      note.classList.remove("alert");
      note.textContent = "O objeto segue para a agência mais próxima e fica 7 dias corridos à disposição.";
    } else {
      note.classList.remove("alert");
      note.textContent = `Tentativa ${attempt} de ${MAX_ATTEMPTS} permitidas por ausência. A partir da 3ª, o objeto é devolvido ao remetente.`;
    }
  }

  /* ---------------- destinatário repetido / ocorrência duplicada ---------------- */
  function limparDuplicidade() {
    dupToken++;
    clearTimeout(dupTimer);
    dupInfo = null;
    const hint = document.getElementById("dupHint");
    const alerta = document.getElementById("dupAlert");
    if (hint) hint.hidden = true;
    if (alerta) alerta.hidden = true;
    const lista = document.getElementById("dupHintList");
    if (lista) lista.innerHTML = "";
    const texto = document.getElementById("dupHintText");
    if (texto) texto.textContent = "";
  }

  function agendarVerificacao() {
    clearTimeout(dupTimer);
    dupTimer = setTimeout(verificarDuplicidade, 450);
  }

  async function verificarDuplicidade() {
    const data = readForm();
    const temAlgo =
      data.recipient.length >= 3 || normCode(data.code).length >= 6 || data.address.length >= 8;
    if (!temAlgo) return limparDuplicidade();

    const params = new URLSearchParams({
      destinatario: data.recipient,
      codigo: data.code,
      endereco: data.address,
      motivo: selectedReason || ""
    });
    if (data.when) {
      const quando = new Date(data.when);
      if (!Number.isNaN(quando.getTime())) params.set("quando", quando.toISOString());
    }
    if (editingId) params.set("ignorar", editingId);

    const token = ++dupToken;
    let dados;
    try {
      dados = await api(`/api/verificar?${params.toString()}`);
    } catch {
      return; // sem conexão o envio continua barrado pelo servidor
    }
    if (token !== dupToken) return;
    dupInfo = dados || null;
    renderDuplicidade();
  }

  function renderDuplicidade() {
    const hint = document.getElementById("dupHint");
    const texto = document.getElementById("dupHintText");
    const lista = document.getElementById("dupHintList");
    const alerta = document.getElementById("dupAlert");
    const alertaTexto = document.getElementById("dupAlertText");

    const dest = dupInfo && dupInfo.destinatario;
    const repetida = dupInfo && dupInfo.duplicada;

    if (dest) {
      const partes = [`${dest.total} ocorrência${dest.total > 1 ? "s" : ""}`];
      if (dest.meus) partes.push(`${dest.meus} no seu cadastro`);
      if (dest.deOutro) partes.push("com registros de outro entregador");
      const motivo = reasonById(dest.ultimoMotivo);

      texto.innerHTML = `O destinatário <b>${escapeHtml(dest.nome)}</b> já aparece no banco de dados em ${partes.join(" · ")}.`;
      lista.innerHTML = `
        <li>
          <span class="dot" style="background:#16305c"></span>
          <span><b>Último registro</b><br>
          <span class="when">${fmtDate(dest.ultimaEm)} · ${motivo ? escapeHtml(motivo.title) : "motivo removido"} · tentativa ${dest.ultimaTentativa}</span><br>
          <span class="when">${escapeHtml(dest.ultimoEndereco)}</span></span>
        </li>`;
      hint.hidden = false;
    } else {
      hint.hidden = true;
      lista.innerHTML = "";
    }

    if (repetida) {
      const motivo = reasonById(repetida.reason);
      alertaTexto.innerHTML = `Já existe um registro com o mesmo motivo${motivo ? ` (${escapeHtml(motivo.title)})` : ""}, o mesmo objeto/endereço e a mesma data: <b>${fmtDate(repetida.when)}</b>${repetida.code ? ` · ${escapeHtml(repetida.code)}` : ""}${repetida.recipient ? ` · ${escapeHtml(repetida.recipient)}` : ""} · tentativa ${repetida.attempt}. Altere o objeto, o motivo ou a data para registrar de novo.`;
      alerta.hidden = false;
    } else {
      alerta.hidden = true;
    }
  }

  function escapeHtml(s) {
    return String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  }

  /* ---------------- leitor de código de barras ---------------- */
  let scanStream = null;
  let scanTimer = null;

  function scanStatus(texto, tipo) {
    const el = document.getElementById("scanMsg");
    el.textContent = texto || "";
    el.className = "scanner-msg" + (tipo ? ` is-${tipo}` : "");
  }

  function pararLeitor() {
    clearInterval(scanTimer);
    scanTimer = null;
    if (scanStream) {
      scanStream.getTracks().forEach((t) => { try { t.stop(); } catch { /* já parada */ } });
      scanStream = null;
    }
    const video = document.getElementById("scanVideo");
    if (video) video.srcObject = null;
    document.getElementById("scanner").hidden = true;
  }

  /* transforma o conteúdo lido em campos do formulário */
  function interpretarLeitura(bruto) {
    const texto = String(bruto || "").trim();
    const dados = { code: "", cep: "", recipient: "", address: "" };
    if (!texto) return dados;

    // QR com os dados em JSON
    if (texto.charAt(0) === "{") {
      try {
        const obj = JSON.parse(texto);
        dados.code = String(obj.codigo || obj.code || obj.objeto || "").trim();
        dados.recipient = String(obj.destinatario || obj.recipient || obj.nome || "").trim();
        dados.address = String(obj.endereco || obj.address || "").trim();
        dados.cep = onlyDigits(obj.cep || "");
        if (dados.code || dados.recipient || dados.address) return dados;
      } catch {
        /* não é JSON: segue como texto */
      }
    }

    // CEP escrito ou no formato 00000-000
    const cepRotulado = texto.match(/cep[\s:.-]*(\d{5})-?(\d{3})/i);
    const cepFormatado = texto.match(/\b(\d{5})-(\d{3})\b/);
    const achado = cepRotulado || cepFormatado;
    if (achado) dados.cep = achado[1] + achado[2];

    const partes = texto.split(/[|\n\r;]+/).map((p) => p.trim()).filter(Boolean);
    const compacto = texto.replace(/[\s-]/g, "");

    // um número de 8 dígitos sozinho é tratado como CEP (preenche o endereço)
    if (!dados.cep && /^\d{8}$/.test(compacto)) dados.cep = compacto;

    // código de objeto dos Correios (AA123456789BR) ou outro código curto
    if (/^[A-Za-z]{2}\d{9}[A-Za-z]{2}$/.test(compacto)) dados.code = compacto.toUpperCase();
    else if (partes.length === 1 && /^[A-Za-z0-9-]{6,20}$/.test(texto) && /\d/.test(texto) && !dados.cep) {
      dados.code = compacto.toUpperCase();
    }

    if (partes.length > 1) {
      partes.forEach((parte) => {
        const limpo = parte.replace(/[\s-]/g, "");
        if (!dados.code && /^[A-Za-z0-9]{6,20}$/.test(limpo) && /\d/.test(limpo) && !/^\d{8}$/.test(limpo)) {
          dados.code = limpo.toUpperCase();
          return;
        }
        if (!dados.cep && /^\d{8}$/.test(limpo)) {
          dados.cep = limpo;
          return;
        }
        if (!dados.recipient && /^[A-Za-zÀ-ÿ'.\s]{3,60}$/.test(parte) && !/\d/.test(parte)) {
          dados.recipient = parte;
          return;
        }
        if (!dados.address && parte.length > 5) dados.address = parte.replace(/\s+/g, " ");
      });
    } else if (!dados.code && !dados.cep) {
      // etiqueta com endereço escrito (sem código de objeto)
      if (/[A-Za-zÀ-ÿ]/.test(texto) && /\s/.test(texto) && /\d/.test(texto)) {
        dados.address = texto.replace(/\s+/g, " ");
      }
    }

    if (dados.code) dados.code = dados.code.slice(0, 20);
    return dados;
  }

  function aplicarLeitura(bruto) {
    const dados = interpretarLeitura(bruto);
    let achou = false;

    if (dados.code) {
      document.getElementById("code").value = dados.code;
      achou = true;
    }
    if (dados.cep && onlyDigits(dados.cep).length === 8) {
      const cepEl = document.getElementById("cep");
      cepEl.value = maskCep(dados.cep);
      lookupCep(cepEl.value);
      achou = true;
    }
    if (dados.recipient) {
      document.getElementById("recipient").value = dados.recipient.slice(0, 80);
      achou = true;
    }
    if (dados.address) {
      document.getElementById("address").value = dados.address.slice(0, 200);
      lastComposed = "";
      achou = true;
    }

    if (achou) {
      updateMatchPanel();
      agendarVerificacao();
    }
    return achou;
  }

  async function abrirLeitor() {
    const caixa = document.getElementById("scanner");
    caixa.hidden = false;

    if (!navigator.mediaDevices || typeof navigator.mediaDevices.getUserMedia !== "function") {
      scanStatus("Este navegador não libera a câmera para o site. Digite o código no campo ou use um leitor USB/Bluetooth.", "error");
      return;
    }
    if (!("BarcodeDetector" in window)) {
      scanStatus("Este navegador não lê código pela câmera. Digite o código no campo ou use um leitor USB/Bluetooth, que digita sozinho no campo.", "error");
      return;
    }

    scanStatus("Ligando a câmera…", "loading");
    try {
      scanStream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: { ideal: "environment" }, width: { ideal: 1280 }, height: { ideal: 960 } },
        audio: false
      });
    } catch {
      scanStatus("Não foi possível abrir a câmera. Libere a permissão da câmera para este site e tente de novo.", "error");
      return;
    }

    const video = document.getElementById("scanVideo");
    try {
      video.srcObject = scanStream;
      await video.play();
    } catch {
      pararLeitor();
      document.getElementById("scanner").hidden = false;
      scanStatus("Não foi possível mostrar a câmera neste navegador. Digite o código no campo ou use um leitor USB/Bluetooth.", "error");
      return;
    }

    let detector;
    try {
      const queridos = ["code_128", "code_39", "code_93", "qr_code", "itf", "codabar", "ean_13", "ean_8", "upc_a", "upc_e", "data_matrix", "pdf417"];
      let formatos = queridos;
      if (typeof window.BarcodeDetector.getSupportedFormats === "function") {
        const suportados = await window.BarcodeDetector.getSupportedFormats();
        formatos = queridos.filter((f) => suportados.includes(f));
      }
      detector = formatos.length ? new window.BarcodeDetector({ formats: formatos }) : new window.BarcodeDetector();
    } catch {
      pararLeitor();
      document.getElementById("scanner").hidden = false;
      scanStatus("Este navegador não lê código pela câmera. Digite o código no campo ou use um leitor USB/Bluetooth.", "error");
      return;
    }

    scanStatus("Aponte a câmera para o código de barras da etiqueta.", "loading");

    let falhas = 0;
    scanTimer = setInterval(async () => {
      if (!scanStream) return;
      try {
        const codigos = await detector.detect(video);
        falhas = 0;
        if (codigos && codigos.length) {
          const valor = String(codigos[0].rawValue || "").trim();
          if (!valor) return;
          pararLeitor();
          const achou = aplicarLeitura(valor);
          toast(achou ? `Código lido: ${valor.slice(0, 24)}` : "Não encontrei dados úteis nesse código.");
          document.getElementById("code").scrollIntoView({ behavior: "smooth", block: "center" });
        }
      } catch {
        if (++falhas > 25) {
          pararLeitor();
          toast("Não consegui ler com a câmera. Digite o código ou use um leitor USB/Bluetooth.");
        }
      }
    }, 300);
  }

  /* ---------------- ditado por voz ---------------- */
  const VOZ_NUM = { zero: "0", um: "1", dois: "2", tres: "3", quatro: "4", cinco: "5", seis: "6", sete: "7", oito: "8", nove: "9" };
  const VOZ_LETRA = {
    a: "a", be: "b", ce: "c", de: "d", e: "e", efe: "f", ge: "g", aga: "h", i: "i",
    jota: "j", ca: "k", ele: "l", eme: "m", ene: "n", o: "o", pe: "p", que: "q", erre: "r",
    esse: "s", te: "t", u: "u", ve: "v", dabliu: "w", xis: "x", ipsilon: "y", ze: "z"
  };

  /* palavras que indicam cada campo; "manter" guarda a palavra dentro do valor */
  const VOZ_MARCAS = {
    codigo: { campo: "code" },
    rastreio: { campo: "code" },
    rastreamento: { campo: "code" },
    etiqueta: { campo: "code" },
    destinatario: { campo: "recipient" },
    destinataria: { campo: "recipient" },
    cliente: { campo: "recipient" },
    endereco: { campo: "address" },
    logradouro: { campo: "address" },
    rua: { campo: "address", manter: true },
    avenida: { campo: "address", manter: true },
    av: { campo: "address", manter: true },
    travessa: { campo: "address", manter: true },
    alameda: { campo: "address", manter: true },
    praca: { campo: "address", manter: true },
    rodovia: { campo: "address", manter: true },
    estrada: { campo: "address", manter: true },
    viela: { campo: "address", manter: true },
    largo: { campo: "address", manter: true },
    servidao: { campo: "address", manter: true },
    jardim: { campo: "address", manter: true },
    vila: { campo: "address", manter: true },
    conjunto: { campo: "address", manter: true },
    condominio: { campo: "address", manter: true },
    complemento: { campo: "address" },
    bairro: { campo: "address" },
    cidade: { campo: "address" },
    cep: { campo: "cep" },
    numero: { campo: "number" },
    num: { campo: "number" },
    observacao: { campo: "notes" },
    observacoes: { campo: "notes" },
    obs: { campo: "notes" },
    nota: { campo: "notes" },
    detalhe: { campo: "notes" },
    detalhes: { campo: "notes" },
    motivo: { campo: null }
  };

  const VOZ_MOTIVOS = [
    { id: "endereco", termos: ["endereco insuficiente", "endereco inexistente", "endereco incompleto", "endereco errado", "sem numero"] },
    { id: "area", termos: ["area sem entrega", "sem entrega domiciliar", "fora do perimetro", "fora do perimetro urbano", "area nao atendida", "retirar na agencia", "agencia"] },
    { id: "mudou", termos: ["mudou se", "mudou de endereco", "mudou", "desconhecido", "nao mora mais"] },
    { id: "recusado", termos: ["recusou o recebimento", "recusou", "recusado", "recusa"] },
    { id: "falecido", termos: ["falecido", "faleceu", "obito"] },
    { id: "ausente", termos: ["destinatario ausente", "ausente", "ausencia", "nao estava", "ninguem atendeu", "ninguem em casa", "ninguem recebeu"] }
  ];

  function limparTexto(valor) {
    return String(valor || "")
      .replace(/^[\s,;:.\-]+/, "")
      .replace(/[\s,;:.\-]+$/, "")
      .replace(/\s+/g, " ")
      .trim();
  }

  /* lê "á á um dois..." e devolve AA12... */
  function soletrado(valor) {
    const palavras = norm(valor).split(/[^a-z0-9]+/).filter(Boolean);
    if (!palavras.length) return normCode(valor);
    const juntas = palavras.map((p) => VOZ_NUM[p] || VOZ_LETRA[p] || p).join("");
    return normCode(juntas) || normCode(valor);
  }

  /* texto normalizado (sem acento/minúsculo) com mapa para cortar o original */
  function normalizarComMapa(texto) {
    let n = "";
    const mapa = [];
    for (let i = 0; i < texto.length; i++) {
      const pedaco = String(texto[i]).normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
      for (const ch of pedaco) {
        n += ch;
        mapa.push(i);
      }
    }
    return { n, mapa };
  }

  /* palavras ditas, com a posição de cada uma no texto original */
  function palavrasVoz(texto) {
    const { n, mapa } = normalizarComMapa(texto);
    const lista = [];
    const re = /[a-z0-9]+/g;
    let m;
    while ((m = re.exec(n))) lista.push({ n: m[0], ini: m.index, fim: re.lastIndex });
    return { texto, n, mapa, lista };
  }

  function palavraOriginal(doc, i) {
    const p = doc.lista[i];
    return doc.texto.slice(doc.mapa[p.ini], doc.mapa[p.fim - 1] + 1);
  }

  /* junta as palavras livres de um trecho (ignora as já usadas) */
  function trechoDePalavras(doc, ini, fim, usada) {
    const partes = [];
    for (let i = ini; i < fim; i++) if (!usada[i]) partes.push(i);
    return partes.map((p) => palavraOriginal(doc, p)).join(" ");
  }

  /* procura uma sequência de palavras inteiras, ex.: "ninguem atendeu" */
  function acharSequencia(lista, termo) {
    const alvo = norm(termo).split(/\s+/).filter(Boolean);
    for (let i = 0; i + alvo.length <= lista.length; i++) {
      let ok = true;
      for (let j = 0; j < alvo.length; j++) {
        if (lista[i + j].n !== alvo[j]) { ok = false; break; }
      }
      if (ok) return { a: i, b: i + alvo.length };
    }
    return null;
  }

  /* tira as palavras de ligação do começo e do fim ("para", "na", "é"…) */
  function ligacoes(valor) {
    let v = limparTexto(valor);
    let antes = "";
    const fim = /\s+(?:para|pra|pro|do|da|dos|das|de|na|no|em|ao|a|o|os|as|e|eh|mora|morava|morador|moradora)\s*$/i;
    while (v && v !== antes) {
      antes = v;
      v = v
        .replace(/^(?:para|pra|pro|entrega|entregar|objeto|encomenda|pacote|carta|destinado a|destinada a|do|da|dos|das|de|na|no|em|ao|a|o|os|as|e|eh|morador|moradora|cliente|nome|se chama|chama)\s+/i, "")
        .replace(fim, "");
    }
    return limparTexto(v);
  }

  /* entende a frase ditada e devolve os campos encontrados */
  function analisarVoz(texto) {
    const doc = palavrasVoz(texto);
    const lista = doc.lista;
    const total = lista.length;
    const usada = new Array(total).fill(false);
    const campos = {};

    const juntar = (campo, valor) => {
      valor = limparTexto(valor);
      if (!campo || !valor) return;
      campos[campo] = limparTexto(campos[campo] ? `${campos[campo]} ${valor}` : valor);
    };
    const consumir = (a, b) => {
      for (let i = Math.max(0, a); i < b && i < total; i++) usada[i] = true;
    };

    /* 1. motivo — "não estava", "recusou", "mudou de endereço"… */
    let motivo = null;
    for (const item of VOZ_MOTIVOS) {
      for (const termo of item.termos) {
        const achado = acharSequencia(lista, termo);
        if (!achado) continue;
        motivo = { id: item.id, termo };
        consumir(achado.a, achado.b);
        break;
      }
      if (motivo) break;
    }

    /* 2. código do objeto: AA123456789BR */
    for (let i = 0; i < total; i++) {
      if (usada[i]) continue;
      if (/^[a-z]{2}[0-9]{8,10}[a-z]{2}$/.test(lista[i].n)) {
        campos.code = lista[i].n.toUpperCase();
        consumir(i, i + 1);
        break;
      }
    }

    /* 3. CEP: 8 dígitos, com ou sem traço */
    for (let i = 0; i < total && !campos.cep; i++) {
      if (usada[i]) continue;
      if (/^\d{8}$/.test(lista[i].n)) {
        campos.cep = maskCep(lista[i].n);
        consumir(i, i + 1);
      } else if (/^\d{5}$/.test(lista[i].n) && lista[i + 1] && !usada[i + 1] && /^\d{3}$/.test(lista[i + 1].n)) {
        campos.cep = maskCep(lista[i].n + lista[i + 1].n);
        consumir(i, i + 2);
      }
    }

    /* 4. campos anunciados pelo nome ("destinatário…", "endereço…", "observação…") */
    const marcas = [];
    for (let i = 0; i < total; i++) {
      if (usada[i]) continue;
      const info = VOZ_MARCAS[lista[i].n];
      if (!info) continue;
      marcas.push({ campo: info.campo, manter: !!info.manter, a: i, b: i + 1 });
    }

    for (let k = 0; k < marcas.length; k++) {
      const marca = marcas[k];
      const ini = marca.manter ? marca.a : marca.b;
      const fim = marcas[k + 1] ? marcas[k + 1].a : total;
      if (fim <= ini) continue;
      juntar(marca.campo, trechoDePalavras(doc, ini, fim, usada));
      consumir(ini, fim);
    }
    // as palavras-chave em si não entram em nenhum campo
    for (const marca of marcas) consumir(marca.a, marca.b);

    /* 5. o que sobrou é separado por vírgula e classificado pelo conteúdo */
    const livres = [];
    for (let i = 0; i < total; i++) if (!usada[i]) livres.push(i);

    if (livres.length) {
      const pedacos = [];
      let grupo = [];
      for (const i of livres) {
        if (grupo.length) {
          const anterior = lista[grupo[grupo.length - 1]];
          if (/[,;]/.test(doc.n.slice(anterior.fim, lista[i].ini))) {
            pedacos.push(grupo);
            grupo = [];
          }
        }
        grupo.push(i);
      }
      if (grupo.length) pedacos.push(grupo);

      for (const pedaco of pedacos) {
        const valor = ligacoes(pedaco.map((p) => palavraOriginal(doc, p)).join(" "));
        if (!valor) continue;
        const alvo = norm(valor);
        const temLogradouro = /\b(rua|avenida|av|travessa|alameda|praca|rodovia|estrada|viela|largo|servidao|jardim|vila|conjunto|condominio|bairro|complemento|apto|apartamento|bloco|quadra|lote|casa|fundos|sala)\b/.test(alvo);
        const temNumero = /\d/.test(alvo);
        const soLigacao = /^(?:ela|ele|eles|elas|em casa|no local|la|ai|o|a|os|as|e|ai mesmo)$/.test(alvo);
        if (!soLigacao && (temLogradouro || temNumero)) juntar("address", valor);
        else if (!soLigacao && !campos.recipient) juntar("recipient", valor);
      }
    }

    /* 6. tira o resto de frase colada no endereço ("ela em casa", "não estava") */
    if (campos.address) {
      campos.address = limparTexto(
        campos.address.replace(/[\s,;]+(?:ela|ele|eles|elas|em casa|no local|la|ai|que|nao)\b.*$/i, "")
      );
    }

    /* 7. número da casa dentro do endereço */
    if (!campos.number && campos.address) {
      const achado = campos.address.match(/(?:^|\s)(?:n[ºo°.]?\s*)?(\d{1,6}[a-z]?)(?=\s|$|[,.])/i);
      if (achado) campos.number = achado[1];
    }

    return { campos, motivo };
  }

  /* aplica na tela o que foi ditado */
  function aplicarVoz(textoOriginal) {
    const original = limparTexto(textoOriginal);
    if (!original) {
      toast("Não entendi nada. Toque no microfone e fale de novo.");
      return;
    }

    const { campos, motivo } = analisarVoz(original);
    const feitos = [];

    if (campos.recipient) {
      const nome = ligacoes(campos.recipient).slice(0, 80);
      if (nome.length >= 2) {
        document.getElementById("recipient").value = nome;
        feitos.push("destinatário");
      }
    }

    if (campos.address) {
      const endereco = ligacoes(campos.address).slice(0, 200);
      if (endereco.length >= 4) {
        document.getElementById("address").value = endereco;
        lastComposed = "";
        feitos.push("endereço");
      }
    }

    if (campos.number) {
      const numero = normCode(campos.number).slice(0, 10);
      if (numero) {
        document.getElementById("number").value = numero;
        feitos.push("número");
      }
    }

    if (campos.cep) {
      const digitos = onlyDigits(campos.cep);
      if (digitos.length >= 8) {
        const cepEl = document.getElementById("cep");
        cepEl.value = maskCep(digitos.slice(0, 8));
        lookupCep(cepEl.value);
        feitos.push("CEP");
      }
    }

    if (campos.code) {
      const codigo = soletrado(campos.code);
      if (codigo.length >= 5) {
        document.getElementById("code").value = codigo.slice(0, 20);
        feitos.push("código");
      }
    }

    if (campos.notes) {
      const obs = limparTexto(campos.notes);
      if (obs.length >= 3) {
        document.getElementById("notes").value = obs.slice(0, 500);
        feitos.push("observação");
      }
    }

    if (motivo) {
      selectReason(motivo.id);
      feitos.push("motivo");
    }

    if (!feitos.length) {
      document.getElementById("notes").value = original.slice(0, 500);
      feitos.push("observação");
    }

    if (campos.number) composeAddress();

    updateMatchPanel();
    agendarVerificacao();
    document.getElementById("form").scrollIntoView({ behavior: "smooth", block: "start" });
    toast(`Preenchido por voz: ${feitos.join(", ")}. Confira antes de salvar.`);
  }

  let vozAtiva = null;
  let vozOuvindo = false;
  let vozTexto = "";
  let vozParcial = "";
  let vozComErro = false;

  function pararVoz() {
    if (!vozAtiva) return;
    try { vozAtiva.stop(); } catch { /* já parado */ }
  }

  function finalizarVisualVoz() {
    vozOuvindo = false;
    const btn = document.getElementById("voiceBtn");
    btn.classList.remove("is-listening");
    btn.setAttribute("aria-pressed", "false");
    document.getElementById("voiceLabel").textContent = "Ditar ocorrência";
  }

  function iniciarVoz() {
    const Reconhecimento = window.SpeechRecognition || window.webkitSpeechRecognition;
    const dica = document.getElementById("voiceHint");

    if (!Reconhecimento) {
      dica.classList.add("is-error");
      dica.textContent = "Este navegador não tem ditado por voz. Use o Chrome no computador ou no Android, ou digite normalmente.";
      return;
    }

    if (vozOuvindo) {
      pararVoz();
      return;
    }

    vozTexto = "";
    vozParcial = "";
    vozComErro = false;
    try {
      vozAtiva = new Reconhecimento();
    } catch {
      dica.classList.add("is-error");
      dica.textContent = "Não foi possível ligar o microfone neste navegador.";
      return;
    }

    vozAtiva.lang = "pt-BR";
    vozAtiva.interimResults = true;
    vozAtiva.continuous = false;
    vozAtiva.maxAlternatives = 1;

    vozAtiva.onstart = () => {
      vozOuvindo = true;
      const btn = document.getElementById("voiceBtn");
      btn.classList.add("is-listening");
      btn.setAttribute("aria-pressed", "true");
      document.getElementById("voiceLabel").textContent = "Ouvindo… toque para parar";
      dica.classList.remove("is-error");
      dica.textContent = "Fale agora: destinatário, endereço e motivo — do jeito que preferir.";
    };

    vozAtiva.onresult = (evento) => {
      let finalizado = "";
      let parcial = "";
      for (let i = evento.resultIndex; i < evento.results.length; i++) {
        const resultado = evento.results[i];
        const trecho = resultado[0] && resultado[0].transcript ? resultado[0].transcript : "";
        if (resultado.isFinal) finalizado += trecho + " ";
        else parcial += trecho + " ";
      }
      if (parcial) {
        vozParcial = limparTexto(parcial);
        dica.textContent = `“${parcial.trim()}…”`;
      }
      if (finalizado) vozTexto += " " + finalizado;
    };

    vozAtiva.onerror = (evento) => {
      vozComErro = true;
      finalizarVisualVoz();
      dica.classList.add("is-error");
      const erro = evento && evento.error;
      if (erro === "not-allowed" || erro === "service-not-allowed") {
        dica.textContent = "O navegador precisa de permissão para usar o microfone. Libere o microfone para este site e tente de novo.";
      } else if (erro === "no-speech") {
        dica.textContent = "Não ouvi nada. Toque no microfone e fale mais perto.";
      } else if (erro === "network") {
        dica.textContent = "O ditado precisa de internet. Verifique a conexão e tente de novo.";
      } else {
        dica.textContent = "Não foi possível ouvir agora. Tente de novo.";
      }
    };

    vozAtiva.onend = () => {
      finalizarVisualVoz();
      const dica = document.getElementById("voiceHint");
      // alguns navegadores encerram o ditado sem marcar o texto como final:
      // nesse caso vale o último trecho provisório ouvido
      const texto = limparTexto(vozTexto) || limparTexto(vozParcial);
      vozTexto = "";
      vozParcial = "";
      if (vozComErro || !texto) return;
      dica.classList.remove("is-error");
      dica.textContent = `Ouvi: “${texto}”`;
      aplicarVoz(texto);
    };

    try {
      vozAtiva.start();
    } catch {
      finalizarVisualVoz();
      dica.classList.add("is-error");
      dica.textContent = "Não foi possível ligar o microfone agora. Tente de novo.";
    }
  }

  /* ---------------- envio ---------------- */
  async function onSubmit(e) {
    e.preventDefault();
    const data = readForm();

    const addressEl = document.getElementById("address");
    const okAddress = data.address.length >= 4;
    addressEl.classList.toggle("is-error", !okAddress);

    if (!okAddress) {
      toast("Informe o endereço de entrega.");
      addressEl.focus();
      return;
    }
    if (!selectedReason) {
      toast("Selecione o motivo da ocorrência.");
      document.getElementById("reasonGrid").scrollIntoView({ behavior: "smooth", block: "center" });
      return;
    }

    if (dupInfo && dupInfo.duplicada) {
      renderDuplicidade();
      document.getElementById("dupAlert").scrollIntoView({ behavior: "smooth", block: "center" });
      toast("Esta ocorrência já está registrada.");
      return;
    }

    const target = editingId ? items.find((it) => it.id === editingId) : null;
    const wasEditing = Boolean(target);

    const related = relatedItems(data.code, data.address).filter((it) => !target || it.id !== target.id);
    const attempt = related.length + 1;

    const payload = {
      code: data.code,
      cep: data.cep,
      recipient: data.recipient,
      address: data.address,
      reason: selectedReason,
      notes: data.notes,
      agent: data.agent,
      when: new Date(data.when || nowLocal()).toISOString(),
      attempt
    };

    const submitBtn = document.getElementById("submitBtn");
    submitBtn.disabled = true;

    let salvo = null;
    try {
      if (wasEditing) {
        const res = await api(`/api/ocorrencias/${encodeURIComponent(target.id)}`, { method: "PUT", body: payload });
        salvo = res.item;
      } else {
        const res = await api("/api/ocorrencias", { method: "POST", body: payload });
        salvo = res.item;
      }
      items = await buscarOcorrencias();
    } catch (err) {
      submitBtn.disabled = false;

      // o servidor recusou por já existir um registro igual
      if (err.status === 409 && err.dados && err.dados.existente) {
        dupInfo = { ...(dupInfo || {}), duplicada: err.dados.existente };
        renderDuplicidade();
        document.getElementById("dupAlert").scrollIntoView({ behavior: "smooth", block: "center" });
        toast("Esta ocorrência já está registrada.");
        return;
      }

      toast(err.status === 401 ? "Sua sessão expirou. Entre novamente." : "Sem conexão com o servidor: a ocorrência não foi salva.");
      if (err.status === 401) {
        guardarToken("");
        limparDepoisDeSair();
      }
      return;
    }
    submitBtn.disabled = false;

    // prepara o próximo registro mantendo o entregador
    document.getElementById("code").value = "";
    document.getElementById("cep").value = "";
    document.getElementById("number").value = "";
    document.getElementById("recipient").value = "";
    document.getElementById("address").value = "";
    document.getElementById("notes").value = "";
    document.getElementById("when").value = nowLocal();
    resetCep();
    addressEl.classList.remove("is-error");
    selectReasonClear();
    document.getElementById("matchPanel").hidden = true;
    limparDuplicidade();
    endEdit();
    refreshCounts();
    if (currentTab === "historico") renderHistory();

    const item = (salvo && items.find((it) => it.id === salvo.id)) || salvo;
    if (item) {
      showResult(item, statusOf(item), wasEditing);
      document.getElementById("result").scrollIntoView({ behavior: "smooth", block: "center" });
    }
    toast(wasEditing ? "Ocorrência atualizada." : "Ocorrência registrada.");
  }

  function selectReasonClear() {
    selectedReason = null;
    document.querySelectorAll(".reason").forEach((btn) => {
      btn.classList.remove("is-selected");
      btn.setAttribute("aria-checked", "false");
    });
    document.getElementById("reasonHint").hidden = true;
  }

  function showResult(item, status, edited) {
    const reason = reasonById(item.reason);
    const box = document.getElementById("result");
    const verb = edited ? "atualizada" : "registrada";
    box.hidden = false;
    box.classList.toggle("alert", status.key === "returned");
    box.innerHTML = `
      <h3>${status.key === "returned" ? `Ocorrência ${verb} — devolução ao remetente` : `Ocorrência ${verb}`}</h3>
      <p>${reason.title}. Registro nº ${item.attempt} para este objeto/endereço.</p>
      <div class="result-meta">
        <span class="taglet">${status.label}</span>
        <span class="taglet">${fmtDate(item.when)}</span>
        ${item.code ? `<span class="taglet">${escapeHtml(item.code)}</span>` : ""}
      </div>`;
  }

  /* ---------------- edição de ocorrência ---------------- */
  function startEdit(id) {
    const item = items.find((it) => it.id === id);
    if (!item) return;

    editingId = id;
    resetCep();

    document.getElementById("code").value = item.code || "";
    document.getElementById("cep").value = item.cep || "";
    document.getElementById("number").value = "";
    document.getElementById("recipient").value = item.recipient || "";
    document.getElementById("address").value = item.address || "";
    document.getElementById("address").classList.remove("is-error");
    document.getElementById("notes").value = item.notes || "";
    document.getElementById("agent").value = item.agent || "";
    document.getElementById("when").value = toLocalInput(item.when);
    document.getElementById("result").hidden = true;

    if (item.reason) selectReason(item.reason);
    else selectReasonClear();

    const reason = reasonById(item.reason);
    document.getElementById("editBannerInfo").textContent =
      `${fmtDate(item.when)}${reason ? " · " + reason.title : ""} · tentativa ${item.attempt}`;
    document.getElementById("editBanner").hidden = false;
    document.getElementById("submitBtn").textContent = "Salvar alterações";

    updateMatchPanel();
    agendarVerificacao();
    setTab("registrar");
    document.getElementById("form").scrollIntoView({ behavior: "smooth", block: "start" });
    toast("Editando a ocorrência. Altere o que precisar e salve.");
  }

  function endEdit() {
    editingId = null;
    document.getElementById("editBanner").hidden = true;
    document.getElementById("submitBtn").textContent = "Registrar ocorrência";
  }

  function cancelEdit() {
    endEdit();
    document.getElementById("form").reset();
    document.getElementById("when").value = nowLocal();
    resetCep();
    document.getElementById("address").classList.remove("is-error");
    selectReasonClear();
    document.getElementById("matchPanel").hidden = true;
    document.getElementById("result").hidden = true;
    limparDuplicidade();
  }

  /* ---------------- histórico ---------------- */
  function refreshCounts() {
    document.getElementById("countPill").textContent = items.length;
    const returned = items.filter((it) => statusOf(it).key === "returned").length;
    document.getElementById("statTotal").textContent = items.length;
    document.getElementById("statReturned").textContent = returned;
    document.getElementById("statPending").textContent = items.length - returned;
    document.getElementById("wipeBtn").hidden = items.length === 0;
    const emptyHint = document.getElementById("emptyState");
    if (currentTab === "historico") renderHistory();
    else if (emptyHint) emptyHint.hidden = items.length !== 0;
  }

  function renderHistory() {
    const list = document.getElementById("historyList");
    const empty = document.getElementById("emptyState");
    const q = norm(document.getElementById("search").value);
    const f = document.getElementById("filter").value;

    document.getElementById("countPill").textContent = items.length;

    const filtered = items
      .filter((it) => (f === "todos" ? true : it.reason === f))
      .filter((it) => {
        if (!q) return true;
        const hay = norm([it.code, it.cep, it.address, it.recipient, it.notes, it.agent, (reasonById(it.reason) || {}).title].join(" "));
        return hay.includes(q);
      })
      .sort((a, b) => new Date(b.when) - new Date(a.when));

    const totalFiltered = filtered.length;
    list.innerHTML = "";

    if (!totalFiltered) {
      empty.hidden = false;
      empty.querySelector("h3").textContent = items.length
        ? "Nenhum resultado para esta busca"
        : "Nenhuma ocorrência registrada";
      empty.querySelector("p").textContent = items.length
        ? "Tente outro termo ou selecione “Todos os motivos”."
        : "Quando o entregador registrar um motivo, ele aparece aqui com data, tentativa e situação.";
      return;
    }
    empty.hidden = true;

    filtered.forEach((it) => {
      const reason = reasonById(it.reason);
      const status = statusOf(it);
      const el = document.createElement("article");
      el.className = `item ${status.key === "returned" ? "is-returned" : "is-pending"}`;
      el.innerHTML = `
        <div class="item-top">
          <div>
            <div class="item-reason">${reason ? reason.title : "Motivo removido"}</div>
            <div class="item-when">${fmtDate(it.when)}</div>
          </div>
          <span class="badge ${status.cls}">${status.label}</span>
        </div>
        ${it.recipient ? `<p class="item-address">${escapeHtml(it.recipient)}</p>` : ""}
        <p class="item-address">${escapeHtml(it.address)}</p>
        ${it.code ? `<span class="item-code">${escapeHtml(it.code)}</span>` : ""}
        ${it.cep ? `<span class="item-code">CEP ${escapeHtml(it.cep)}</span>` : ""}
        ${it.notes ? `<p class="item-notes">${escapeHtml(it.notes)}</p>` : ""}
        <div class="item-foot">
          <span class="badge attempt">Tentativa ${it.attempt} de ${MAX_ATTEMPTS}</span>
          ${it.agent ? `<span class="badge">${escapeHtml(it.agent)}</span>` : ""}
          ${it.updatedAt ? '<span class="badge">editado</span>' : ""}
          <button type="button" class="item-edit" data-edit="${it.id}">editar</button>
          <button type="button" class="item-del" data-del="${it.id}">excluir</button>
        </div>`;
      list.appendChild(el);
    });

    list.querySelectorAll("[data-edit]").forEach((btn) => {
      btn.addEventListener("click", () => startEdit(btn.dataset.edit));
    });

    list.querySelectorAll("[data-del]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const id = btn.dataset.del;
        if (!confirm("Excluir esta ocorrência do histórico?")) return;
        if (editingId === id) cancelEdit();
        btn.disabled = true;
        try {
          await api(`/api/ocorrencias/${encodeURIComponent(id)}`, { method: "DELETE" });
          items = await buscarOcorrencias();
        } catch (err) {
          btn.disabled = false;
          if (err.status === 401) guardarToken("");
          toast(err.status === 401 ? "Sua sessão expirou. Entre novamente." : "Sem conexão com o servidor: não foi possível excluir.");
          return;
        }
        renderHistory();
        refreshCounts();
        toast("Ocorrência excluída.");
      });
    });
  }

  /* ---------------- inicialização ---------------- */
  function init() {
    renderReasons();
    document.getElementById("when").value = nowLocal();

    document.querySelectorAll(".tab").forEach((btn) =>
      btn.addEventListener("click", () => setTab(btn.dataset.tab))
    );

    ["code", "address"].forEach((id) =>
      document.getElementById(id).addEventListener("input", updateMatchPanel)
    );

    // confere no servidor se o destinatário/ocorrência já existem
    ["recipient", "code", "address"].forEach((id) =>
      document.getElementById(id).addEventListener("input", agendarVerificacao)
    );
    document.getElementById("when").addEventListener("change", agendarVerificacao);

    // CEP: formata, consulta sozinho ao completar 8 dígitos e preenche o endereço
    const cepEl = document.getElementById("cep");
    let cepTimer = null;
    cepEl.addEventListener("input", () => {
      const masked = maskCep(cepEl.value);
      if (cepEl.value !== masked) cepEl.value = masked;
      clearTimeout(cepTimer);
      const digits = onlyDigits(masked);
      if (digits.length === 8) {
        cepTimer = setTimeout(() => lookupCep(masked), 350);
      } else {
        cepData = null;
        setCepStatus(digits.length ? "Digite os 8 números do CEP." : "");
      }
    });
    cepEl.addEventListener("blur", () => {
      if (onlyDigits(cepEl.value).length === 8) lookupCep(cepEl.value);
    });

    document.getElementById("number").addEventListener("input", composeAddress);

    document.getElementById("form").addEventListener("submit", onSubmit);

    document.getElementById("clearBtn").addEventListener("click", () => {
      cancelEdit();
      toast("Campos limpos.");
    });

    document.getElementById("cancelEditBtn").addEventListener("click", () => {
      cancelEdit();
      toast("Edição cancelada.");
    });

    document.getElementById("search").addEventListener("input", renderHistory);
    document.getElementById("filter").addEventListener("change", renderHistory);

    document.getElementById("wipeBtn").addEventListener("click", async () => {
      if (!confirm("Apagar todas as ocorrências registradas? Isso não pode ser desfeito.")) return;
      cancelEdit();
      try {
        await api("/api/ocorrencias", { method: "DELETE" });
        items = await buscarOcorrencias();
      } catch (err) {
        if (err.status === 401) guardarToken("");
        toast(err.status === 401 ? "Sua sessão expirou. Entre novamente." : "Sem conexão com o servidor: nada foi apagado.");
        return;
      }
      renderHistory();
      refreshCounts();
      toast("Histórico apagado.");
    });

    // leitor de código de barras
    document.getElementById("scanBtn").addEventListener("click", abrirLeitor);
    document.getElementById("scanClose").addEventListener("click", pararLeitor);
    document.getElementById("scanStop").addEventListener("click", pararLeitor);
    document.addEventListener("keydown", (e) => {
      if (e.key === "Escape" && !document.getElementById("scanner").hidden) pararLeitor();
    });

    // ditado por voz
    document.getElementById("voiceBtn").addEventListener("click", iniciarVoz);

    initAuth();
  }

  document.addEventListener("DOMContentLoaded", init);
})();
