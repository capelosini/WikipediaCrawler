# Arquitetura: Dados, Comunidades, Layout e Renderização

Este documento detalha como o grafo de citações científicas é coletado, compactado em formato binário, organizado espacialmente em múltiplas escalas e explorado em tempo real no navegador via WebGL2.

---

## 1. Pipeline de Dados e Contrato Binário

A coleta parte de [OpenAlexCrawler.py](OpenAlexCrawler.py), que consulta a API do OpenAlex com paginação por cursor filtrando artigos de Ciência da Computação (`primary_topic.field.id:17,type:article`) e persiste os documentos na coleção `works` do banco `ArticleCrawler` no MongoDB. Cada registro guarda metadados bibliográficos e a lista de referências (`referenced_works`) já normalizadas para identificadores curtos.

Na etapa de exportação, [mongoWorks2Bin.py](mongoWorks2Bin.py) faz duas varreduras em *streaming* sobre o MongoDB para evitar materializar milhões de documentos em formato textual no navegador. Em vez de JSON, o exportador grava arquivos binários planos que o cliente lê diretamente em `ArrayBuffer`: `nodes.bin` armazena 26 bytes em *little-endian* por artigo no formato `<I f f I I I H` (`id`, `x`, `y`, `degree`, `communityId`, `stringOffset`, `titleLength`); `edges.bin` grava 8 bytes por citação dirigida `<I I` (`citante -> citado`), descartando auto-laços e referências fora do corpus indexado; `strings.bin` concatena os títulos em UTF-8 de forma contígua; e `dois.bin` (também gerável isoladamente via `--dois-only`) armazena um DOI normalizado por linha em UTF-8 para busca direta sem alterar o layout dos nós. Esse mesmo contrato binário preserva compatibilidade direta com o exportador legado baseado em Neo4j ([neo4jData2Bin.py](neo4jData2Bin.py)).

---

## 2. Detecção Hierárquica de Comunidades

Antes do posicionamento espacial, [layout.py](layout.py) particiona o grafo em comunidades temáticas usando a implementação multinível do algoritmo de Louvain no `igraph` (`community_multilevel(return_levels=True)`). Os níveis encontrados são armazenados em `frontend/comm_levels.npy` para reaproveitamento entre execuções, mas o cache é validado automaticamente: caso o arquivo não exista, seja mais antigo que `edges.bin` ou tenha dimensão incompatível com o número atual de nós `N`, o Louvain é recalculado.

Em grafos de citações reais, uma parcela expressiva dos artigos permanece sem arestas dentro do recorte coletado (`deg == 0`). Executar o Louvain sobre esses nós isolados geraria milhões de comunidades unitárias, inflando desnecessariamente a paleta de cores, a textura de centroides na GPU e os laços de comunidades no navegador. Por isso, [layout.py](layout.py) filtra apenas o subgrafo conectado (`deg > 0`) com índices densos `0 .. Nc - 1` antes de chamar o `igraph`, gravando `-1` nos nós isolados em `comm_levels.npy`. O nível mais agregado `levels[2]` fornece as macro-regiões do *backbone*, enquanto `levels[1]` define o identificador final `comm` gravado em `nodes.bin`. Ao término do layout, os nós isolados são posicionados próximos a artigos conectados amostrados em `float64` proporcionalmente ao grau e herdam a comunidade do nó de referência.

---

## 3. Layout Multinível por PPMI Espectral e Cauchy-FFT

O posicionamento em [layout.py](layout.py) evita gravidade central artificial para preservar assimetrias, filamentos e fronteiras orgânicas entre subáreas. Em todos os estágios, o equilíbrio entre forças atrativas e repulsivas é mantido por balanço virial dinâmico, ajustando a escala da repulsão a cada iteração pela razão $\text{balanço} \times \overline{|F_{\text{att}}|} / \overline{|F_{\text{rep}}|}$ e aplicando resfriamento gradual no passo de integração com momento.

No **Estágio 1 (`layout_backbone`)**, o algoritmo extrai o componente gigante do grafo agregado de comunidades em `levels[2]` e pondera as ligações entre comunidades por *Positive Pointwise Mutual Information* ($\max(0, \log \frac{w_{uv} \cdot T}{d_u d_v}) \cdot w_{uv}^{0.40}$), destacando afinidades estruturais além da mera frequência bruta de citações. Os autovetores dominantes (2º e 3º) do operador normalizado $D^{-1/2} A D^{-1/2}$ são calculados com `eigsh` para fornecer uma inicialização espectral global, refinada em seguida por 300 iterações de Cauchy t-SNE exato em $O(K^2)$ (ou via `run_fft_cauchy` com grade $G = 256$ caso $K > 2500$).

No **Estágio 2 (`layout_fine_communities`)**, as comunidades mais finas de `levels[1]` herdam a coordenada de seu grupo pai em `levels[2]` combinada à média ponderada das comunidades vizinhas. A atração mescla o peso PPMI com um termo de acoplamento relativo (*tether*) que impede a fragmentação de grupos periféricos, enquanto a repulsão passa a ser calculada por `run_fft_cauchy` em uma grade $G = 256$ com *zero-padding* $2G \times 2G$. A convolução via `rfft2`/`irfft2` avalia em $O(G^2 \log G)$ um kernel Cauchy não-periódico de duas escalas ($\sigma = 0.055G$ e $0.014G$), separando simultaneamente blocos médios e clusters locais.

