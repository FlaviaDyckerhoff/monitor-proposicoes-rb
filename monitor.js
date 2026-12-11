const lacunas03 = require('./lacunas03');
const mlPropsPriority = require('./priority_terms');

const fs = require('fs');
const nodemailer = require('nodemailer');

const EMAIL_DESTINO = process.env.EMAIL_DESTINO;
const EMAIL_REMETENTE = process.env.EMAIL_REMETENTE;
const EMAIL_SENHA = process.env.EMAIL_SENHA;
const ARQUIVO_ESTADO = process.env.ARQUIVO_ESTADO || 'estado.json';
const RADAR03_URL = process.env.RADAR03_URL || 'https://doe.monitorlegislativo.com.br/controle03/';
const CASA_RADAR03 = process.env.CASA_RADAR03 || 'AC - Rio Branco';
const API_BASE = 'http://sapl.riobranco.ac.leg.br';
const MATERIA_BASE = 'https://sapl.riobranco.ac.leg.br/materia';

function carregarEstado() {
  if (fs.existsSync(ARQUIVO_ESTADO)) {
    return JSON.parse(fs.readFileSync(ARQUIVO_ESTADO, 'utf8'));
  }
  return { proposicoes_vistas: [], ultima_execucao: '' };
}

function salvarEstado(estado) {
  fs.writeFileSync(ARQUIVO_ESTADO, JSON.stringify(estado, null, 2));
}

