#!/usr/bin/env python3
"""Gera frontend/insights.json e recortes visuais em frontend/slides/ para a apresentação."""
import colorsys
import json
import os
import struct
import time

import matplotlib
matplotlib.use("Agg")
import matplotlib.pyplot as plt
import numpy as np
from scipy.sparse import coo_matrix, csr_matrix
from scipy.sparse.csgraph import connected_components

DIR = "frontend"
SLIDES_DIR = os.path.join(DIR, "slides")
NODE_DT = np.dtype([
    ("id", "<u4"), ("x", "<f4"), ("y", "<f4"),
    ("deg", "<u4"), ("comm", "<u4"), ("off", "<u4"), ("len", "<u2"),
])
EDGE_DT = np.dtype([("s", "<u4"), ("t", "<u4")])

BG_PAPER = "#F8F7F4"
BG_BLUEPRINT = "#12151A"
TOP_PALETTE = [
    (102, 138, 238), (68, 194, 146), (234, 162, 74), (204, 114, 214), (66, 184, 222),
    (228, 98, 118), (148, 200, 84), (146, 122, 236), (234, 194, 72), (64, 198, 194),
    (224, 118, 166), (96, 192, 114), (170, 142, 234), (228, 132, 92), (86, 164, 232),
    (194, 194, 82), (186, 118, 202), (78, 204, 168), (226, 122, 136), (116, 152, 224),
]


def load_data():
    nodes = np.memmap(os.path.join(DIR, "nodes.bin"), dtype=NODE_DT, mode="r")
    edges = np.memmap(os.path.join(DIR, "edges.bin"), dtype=EDGE_DT, mode="r")
    with open(os.path.join(DIR, "strings.bin"), "rb") as f:
        sbytes = f.read()
    with open(os.path.join(DIR, "meta.bin"), "rb") as f:
        mraw = f.read()
    hdr_len = struct.unpack("<I", mraw[:4])[0]
    off = 4 + hdr_len
    hdr = json.loads(mraw[4:off].decode("utf-8"))
    N = nodes.size
    years = np.frombuffer(mraw, dtype="<u2", count=N, offset=off)
    topics = np.frombuffer(mraw, dtype="<u2", count=N, offset=off + N * 2)
    flags = np.frombuffer(mraw, dtype=np.uint8, count=N, offset=off + N * 4)
    langs = np.frombuffer(mraw, dtype=np.uint8, count=N, offset=off + N * 5)
    return nodes, edges, sbytes, hdr, years, topics, flags, langs


def title_of(nodes, sbytes, i):
    off = int(nodes["off"][i])
    ln = int(nodes["len"][i])
    return sbytes[off:off + ln].decode("utf-8", "replace")


def build_palette(comm, N):
    C = int(comm.max()) + 1
    counts = np.bincount(comm, minlength=C)
    comms_by_size = [int(c) for c in np.argsort(counts)[::-1] if counts[c] >= 2]
    hue_idx = np.arange(C, dtype=np.int64) + len(comms_by_size)
    for r, c in enumerate(comms_by_size):
        hue_idx[c] = r

    pal = np.zeros((C, 3), dtype=np.float32)
    hex_pal = []
    for c in range(C):
        hi = int(hue_idx[c])
        if hi < len(TOP_PALETTE):
            rgb = TOP_PALETTE[hi]
        else:
            h = ((hi * 137.508) % 360.0) / 360.0
            r_f, g_f, b_f = colorsys.hls_to_rgb(h, 0.60, 0.64)
            rgb = (round(r_f * 255), round(g_f * 255), round(b_f * 255))
        pal[c] = (rgb[0] / 255.0, rgb[1] / 255.0, rgb[2] / 255.0)
        hex_pal.append("#%02x%02x%02x" % rgb)
    return C, counts, comms_by_size, pal, hex_pal


