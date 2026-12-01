// Controlador da página inicial de apresentação e ponte com o grafo WebGL2.
(function (root) {
  'use strict';

  const $ = id => document.getElementById(id);
  const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const fmtM = n => (n / 1e6).toFixed(2).replace('.', ',') + 'M';
  const fmtK = n => n >= 1e6 ? fmtM(n) : n >= 1e3 ? (n / 1e3).toFixed(1).replace('.', ',') + 'k' : String(n);
  const fmtPct = v => Number(v).toFixed(1).replace('.', ',') + '%';

  const THEME_KEY = 'graph-theme';
  const applyTheme = mode => {
    if (mode === 'light') document.documentElement.dataset.theme = 'light';
    else delete document.documentElement.dataset.theme;
  };
  try {
    applyTheme(localStorage.getItem(THEME_KEY) || 'dark');
  } catch (_) {}

  let graphCtrl = null;
  let pendingPreset = null;
  let lastPct = 0;
  let lastSlideIdx = 0;
  let lastScrollTop = 0;
  let curSlide = 0;
  let syncActiveTab = null;

  const isOpen = () => {
    const el = $('landingView');
    return Boolean(el && !el.classList.contains('hidden'));
  };

  const updateBackLabel = () => {
    const lbl = $('btnShowLandingLabel');
    if (!lbl) return;
    lbl.textContent = 'Slide ' + String(lastSlideIdx + 1).padStart(2, '0');
  };

  const show = () => {
    if (graphCtrl && graphCtrl.onLeave) graphCtrl.onLeave();
    const el = $('landingView');
    if (!el) return;
    const prevBehavior = el.style.scrollBehavior;
    el.style.scrollBehavior = 'auto';
    el.classList.remove('hidden');
    if (lastScrollTop > 0) {
      el.scrollTop = lastScrollTop;
    } else if (lastSlideIdx > 0) {
      const target = el.querySelector(`.presSlide[data-slide="${lastSlideIdx}"]`);
      if (target) target.scrollIntoView({ behavior: 'auto' });
    }
    curSlide = lastSlideIdx;
    if (syncActiveTab) syncActiveTab(lastSlideIdx);
    requestAnimationFrame(() => { el.style.scrollBehavior = prevBehavior; });
  };

  const hide = srcSlide => {
    const el = $('landingView');
    if (el) {
      lastScrollTop = el.scrollTop;
      lastSlideIdx = Number.isFinite(srcSlide) ? srcSlide : curSlide;
      updateBackLabel();
      el.classList.add('hidden');
    }
    if (graphCtrl && graphCtrl.onEnter) graphCtrl.onEnter();
  };

  const updateProgressUI = (pct, text) => {
    lastPct = Math.max(0, Math.min(100, Math.round(pct)));
    const fill = $('preloadBarFill');
    const lbl = $('preloadLabel');
    const heroLbl = $('heroEnterLabel');
    if (fill) fill.style.width = lastPct + '%';
    if (lbl) lbl.textContent = graphCtrl ? 'Explorar grafo' : (pendingPreset ? `Abrindo recorte... ${lastPct}%` : `Carregando ${lastPct}%`);
    if (heroLbl) heroLbl.textContent = graphCtrl ? 'Explorar grafo' : (text || `Pré-carregando ${lastPct}%`);
  };

  const openPreset = (preset, srcSlide) => {
    if (Number.isFinite(srcSlide)) lastSlideIdx = srcSlide;
    const el = $('landingView');
    if (el) lastScrollTop = el.scrollTop;
    updateBackLabel();

    if (!graphCtrl) {
      pendingPreset = { preset, srcSlide: lastSlideIdx };
      updateProgressUI(lastPct);
      return;
    }
    hide(lastSlideIdx);
    if (preset && graphCtrl.applyPreset) graphCtrl.applyPreset(preset);
  };

  root.PresentationBridge = {
    isOpen,
    show,
    hide,
    openPreset,
    onGraphProgress: updateProgressUI,
    onGraphReady: controller => {
      graphCtrl = controller;
      const btn = $('btnEnterGraph');
      if (btn) btn.classList.add('is-ready');
      const heroBtn = $('heroEnterBtn');
      if (heroBtn) heroBtn.classList.add('is-ready');
      updateProgressUI(100, 'Explorar grafo');
      if (pendingPreset) {
        const { preset, srcSlide } = pendingPreset;
        pendingPreset = null;
        openPreset(preset, srcSlide);
      }
    },
  };

  function bindChartTips(container) {
    const tip = $('chartTip');
    if (!tip) return;
    container.querySelectorAll('[data-tip]').forEach(el => {
      el.addEventListener('pointerenter', () => {
        tip.textContent = el.getAttribute('data-tip');
        tip.classList.remove('hidden');
      });
      el.addEventListener('pointermove', e => {
        const tw = tip.offsetWidth || 120;
        tip.style.left = Math.min(innerWidth - tw - 12, e.clientX + 12) + 'px';
        tip.style.top = Math.max(8, e.clientY - 34) + 'px';
      });
      el.addEventListener('pointerleave', () => tip.classList.add('hidden'));
    });
  }

  function renderYearlyChart(yearly) {
    const W = 640, H = 250, padL = 42, padR = 40, padT = 18, padB = 28;
    const iw = W - padL - padR, ih = H - padT - padB;
    const maxC = Math.max(...yearly.map(d => d.count), 1);
    const bw = iw / yearly.length;

    const bars = yearly.map((d, idx) => {
      const h = (d.count / maxC) * ih;
      const x = padL + idx * bw + 1;
      const y = padT + ih - h;
      const fill = d.year >= 2016 ? '#c96ee0' : d.year >= 2001 ? '#5b8def' : '#f0a442';
      const tip = `${d.year} · ${d.count.toLocaleString('pt-BR')} artigos · ${fmtPct(d.oaPct)} OA`;
      return `<rect x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${Math.max(2, bw - 2).toFixed(1)}" height="${h.toFixed(1)}" rx="1.5" fill="${fill}" fill-opacity="0.82" data-tip="${esc(tip)}" style="cursor:pointer"/>`;
    }).join('');

    const pts = yearly.map((d, idx) => {
      const x = padL + (idx + 0.5) * bw;
      const y = padT + ih - (d.oaPct / 100) * ih;
      return `${x.toFixed(1)},${y.toFixed(1)}`;
    }).join(' ');

    const yTicks = [0, 0.5, 1].map(f => {
      const y = padT + ih * (1 - f);
      const v = Math.round(maxC * f / 1000) + 'k';
      return `<line x1="${padL}" y1="${y.toFixed(1)}" x2="${W - padR}" y2="${y.toFixed(1)}" stroke="currentColor" stroke-opacity="0.14"/>` +
        `<text x="${padL - 6}" y="${(y + 3).toFixed(1)}" text-anchor="end" fill="currentColor" font-size="10" font-family="var(--font-mono)">${v}</text>` +
        `<text x="${W - padR + 6}" y="${(y + 3).toFixed(1)}" text-anchor="start" fill="#38cc95" font-size="10" font-family="var(--font-mono)">${Math.round(f * 100)}%</text>`;
    }).join('');

    const xTicks = [1980, 1990, 2000, 2010, 2016, 2021, 2026].map(yr => {
      const idx = yearly.findIndex(d => d.year === yr);
      if (idx < 0) return '';
      const x = padL + (idx + 0.5) * bw;
      return `<text x="${x.toFixed(1)}" y="${H - 8}" text-anchor="middle" fill="currentColor" font-size="10" font-family="var(--font-mono)">${yr}</text>`;
    }).join('');

    return `<svg class="svgChart" viewBox="0 0 ${W} ${H}" role="img" aria-label="Publicações e Open Access por ano">
      ${yTicks}${bars}
      <polyline fill="none" stroke="#38cc95" stroke-width="2" stroke-linejoin="round" stroke-linecap="round" points="${pts}"/>
      ${xTicks}
    </svg>`;
  }

  function renderAgeHist(hist) {
    const W = 540, H = 190, padL = 34, padR = 10, padT = 16, padB = 26;
    const iw = W - padL - padR, ih = H - padT - padB;
    const maxP = Math.max(...hist.map(d => d.pct), 1);
    const bw = iw / hist.length;
    const bars = hist.map((d, idx) => {
      const h = (d.pct / maxP) * ih;
      const x = padL + idx * bw + 1.5;
      const y = padT + ih - h;
      const col = d.age <= 5 ? '#5b8def' : d.age <= 10 ? '#34b8de' : '#5f6678';
      const tip = `${d.label} ano(s): ${fmtPct(d.pct)} das citações`;
      return `<rect x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${Math.max(3, bw - 3).toFixed(1)}" height="${h.toFixed(1)}" rx="1.5" fill="${col}" fill-opacity="0.86" data-tip="${esc(tip)}"/>`;
    }).join('');
    const xTicks = [0, 2, 5, 10, 15, 20, 25].map(idx => {
      const d = hist[idx];
      if (!d) return '';
      const x = padL + (idx + 0.5) * bw;
      return `<text x="${x.toFixed(1)}" y="${H - 8}" text-anchor="middle" fill="currentColor" font-size="10" font-family="var(--font-mono)">${d.label}</text>`;
    }).join('');
    return `<svg class="svgChart" viewBox="0 0 ${W} ${H}" role="img" aria-label="Idade das citações em anos">
      <line x1="${padL}" y1="${padT + ih}" x2="${W - padR}" y2="${padT + ih}" stroke="currentColor" stroke-opacity="0.18"/>
      ${bars}${xTicks}
    </svg>`;
  }

  function renderBarItems(items, valueFn, maxVal, colorFn, actionFn) {
    return items.map((item, idx) => {
      const v = valueFn(item);
      const w = Math.max(3, Math.min(100, (v / maxVal) * 100));
      const payload = esc(JSON.stringify(actionFn(item)));
      return `<div class="barRow" data-preset="${payload}" data-tip="${esc(item.name)} · ${item.count.toLocaleString('pt-BR')} artigos">
        <div class="barRowHead">
          <span class="barRowName">${idx + 1}. ${esc(item.name)}</span>
          <span class="barRowVal">${fmtPct(v)}</span>
        </div>
        <div class="barTrack"><div class="barFill" style="width:${w.toFixed(1)}%;background:${colorFn(item)}"></div></div>
      </div>`;
    }).join('');
  }

  function renderSlides(data) {
    const S = data.summary;
    const container = $('slidesContainer');
    if (!container) return;

    const concRows = data.concentration.map(c => `
      <div class="barRow" style="cursor:default" data-tip="${c.articles.toLocaleString('pt-BR')} artigos recebem ${fmtPct(c.citationShare)} das citações">
        <div class="barRowHead">
          <span class="barRowName">${esc(c.label)} dos artigos (${c.articles.toLocaleString('pt-BR')})</span>
          <span class="barRowVal">${fmtPct(c.citationShare)} das citações</span>
        </div>
        <div class="barTrack"><div class="barFill" style="width:${c.citationShare}%;background:#5b8def"></div></div>
      </div>`).join('');

    const paperRows = data.topPapers.map((p, idx) => `
      <div class="rankRow" data-preset="${esc(JSON.stringify({ type: 'node', nodeId: p.id }))}" title="${esc(p.title)}">
        <span class="rankIdx">${String(idx + 1).padStart(2, '0')}</span>
        <span class="rankTitle"><span class="dot" style="display:inline-block;margin-right:6px;background:${p.color}"></span>${esc(p.title)}</span>
        <span class="metaBadge">${p.year}</span>
        <span class="monoMeta">${p.inDeg.toLocaleString('pt-BR')} cit.</span>
      </div>`).join('');

    const depth2Rows = (data.topDepth2 || []).map((p, idx) => `
      <div class="rankRow" style="grid-template-columns:28px 1fr auto" data-preset="${esc(JSON.stringify({ type: 'hood2', nodeId: p.id }))}" title="${esc(p.title)} · Abrir vizinhança prof. 2">
        <span class="rankIdx">${String(idx + 1).padStart(2, '0')}</span>
        <div style="min-width:0">
          <div class="rankTitle"><span class="dot" style="display:inline-block;margin-right:6px;background:${p.color}"></span>${esc(p.title)} (${p.year})</div>
          <div class="bridgeMeta">
            <span>${p.bigCiters.toLocaleString('pt-BR')} hubs ≥100 cit.</span>
            <span>${fmtK(p.d1)} dir. · ${p.amp}× amplif.</span>
          </div>
        </div>
        <span class="ampTag">${fmtK(p.d2)} prof.2</span>
      </div>`).join('');

    const bridgeRows = (data.topBridges || []).map((p, idx) => `
      <div class="rankRow" style="grid-template-columns:28px 1fr auto" data-preset="${esc(JSON.stringify({ type: 'net', nodeId: p.id }))}" title="${esc(p.title)} · Abrir rede">
        <span class="rankIdx">${String(idx + 1).padStart(2, '0')}</span>
        <div style="min-width:0">
          <div class="rankTitle"><span class="dot" style="display:inline-block;margin-right:6px;background:${p.color}"></span>${esc(p.title)} (${p.year})</div>
          <div class="bridgeMeta">
            <span>${p.crossEdges.toLocaleString('pt-BR')} externas (${fmtPct(p.crossPct)})</span>
            <span>${esc(p.topic)}</span>
          </div>
        </div>
        <span class="ampTag">${p.distinctTopics}/${S.topicCount} tóp.</span>
      </div>`).join('');

    const eraCards = (data.topByEra || []).map(e => `
      <button class="eraCard" type="button" data-preset="${esc(JSON.stringify({ type: 'node', nodeId: e.id }))}" title="${esc(e.title)} · ${esc(e.topic)}">
        <span class="eraBadge"><span class="dot" style="background:${e.color}"></span>${esc(e.era)}</span>
        <div class="eraTitle">${esc(e.title)}</div>
        <div class="eraMeta"><span>${e.year}</span><span class="val">${fmtK(e.inDeg)} cit.</span></div>
      </button>`).join('');

    const areaCards = (data.topByArea || []).map(a => `
      <button class="areaCard" type="button" data-preset="${esc(JSON.stringify({ type: 'node', nodeId: a.id }))}" title="${esc(a.title)} · ${esc(a.topic)}">
        <div style="display:flex;align-items:center;justify-content:space-between;gap:6px">
          <span class="areaLabel"><span class="dot" style="background:${a.color}"></span>${esc(a.area)}</span>
          <span class="monoMeta">${fmtK(a.topicSize)} art.</span>
        </div>
        <div class="areaTitle">${esc(a.title)}</div>
        <div class="areaMeta"><span>${a.year}</span><span class="val">${a.inDeg.toLocaleString('pt-BR')} cit.</span></div>
      </button>`).join('');

    const oaContrast = [
      ...data.topicsOAHigh.slice(0, 3).map(t => ({ ...t, hi: true })),
      ...data.topicsOALow.slice(0, 3).map(t => ({ ...t, hi: false })),
    ];

    const commCards = data.topCommunities.map(c => `
      <div class="commCard" data-preset="${esc(JSON.stringify({ type: 'comm', commId: c.comm }))}" title="${esc(c.hubTitle)}">
        <div class="commCardHead">
          <span class="dot" style="background:${c.color}"></span>
          <span>${esc(c.hubTitle)}</span>
        </div>
        <div class="commCardMeta">
          <span>${c.size.toLocaleString('pt-BR')} art.</span>
          <span>med. ${c.medYear} · ${fmtPct(c.oaPct)} OA</span>
        </div>
        <div class="commCardTopic">${esc(c.domTopic)} (${fmtPct(c.domTopicPct)})</div>
      </div>`).join('');

    const shannonPreset = (data.presets || []).find(p => p.id === 'shannon_path');
    const quickPresets = (data.presets || []).filter(p => ['overview', 'recent', 'quantum_oa', 'alexnet_net'].includes(p.id));
    const quickPresetHtml = quickPresets.map(p => `
      <button class="presetCard" type="button" data-preset="${esc(JSON.stringify(p.action))}">
        <span class="monoMeta">${esc(p.tag)}</span>
        <div class="presetCardTitle">${esc(p.title)}</div>
        <div class="presetCardFoot"><span>${esc(p.metric)}</span><span>Abrir →</span></div>
      </button>`).join('');

    const isolatedCount = S.n - S.connected;

    container.innerHTML = `
      <!-- 01 · Panorama -->
      <section class="presSlide" data-slide="0">
        <div class="slideHead">
          <div>
            <div class="slideEyebrow">01 · Panorama</div>
            <h1 class="slideTitle">Ciência da Computação em ${fmtM(S.n)} artigos</h1>
          </div>
          <span class="slideSubTag">OpenAlex · ${S.minYear}–${S.maxYear}</span>
        </div>

        <div class="kpiStrip">
          <div class="kpiCell"><span class="kpiLabel">Artigos indexados</span><b class="kpiValue">${fmtM(S.n)}</b><span class="kpiMeta">${fmtPct(S.connectedPct)} conectados</span></div>
          <div class="kpiCell"><span class="kpiLabel">Citações internas</span><b class="kpiValue">${fmtM(S.e)}</b><span class="kpiMeta">${fmtPct(S.citedAtLeastOncePct)} citados ≥ 1x</span></div>
          <div class="kpiCell"><span class="kpiLabel">Tópicos OpenAlex</span><b class="kpiValue">${S.topicCount}</b><span class="kpiMeta">${fmtPct(S.oaPct)} OA · ${fmtPct(S.englishPct)} EN</span></div>
          <div class="kpiCell"><span class="kpiLabel">Polos Louvain</span><b class="kpiValue">${S.majorCommCount}</b><span class="kpiMeta">${S.commCount.toLocaleString('pt-BR')} totais</span></div>
        </div>

        <div class="slideSplit visualFirst">
          <div class="visualCard">
            <div class="cardTop">
              <span class="cardTitle">Set 01 · Comunidades Louvain</span>
              <span class="monoMeta">450k nós</span>
            </div>
            <div class="visualFrame"><img src="slides/set_communities.png" alt="Mapa por comunidade Louvain"></div>
            <div class="visualLegend">
              <span class="legendItem"><span class="legendSwatch multi"></span>Cor = comunidade Louvain</span>
              <span class="legendItem"><span class="legendSwatch" style="background:#5b8def"></span>Proximidade = afinidade PPMI</span>
              <span class="legendItem"><span class="legendSwatch" style="background:#cfd4de;width:6px;height:6px"></span>Ponto = artigo (brilho = grau)</span>
            </div>
            <div class="visualActions">
              <span class="monoMeta">Layout PPMI + Cauchy-FFT</span>
              <button class="presetTrigger" type="button" data-preset='{"type":"overview"}'>Visão geral →</button>
            </div>
          </div>

          <div class="chartCard" style="justify-content:space-between">
            <div class="cardTop"><span class="cardTitle">Conectividade do corpus</span><span class="monoMeta">Estrutura global</span></div>
            <div class="metricList">
              <div class="metricItem"><span class="kpiLabel">Componente gigante</span><b class="kpiValue">${fmtM(S.giant)}</b><span class="kpiMeta">${fmtPct(S.giantPct)} em um bloco</span></div>
              <div class="metricItem"><span class="kpiLabel">Artigos ≥ 100 cit.</span><b class="kpiValue">${S.citedGe100.toLocaleString('pt-BR')}</b><span class="kpiMeta">${S.citedGe1000.toLocaleString('pt-BR')} com ≥ 1.000</span></div>
              <div class="metricItem"><span class="kpiLabel">Grau médio interno</span><b class="kpiValue">${(S.e / S.n).toFixed(2).replace('.', ',')}</b><span class="kpiMeta">refs internas / artigo</span></div>
              <div class="metricItem"><span class="kpiLabel">Isolados (grau 0)</span><b class="kpiValue">${fmtM(isolatedCount)}</b><span class="kpiMeta">${fmtPct(100 - S.connectedPct)} sem arestas</span></div>
            </div>
            <div class="visualActions">
              <span class="monoMeta">Carregamento paralelo em GPU</span>
              <button id="heroEnterBtn" class="presetTrigger ${graphCtrl ? 'is-ready' : ''}" type="button" data-preset='{"type":"overview"}'>
                <span id="heroEnterLabel">${graphCtrl ? 'Explorar grafo' : 'Pré-carregando 0%'}</span> →
              </button>
            </div>
          </div>
        </div>
      </section>

      <!-- 02 · Evolução & Acesso Aberto -->
      <section class="presSlide" data-slide="1">
        <div class="slideHead">
          <div>
            <div class="slideEyebrow">02 · Dinâmica Temporal</div>
            <h2 class="slideTitle">Aceleração recente e virada Open Access</h2>
          </div>
          <span class="slideSubTag">1980–2026</span>
        </div>

        <div class="kpiStrip cols3">
          <div class="kpiCell"><span class="kpiLabel">Produção 2016–2026</span><b class="kpiValue">${fmtPct(S.last10yPct)}</b><span class="kpiMeta">${fmtPct(S.last5yPct)} em 2021–2026</span></div>
          <div class="kpiCell"><span class="kpiLabel">Pico anual (${S.peakYear})</span><b class="kpiValue">${fmtK(S.peakYearCount)}</b><span class="kpiMeta">artigos no ano</span></div>
          <div class="kpiCell"><span class="kpiLabel">Open Access (2021–2026)</span><b class="kpiValue">72,2%</b><span class="kpiMeta">vs. 15,2% em 2000–2009</span></div>
        </div>

        <div class="slideSplit">
          <div class="chartCard">
            <div class="cardTop">
              <span class="cardTitle">Volume anual e Open Access</span>
              <div class="legendRow">
                <span class="legendItem"><span class="dot" style="background:#f0a442"></span>≤ 2000</span>
                <span class="legendItem"><span class="dot" style="background:#5b8def"></span>2001–2015</span>
                <span class="legendItem"><span class="dot" style="background:#c96ee0"></span>2016–2026</span>
                <span class="legendItem"><span class="dot" style="background:#38cc95"></span>% OA</span>
              </div>
            </div>
            ${renderYearlyChart(data.yearly)}
          </div>

          <div class="visualCard">
            <div class="cardTop">
              <span class="cardTitle">Set 02 · Época de publicação</span>
            </div>
            <div class="visualFrame"><img src="slides/set_eras.png" alt="Mapa por época de publicação"></div>
            <div class="visualLegend">
              <span class="legendItem"><span class="legendSwatch" style="background:#f0a442"></span>Âmbar: ≤ 2000</span>
              <span class="legendItem"><span class="legendSwatch" style="background:#5b8def"></span>Azul: 2001–2015</span>
              <span class="legendItem"><span class="legendSwatch" style="background:#c96ee0"></span>Violeta: 2016–2026</span>
            </div>
            <div class="visualActions">
              <button class="presetTrigger ghost" type="button" data-preset='{"type":"yearRange","from":${S.minYear},"to":2000,"minCit":20}'>Filtrar ≤ 2000 →</button>
              <button class="presetTrigger" type="button" data-preset='{"type":"yearRange","from":2016,"to":${S.maxYear}}'>Filtrar 2016+ →</button>
            </div>
          </div>
        </div>
      </section>

      <!-- 03 · Impacto Direto & Meia-Vida -->
      <section class="presSlide" data-slide="2">
        <div class="slideHead">
          <div>
            <div class="slideEyebrow">03 · Concentração & Meia-Vida</div>
            <h2 class="slideTitle">10% dos artigos concentram 80,2% das citações</h2>
          </div>
          <span class="slideSubTag">Prof. 1 · Mediana ${S.medianCitAge} anos</span>
        </div>

        <div class="slideSplit">
          <div class="slideStack">
            <div class="chartCard">
              <div class="cardTop"><span class="cardTitle">Concentração de impacto</span><span class="monoMeta">inDegree</span></div>
              <div class="barList">${concRows}</div>
            </div>
            <div class="chartCard">
              <div class="cardTop">
                <span class="cardTitle">Idade das citações (Δ anos)</span>
                <span class="monoMeta">${fmtPct(S.citAgeLe5Pct)} ≤ 5a · ${fmtPct(S.citAgeGe20Pct)} ≥ 20a</span>
              </div>
              ${renderAgeHist(data.citAgeHist)}
            </div>
          </div>

          <div class="chartCard">
            <div class="cardTop"><span class="cardTitle">Top 8 mais citados (prof. 1)</span><span class="monoMeta">Abrir no grafo</span></div>
            <div class="rankTable">${paperRows}</div>
          </div>
        </div>
      </section>

      <!-- 04 · Cascata (Prof. 2) & Pontes Interdisciplinares -->
      <section class="presSlide" data-slide="3">
        <div class="slideHead">
          <div>
            <div class="slideEyebrow">04 · Profundidade 2 & Pontes</div>
            <h2 class="slideTitle">Quem move os hubs e liga áreas distintas</h2>
          </div>
          <span class="slideSubTag">Prof. 2 & Cross-topic</span>
        </div>

        <div class="slideSplit">
          <div class="chartCard">
            <div class="cardTop">
              <span class="cardTitle">Alcance em profundidade 2</span>
              <span class="monoMeta">Abre vizinhança prof. 2</span>
            </div>
            <div class="rankTable">${depth2Rows}</div>
            ${data.topAmp ? `
              <div class="sectionFoot">
                <span>Amplificação: <strong>${esc(data.topAmp.title)} (${data.topAmp.year})</strong> · ${fmtK(data.topAmp.d1)} → ${fmtK(data.topAmp.d2)}</span>
                <button class="presetTrigger" type="button" data-preset="${esc(JSON.stringify({ type: 'hood2', nodeId: data.topAmp.id }))}">${data.topAmp.amp}× →</button>
              </div>` : ''}
          </div>

          <div class="chartCard">
            <div class="cardTop">
              <span class="cardTitle">Pontes entre tópicos</span>
              <span class="monoMeta">Base: ${S.topicCount} tópicos</span>
            </div>
            <div class="rankTable">${bridgeRows}</div>
            ${shannonPreset ? `
              <div class="sectionFoot">
                <span>Rota mínima: <strong>Shannon (1948) → Faster R-CNN (2017)</strong></span>
                <button class="presetTrigger" type="button" data-preset="${esc(JSON.stringify(shannonPreset.action))}">Traçar →</button>
              </div>` : ''}
          </div>
        </div>
      </section>

      <!-- 05 · Marcos por Época & por Área -->
      <section class="presSlide" data-slide="4">
        <div class="slideHead">
          <div>
            <div class="slideEyebrow">05 · Marcos</div>
            <h2 class="slideTitle">Artigo líder por época e grande área</h2>
          </div>
          <span class="slideSubTag">1950–2026 · 8 áreas</span>
        </div>

        <div class="sectionBlock">
          <div class="cardTop"><span class="cardTitle">Líder por época</span><span class="monoMeta">7 períodos</span></div>
          <div class="eraGrid">${eraCards}</div>
        </div>

        <div class="sectionBlock">
          <div class="cardTop"><span class="cardTitle">Líder por área OpenAlex</span><span class="monoMeta">8 domínios</span></div>
          <div class="areaGrid">${areaCards}</div>
        </div>
      </section>

      <!-- 06 · Tópicos & Acesso Aberto -->
      <section class="presSlide" data-slide="5">
        <div class="slideHead">
          <div>
            <div class="slideEyebrow">06 · Tópicos & Open Access</div>
            <h2 class="slideTitle">Frentes em expansão vs. núcleos clássicos</h2>
          </div>
          <span class="slideSubTag">Tópicos ≥ 15k artigos</span>
        </div>

        <div class="slideSplit">
          <div class="slideStack">
            <div class="topicPairGrid">
              <div class="topicHalf">
                <div class="cardTop"><span class="cardTitle">Mais recentes (2020+)</span></div>
                <div class="barList">${renderBarItems(data.topicsRecent, t => t.recentPct, 100, () => '#c96ee0', t => ({ type: 'topic', topicId: t.topicId }))}</div>
              </div>
              <div class="topicHalf">
                <div class="cardTop"><span class="cardTitle">Clássicos (ano mediano)</span></div>
                <div class="barList">${data.topicsClassical.map((t, idx) => `
                  <div class="barRow" data-preset="${esc(JSON.stringify({ type: 'topic', topicId: t.topicId }))}" data-tip="${esc(t.name)} · ${t.count.toLocaleString('pt-BR')} art.">
                    <div class="barRowHead">
                      <span class="barRowName">${idx + 1}. ${esc(t.name)}</span>
                      <span class="barRowVal">med. ${t.medYear}</span>
                    </div>
                    <div class="barTrack"><div class="barFill" style="width:${Math.max(15, 100 - (t.medYear - 1995) * 6)}%;background:#f0a442"></div></div>
                  </div>`).join('')}
                </div>
              </div>
            </div>
            <div class="chartCard">
              <div class="cardTop"><span class="cardTitle">Contraste Open Access</span><span class="monoMeta">Maior vs. menor taxa</span></div>
              <div class="barList">${renderBarItems(oaContrast, t => t.oaPct, 100, t => t.hi ? '#38cc95' : '#646b7d', t => ({ type: 'topic', topicId: t.topicId }))}</div>
            </div>
          </div>

          <div class="visualCard">
            <div class="cardTop">
              <span class="cardTitle">Set 03 · Mapa Open Access</span>
            </div>
            <div class="visualFrame"><img src="slides/set_oa.png" alt="Mapa colorido por Open Access"></div>
            <div class="visualLegend">
              <span class="legendItem"><span class="legendSwatch" style="background:#38cc95"></span>Verde: Open Access (${fmtPct(S.oaPct)})</span>
              <span class="legendItem"><span class="legendSwatch muted"></span>Cinza: acesso fechado</span>
              <span class="legendItem"><span class="legendSwatch" style="background:#5b8def"></span>Clusters = afinidade por citação</span>
            </div>
            <div class="visualActions">
              <button class="presetTrigger ghost" type="button" data-preset='{"type":"oa","oa":"closed"}'>Acesso fechado →</button>
              <button class="presetTrigger" type="button" data-preset='{"type":"oa","oa":"oa"}'>Open Access →</button>
            </div>
          </div>
        </div>
      </section>

      <!-- 07 · Topologia & Recortes Interativos -->
      <section class="presSlide" data-slide="6">
        <div class="slideHead">
          <div>
            <div class="slideEyebrow">07 · Topologia & Recortes</div>
            <h2 class="slideTitle">Comunidades Louvain vs. taxonomia formal</h2>
          </div>
          <span class="slideSubTag">Coesão estrutural</span>
        </div>

        <div class="kpiStrip cols2">
          <div class="kpiCell"><span class="kpiLabel">Citações na mesma comunidade Louvain</span><b class="kpiValue">${fmtPct(S.intraCommPct)}</b><span class="kpiMeta">Alta coesão entre áreas afins</span></div>
          <div class="kpiCell"><span class="kpiLabel">Citações no mesmo tópico OpenAlex</span><b class="kpiValue">${fmtPct(S.intraTopicPct)}</b><span class="kpiMeta">36,2% cruzam tópicos formais</span></div>
        </div>

        <div class="slideSplit">
          <div class="slideStack">
            <div class="chartCard" style="padding:14px 16px 6px">
              <div class="cardTop"><span class="cardTitle">Top 8 comunidades Louvain</span><span class="monoMeta">Clique para focar</span></div>
              <div class="commGrid">${commCards}</div>
            </div>
            <div class="presetStrip">${quickPresetHtml}</div>
          </div>

          <div class="visualCard">
            <div class="cardTop"><span class="cardTitle">Set 04 · Polos e âncoras</span></div>
            <div class="visualFrame"><img src="slides/set_hubs.png" alt="Principais polos do grafo"></div>
            <div class="visualLegend">
              <span class="legendItem"><span class="legendSwatch ring"></span>Anel claro: hub principal do polo</span>
              <span class="legendItem"><span class="legendSwatch multi"></span>Cor: top 8 comunidades</span>
              <span class="legendItem"><span class="legendSwatch muted"></span>Fundo atenuado: demais nós</span>
            </div>
            <div class="visualActions">
              <span class="monoMeta">1 polo por grande comunidade</span>
              <button class="presetTrigger" type="button" data-preset='{"type":"comm","commId":${data.topCommunities[0].comm}}'>Maior polo →</button>
            </div>
          </div>
        </div>
      </section>
    `;

    container.querySelectorAll('[data-preset]').forEach(el => {
      el.addEventListener('click', () => {
        const preset = JSON.parse(el.getAttribute('data-preset'));
        const slideEl = el.closest('.presSlide');
        const srcSlide = slideEl ? Number(slideEl.dataset.slide) : curSlide;
        openPreset(preset, srcSlide);
      });
    });

    bindChartTips(container);
    updateProgressUI(lastPct);
  }

  document.addEventListener('DOMContentLoaded', async () => {
    const landing = $('landingView');
    const tabs = Array.from(document.querySelectorAll('#presTabs .presTab'));
    const btnEnter = $('btnEnterGraph');
    const btnBack = $('btnShowLanding');

    const toggleTheme = () => {
      const next = document.documentElement.dataset.theme === 'light' ? 'dark' : 'light';
      applyTheme(next);
      try { localStorage.setItem(THEME_KEY, next); } catch (_) {}
      root.dispatchEvent(new Event('themechange'));
    };
    const btnThemePres = $('btnThemePres');
    const btnTheme = $('btnTheme');
    if (btnThemePres) btnThemePres.onclick = toggleTheme;
    if (btnTheme) btnTheme.onclick = toggleTheme;

    if (btnBack) {
      btnBack.onclick = () => show();
    }
    if (btnEnter) {
      btnEnter.onclick = () => openPreset({ type: 'overview' }, curSlide);
    }

    try {
      let res = await fetch('insights.json');
      if (!res.ok) res = await fetch('../insights.json');
      if (res.ok) renderSlides(await res.json());
    } catch (_) {}

    const slides = Array.from(document.querySelectorAll('#slidesContainer .presSlide'));
    syncActiveTab = idx => tabs.forEach((t, k) => t.classList.toggle('active', k === idx));
    const scrollToSlide = idx => {
      const clamped = Math.max(0, Math.min(slides.length - 1, idx));
      if (slides[clamped]) slides[clamped].scrollIntoView({ behavior: 'smooth' });
      curSlide = clamped;
      syncActiveTab(clamped);
    };

    tabs.forEach((tab, idx) => { tab.onclick = () => scrollToSlide(idx); });

    if (slides.length && 'IntersectionObserver' in root) {
      const obs = new IntersectionObserver(entries => {
        for (const en of entries) {
          if (en.isIntersecting && en.intersectionRatio >= 0.45) {
            curSlide = Number(en.target.dataset.slide) || 0;
            syncActiveTab(curSlide);
          }
        }
      }, { root: landing, threshold: [0.45, 0.7] });
      slides.forEach(s => obs.observe(s));
    }

    root.addEventListener('keydown', e => {
      if (!isOpen() || /INPUT|SELECT/.test(document.activeElement.tagName)) return;
      if (e.key === 'ArrowRight' || e.key === 'PageDown') {
        e.preventDefault();
        scrollToSlide(curSlide + 1);
      } else if (e.key === 'ArrowLeft' || e.key === 'PageUp') {
        e.preventDefault();
        scrollToSlide(curSlide - 1);
      }
    });
  });
})(window);
