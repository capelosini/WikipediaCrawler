// Controlador da apresentação analítica e ponte com o grafo WebGL2.
(function (root) {
  'use strict';

  const $ = id => document.getElementById(id);
  const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const fmtM = n => (n / 1e6).toFixed(2).replace('.', ',') + 'M';
  const fmtK = n => n >= 1e6 ? fmtM(n) : n >= 1e3 ? (n / 1e3).toFixed(1).replace('.', ',') + 'k' : String(n);
  const fmtPct = v => Number(v).toFixed(1).replace('.', ',') + '%';

  const THEME_KEY = 'graph-editorial-theme';
  const applyTheme = mode => {
    if (mode === 'blueprint') document.documentElement.dataset.theme = 'blueprint';
    else delete document.documentElement.dataset.theme;
  };
  try {
    applyTheme(localStorage.getItem(THEME_KEY) || 'paper');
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
    if (lbl) lbl.textContent = graphCtrl ? 'Explorar grafo' : (pendingPreset ? `Abrindo... ${lastPct}%` : `Carregando ${lastPct}%`);
    if (heroLbl) heroLbl.textContent = graphCtrl ? 'Explorar grafo interativo' : (text || `Pré-carregando ${lastPct}%`);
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
      updateProgressUI(100, 'Explorar grafo interativo');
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

  function dualSetImg(baseName, alt) {
    return `<img class="img-paper" src="slides/${baseName}_paper.png" alt="${esc(alt)}">` +
      `<img class="img-blueprint" src="slides/${baseName}.png" alt="${esc(alt)}">`;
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
      const opacity = d.year >= 2016 ? '0.88' : d.year >= 2001 ? '0.58' : '0.35';
      const tip = `${d.year} · ${d.count.toLocaleString('pt-BR')} artigos · ${fmtPct(d.oaPct)} OA`;
      return `<rect x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${Math.max(2, bw - 2).toFixed(1)}" height="${h.toFixed(1)}" rx="1" fill="var(--text-primary)" fill-opacity="${opacity}" data-tip="${esc(tip)}" style="cursor:pointer"/>`;
    }).join('');

    const pts = yearly.map((d, idx) => {
      const x = padL + (idx + 0.5) * bw;
      const y = padT + ih - (d.oaPct / 100) * ih;
      return `${x.toFixed(1)},${y.toFixed(1)}`;
    }).join(' ');

    const yTicks = [0, 0.5, 1].map(f => {
      const y = padT + ih * (1 - f);
      const v = Math.round(maxC * f / 1000) + 'k';
      return `<line x1="${padL}" y1="${y.toFixed(1)}" x2="${W - padR}" y2="${y.toFixed(1)}" stroke="currentColor" stroke-opacity="0.16"/>` +
        `<text x="${padL - 6}" y="${(y + 3).toFixed(1)}" text-anchor="end" fill="currentColor" font-size="10" font-family="var(--font-mono)">${v}</text>` +
        `<text x="${W - padR + 6}" y="${(y + 3).toFixed(1)}" text-anchor="start" fill="var(--accent)" font-size="10" font-family="var(--font-mono)">${Math.round(f * 100)}%</text>`;
    }).join('');

    const xTicks = [1980, 1990, 2000, 2010, 2016, 2021, 2026].map(yr => {
      const idx = yearly.findIndex(d => d.year === yr);
      if (idx < 0) return '';
      const x = padL + (idx + 0.5) * bw;
      return `<text x="${x.toFixed(1)}" y="${H - 8}" text-anchor="middle" fill="currentColor" font-size="10" font-family="var(--font-mono)">${yr}</text>`;
    }).join('');

    return `<svg class="svgChart" viewBox="0 0 ${W} ${H}" role="img" aria-label="Publicações e Open Access por ano">
      ${yTicks}${bars}
      <polyline fill="none" stroke="var(--accent)" stroke-width="2.2" stroke-linejoin="round" stroke-linecap="round" points="${pts}"/>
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
      const fill = d.age <= 5 ? 'var(--accent)' : 'var(--text-secondary)';
      const alpha = d.age <= 5 ? '0.88' : d.age <= 10 ? '0.58' : '0.32';
      const tip = `${d.label} ano(s): ${fmtPct(d.pct)} das citações`;
      return `<rect x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${Math.max(3, bw - 3).toFixed(1)}" height="${h.toFixed(1)}" rx="1" fill="${fill}" fill-opacity="${alpha}" data-tip="${esc(tip)}"/>`;
    }).join('');
    const xTicks = [0, 2, 5, 10, 15, 20, 25].map(idx => {
      const d = hist[idx];
      if (!d) return '';
      const x = padL + (idx + 0.5) * bw;
      return `<text x="${x.toFixed(1)}" y="${H - 8}" text-anchor="middle" fill="currentColor" font-size="10" font-family="var(--font-mono)">${d.label}</text>`;
    }).join('');
    return `<svg class="svgChart" viewBox="0 0 ${W} ${H}" role="img" aria-label="Idade das citações em anos">
      <line x1="${padL}" y1="${padT + ih}" x2="${W - padR}" y2="${padT + ih}" stroke="currentColor" stroke-opacity="0.20"/>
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
          <span class="barRowName">${esc(c.label)} (${c.articles.toLocaleString('pt-BR')})</span>
          <span class="barRowVal">${fmtPct(c.citationShare)}</span>
        </div>
        <div class="barTrack"><div class="barFill" style="width:${c.citationShare}%;background:var(--accent)"></div></div>
      </div>`).join('');

    const paperRows = data.topPapers.slice(0, 6).map((p, idx) => `
      <div class="rankRow" data-preset="${esc(JSON.stringify({ type: 'node', nodeId: p.id }))}" title="${esc(p.title)}">
        <span class="rankIdx">${String(idx + 1).padStart(2, '0')}</span>
        <span class="rankTitle"><span class="dot" style="display:inline-block;margin-right:6px;background:${p.color}"></span>${esc(p.title)}</span>
        <span class="metaBadge">${p.year}</span>
        <span class="monoMeta">${p.inDeg.toLocaleString('pt-BR')} cit.</span>
      </div>`).join('');

    const depth2Rows = (data.topDepth2 || []).slice(0, 5).map((p, idx) => `
      <div class="rankRow" style="grid-template-columns:28px 1fr auto" data-preset="${esc(JSON.stringify({ type: 'hood2', nodeId: p.id }))}" title="${esc(p.title)} · Abrir prof. 2">
        <span class="rankIdx">${String(idx + 1).padStart(2, '0')}</span>
        <div style="min-width:0">
          <div class="rankTitle"><span class="dot" style="display:inline-block;margin-right:6px;background:${p.color}"></span>${esc(p.title)} (${p.year})</div>
          <div class="bridgeMeta">
            <span>${p.bigCiters.toLocaleString('pt-BR')} hubs ≥100</span>
            <span>${fmtK(p.d1)} dir. · ${p.amp}×</span>
          </div>
        </div>
        <span class="ampTag">${fmtK(p.d2)} prof.2</span>
      </div>`).join('');

    const bridgeRows = (data.topBridges || []).slice(0, 5).map((p, idx) => `
      <div class="rankRow" style="grid-template-columns:28px 1fr auto" data-preset="${esc(JSON.stringify({ type: 'net', nodeId: p.id }))}" title="${esc(p.title)} · Abrir rede">
        <span class="rankIdx">${String(idx + 1).padStart(2, '0')}</span>
        <div style="min-width:0">
          <div class="rankTitle"><span class="dot" style="display:inline-block;margin-right:6px;background:${p.color}"></span>${esc(p.title)} (${p.year})</div>
          <div class="bridgeMeta">
            <span>${fmtPct(p.crossPct)} externas</span>
            <span>${esc(p.topic)}</span>
          </div>
        </div>
        <span class="ampTag">${p.distinctTopics}/${S.topicCount} tóp.</span>
      </div>`).join('');

    const eraCards = (data.topByEra || []).map(e => `
      <button class="eraCard" type="button" data-preset="${esc(JSON.stringify({ type: 'node', nodeId: e.id }))}" title="${esc(e.title)} · ${esc(e.topic)}">
        <span class="eraBadge"><span class="dot" style="background:${e.color}"></span>${esc(e.era)}</span>
        <div class="eraTitle">${esc(e.title)}</div>
        <div class="eraMeta"><span>${e.year}</span><span class="val">${fmtK(e.inDeg)}</span></div>
      </button>`).join('');

    const areaCards = (data.topByArea || []).map(a => `
      <button class="areaCard" type="button" data-preset="${esc(JSON.stringify({ type: 'node', nodeId: a.id }))}" title="${esc(a.title)} · ${esc(a.topic)}">
        <div style="display:flex;align-items:center;justify-content:space-between;gap:6px">
          <span class="areaLabel"><span class="dot" style="background:${a.color}"></span>${esc(a.area)}</span>
          <span class="monoMeta">${fmtK(a.topicSize)}</span>
        </div>
        <div class="areaTitle">${esc(a.title)}</div>
        <div class="areaMeta"><span>${a.year}</span><span class="val">${a.inDeg.toLocaleString('pt-BR')} cit.</span></div>
      </button>`).join('');

    const oaContrast = [
      ...data.topicsOAHigh.slice(0, 3).map(t => ({ ...t, hi: true })),
      ...data.topicsOALow.slice(0, 3).map(t => ({ ...t, hi: false })),
    ];

    const commCards = data.topCommunities.slice(0, 6).map(c => `
      <div class="commCard" data-preset="${esc(JSON.stringify({ type: 'comm', commId: c.comm }))}" title="${esc(c.hubTitle)}">
        <div class="commCardHead">
          <span class="dot" style="background:${c.color}"></span>
          <span>${esc(c.hubTitle)}</span>
        </div>
        <div class="commCardMeta">
          <span>${fmtK(c.size)} art.</span>
          <span>med. ${c.medYear} · ${fmtPct(c.oaPct)} OA</span>
        </div>
        <div class="commCardTopic">${esc(c.domTopic)} (${fmtPct(c.domTopicPct)})</div>
      </div>`).join('');

    const shannonPreset = (data.presets || []).find(p => p.id === 'shannon_path');
    const quickPresets = (data.presets || []).filter(p => ['recent', 'alexnet_net'].includes(p.id));
    const quickPresetHtml = quickPresets.map(p => `
      <button class="presetCard" type="button" data-preset="${esc(JSON.stringify(p.action))}">
        <span class="monoMeta">${esc(p.tag)}</span>
        <div class="presetCardTitle">${esc(p.title)}</div>
        <div class="presetCardFoot"><span>${esc(p.metric)}</span><span>Abrir →</span></div>
      </button>`).join('');

    container.innerHTML = `
      <!-- 01 · Panorama -->
      <section class="presSlide" data-slide="0">
        <div class="slideHead">
          <div>
            <div class="slideEyebrow">01 · Panorama</div>
            <h1 class="actHeading">Ciência da Computação em ${fmtM(S.n)} artigos</h1>
          </div>
          <span class="slideSubTag">OpenAlex · ${S.minYear}–${S.maxYear}</span>
        </div>

        <div class="kpiStrip">
          <div class="kpiCell"><span class="kpiLabel">Artigos</span><b class="kpiValue">${fmtM(S.n)}</b><span class="kpiMeta">${fmtPct(S.connectedPct)} conectados</span></div>
          <div class="kpiCell"><span class="kpiLabel">Citações internas</span><b class="kpiValue">${fmtM(S.e)}</b><span class="kpiMeta">${fmtPct(S.citedAtLeastOncePct)} citados ≥ 1x</span></div>
          <div class="kpiCell"><span class="kpiLabel">Tópicos OpenAlex</span><b class="kpiValue">${S.topicCount}</b><span class="kpiMeta">${fmtPct(S.englishPct)} em inglês</span></div>
          <div class="kpiCell"><span class="kpiLabel">Open Access</span><b class="kpiValue">${fmtPct(S.oaPct)}</b><span class="kpiMeta">${S.majorCommCount} polos Louvain</span></div>
        </div>

        <div class="heroStage">
          <div class="visualCard">
            <div class="cardTop">
              <span class="cardTitle">Set 01 · Comunidades Louvain</span>
              <span class="monoMeta">450k nós</span>
            </div>
            <div class="visualFrame">${dualSetImg('set_communities', 'Mapa estrutural por comunidade Louvain')}</div>
            <div class="visualLegend">
              <span class="legendItem"><span class="legendSwatch multi"></span>Cor = comunidade</span>
              <span class="legendItem"><span class="legendSwatch" style="background:var(--accent)"></span>Proximidade = citações</span>
              <span class="legendItem"><span class="legendSwatch muted"></span>Tamanho = grau</span>
            </div>
            <div class="visualActions">
              <span class="monoMeta">PPMI + Cauchy-FFT</span>
              <button id="heroEnterBtn" class="presetTrigger ${graphCtrl ? 'is-ready' : ''}" type="button" data-preset='{"type":"overview"}'>
                <span id="heroEnterLabel">${graphCtrl ? 'Explorar grafo interativo' : 'Pré-carregando 0%'}</span> →
              </button>
            </div>
          </div>

          <div class="chartCard" style="justify-content:space-between">
            <div class="cardTop"><span class="cardTitle">Estrutura global</span><span class="monoMeta">Métricas</span></div>
            <div class="metricList">
              <div class="metricItem"><span class="kpiLabel">Componente gigante</span><b class="kpiValue">${fmtM(S.giant)}</b><span class="kpiMeta">${fmtPct(S.giantPct)} do total</span></div>
              <div class="metricItem"><span class="kpiLabel">≥ 100 citações</span><b class="kpiValue">${fmtK(S.citedGe100)}</b><span class="kpiMeta">${S.citedGe1000.toLocaleString('pt-BR')} com ≥ 1.000</span></div>
              <div class="metricItem"><span class="kpiLabel">Grau médio</span><b class="kpiValue">${(S.e / S.n).toFixed(2).replace('.', ',')}</b><span class="kpiMeta">refs / artigo</span></div>
              <div class="metricItem"><span class="kpiLabel">Comunidades</span><b class="kpiValue">${fmtK(S.commCount)}</b><span class="kpiMeta">${S.majorCommCount} com ≥ 150</span></div>
            </div>
            <div class="visualActions">
              <span class="monoMeta">Grafo WebGL2</span>
              <button class="presetTrigger ghost" type="button" data-preset='{"type":"overview"}'>Visão geral →</button>
            </div>
          </div>
        </div>
      </section>

      <!-- 02 · Evolução -->
      <section class="presSlide" data-slide="1">
        <div class="slideHead">
          <div>
            <div class="slideEyebrow">02 · Evolução</div>
            <h2 class="actHeading">${fmtPct(S.last10yPct)} publicados na última década</h2>
          </div>
          <span class="slideSubTag">1980–2026</span>
        </div>

        <div class="kpiStrip cols3">
          <div class="kpiCell"><span class="kpiLabel">2016–2026</span><b class="kpiValue">${fmtPct(S.last10yPct)}</b><span class="kpiMeta">${fmtPct(S.last5yPct)} em 2021–2026</span></div>
          <div class="kpiCell"><span class="kpiLabel">Pico (${S.peakYear})</span><b class="kpiValue">${fmtK(S.peakYearCount)}</b><span class="kpiMeta">artigos no ano</span></div>
          <div class="kpiCell"><span class="kpiLabel">OA 2021–2026</span><b class="kpiValue">72,2%</b><span class="kpiMeta">vs. 15,2% em 2000–2009</span></div>
        </div>

        <div class="slideSplit">
          <div class="chartCard">
            <div class="cardTop">
              <span class="cardTitle">Publicações / ano e % OA</span>
              <div class="legendRow">
                <span class="legendItem"><span class="dot" style="background:var(--text-primary);opacity:0.45"></span>Volume</span>
                <span class="legendItem"><span class="dot" style="background:var(--accent)"></span>% OA</span>
              </div>
            </div>
            ${renderYearlyChart(data.yearly)}
          </div>

          <div class="visualCard">
            <div class="cardTop"><span class="cardTitle">Set 02 · Épocas</span></div>
            <div class="visualFrame">${dualSetImg('set_eras', 'Mapa por época de publicação')}</div>
            <div class="visualLegend">
              <span class="legendItem"><span class="legendSwatch" style="background:#d97706"></span>≤ 2000</span>
              <span class="legendItem"><span class="legendSwatch" style="background:#64748b"></span>2001–2015</span>
              <span class="legendItem"><span class="legendSwatch" style="background:var(--accent)"></span>2016–2026</span>
            </div>
            <div class="visualActions">
              <button class="presetTrigger ghost" type="button" data-preset='{"type":"yearRange","from":${S.minYear},"to":2000,"minCit":20}'>≤ 2000 →</button>
              <button class="presetTrigger" type="button" data-preset='{"type":"yearRange","from":2016,"to":${S.maxYear}}'>2016+ →</button>
            </div>
          </div>
        </div>
      </section>

      <!-- 03 · Impacto -->
      <section class="presSlide" data-slide="2">
        <div class="slideHead">
          <div>
            <div class="slideEyebrow">03 · Impacto</div>
            <h2 class="actHeading">10% concentram 80,2% das citações</h2>
          </div>
          <span class="slideSubTag">Mediana: ${S.medianCitAge} anos</span>
        </div>

        <div class="slideSplit">
          <div class="slideStack">
            <div class="chartCard">
              <div class="cardTop"><span class="cardTitle">Concentração</span><span class="monoMeta">inDegree</span></div>
              <div class="barList">${concRows}</div>
            </div>
            <div class="chartCard">
              <div class="cardTop">
                <span class="cardTitle">Idade da citação (Δ anos)</span>
                <span class="monoMeta">${fmtPct(S.citAgeLe5Pct)} ≤ 5a · ${fmtPct(S.citAgeGe20Pct)} ≥ 20a</span>
              </div>
              ${renderAgeHist(data.citAgeHist)}
            </div>
          </div>

          <div class="chartCard">
            <div class="cardTop"><span class="cardTitle">Top 6 mais citados</span><span class="monoMeta">Prof. 1</span></div>
            <div class="rankTable">${paperRows}</div>
          </div>
        </div>
      </section>

      <!-- 04 · Cascata & Pontes -->
      <section class="presSlide" data-slide="3">
        <div class="slideHead">
          <div>
            <div class="slideEyebrow">04 · Cascata & Pontes</div>
            <h2 class="actHeading">Alcance indireto (prof. 2) e pontes entre áreas</h2>
          </div>
          <span class="slideSubTag">Sem atas genéricas</span>
        </div>

        <div class="slideSplit">
          <div class="chartCard">
            <div class="cardTop"><span class="cardTitle">Top 5 alcance em prof. 2</span><span class="monoMeta">Vizinhança 2</span></div>
            <div class="rankTable">${depth2Rows}</div>
            ${data.topAmp ? `
              <div class="sectionFoot">
                <span>Amplificação: <strong>${esc(data.topAmp.title)} (${data.topAmp.year})</strong></span>
                <button class="presetTrigger" type="button" data-preset="${esc(JSON.stringify({ type: 'hood2', nodeId: data.topAmp.id }))}">${data.topAmp.amp}× →</button>
              </div>` : ''}
          </div>

          <div class="chartCard">
            <div class="cardTop"><span class="cardTitle">Top 5 pontes entre tópicos</span><span class="monoMeta">${S.topicCount} tópicos</span></div>
            <div class="rankTable">${bridgeRows}</div>
            ${shannonPreset ? `
              <div class="sectionFoot">
                <span>Rota: <strong>Shannon (1948) → Faster R-CNN</strong></span>
                <button class="presetTrigger" type="button" data-preset="${esc(JSON.stringify(shannonPreset.action))}">Traçar →</button>
              </div>` : ''}
          </div>
        </div>
      </section>

      <!-- 05 · Marcos -->
      <section class="presSlide" data-slide="4">
        <div class="slideHead">
          <div>
            <div class="slideEyebrow">05 · Marcos</div>
            <h2 class="actHeading">Artigo mais citado por época e por área</h2>
          </div>
          <span class="slideSubTag">Abrir no grafo</span>
        </div>

        <div class="sectionBlock">
          <div class="cardTop"><span class="cardTitle">Por época</span><span class="monoMeta">1950–2026</span></div>
          <div class="eraGrid">${eraCards}</div>
        </div>

        <div class="sectionBlock">
          <div class="cardTop"><span class="cardTitle">Por área</span><span class="monoMeta">8 domínios OpenAlex</span></div>
          <div class="areaGrid">${areaCards}</div>
        </div>
      </section>

      <!-- 06 · Tópicos -->
      <section class="presSlide" data-slide="5">
        <div class="slideHead">
          <div>
            <div class="slideEyebrow">06 · Tópicos</div>
            <h2 class="actHeading">Frentes em expansão e acesso aberto</h2>
          </div>
          <span class="slideSubTag">≥ 15k artigos</span>
        </div>

        <div class="slideSplit">
          <div class="slideStack">
            <div class="chartCard">
              <div class="cardTop"><span class="cardTitle">Mais recentes (% em 2020+)</span><span class="monoMeta">Top 5</span></div>
              <div class="barList">${renderBarItems(data.topicsRecent.slice(0, 5), t => t.recentPct, 100, () => 'var(--accent)', t => ({ type: 'topic', topicId: t.topicId }))}</div>
            </div>
            <div class="chartCard">
              <div class="cardTop"><span class="cardTitle">Contraste Open Access</span><span class="monoMeta">Maior vs. menor</span></div>
              <div class="barList">${renderBarItems(oaContrast, t => t.oaPct, 100, t => t.hi ? 'var(--oa-text)' : 'var(--text-muted)', t => ({ type: 'topic', topicId: t.topicId }))}</div>
            </div>
          </div>

          <div class="visualCard">
            <div class="cardTop"><span class="cardTitle">Set 03 · Mapa Open Access</span></div>
            <div class="visualFrame">${dualSetImg('set_oa', 'Mapa colorido por Open Access')}</div>
            <div class="visualLegend">
              <span class="legendItem"><span class="legendSwatch" style="background:var(--oa-text)"></span>Open Access (${fmtPct(S.oaPct)})</span>
              <span class="legendItem"><span class="legendSwatch muted"></span>Fechado</span>
            </div>
            <div class="visualActions">
              <button class="presetTrigger ghost" type="button" data-preset='{"type":"oa","oa":"closed"}'>Fechado →</button>
              <button class="presetTrigger" type="button" data-preset='{"type":"oa","oa":"oa"}'>Open Access →</button>
            </div>
          </div>
        </div>
      </section>

      <!-- 07 · Topologia -->
      <section class="presSlide" data-slide="6">
        <div class="slideHead">
          <div>
            <div class="slideEyebrow">07 · Topologia</div>
            <h2 class="actHeading">Louvain agrupa escolas melhor que a taxonomia</h2>
          </div>
          <span class="slideSubTag">${fmtPct(S.intraCommPct)} vs. ${fmtPct(S.intraTopicPct)}</span>
        </div>

        <div class="kpiStrip cols2">
          <div class="kpiCell"><span class="kpiLabel">Mesma comunidade Louvain</span><b class="kpiValue">${fmtPct(S.intraCommPct)}</b></div>
          <div class="kpiCell"><span class="kpiLabel">Mesmo tópico OpenAlex</span><b class="kpiValue">${fmtPct(S.intraTopicPct)}</b></div>
        </div>

        <div class="slideSplit">
          <div class="slideStack">
            <div class="chartCard" style="padding:16px 18px 8px">
              <div class="cardTop"><span class="cardTitle">Top 6 comunidades Louvain</span></div>
              <div class="commGrid">${commCards}</div>
            </div>
            <div class="presetStrip">${quickPresetHtml}</div>
          </div>

          <div class="visualCard">
            <div class="cardTop"><span class="cardTitle">Set 04 · Polos e âncoras</span></div>
            <div class="visualFrame">${dualSetImg('set_hubs', 'Principais polos e artigos-âncora')}</div>
            <div class="visualLegend">
              <span class="legendItem"><span class="legendSwatch ring"></span>Anel = hub do polo</span>
              <span class="legendItem"><span class="legendSwatch multi"></span>Cor = comunidade</span>
            </div>
            <div class="visualActions">
              <span class="monoMeta">Âncoras principais</span>
              <button class="presetTrigger" type="button" data-preset='{"type":"comm","commId":${data.topCommunities[0].comm}}'>Maior polo →</button>
            </div>
          </div>
        </div>

        <div class="techFoot">
          <span>OpenAlex ${S.minYear}–${S.maxYear} · ${fmtM(S.n)} nós · ${fmtM(S.e)} arestas internas</span>
          <span>Louvain + PPMI/Cauchy-FFT · 450k amostra nos mapas · WebGL2</span>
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
      const next = document.documentElement.dataset.theme === 'blueprint' ? 'paper' : 'blueprint';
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
