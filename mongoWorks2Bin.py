import random
import struct
from Mongo import MongoDB, MONGO_WORKS_TABLE

DB = "ArticleCrawler"


def shortId(v):
    return str(v).rsplit("/", 1)[-1].strip()


def exportGraphToBinary():
    mongo = MongoDB(DB)
    col = mongo.db[MONGO_WORKS_TABLE]
    idToNode, topicToComm, rng = {}, {}, random.Random(42)

    print("Fetching works from MongoDB...")
    stringOffset = 0
    with (
        open("nodes.bin", "wb") as fNodes,
        open("strings.bin", "wb") as fStrings,
        col.find({}, {"_id": 0, "id": 1, "title": 1, "primary_topic": 1, "referenced_works": 1}, no_cursor_timeout=True) as cursor,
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

            title = ((doc.get("title") or "").strip() or wid).encode("utf-8")[:65535].decode("utf-8", "ignore").encode("utf-8")
            fNodes.write(struct.pack("<I f f I I I H",
                nodeId, rng.random() * 1000, rng.random() * 1000, deg, commId, stringOffset, len(title)
            ))
            fStrings.write(title)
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


if __name__ == "__main__":
    exportGraphToBinary()
