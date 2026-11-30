# Arquitetura: Comunidades, Layout e Renderização

Resumo técnico de como as comunidades são detectadas, posicionadas em 2D e renderizadas em tempo real no navegador.

---

## 1. Pipeline de Dados e Binários

1. **Coleta e Grafo** ([crawler.py](file:///home/ghostshell/%C3%81rea%20de%20trabalho/WikipediaCrawler/crawler.py), [normalizer.py](file:///home/ghostshell/%C3%81rea%20de%20trabalho/WikipediaCrawler/normalizer.py)): extrai wikilinks `[[...]]` e grava páginas e relações `(:Page)-[:LINKS]->(:Page)` no Neo4j.
2. **Exportação Binária** ([neo4jData2Bin.py](file:///home/ghostshell/%C3%81rea%20de%20trabalho/WikipediaCrawler/neo4jData2Bin.py)): gera três arquivos lidos direto em `ArrayBuffer` pelo navegador:
   - `nodes.bin` — **26 bytes/nó** (`<I f f I I I H`): `id`, `x`, `y`, `degree`, `communityId`, `stringOffset`, `titleLength`.
   - `edges.bin` — **8 bytes/aresta** (`<I I`): `source`, `target`.
   - `strings.bin` — títulos em UTF-8 concatenados.

---

## 2. Detecção de Comunidades ([layout.py](file:///home/ghostshell/%C3%81rea%20de%20trabalho/WikipediaCrawler/layout.py))

Na primeira execução, `louvain()` constrói o grafo não-direcionado no `igraph` e executa **Louvain multinível** (`community_multilevel(return_levels=True)`), salvando toda a hierarquia em `frontend/comm_levels.npy`:

- Cada nível agrupa nós maximizando a **modularidade** (alta densidade de links internos vs. externos), indo do nível mais fino (`levels[0]`) ao mais agregado (`levels[-1]`).
- Nós sem nenhuma aresta válida (`deg == 0`) formam automaticamente comunidades unitárias de tamanho 1.
- Na execução atual do layout:
  - **`levels[2]`** define as macro-regiões estruturais (backbone).
  - **`levels[1]`** é gravado como o campo `comm` final em `nodes.bin` (reduzindo milhares de microgrupos para ~1.095 comunidades conectadas com tamanho $\ge 2$).

---

## 3. Algoritmo de Layout em 3 Estágios ([layout.py](file:///home/ghostshell/%C3%81rea%20de%20trabalho/WikipediaCrawler/layout.py))

O layout combina inicialização espectral com otimização **t-SNE / Cauchy** acelerada por **FFT** e **balanço virial** (sem gravidade central artificial, preservando assimetrias e filamentos):

1. **Estágio 1 — Backbone macro (`layout_backbone`, sobre `levels[2]`)**:
   - Extrai o componente gigante entre comunidades e pondera arestas por **PPMI** (*Positive Pointwise Mutual Information*): $\max(0, \log \frac{w_{uv} \cdot T}{d_u d_v}) \cdot w_{uv}^{0.40}$.
   - Calcula os autovetores dominantes (2º e 3º) do Laplaciano normalizado $D^{-1/2} A D^{-1/2}$ via `eigsh` como posição inicial.
   - Refina com 300 iterações de Cauchy t-SNE exato $O(K^2)$ entre pares de comunidades, escalando a repulsão a cada passo pela razão $\text{balanço} \times \frac{\overline{|F_{\text{att}}|}}{\overline{|F_{\text{rep}}|}}$.
2. **Estágio 2 — Comunidades (`layout_fine_communities`, sobre `levels[1]`)**:
   - Inicializa cada comunidade de `levels[1]` a partir de seu pai em `levels[2]` e das vizinhas conectadas, com pesos de atração combinando PPMI e acoplamento relativo (`tether`).
   - Executa 60 iterações de `run_fft_cauchy` em grade $G = 256$: deposita massas via interpolação bilinear numa grade com *zero-padding* $2G \times 2G$ e calcula a repulsão Cauchy de duas escalas ($\sigma = 0.055G$ e $0.014G$) por convolução `rfft2`/`irfft2` em $O(G^2 \log G)$.
3. **Estágio 3 — Nós individuais (`main`, nós com `deg > 0`)**:
   - Posiciona cada nó conectado combinando sua comunidade e a média das comunidades vizinhas, com dispersão proporcional à área da comunidade.
   - Preserva 100% das arestas ligadas a nós de grau $\le 25$ (evitando nós órfãos) e 50% das arestas entre hubs de grau alto; pondera cada aresta inversamente ao grau das pontas.
   - Roda 32 iterações de `run_fft_cauchy` ($G = 512$), aplica 2 passagens de compactação em folhas distantes (`deg <= 4` e distância $> 2.2 \times \text{mediana}$) e normaliza tudo isotropicamente pelo percentil 98 do raio. Nós isolados (`deg == 0`) são colocados próximos a nós conectados amostrados por grau.

---

## 4. Algoritmos de Grafo no Frontend ([graph.js](file:///home/ghostshell/%C3%81rea%20de%20trabalho/WikipediaCrawler/frontend/graph.js))

- **Índice CSR (`buildCSR`)**: converte `edges.bin` em quatro `Uint32Array` contíguos (`outOff`/`outAdj` e `inOff`/`inAdj`), permitindo consultar vizinhos de saída e entrada em $O(1)$ sem alocar objetos por nó.
- **Vizinhança e Caminho (`bfsBounded`, `shortestPath`)**: BFS com carimbo numérico (*stamp*) reutilizando buffers pré-alocados (zero alocação por clique); o menor caminho usa **BFS bidirecional**, expandindo sempre a menor fronteira.
- **Modo Rede (`buildNetwork` + `stepNetLayout`)**: constrói o subgrafo união de múltiplas fontes mantendo coordenadas existentes ao expandir novos nós em leque. A física aplica molas nas arestas da árvore, atração fraca em arestas cruzadas e repulsão com prevenção de sobreposição via **Quadtree Barnes-Hut** ($\theta^2 = 0.85$) quando $K > 400$ (ou cálculo direto para $K \le 400$).

---

## 5. Renderização WebGL2 e Interação ([app.js](file:///home/ghostshell/%C3%81rea%20de%20trabalho/WikipediaCrawler/frontend/app.js))

- **Prefixo por Grau (`byDeg` / `rankOf`)**: os vértices são gravados na GPU em ordem decrescente de grau. O filtro `Máx. nós (top N)` + `Grau Mínimo` usa busca binária (`drawCount`) e desenha apenas um prefixo contínuo em `gl.drawArrays(gl.POINTS, 0, dc)`.
- **Espinha Dorsal de Arestas**: seleciona até `MAX_BG_EDGES = 550.000` arestas de saída (máximo `PER_NODE_K = 6` por nó, priorizando mesma comunidade e menor distância), ordenadas por `max(rankOf[s], rankOf[t])` para desenhar apenas arestas com ambas as pontas visíveis. O shader `edgeProg` atenua a opacidade conforme o comprimento da aresta.
- **Espalhamento e Gravidade na GPU**: os centroides das comunidades ficam em uma textura `RG32F` (`u_centTex`). Os sliders ajustam `c * spread + (p0 - c) * (1 - grav)` direto nos *vertex shaders* a 60 FPS sem reenviar buffers de milhões de nós.
- **Picking Espacial**: um grid $256 \times 256$ (`gridHead`/`gridNext`) com listas encadeadas ordenadas por grau permite *hover* e clique instantâneos no nó de maior relevância sob o cursor.
- **Rótulos Progressivos (`drawLabels`)**:
  - **Comunidades**: entram em escala logarítmica por tamanho (`commZIn`), ancoradas entre o centroide e o hub conforme o porte (`commLabX0`/`commLabY0`), e somem ao aproximar além do raio espacial da comunidade (`commRad`), priorizando rótulos em foco próximos ao centro da tela com anti-colisão 2D.
  - **Artigos**: em zoom médio/alto, lê apenas os primeiros itens das células visíveis do grid espacial (já ordenadas por grau) e destaca artigos locais da região visível.
