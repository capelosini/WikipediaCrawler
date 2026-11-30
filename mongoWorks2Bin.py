from array import array
import json
import os
import random
import re
import struct
import sys
import numpy as np
from Mongo import MongoDB, MONGO_WORKS_TABLE

DB = "ArticleCrawler"
DOI_PREFIX_RE = re.compile(r"^(?:https?://(?:dx\.)?doi\.org/|doi:)+", re.IGNORECASE)
NODE_DT = np.dtype([
    ("id", "<u4"), ("x", "<f4"), ("y", "<f4"),
    ("deg", "<u4"), ("comm", "<u4"), ("off", "<u4"), ("len", "<u2"),
])


def shortId(v):
    return str(v).rsplit("/", 1)[-1].strip()


def cleanDoi(v):
    if not v:
        return ""
    s = DOI_PREFIX_RE.sub("", str(v).strip()).strip().lower()
    return s.replace("\r", "").replace("\n", "")


def encodeTitle(doc, wid):
    return ((doc.get("title") or "").strip() or wid).encode("utf-8")[:65535].decode("utf-8", "ignore").encode("utf-8")


class _MetaCollector:
    def __init__(self):
        self.years = array("H")
        self.topicIds = array("H")
        self.flags = bytearray()
        self.langRawIds = array("H")
        self.topicToId = {"": 0}
        self.topicNames = [""]
        self.topicCounts = [0]
        self.langToId = {"": 0}
        self.langNames = [""]
        self.langCounts = [0]

    def add(self, doc):
        y = doc.get("publication_year")
        self.years.append(y if isinstance(y, int) and 1800 <= y <= 2030 else 0)

        t_name = (doc.get("primary_topic") or "").strip()
        tid = self.topicToId.get(t_name)
        if tid is None:
            tid = len(self.topicNames)
            self.topicToId[t_name] = tid
            self.topicNames.append(t_name)
            self.topicCounts.append(0)
        self.topicCounts[tid] += 1
        self.topicIds.append(tid)

        self.flags.append(1 if doc.get("is_oa") else 0)

        l_name = (doc.get("language") or "").strip().lower()
        lid = self.langToId.get(l_name)
        if lid is None:
            lid = len(self.langNames)
            self.langToId[l_name] = lid
            self.langNames.append(l_name)
            self.langCounts.append(0)
        self.langCounts[lid] += 1
        self.langRawIds.append(lid)


