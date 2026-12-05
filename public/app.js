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

  /* leitura por câmera e preenchimento por voz */
  let barcodeStream = null;
  let barcodeFrame = 0;
  let barcodeDetector = null;
  let html5Scanner = null;
  let voiceRecognition = null;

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

  function setVoiceStatus(id, text, kind) {
    const el = document.getElementById(id);
    if (!el) return;
    el.textContent = text || "";
    el.className = "voice-status" + (kind ? ` is-${kind}` : "");
  }

  function preencherDestinatarioPorVoz(transcript) {
    const campo = document.getElementById("recipient");
    const nome = String(transcript || "")
      .replace(/^(nome do destinatário|nome da destinatária|destinatário|destinatária)\s*:?[\s-]*/i, "")
      .trim()
      .replace(/\s+/g, " ");
    if (nome.length < 2) {
      setVoiceStatus("recipientVoiceStatus", "Não consegui identificar o nome. Tente falar novamente.", "error");
      return false;
    }
    campo.value = nome.slice(0, 80);
    campo.dispatchEvent(new Event("input", { bubbles: true }));
    setVoiceStatus("recipientVoiceStatus", `Destinatário preenchido: ${campo.value}`, "ok");
    return true;
  }

  function iniciarVozDestinatario() {
    const Recognition = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!Recognition) {
      setVoiceStatus("recipientVoiceStatus", "O reconhecimento de voz não está disponível neste navegador.", "error");
      return;
    }
    if (voiceRecognition) {
      voiceRecognition.stop();
      return;
    }

    const botao = document.getElementById("recipientVoiceBtn");
    const recognition = new Recognition();
    voiceRecognition = recognition;
    recognition.lang = "pt-BR";
    recognition.interimResults = false;
    recognition.maxAlternatives = 1;
    botao.classList.add("is-listening");
    botao.setAttribute("aria-label", "Parar reconhecimento de voz");
    setVoiceStatus("recipientVoiceStatus", "Ouvindo… diga o nome completo do destinatário.", "loading");

    recognition.onresult = (event) => {
      const transcript = event.results[0][0].transcript;
      preencherDestinatarioPorVoz(transcript);
    };
    recognition.onerror = (event) => {
      const mensagem = event.error === "not-allowed"
        ? "Permita o acesso ao microfone para usar o comando de voz."
        : "Não foi possível entender o comando. Tente novamente.";
      setVoiceStatus("recipientVoiceStatus", mensagem, "error");
    };
    recognition.onend = () => {
      voiceRecognition = null;
      botao.classList.remove("is-listening");
      botao.setAttribute("aria-label", "Preencher destinatário por voz");
    };
    try {
      recognition.start();
    } catch {
      voiceRecognition = null;
      botao.classList.remove("is-listening");
      botao.setAttribute("aria-label", "Preencher destinatário por voz");
      setVoiceStatus("recipientVoiceStatus", "O microfone foi bloqueado. Permita o microfone nas configurações do navegador e tente novamente.", "error");
    }
  }

  function setScannerStatus(text, kind) {
    const el = document.getElementById("scannerStatus");
    el.textContent = text || "";
    el.className = "scanner-status" + (kind ? ` is-${kind}` : "");
  }

  function valorDoCodigoParaEndereco(rawValue) {
    const texto = String(rawValue || "").trim();
    if (!texto) return null;

    // QR codes com dados estruturados podem trazer endereço e CEP juntos.
    try {
      const obj = JSON.parse(texto);
      if (obj && typeof obj === "object") {
        return {
          cep: obj.cep || obj.CEP || "",
          address: obj.endereco || obj.address || "",
          number: obj.numero || obj.number || ""
        };
      }
    } catch { /* código de texto simples */ }

    const cepMatch = texto.match(/(?:^|\D)(\d{5})[- .]?(\d{3})(?:$|\D)/);
    if (cepMatch) return { cep: `${cepMatch[1]}${cepMatch[2]}` };
    if (/^\d{8}$/.test(onlyDigits(texto))) return { cep: onlyDigits(texto) };
    return { code: texto };
  }

  function aplicarCodigoLido(rawValue) {
    const dado = valorDoCodigoParaEndereco(rawValue);
    if (!dado) return;
    const address = document.getElementById("address");
    const number = document.getElementById("number");
    const code = document.getElementById("code");

    if (dado.address) {
      address.value = dado.address;
      lastComposed = dado.address;
    }
    if (dado.number) number.value = String(dado.number).trim();
    if (dado.cep) {
      const cep = onlyDigits(dado.cep).slice(0, 8);
      if (cep.length === 8) {
        resetCep();
        document.getElementById("cep").value = maskCep(cep);
        lookupCep(cep);
        toast("CEP lido. Buscando endereço…");
      }
    } else if (dado.code) {
      code.value = dado.code.slice(0, 20);
      toast("Código lido. Este código não contém um CEP.");
    }
    updateMatchPanel();
    agendarVerificacao();
  }

  function fecharLeitor() {
    cancelAnimationFrame(barcodeFrame);
    barcodeFrame = 0;
    if (html5Scanner) {
      const scanner = html5Scanner;
      html5Scanner = null;
      scanner.stop().catch(() => {}).finally(() => scanner.clear().catch(() => {}));
    }
    if (barcodeStream) barcodeStream.getTracks().forEach((track) => track.stop());
    barcodeStream = null;
    const reader = document.getElementById("barcodeReader");
    if (reader) reader.innerHTML = "";
    document.getElementById("barcodeScanner").hidden = true;
  }

  async function procurarCodigo() {
    if (!barcodeDetector || !barcodeStream) return;
    const video = document.getElementById("barcodeVideo");
    try {
      const codes = await barcodeDetector.detect(video);
      if (codes.length && codes[0].rawValue) {
        aplicarCodigoLido(codes[0].rawValue);
        fecharLeitor();
        return;
      }
    } catch { /* continua tentando no próximo quadro */ }
    barcodeFrame = requestAnimationFrame(procurarCodigo);
  }

  async function abrirLeitor() {
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      toast("A câmera só funciona em HTTPS e em uma aba própria do navegador.");
      return;
    }
    try {
      document.getElementById("barcodeScanner").hidden = false;

      // Fallback principal para navegadores sem BarcodeDetector nativo.
      if (window.Html5Qrcode) {
        html5Scanner = new window.Html5Qrcode("barcodeReader");
        const cameras = await window.Html5Qrcode.getCameras();
        if (!cameras.length) throw new Error("Nenhuma câmera encontrada");
        const camera = cameras.find((item) => /back|rear|traseira|environment/i.test(item.label)) || cameras[0];
        await html5Scanner.start(
          camera.id,
          { fps: 10, qrbox: { width: 250, height: 140 } },
          (decodedText) => {
            aplicarCodigoLido(decodedText);
            fecharLeitor();
          },
          () => {}
        );
        setScannerStatus("Aponte a câmera para o código que contém o CEP…", "loading");
        return;
      }

      if (!window.BarcodeDetector) {
        fecharLeitor();
        toast("Este navegador não oferece leitor de código. Abra no Chrome ou Edge atualizado.");
        return;
      }

      const formatos = window.BarcodeDetector.getSupportedFormats
        ? await window.BarcodeDetector.getSupportedFormats()
        : [];
      barcodeDetector = formatos.length ? new window.BarcodeDetector({ formats: formatos }) : new window.BarcodeDetector();
      barcodeStream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: "environment" } }, audio: false });
      const video = document.createElement("video");
      video.id = "barcodeVideo";
      video.setAttribute("playsinline", "");
      video.muted = true;
      document.getElementById("barcodeReader").appendChild(video);
      video.srcObject = barcodeStream;
      setScannerStatus("Aponte a câmera para o código…", "loading");
      await video.play();
      procurarCodigo();
    } catch (err) {
      fecharLeitor();
      const bloqueado = err && (err.name === "NotAllowedError" || err.name === "PermissionDeniedError");
      const mensagem = bloqueado
        ? "Permita a câmera nas configurações do navegador. Se este app estiver em um painel incorporado, abra o endereço em uma nova aba."
        : "Não foi possível iniciar a câmera. Confira se outro aplicativo não está usando ela.";
      setScannerStatus(mensagem, "error");
      toast(mensagem);
    }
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

    document.getElementById("scanBarcodeBtn").addEventListener("click", abrirLeitor);
    document.getElementById("closeScannerBtn").addEventListener("click", fecharLeitor);
    document.getElementById("cancelScannerBtn").addEventListener("click", fecharLeitor);
    document.getElementById("recipientVoiceBtn").addEventListener("click", iniciarVozDestinatario);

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

    initAuth();
  }

  document.addEventListener("DOMContentLoaded", init);
})();
