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


def exportGraphToBinary():
    mongo = MongoDB(DB)
    col = mongo.db[MONGO_WORKS_TABLE]
    idToNode, topicToComm, rng = {}, {}, random.Random(42)

    print("Fetching works from MongoDB...")
    stringOffset = 0
    with (
        open("nodes.bin", "wb") as fNodes,
        open("strings.bin", "wb") as fStrings,
        open("dois.bin", "wb") as fDois,
        col.find({}, {"_id": 0, "id": 1, "title": 1, "doi": 1, "primary_topic": 1, "referenced_works": 1}, no_cursor_timeout=True) as cursor,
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
            stringOffset += len(title)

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


if __name__ == "__main__":
    if len(sys.argv) >= 2 and sys.argv[1] == "--dois-only":
        targetDir = sys.argv[2] if len(sys.argv) >= 3 else "frontend"
        exportDoisOnly(targetDir)
    else:
        exportGraphToBinary()