def _writeMetaBin(outPath, collector):
    N = len(collector.years)
    years_arr = np.frombuffer(collector.years, dtype=np.uint16)
    topics_raw = np.frombuffer(collector.topicIds, dtype=np.uint16)
    flags_arr = np.frombuffer(collector.flags, dtype=np.uint8)
    langs_raw = np.frombuffer(collector.langRawIds, dtype=np.uint16)

    valid_y = years_arr[years_arr > 0]
    minYear = int(valid_y.min()) if valid_y.size else 0
    maxYear = int(valid_y.max()) if valid_y.size else 0

    topic_order = sorted(range(1, len(collector.topicNames)), key=lambda k: collector.topicCounts[k], reverse=True)
    topic_remap = np.zeros(len(collector.topicNames), dtype=np.uint16)
    sorted_topics = [""]
    sorted_topic_counts = [0]
    for new_id, old_id in enumerate(topic_order, start=1):
        topic_remap[old_id] = new_id
        sorted_topics.append(collector.topicNames[old_id])
        sorted_topic_counts.append(int(collector.topicCounts[old_id]))
    topics_out = topic_remap[topics_raw]

    lang_order = sorted(range(1, len(collector.langNames)), key=lambda k: collector.langCounts[k], reverse=True)[:254]
    lang_remap = np.zeros(len(collector.langNames), dtype=np.uint8)
    sorted_langs = [""]
    sorted_lang_counts = [0]
    for new_id, old_id in enumerate(lang_order, start=1):
        lang_remap[old_id] = new_id
        sorted_langs.append(collector.langNames[old_id])
        sorted_lang_counts.append(int(collector.langCounts[old_id]))
    langs_out = lang_remap[langs_raw]

    hdr_obj = {
        "n": int(N),
        "minYear": minYear,
        "maxYear": maxYear,
        "topics": sorted_topics,
        "topicCounts": sorted_topic_counts,
        "langs": sorted_langs,
        "langCounts": sorted_lang_counts,
    }
    hdr_bytes = json.dumps(hdr_obj, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
    pad = (-len(hdr_bytes)) % 4
    if pad:
        hdr_bytes += b" " * pad

    tmpPath = outPath + ".tmp"
    try:
        with open(tmpPath, "wb") as f:
            f.write(struct.pack("<I", len(hdr_bytes)))
            f.write(hdr_bytes)
            f.write(years_arr.astype("<u2", copy=False).tobytes())
            f.write(topics_out.astype("<u2", copy=False).tobytes())
            f.write(flags_arr.astype(np.uint8, copy=False).tobytes())
            f.write(langs_out.astype(np.uint8, copy=False).tobytes())
        os.replace(tmpPath, outPath)
    except Exception:
        if os.path.exists(tmpPath):
            os.remove(tmpPath)
        raise

    print(
        f"Meta export complete! N={N:,}, years={minYear}..{maxYear}, "
        f"topics={len(sorted_topics) - 1}, langs={len(sorted_langs) - 1} -> {outPath}"
    )


def exportGraphToBinary():
    mongo = MongoDB(DB)
    col = mongo.db[MONGO_WORKS_TABLE]
    idToNode, topicToComm, rng = {}, {}, random.Random(42)
    collector = _MetaCollector()

    print("Fetching works from MongoDB...")
    stringOffset = 0
    proj = {
        "_id": 0, "id": 1, "title": 1, "doi": 1, "primary_topic": 1,
        "referenced_works": 1, "publication_year": 1, "is_oa": 1, "language": 1,
    }
    with (
        open("nodes.bin", "wb") as fNodes,
        open("strings.bin", "wb") as fStrings,
        open("dois.bin", "wb") as fDois,
        col.find({}, proj, no_cursor_timeout=True) as cursor,
    ):
        for doc in cursor:
            wid = shortId(doc["id"]) if doc.get("id") else ""
            if not wid or wid in idToNode:
                continue

            nodeId = len(idToNode)
            idToNode[wid] = nodeId
            topic = doc.get("primary_topic")
            commId = topicToComm.setdefault(topic, len(topicToComm) + 1) if topic else 0
            deg = len(doc.get("referenced_works") or ())

            title = encodeTitle(doc, wid)
            fNodes.write(struct.pack("<I f f I I I H",
                nodeId, rng.random() * 1000, rng.random() * 1000, deg, commId, stringOffset, len(title)
            ))
            fStrings.write(title)
            fDois.write((cleanDoi(doc.get("doi")) + "\n").encode("utf-8"))
            collector.add(doc)
            stringOffset += len(title)

    _writeMetaBin("meta.bin", collector)

    print("Streaming citations from MongoDB directly to edges.bin...")
    edgeCount = 0
    with (
        open("edges.bin", "wb") as fEdges,
        col.find({}, {"_id": 0, "id": 1, "referenced_works": 1}, no_cursor_timeout=True) as cursor,
    ):
        for doc in cursor:
            src = idToNode.get(shortId(doc["id"])) if doc.get("id") else None
            if src is None:
                continue
            for ref in doc.get("referenced_works") or ():
                dst = idToNode.get(shortId(ref)) if ref else None
                if dst is not None and dst != src:
                    fEdges.write(struct.pack("<I I", src, dst))
                    edgeCount += 1
                    if edgeCount % 500000 == 0:
                        print(f"Written {edgeCount:,} edges...")

    mongo.client.close()
    print(f"Export complete! {len(idToNode):,} nodes and {edgeCount:,} edges written.")


def exportDoisOnly(outDir="frontend"):
    nodesPath = os.path.join(outDir, "nodes.bin")
    stringsPath = os.path.join(outDir, "strings.bin")
    doisPath = os.path.join(outDir, "dois.bin")
    tmpPath = os.path.join(outDir, "dois.bin.tmp")

    nodes = np.memmap(nodesPath, dtype=NODE_DT, mode="r")
    N = nodes.size
    with open(stringsPath, "rb") as fStr:
        stringsBytes = fStr.read()

    mongo = MongoDB(DB)
    col = mongo.db[MONGO_WORKS_TABLE]
    seen = set()
    idx = 0
    withDoi = 0

    print(f"Exporting DOIs for {N:,} nodes in {outDir}...")
    try:
        with (
            open(tmpPath, "wb") as fDois,
            col.find({}, {"_id": 0, "id": 1, "title": 1, "doi": 1}, no_cursor_timeout=True) as cursor,
        ):
            for doc in cursor:
                wid = shortId(doc["id"]) if doc.get("id") else ""
                if not wid or wid in seen:
                    continue
                seen.add(wid)
                if idx >= N:
                    raise RuntimeError(f"MongoDB tem mais registros unicos que {nodesPath} ({N}).")

                title = encodeTitle(doc, wid)
                off = int(nodes["off"][idx])
                tlen = int(nodes["len"][idx])
                if stringsBytes[off:off + tlen] != title:
                    raise RuntimeError(f"Divergencia de titulo no indice {idx} (wid={wid}).")

                doi = cleanDoi(doc.get("doi"))
                if doi:
                    withDoi += 1
                fDois.write((doi + "\n").encode("utf-8"))
                idx += 1
                if idx % 1000000 == 0:
                    print(f"Validated and wrote {idx:,}/{N:,} DOIs...")

        if idx != N:
            raise RuntimeError(f"Contagem divergente: MongoDB={idx:,} vs {nodesPath}={N:,}.")
        os.replace(tmpPath, doisPath)
    except Exception:
        if os.path.exists(tmpPath):
            os.remove(tmpPath)
        raise
    finally:
        mongo.client.close()

    print(f"DOI export complete! {idx:,} lines written ({withDoi:,} with DOI) to {doisPath}.")


def exportMetaOnly(outDir="frontend"):
    nodesPath = os.path.join(outDir, "nodes.bin")
    stringsPath = os.path.join(outDir, "strings.bin")
    metaPath = os.path.join(outDir, "meta.bin")

    nodes = np.memmap(nodesPath, dtype=NODE_DT, mode="r")
    N = nodes.size
    with open(stringsPath, "rb") as fStr:
        stringsBytes = fStr.read()

    mongo = MongoDB(DB)
    col = mongo.db[MONGO_WORKS_TABLE]
    seen = set()
    idx = 0
    collector = _MetaCollector()
    proj = {"_id": 0, "id": 1, "title": 1, "publication_year": 1, "primary_topic": 1, "is_oa": 1, "language": 1}

    print(f"Exporting metadata for {N:,} nodes in {outDir}...")
    try:
        with col.find({}, proj, no_cursor_timeout=True) as cursor:
            for doc in cursor:
                wid = shortId(doc["id"]) if doc.get("id") else ""
                if not wid or wid in seen:
                    continue
                seen.add(wid)
                if idx >= N:
                    raise RuntimeError(f"MongoDB tem mais registros unicos que {nodesPath} ({N}).")

                title = encodeTitle(doc, wid)
                off = int(nodes["off"][idx])
                tlen = int(nodes["len"][idx])
                if stringsBytes[off:off + tlen] != title:
                    raise RuntimeError(f"Divergencia de titulo no indice {idx} (wid={wid}).")

                collector.add(doc)
                idx += 1
                if idx % 1000000 == 0:
                    print(f"Validated and collected {idx:,}/{N:,} metadata records...")

        if idx != N:
            raise RuntimeError(f"Contagem divergente: MongoDB={idx:,} vs {nodesPath}={N:,}.")
    finally:
        mongo.client.close()

    _writeMetaBin(metaPath, collector)


if __name__ == "__main__":
    if len(sys.argv) >= 2 and sys.argv[1] == "--dois-only":
        targetDir = sys.argv[2] if len(sys.argv) >= 3 else "frontend"
        exportDoisOnly(targetDir)
    elif len(sys.argv) >= 2 and sys.argv[1] == "--meta-only":
        targetDir = sys.argv[2] if len(sys.argv) >= 3 else "frontend"
        exportMetaOnly(targetDir)
    else:
        exportGraphToBinary()