function prioridadeTipoEmail(tipo) {
  const t = String(tipo || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toUpperCase()
    .trim();

  if (/^(PL|PLO)(\b|$)/.test(t) || /^PROJETO DE LEI( ORDINARIA)?$/.test(t)) return 0;
  if (/^PLC(\b|$)/.test(t) || /^PROJETO DE LEI COMPLEMENTAR/.test(t)) return 1;
  if (/^PEC(\b|$)/.test(t) || /^(PROPOSTA|PROJETO) DE EMENDA (A )?CONSTITUCIONAL/.test(t)) return 2;
  return 10;
}

function compararTiposEmail(a, b) {
  const prioridadeA = prioridadeTipoEmail(a);
  const prioridadeB = prioridadeTipoEmail(b);
  if (prioridadeA !== prioridadeB) return prioridadeA - prioridadeB;
  return String(a || '').localeCompare(String(b || ''), 'pt-BR');
}

function radar03TipoControle(tipo) {
  const normal = String(tipo || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toUpperCase()
    .replace(/\s+/g, ' ')
    .trim();
  const mapa = {
    'PROJETO DE LEI': 'PL',
    'PROJETO DE LEI ORDINARIA': 'PLO',
    'PROJETO DE LEI COMPLEMENTAR': 'PLC',
    'PROPOSTA DE EMENDA A LEI ORGANICA': 'PELO',
    'PROJETO DE DECRETO LEGISLATIVO': 'PDL',
    'PROJETO DE RESOLUCAO': 'PR',
    'REQUERIMENTO': 'REQ',
    'REQUERIMENTO DE INFORMACAO': 'REQINF',
    'REQUERIMENTO DE INFORMACOES': 'REQINF',
    'INDICACAO': 'IND',
    'MOCAO': 'MOC',
    'VETO': 'VT',
  };
  return mapa[normal] || normal || String(tipo || '').trim().toUpperCase();
}

function radar03AgruparNovidades(novas) {
  const porTipo = new Map();
  (novas || []).forEach(p => {
    const tipo = radar03TipoControle(p?.tipo || '');
    const numero = String(p?.numero || '').trim();
    const numeroInt = Number.parseInt(numero, 10);
    if (!tipo || !Number.isFinite(numeroInt)) return;
    const atual = porTipo.get(tipo);
    if (!atual || numeroInt > atual.numeroInt) {
      porTipo.set(tipo, { tipo, numero, numeroInt, ano: String(p?.ano || '').trim() });
    }
  });
  return Array.from(porTipo.values());
}

function radar03BlocoEmail(novas) {
  return radar03AgruparNovidades(novas)
    .map(item => item.tipo + ' ' + item.numero + (item.ano ? '/' + item.ano : ''))
    .join(' | ');
}

function radar03PrimeiraFonte(novas) {
  const item = (novas || []).find(p => p?.link);
  return item ? String(item.link || '') : '';
}

function radar03ReviewUrl(novas) {
  const params = new URLSearchParams({
    casa: CASA_RADAR03,
    bloco: radar03BlocoEmail(novas),
    fonte: radar03PrimeiraFonte(novas),
  });
  return RADAR03_URL + '?' + params.toString();
}

function radar03Escape(valor) {
  return require('./email_text_js').decodeHtmlText(String(valor ?? ''))
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function renderRadar03EmailButton(novas) {
  const bloco = radar03BlocoEmail(novas);
  if (!bloco) return '';
  return '<div style="background:#ecfdf3;border:1px solid #bbf7d0;border-radius:6px;padding:12px 14px;margin:14px 0;color:#14532d;font-size:13px">' +
    '<div style="font-weight:bold;margin-bottom:6px">Radar 03 | Novas Proposições</div>' +
    '<div style="margin-bottom:9px;color:#166534">' + radar03Escape(CASA_RADAR03) + ' · ' + radar03Escape(bloco) + '</div>' +
    '<a href="' + radar03Escape(radar03ReviewUrl(novas)) + '" style="display:inline-block;background:#166534;color:white;text-decoration:none;border-radius:4px;padding:8px 11px;font-size:12px;font-weight:bold">Revisar no Radar 03</a>' +
    '<span style="font-size:12px;color:#64748b;margin-left:8px">abre preenchido para confirmação</span>' +
    '</div>';
}

async function enviarEmail(novas) {
  if (process.env.DRY_RUN_EMAIL === '1') {
    console.log('[DRY_RUN_EMAIL] Bloco Controle 03: ' + radar03BlocoEmail(novas));
    console.log(renderRadar03EmailButton(novas));
    return;
  }

  const transporter = nodemailer.createTransport({
    service: 'gmail',
    auth: { user: EMAIL_REMETENTE, pass: EMAIL_SENHA },
  });

  // Agrupa por tipo
  const porTipo = {};
  novas.forEach(p => {
    const tipo = p.tipo || 'OUTROS';
    if (!porTipo[tipo]) porTipo[tipo] = [];
    porTipo[tipo].push(p);
  });

  const linhas = Object.keys(porTipo).sort(compararTiposEmail).map(tipo => {
    const header = `<tr><td colspan="5" style="padding:10px 8px 4px;background:#f0f4f8;font-weight:bold;color:#1a3a5c;font-size:13px;border-top:2px solid #1a3a5c">${tipo} — ${porTipo[tipo].length} proposição(ões)</td></tr>`;
    const rows = porTipo[tipo].map(p =>
      `<tr>
        <td style="padding:8px;border-bottom:1px solid #eee;color:#555;font-size:12px">${p.tipo || '-'}</td>
        <td style="padding:8px;border-bottom:1px solid #eee"><a href="${p.link}" style="color:#1a3a5c;text-decoration:none"><strong>${p.numero || '-'}/${p.ano || '-'}</strong></a></td>
        <td style="padding:8px;border-bottom:1px solid #eee;font-size:12px">${p.autor || '-'}</td>
        <td style="padding:8px;border-bottom:1px solid #eee;font-size:12px;white-space:nowrap">${p.data || '-'}</td>
        <td style="padding:8px;border-bottom:1px solid #eee;font-size:12px">${mlPropsPriority.priorityEmenta(mlPropsPriority.escapeHtml(p.ementa || '-'), p)}</td>
      </tr>`
    ).join('');
    return header + rows;
  }).join('');

  const html = `
    <div style="font-family:Arial,sans-serif;max-width:900px;margin:0 auto">
      <h2 style="color:#1a3a5c;border-bottom:2px solid #1a3a5c;padding-bottom:8px">
        🏛️ Câmara de Rio Branco/AC — ${novas.length} nova(s) matéria(s) legislativa(s)
      </h2>
      <p style="color:#666">Monitoramento automático — ${new Date().toLocaleString('pt-BR')}</p>
      ${renderRadar03EmailButton(novas)}
      <table style="width:100%;border-collapse:collapse;font-size:14px">
        <thead>
          <tr style="background:#1a3a5c;color:white">
            <th style="padding:10px;text-align:left">Tipo</th>
            <th style="padding:10px;text-align:left">Número/Ano</th>
            <th style="padding:10px;text-align:left">Autor</th>
            <th style="padding:10px;text-align:left">Data</th>
            <th style="padding:10px;text-align:left">Ementa</th>
          </tr>
        </thead>
        <tbody>${linhas}</tbody>
      </table>
      <p style="margin-top:20px;font-size:12px;color:#999">
        Acesse: <a href="https://sapl.riobranco.ac.leg.br/materia/pesquisar-materia">sapl.riobranco.ac.leg.br</a>
      </p>
    </div>
  `;

  await lacunas03.sendMail.bind(null, transporter, {casa: CASA_RADAR03, stateUrl: process.env.CONTROLE03_STATE_URL || 'https://doe.monitorlegislativo.com.br/controle03/api/state', headers: () => process.env.CONTROLE03_BASIC_AUTH ? {Authorization: process.env.CONTROLE03_BASIC_AUTH} : {}})({
    from: `"Monitor CMRB" <${EMAIL_REMETENTE}>`,
    to: EMAIL_DESTINO,
    subject: mlPropsPriority.prioritySubject(novas, `🏛️ Rio Branco: ${novas.length} nova(s) matéria(s) — ${new Date().toLocaleDateString('pt-BR')}`),
    html,
  });

  console.log(`✅ Email enviado com ${novas.length} matérias novas.`);
}

async function buscarProposicoes() {
  const hoje = new Date();
  const ano = hoje.getFullYear();

  console.log(`🔍 Buscando matérias legislativas de ${ano}...`);

  const url = `${API_BASE}/api/materia/materialegislativa/?ano=${ano}&page=1&page_size=100&ordering=-id`;

  const response = await fetch(url, {
    headers: { 'Accept': 'application/json' }
  });

  if (!response.ok) {
    const texto = await response.text();
    throw new Error(`Erro na API: ${response.status} ${response.statusText}; resposta: ${texto.substring(0, 300)}`);
  }

  const json = await response.json();
  console.log('📦 Resposta da API (estrutura):', JSON.stringify(json).substring(0, 300));

  // SAPL DRF padrão: { count, next, results[] }
  const lista = json.results || (Array.isArray(json) ? json : []);
  const total = json.count || lista.length;

  console.log(`📊 ${lista.length} matérias recebidas (total no ano: ${total})`);
  return lista;
}

function gerarId(p) {
  // SAPL sempre tem p.id numérico único
  return String(p.id || `${p.numero}-${p.ano}`);
}

function normalizarProposicao(p) {
  // No SAPL, o tipo vem como número (FK). O nome está em p.__str__
  // Exemplo de __str__: "Indicação nº 123 de 2026"
  let tipo = '-';
  if (p.__str__) {
    // Extrai a parte antes de " nº" ou " n°"
    const match = p.__str__.match(/^(.+?)\s+n[º°]/i);
    tipo = match ? match[1].trim() : p.__str__.split(' ')[0];
  }

  return {
    id: gerarId(p),
    tipo,
    numero: String(p.numero || '-'),
    ano: String(p.ano || '-'),
    link: `${MATERIA_BASE}/${gerarId(p)}`,
    autor: '-', // SAPL não retorna autor inline; evitar chamada extra por item
    data: p.data_apresentacao || p.data || '-',
    ementa: (p.ementa || p.descricao || '-').substring(0, 200),
  };
}

(async () => {
  console.log('🚀 Iniciando monitor Câmara Rio Branco/AC...');
  console.log(`⏰ ${new Date().toLocaleString('pt-BR')}`);

  const estado = carregarEstado();
  const idsVistos = new Set(estado.proposicoes_vistas.map(String));

  const proposicoesRaw = await buscarProposicoes();

  if (proposicoesRaw.length === 0) {
    console.log('⚠️ Nenhuma matéria encontrada.');
    process.exit(0);
  }

  const proposicoes = proposicoesRaw.map(normalizarProposicao).filter(p => p.id);
  console.log(`📊 Total normalizado: ${proposicoes.length}`);

  const novas = proposicoes.filter(p => !idsVistos.has(p.id));
  console.log(`🆕 Matérias novas: ${novas.length}`);

  if (novas.length > 0) {
    // Ordena por tipo alfabético, depois por número decrescente dentro de cada tipo
    novas.sort((a, b) => {
      if (a.tipo < b.tipo) return -1;
      if (a.tipo > b.tipo) return 1;
      return (parseInt(b.numero) || 0) - (parseInt(a.numero) || 0);
    });
    await enviarEmail(novas);
    if (process.env.DRY_RUN_EMAIL === '1') {
      console.log('🧪 DRY_RUN_EMAIL=1: estado local preservado.');
      process.exit(0);
    }
    novas.forEach(p => idsVistos.add(p.id));
    estado.proposicoes_vistas = Array.from(idsVistos);
    estado.ultima_execucao = new Date().toISOString();
    salvarEstado(estado);
  } else {
    console.log('✅ Sem novidades. Nada a enviar.');
    estado.ultima_execucao = new Date().toISOString();
    salvarEstado(estado);
  }
})();