def short_hub_name(title):
    low = title.lower()
    aliases = [
        ("imagenet classification with deep convolutional", "AlexNet"),
        ("faster r-cnn", "Faster R-CNN"),
        ("image quality assessment: from error visibility", "SSIM"),
        ("long short-term memory", "LSTM"),
        ("distinctive image features from scale-invariant", "SIFT"),
        ("gradient-based learning applied to document", "LeNet-5"),
        ("latent dirichlet allocation", "LDA"),
        ("mapreduce:", "MapReduce"),
        ("a fast and elitist multiobjective genetic algorithm", "NSGA-II"),
        ("a threshold selection method from gray-level", "Otsu"),
        ("anomaly detection: a survey", "Anomaly Detection"),
        ("introduction to algorithms", "CLRS"),
        ("wireless sensor networks: a survey", "WSN Survey"),
        ("support-vector networks", "SVM"),
        ("visualizing data using t-sne", "t-SNE"),
    ]
    for prefix, short in aliases:
        if prefix in low:
            return short
    if len(title) <= 28:
        return title
    cut = title[:27]
    sp = cut.rfind(" ")
    return (cut[:sp] if sp > 14 else cut) + "…"


def render_sets(nodes, sbytes, years, flags, pal, comms_by_size, in_deg, deg):
    if not os.path.isdir(SLIDES_DIR):
        os.makedirs(SLIDES_DIR, exist_ok=True)
    N = nodes.size
    rng = np.random.default_rng(42)

    # Amostragem estratificada: preserva 100% dos top 120k nós por grau + amostra do restante
    order_deg = np.argsort(deg)[::-1]
    top_keep = order_deg[:min(120_000, N)]
    rest = order_deg[min(120_000, N):]
    rest_pick = rng.choice(rest, size=min(330_000, rest.size), replace=False)
    sample = np.concatenate([rest_pick, top_keep])  # hubs por último (desenhados por cima)
    rng.shuffle(sample[:rest_pick.size])

    xs = nodes["x"][sample]
    ys = nodes["y"][sample]
    comm_s = nodes["comm"][sample]
    oa_s = (flags[sample] & 1) == 1
    yr_s = years[sample]
    sz = np.where(deg[sample] >= 500, 1.4, np.where(deg[sample] >= 50, 0.55, 0.22))

    def save_scatter(colors, alphas, filename, bg_hex=BG_BLUEPRINT, extra_fn=None):
        fig, ax = plt.subplots(figsize=(9.5, 7.6), facecolor=bg_hex)
        ax.set_facecolor(bg_hex)
        rgba = np.empty((sample.size, 4), dtype=np.float32)
        rgba[:, :3] = colors
        rgba[:, 3] = alphas
        ax.scatter(xs, ys, s=sz, c=rgba, linewidths=0, rasterized=True)
        if extra_fn:
            extra_fn(ax)
        ax.set_xlim(-1.08, 1.08)
        ax.set_ylim(1.08, -1.08)
        ax.set_aspect("equal")
        ax.axis("off")
        plt.subplots_adjust(left=0, right=1, top=1, bottom=0)
        out = os.path.join(SLIDES_DIR, filename)
        plt.savefig(out, dpi=125, facecolor=bg_hex)
        plt.close(fig)
        print("  rendered:", out)

    pal_paper = np.clip(pal * 0.72, 0.05, 0.88)

    # 1. Comunidades Louvain (Blueprint + Papel)
    save_scatter(pal[comm_s], np.where(deg[sample] >= 50, 0.72, 0.40), "set_communities.png", BG_BLUEPRINT)
    save_scatter(pal_paper[comm_s], np.where(deg[sample] >= 50, 0.76, 0.44), "set_communities_paper.png", BG_PAPER)

    # 2. Eras temporais
    era_alp = np.full(sample.size, 0.22, dtype=np.float32)
    m_old = (yr_s > 0) & (yr_s <= 2000)
    m_mid = (yr_s >= 2001) & (yr_s <= 2015)
    m_new = yr_s >= 2016
    era_alp[m_old] = 0.62
    era_alp[m_mid] = 0.48
    era_alp[m_new] = 0.54

    era_bp = np.full((sample.size, 3), (0.28, 0.32, 0.38), dtype=np.float32)
    era_bp[m_old] = (245 / 255, 158 / 255, 11 / 255)   # âmbar #F59E0B
    era_bp[m_mid] = (100 / 255, 116 / 255, 139 / 255)  # ardósia #64748B
    era_bp[m_new] = (56 / 255, 189 / 255, 248 / 255)   # ciano #38BDF8
    save_scatter(era_bp, era_alp, "set_eras.png", BG_BLUEPRINT)

    era_pp = np.full((sample.size, 3), (0.72, 0.70, 0.67), dtype=np.float32)
    era_pp[m_old] = (180 / 255, 83 / 255, 9 / 255)     # ocre #B45309
    era_pp[m_mid] = (51 / 255, 65 / 255, 85 / 255)     # grafite #334155
    era_pp[m_new] = (217 / 255, 78 / 255, 52 / 255)    # vermelhão #D94E34
    save_scatter(era_pp, era_alp, "set_eras_paper.png", BG_PAPER)

    # 3. Open Access vs Fechado
    oa_bp = np.empty((sample.size, 3), dtype=np.float32)
    oa_bp[~oa_s] = (0.26, 0.30, 0.37)
    oa_bp[oa_s] = (56 / 255, 189 / 255, 248 / 255)     # ciano #38BDF8
    oa_alp = np.where(oa_s, 0.56, 0.28)
    save_scatter(oa_bp, oa_alp, "set_oa.png", BG_BLUEPRINT)

    oa_pp = np.empty((sample.size, 3), dtype=np.float32)
    oa_pp[~oa_s] = (0.72, 0.70, 0.67)
    oa_pp[oa_s] = (15 / 255, 118 / 255, 110 / 255)     # verde-mineral #0F766E
    save_scatter(oa_pp, oa_alp, "set_oa_paper.png", BG_PAPER)

    # 4. Polos e hubs principais (um por grande comunidade para cobrir toda a topologia)
    top_hubs = []
    for c in comms_by_size[:12]:
        m = nodes["comm"] == c
        c_idx = np.where(m)[0]
        top_hubs.append(int(c_idx[np.argmax(deg[c_idx])]))

    def draw_hubs(is_paper):
        def _inner(ax):
            placed = []
            fg = "#18181B" if is_paper else "#F1F5F9"
            bg = BG_PAPER if is_paper else BG_BLUEPRINT
            accent_c = (217 / 255, 78 / 255, 52 / 255) if is_paper else (245 / 255, 158 / 255, 11 / 255)
            for idx in top_hubs:
                hx, hy = float(nodes["x"][idx]), float(nodes["y"][idx])
                lbl = short_hub_name(title_of(nodes, sbytes, int(idx)))
                placed_pos = None
                for dx, dy in [(0.0, -0.065), (0.0, 0.075), (0.14, -0.05), (-0.14, -0.05), (0.16, 0.06), (-0.16, 0.06)]:
                    px, py = hx + dx, hy + dy
                    if abs(px) > 0.90 or abs(py) > 0.94:
                        continue
                    if all(abs(px - ox) > 0.25 or abs(py - oy) > 0.11 for ox, oy in placed):
                        placed_pos = (px, py)
                        break
                if not placed_pos:
                    continue
                placed.append(placed_pos)
                ax.scatter([hx], [hy], s=85, facecolors="none", edgecolors=[accent_c], linewidths=1.4, zorder=5)
                ax.scatter([hx], [hy], s=14, color=fg, zorder=6)
                ax.text(
                    placed_pos[0], placed_pos[1], lbl,
                    color=fg, fontsize=8.5, fontweight="bold", ha="center", va="center", zorder=7,
                    bbox=dict(boxstyle="square,pad=0.22", facecolor=bg, edgecolor=accent_c, alpha=0.95, linewidth=0.8),
                )
        return _inner

    save_scatter(pal[comm_s], np.where(deg[sample] >= 50, 0.34, 0.16), "set_hubs.png", BG_BLUEPRINT, extra_fn=draw_hubs(False))
    save_scatter(pal_paper[comm_s], np.where(deg[sample] >= 50, 0.34, 0.16), "set_hubs_paper.png", BG_PAPER, extra_fn=draw_hubs(True))