No **Estágio 3**, os nós individuais conectados são inicializados entre o centroide de sua comunidade e o das comunidades vizinhas, com dispersão proporcional ao raio do grupo e atenuada logaritmicamente pelo grau. Para manter a coesão sem saturar a memória com dezenas de milhões de citações entre grandes *hubs*, preservam-se 100% das arestas ligadas a nós de grau $\le 25$ e metade das arestas restantes, ponderadas inversamente ao grau das pontas. Após 32 iterações de `run_fft_cauchy` ($G = 512$), duas passagens de compactação aproximam folhas de grau baixo (`deg <= 4`) que tenham se afastado além de $2.2\times$ o comprimento mediano de aresta. Por fim, as coordenadas são centralizadas na mediana e normalizadas isotropicamente pelo percentil 98 do raio, antes da inserção dos artigos isolados.

---

## 4. Representação em Memória e Algoritmos no Cliente

Ao carregar os binários no navegador, [frontend/graph.js](frontend/graph.js) constrói um índice duplo em formato *Compressed Sparse Row* (`buildCSR`) diretamente sobre `Uint32Array`, mantendo os pares `outOff`/`outAdj` para as referências feitas por cada artigo e `inOff`/`inAdj` para as citações recebidas. Essa estrutura ocupa memória contígua previsível (~260 MB para ~33 milhões de arestas) sem criar objetos JavaScript por vértice ou aresta, garantindo acesso em $O(1)$ às faixas de adjacência.

As buscas de vizinhança (`bfsFast`) e de menor rota (`shortestPath`) operam sobre buffers pré-alocados reutilizáveis com carimbos numéricos (*stamps*), eliminando pressões de alocação e *garbage collection* a cada clique. O cálculo de menor caminho utiliza BFS bidirecional, expandindo a menor fronteira entre origem e destino, tanto no modo direcionado (seguindo a cadeia `citante -> citado`) quanto no não-direcionado. Já o **Modo Rede** (`buildNetwork` + `stepNetLayout`) mantém um subgrafo incremental multi-fonte em layout próprio por simulação de forças: novas expansões posicionam os nós descobertos em leque ao redor da raiz sem resetar posições já estabilizadas, aplicando molas nas arestas da árvore BFS, atração fraca em citações cruzadas e repulsão com prevenção de sobreposição acelerada por Quadtree Barnes-Hut ($\theta^2 = 0.85$) quando o subgrafo supera 400 artigos.

---

## 5. Renderização WebGL2 e Navegação em Escala

Toda a renderização de pontos e linhas ocorre em WebGL2 dentro de [frontend/app.js](frontend/app.js). Na preparação dos buffers de GPU, os artigos são reordenados por grau decrescente (`byDeg`/`rankOf`). Essa ordenação permite que os controles de **Limite de artigos** e **Grau mín.** determinem, por busca binária (`drawCount`), apenas o comprimento de um prefixo contínuo passado diretamente a `gl.drawArrays(gl.POINTS, 0, dc)`. Para as citações de fundo, seleciona-se uma espinha dorsal de até 550.000 arestas estruturais (até 6 por artigo, priorizando mesma comunidade e menor distância espacial), ordenadas pelo maior índice de rank entre as duas pontas (`max(rankOf[s], rankOf[t])`). Quando um artigo altamente citado não possui referências de saída registradas no recorte, a seleção recorre às citações de entrada (`inAdj`) para não deixá-lo visualmente desconectado.

Os ajustes interativos de **Dispersão**, **Coesão** e **Rotação** rodam a 60 FPS sem reenviar os buffers de milhões de vértices: os centroides das comunidades são carregados em uma textura `RG32F` (`u_centTex`), os *vertex shaders* calculam `c * spread + (p0 - c) * (1 - grav)` e aplicam a rotação da câmera via `u_rot` (`cos θ, sin θ`) — espelhada de forma inversa na grade de fundo e no *picking* —, enquanto a CPU sincroniza posições e o grid espacial apenas ao soltar os controles de layout. Para *hover* e seleção instantânea sem percorrer milhões de pontos, um grid espacial $256 \times 256$ (`gridHead`/`gridNext`) encadeia os artigos de cada célula já em ordem de relevância (grau decrescente).

Por fim, os rótulos em Canvas 2D combinam duas camadas com detecção de colisão 2D e cache de largura de texto. Os rótulos de comunidades surgem de forma logarítmica conforme o porte do grupo (`commZIn`), ancorados entre o centroide e o principal artigo da comunidade (`commLabX0`/`commLabY0`), e desaparecem suavemente quando o zoom ultrapassa o raio projetado da comunidade (`commRad`). Em zoom médio e alto, os rótulos individuais de artigos consultam apenas as células visíveis do grid espacial (ou o topo global durante arrastos antes da sincronização) e aplicam truncamento inteligente por palavras para manter títulos científicos longos legíveis na tela.