def main():
    t0 = time.time()
    print("Loading binary files...")
    nodes, edges, sbytes, hdr, years, topics, flags, langs = load_data()
    N = nodes.size
    E = edges.size
    es, et = edges["s"], edges["t"]
    deg = nodes["deg"]
    comm = nodes["comm"]
    oa = (flags & 1) == 1

    in_deg = np.bincount(et, minlength=N)
    out_deg = np.bincount(es, minlength=N)

    print("Computing connected components & community palette...")
    A = coo_matrix((np.ones(E, dtype=np.int8), (es, et)), shape=(N, N))
    _, comp_labels = connected_components(A, directed=False)
    giant_size = int(np.bincount(comp_labels).max())
    del A, comp_labels

    C, comm_counts, comms_by_size, pal, hex_pal = build_palette(comm, N)
    major_comms = sum(1 for c in comms_by_size if comm_counts[c] >= 150)

    print("Rendering 4 visual sets to %s..." % SLIDES_DIR)
    render_sets(nodes, sbytes, years, flags, pal, comms_by_size, in_deg, deg)

    print("Computing metrics for insights.json...")
    order_in = np.argsort(in_deg)[::-1]
    tot_cit = int(in_deg.sum())
    conc = []
    for label, pct in [("Top 0,1%", 0.1), ("Top 1%", 1.0), ("Top 5%", 5.0), ("Top 10%", 10.0)]:
        k = max(1, int(N * pct / 100.0))
        share = float(in_deg[order_in[:k]].sum()) / tot_cit * 100.0
        conc.append({"label": label, "pctNodes": pct, "articles": k, "citationShare": round(share, 1)})

    # Série anual 1980..2026
    yearly = []
    for y in range(1980, 2027):
        m = years == y
        cnt = int(m.sum())
        oa_p = round(float(oa[m].mean()) * 100.0, 1) if cnt else 0.0
        yearly.append({"year": y, "count": cnt, "oaPct": oa_p})
    peak_entry = max(yearly, key=lambda d: d["count"])

    eras = []
    for label, y0, y1 in [
        ("1950–1989", 1950, 1989), ("1990–1999", 1990, 1999),
        ("2000–2009", 2000, 2009), ("2010–2015", 2010, 2015),
        ("2016–2020", 2016, 2020), ("2021–2026", 2021, 2026),
    ]:
        m = (years >= y0) & (years <= y1)
        cnt = int(m.sum())
        eras.append({
            "label": label, "from": y0, "to": y1, "count": cnt,
            "pct": round(cnt / N * 100.0, 1),
            "oaPct": round(float(oa[m].mean()) * 100.0, 1) if cnt else 0.0,
        })

    # Idade das citações
    ys_e = years[es].astype(np.int32)
    yt_e = years[et].astype(np.int32)
    valid_age = (ys_e >= 1950) & (yt_e >= 1950) & (ys_e >= yt_e) & ((ys_e - yt_e) <= 80)
    age = ys_e[valid_age] - yt_e[valid_age]
    age_bins = np.bincount(np.minimum(age, 25), minlength=26)
    age_tot = max(1, int(age.size))
    cit_age_hist = [
        {"age": a, "label": "25+" if a == 25 else str(a), "pct": round(float(age_bins[a]) / age_tot * 100.0, 2)}
        for a in range(26)
    ]

    intra_comm_pct = round(float((comm[es] == comm[et]).mean()) * 100.0, 1)
    intra_topic_pct = round(float((topics[es] == topics[et]).mean()) * 100.0, 1)

    # Top 8 artigos mais citados
    top_papers = []
    for idx in order_in[:8]:
        i = int(idx)
        tid = int(topics[i])
        top_papers.append({
            "id": i,
            "title": title_of(nodes, sbytes, i),
            "inDeg": int(in_deg[i]),
            "outDeg": int(out_deg[i]),
            "year": int(years[i]),
            "oa": bool(oa[i]),
            "comm": int(comm[i]),
            "color": hex_pal[int(comm[i])],
            "topicId": tid,
            "topic": hdr["topics"][tid],
        })

    # Tópicos (>= 15k artigos)
    t_rows = []
    for tid in range(1, len(hdr["topics"])):
        cnt = int(hdr["topicCounts"][tid])
        if cnt < 15000:
            continue
        m = topics == tid
        my = years[m]
        my_v = my[(my >= 1950) & (my <= 2026)]
        t_rows.append({
            "topicId": tid,
            "name": hdr["topics"][tid],
            "count": cnt,
            "recentPct": round(float(((my >= 2020) & (my <= 2026)).mean()) * 100.0, 1),
            "oaPct": round(float(oa[m].mean()) * 100.0, 1),
            "medYear": int(np.median(my_v)) if my_v.size else 0,
        })

    topics_recent = sorted(t_rows, key=lambda r: r["recentPct"], reverse=True)[:6]
    topics_classical = sorted(t_rows, key=lambda r: r["medYear"])[:6]
    topics_oa_high = sorted(t_rows, key=lambda r: r["oaPct"], reverse=True)[:5]
    topics_oa_low = sorted(t_rows, key=lambda r: r["oaPct"])[:5]

    # Top 8 comunidades Louvain
    top_communities = []
    for c in comms_by_size[:8]:
        m = comm == c
        c_idx = np.where(m)[0]
        hub = int(c_idx[np.argmax(deg[c_idx])])
        tc = np.bincount(topics[m])
        dom_tid = int(np.argmax(tc))
        cy = years[m]
        cy_v = cy[(cy >= 1950) & (cy <= 2026)]
        top_communities.append({
            "comm": int(c),
            "color": hex_pal[c],
            "size": int(comm_counts[c]),
            "hubId": hub,
            "hubTitle": title_of(nodes, sbytes, hub),
            "domTopicId": dom_tid,
            "domTopic": hdr["topics"][dom_tid],
            "domTopicPct": round(float(tc[dom_tid]) / int(comm_counts[c]) * 100.0, 1),
            "medYear": int(np.median(cy_v)) if cy_v.size else 0,
            "oaPct": round(float(oa[m].mean()) * 100.0, 1),
        })

    # CSR direcionado (es -> et) e reverso (et -> es: citado -> citantes) para prof. 2 e pontes
    fwd_csr = coo_matrix((np.ones(E, dtype=np.int8), (es, et)), shape=(N, N)).tocsr()
    rev_csr = coo_matrix((np.ones(E, dtype=np.int8), (et, es)), shape=(N, N)).tocsr()

    def build_paper_ref(idx):
        i = int(idx)
        tid = int(topics[i])
        return {
            "id": i,
            "title": title_of(nodes, sbytes, i),
            "inDeg": int(in_deg[i]),
            "outDeg": int(out_deg[i]),
            "year": int(years[i]),
            "oa": bool(oa[i]),
            "comm": int(comm[i]),
            "color": hex_pal[int(comm[i])],
            "topicId": tid,
            "topic": hdr["topics"][tid],
        }

    generic_prefixes = (
        "lecture notes in computer science",
        "communications in computer and information science",
        "ceur workshop proceedings",
        "studies in computational intelligence",
    )

    # Influência em profundidade 2 (citantes dos citantes, excl. o próprio e citantes diretos)
    depth2_rows = []
    for idx in order_in[:80]:
        i = int(idx)
        if title_of(nodes, sbytes, i).lower().startswith(generic_prefixes):
            continue
        c1 = rev_csr.indices[rev_csr.indptr[i]:rev_csr.indptr[i + 1]]
        big_citers = int((in_deg[c1] >= 100).sum()) if c1.size else 0
        starts = rev_csr.indptr[c1]
        ends = rev_csr.indptr[c1 + 1]
        lens = ends - starts
        if lens.sum() > 0:
            chunks = [rev_csr.indices[s:e] for s, e in zip(starts, ends) if e > s]
            c2_all = np.unique(np.concatenate(chunks))
            mask2 = (c2_all != i) & (~np.isin(c2_all, c1))
            d2 = int(mask2.sum())
        else:
            d2 = 0
        d1 = int(c1.size)
        row = build_paper_ref(i)
        row.update({
            "d1": d1,
            "d2": d2,
            "total12": d1 + d2,
            "bigCiters": big_citers,
            "amp": round(d2 / max(1, d1), 1),
        })
        depth2_rows.append(row)
    depth2_rows.sort(key=lambda r: r["d2"], reverse=True)
    top_depth2 = depth2_rows[:6]
    top_amp = max(depth2_rows[:12], key=lambda r: r["amp"])

    # Pontes entre tópicos distintos (excluindo atas genéricas)
    order_deg = np.argsort(deg)[::-1]
    bridge_rows = []
    for idx in order_deg[:250]:
        i = int(idx)
        tid = int(topics[i])
        if tid == 0:
            continue
        t_low = title_of(nodes, sbytes, i).lower()
        if t_low.startswith(generic_prefixes):
            continue
        n_in = rev_csr.indices[rev_csr.indptr[i]:rev_csr.indptr[i + 1]]
        n_out = fwd_csr.indices[fwd_csr.indptr[i]:fwd_csr.indptr[i + 1]]
        nbrs = np.unique(np.concatenate([n_in, n_out]))
        nbr_t = topics[nbrs]
        nbr_t = nbr_t[nbr_t > 0]
        if not nbr_t.size:
            continue
        distinct_t = int(np.unique(nbr_t).size)
        cross_edges = int((nbr_t != tid).sum())
        cross_pct = round(cross_edges / nbr_t.size * 100.0, 1)
        row = build_paper_ref(i)
        row.update({
            "distinctTopics": distinct_t,
            "crossEdges": cross_edges,
            "crossPct": cross_pct,
            "deg": int(deg[i]),
        })
        bridge_rows.append(row)
    bridge_rows.sort(key=lambda r: (r["distinctTopics"], r["crossEdges"]), reverse=True)
    top_bridges = bridge_rows[:6]

    # Marco #1 por época
    top_by_era = []
    for era_label, y0, y1 in [
        ("≤ 1979", 1950, 1979), ("1980–1989", 1980, 1989), ("1990–1999", 1990, 1999),
        ("2000–2009", 2000, 2009), ("2010–2015", 2010, 2015), ("2016–2020", 2016, 2020),
        ("2021–2026", 2021, 2026),
    ]:
        m = (years >= y0) & (years <= y1)
        cands = np.where(m)[0]
        if not cands.size:
            continue
        best = int(cands[np.argmax(in_deg[cands])])
        row = build_paper_ref(best)
        row.update({"era": era_label, "from": y0, "to": y1})
        top_by_era.append(row)

    # Marco #1 em 8 grandes áreas do corpus
    area_specs = [
        ("Cloud Computing", "Cloud Computing"),
        ("Segurança de Redes", "Network Security"),
        ("Computação Quântica", "Quantum Computing"),
        ("Blockchain", "Blockchain"),
        ("Metaheurísticas", "Metaheuristic Optimization"),
        ("Eng. de Software", "Software Engineering"),
        ("Robótica", "Robotics and Sensor-Based Localization"),
        ("Imagem Médica", "Medical Image Segmentation"),
    ]
    top_by_area = []
    for area_label, needle in area_specs:
        needle_l = needle.lower()
        matches = [tid for tid in range(1, len(hdr["topics"])) if needle_l in hdr["topics"][tid].lower()]
        if not matches:
            continue
        best_tid = max(matches, key=lambda tid: hdr["topicCounts"][tid])
        cands = np.where(topics == best_tid)[0]
        if not cands.size:
            continue
        best_id = int(cands[np.argmax(in_deg[cands])])
        row = build_paper_ref(best_id)
        row.update({"area": area_label, "topicSize": int(hdr["topicCounts"][best_tid])})
        top_by_area.append(row)

    # IDs verificados para os presets
    def find_topic_id(name):
        return hdr["topics"].index(name) if name in hdr["topics"] else 0

    shannon_id = 2 if "Mathematical Theory of Communication" in title_of(nodes, sbytes, 2) else int(order_in[0])
    for cand in range(N):
        if title_of(nodes, sbytes, cand).lower() == "a mathematical theory of communication":
            shannon_id = cand
            break

    presets = [
        {
            "id": "overview",
            "title": "Mapa completo",
            "tag": "5,60M artigos",
            "metric": "20.563 polos Louvain",
            "action": {"type": "overview"},
        },
        {
            "id": "recent",
            "title": "Onda recente (2016–2026)",
            "tag": "46,3% do corpus",
            "metric": "72,2% Open Access em 2021+",
            "action": {"type": "yearRange", "from": 2016, "to": int(hdr["maxYear"])},
        },
        {
            "id": "classics",
            "title": "Fundações clássicas (≤ 2000)",
            "tag": "Raízes históricas",
            "metric": "Cânone pré-2000",
            "action": {"type": "yearRange", "from": int(hdr["minYear"]), "to": 2000, "minCit": 20},
        },
        {
            "id": "quantum_oa",
            "title": "Computação Quântica · OA",
            "tag": "75,4% Open Access",
            "metric": "Maior taxa OA do corpus",
            "action": {"type": "topic", "topicId": find_topic_id("Quantum Computing Algorithms and Architecture"), "oa": "oa"},
        },
        {
            "id": "alexnet_net",
            "title": "Rede local: AlexNet",
            "tag": "36.136 citações",
            "metric": "Vizinhança interativa",
            "action": {"type": "net", "nodeId": int(order_in[0])},
        },
        {
            "id": "shannon_path",
            "title": "Rota: Shannon (1948) → Faster R-CNN",
            "tag": "Menor caminho",
            "metric": "Teoria da Informação → Visão",
            "action": {"type": "path", "fromId": shannon_id, "toId": int(order_in[1]), "directed": False},
        },
    ]

    summary = {
        "n": int(N),
        "e": int(E),
        "connected": int((deg > 0).sum()),
        "connectedPct": round(float((deg > 0).mean()) * 100.0, 1),
        "giant": giant_size,
        "giantPct": round(giant_size / N * 100.0, 1),
        "oaCount": int(oa.sum()),
        "oaPct": round(float(oa.mean()) * 100.0, 1),
        "englishPct": round(float((langs == 1).mean()) * 100.0, 1),
        "topicCount": len(hdr["topics"]) - 1,
        "commCount": int(np.unique(comm).size),
        "majorCommCount": int(major_comms),
        "intraCommPct": intra_comm_pct,
        "intraTopicPct": intra_topic_pct,
        "minYear": int(hdr["minYear"]),
        "maxYear": int(hdr["maxYear"]),
        "peakYear": peak_entry["year"],
        "peakYearCount": peak_entry["count"],
        "last10yPct": round(float(((years >= 2016) & (years <= 2026)).mean()) * 100.0, 1),
        "last5yPct": round(float(((years >= 2021) & (years <= 2026)).mean()) * 100.0, 1),
        "medianCitAge": int(np.median(age)),
        "citAgeLe5Pct": round(float((age <= 5).mean()) * 100.0, 1),
        "citAgeLe10Pct": round(float((age <= 10).mean()) * 100.0, 1),
        "citAgeGe20Pct": round(float((age >= 20).mean()) * 100.0, 1),
        "citedAtLeastOncePct": round(float((in_deg >= 1).mean()) * 100.0, 1),
        "citedGe100": int((in_deg >= 100).sum()),
        "citedGe1000": int((in_deg >= 1000).sum()),
    }

    out = {
        "summary": summary,
        "concentration": conc,
        "yearly": yearly,
        "eras": eras,
        "citAgeHist": cit_age_hist,
        "topPapers": top_papers,
        "topicsRecent": topics_recent,
        "topicsClassical": topics_classical,
        "topicsOAHigh": topics_oa_high,
        "topicsOALow": topics_oa_low,
        "topCommunities": top_communities,
        "topDepth2": top_depth2,
        "topAmp": top_amp,
        "topBridges": top_bridges,
        "topByEra": top_by_era,
        "topByArea": top_by_area,
        "presets": presets,
    }

    out_path = os.path.join(DIR, "insights.json")
    with open(out_path, "w", encoding="utf-8") as f:
        json.dump(out, f, ensure_ascii=False, separators=(",", ":"))
    print("Saved %s (%.1f KB) in %.1fs." % (out_path, os.path.getsize(out_path) / 1024.0, time.time() - t0))


if __name__ == "__main__":
    main()
