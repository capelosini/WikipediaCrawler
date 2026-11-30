#!/usr/bin/env python3
"""Servidor HTTP/1.1 multithread com pré-compressão gzip para o visualizador."""
import argparse
from concurrent.futures import ThreadPoolExecutor
from functools import partial
import gzip
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
import ipaddress
import os
import re
import shutil
import socket
import subprocess
import time

BIN_FILES = ("nodes.bin", "edges.bin", "strings.bin", "dois.bin", "meta.bin")
TEXT_EXTS = (".html", ".js", ".css", ".svg", ".json", ".md")
CHUNK_SIZE = 1024 * 1024


def _compress_one(raw_path, level):
    gz_path = raw_path + ".gz"
    tmp_path = gz_path + ".tmp"
    t0 = time.time()
    try:
        with open(raw_path, "rb") as src, gzip.open(tmp_path, "wb", compresslevel=level) as dst:
            shutil.copyfileobj(src, dst, CHUNK_SIZE)
        os.replace(tmp_path, gz_path)
    except Exception:
        if os.path.exists(tmp_path):
            os.remove(tmp_path)
        raise
    raw_sz = os.path.getsize(raw_path)
    gz_sz = os.path.getsize(gz_path)
    pct = (1.0 - gz_sz / raw_sz) * 100.0 if raw_sz else 0.0
    print("  [gz] %-12s %.1f MB -> %.1f MB (-%.1f%%) em %.1fs" % (
        os.path.basename(raw_path), raw_sz / 1e6, gz_sz / 1e6, pct, time.time() - t0
    ))


def ensure_compressed(directory, level=6):
    """Gera ou atualiza arquivos .bin.gz em paralelo quando ausentes ou desatualizados."""
    tasks = []
    present = []
    for name in BIN_FILES:
        raw_path = os.path.join(directory, name)
        if not os.path.isfile(raw_path):
            continue
        present.append(raw_path)
        gz_path = raw_path + ".gz"
        if not os.path.isfile(gz_path) or os.stat(gz_path).st_mtime_ns < os.stat(raw_path).st_mtime_ns:
            tasks.append(raw_path)

    if tasks:
        print("Pré-comprimindo %d binário(s) em %s (gzip nível %d)..." % (len(tasks), directory, level))
        t0 = time.time()
        with ThreadPoolExecutor(max_workers=min(4, len(tasks))) as pool:
            list(pool.map(lambda p: _compress_one(p, level), tasks))
        print("Compressão concluída em %.1fs." % (time.time() - t0))

    if present:
        raw_tot = sum(os.path.getsize(p) for p in present)
        gz_tot = sum(os.path.getsize(p + ".gz") for p in present if os.path.isfile(p + ".gz"))
        if gz_tot:
            print("Binários prontos: %.1f MB brutos -> %.1f MB em gzip (-%.1f%%)." % (
                raw_tot / 1e6, gz_tot / 1e6, (1.0 - gz_tot / raw_tot) * 100.0
            ))


VIRTUAL_ADAPTER_RE = re.compile(
    r"vethernet|wsl|hyper-v|virtual|vmware|vbox|docker|loopback|teredo|pseudo|warp",
    re.IGNORECASE,
)
VPN_ADAPTER_RE = re.compile(
    r"radmin|tailscale|zerotier|wireguard|openvpn|hamachi|vpn|tunnel",
    re.IGNORECASE,
)
IPV4_RE = re.compile(r"\b(\d{1,3}(?:\.\d{1,3}){3})\b")


def _is_usable_ipv4(ip):
    try:
        addr = ipaddress.IPv4Address(ip)
        return not (addr.is_loopback or addr.is_link_local or addr.is_multicast or addr.is_unspecified)
    except ValueError:
        return False


def get_lan_ips():
    """Retorna lista de (nome_adaptador, ip, is_vpn) priorizando a interface física da LAN."""
    if os.name == "nt":
        try:
            out = subprocess.check_output(
                ["ipconfig"], stderr=subprocess.DEVNULL, text=True, encoding="oem", errors="ignore"
            )
            adapters = []
            cur_name = None
            cur_ips = []
            cur_has_gw = False
            for line in out.splitlines():
                if line and not line[0].isspace() and line.rstrip().endswith(":"):
                    if cur_name and cur_ips:
                        adapters.append((cur_name, cur_ips, cur_has_gw))
                    cur_name = line.rstrip().rstrip(":")
                    cur_ips = []
                    cur_has_gw = False
                    continue
                if not cur_name or ":" not in line:
                    continue
                label, val = line.split(":", 1)
                low_label = label.lower()
                if "ipv4" in low_label or "ip address" in low_label:
                    m = IPV4_RE.search(val)
                    if m and _is_usable_ipv4(m.group(1)):
                        cur_ips.append(m.group(1))
                elif "gateway" in low_label:
                    m = IPV4_RE.search(val)
                    if m and _is_usable_ipv4(m.group(1)):
                        cur_has_gw = True
            if cur_name and cur_ips:
                adapters.append((cur_name, cur_ips, cur_has_gw))

            ranked = []
            for name, ips, has_gw in adapters:
                if VIRTUAL_ADAPTER_RE.search(name):
                    continue
                is_vpn = bool(VPN_ADAPTER_RE.search(name))
                for ip in ips:
                    is_priv = ipaddress.IPv4Address(ip).is_private
                    # Prioridade: LAN física com gateway > LAN física privada > VPN/outros
                    score = (0 if not is_vpn else 2) + (0 if has_gw else 1) + (0 if is_priv else 1)
                    ranked.append((score, name, ip, is_vpn))
            if ranked:
                ranked.sort(key=lambda x: x[0])
                return [(name, ip, is_vpn) for _, name, ip, is_vpn in ranked]
        except Exception:
            pass

    results = []
    seen = set()
    try:
        with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as s:
            s.connect(("8.8.8.8", 80))
            ip = s.getsockname()[0]
            if _is_usable_ipv4(ip):
                seen.add(ip)
                results.append(("Rede", ip, False))
    except OSError:
        pass
    try:
        for ai in socket.getaddrinfo(socket.gethostname(), None, socket.AF_INET):
            ip = ai[4][0]
            if ip not in seen and _is_usable_ipv4(ip):
                seen.add(ip)
                results.append(("Host", ip, False))
    except OSError:
        pass
    return results


def get_lan_ip():
    ips = get_lan_ips()
    return ips[0][1] if ips else None


class FastStaticHandler(SimpleHTTPRequestHandler):
    """Serve arquivos estáticos em HTTP/1.1 com gzip pré-comprimido, ETag e buffer de 1 MB."""

    protocol_version = "HTTP/1.1"

    def setup(self):
        try:
            self.connection.setsockopt(socket.IPPROTO_TCP, socket.TCP_NODELAY, 1)
        except (OSError, AttributeError):
            pass
        super().setup()

    def do_GET(self):
        self._serve(send_body=True)

    def do_HEAD(self):
        self._serve(send_body=False)

    def _send_304(self, etag):
        self.send_response(304)
        self.send_header("ETag", etag)
        self.send_header("Cache-Control", "public, no-cache")
        self.send_header("Vary", "Accept-Encoding")
        self.send_header("Content-Length", "0")
        self.end_headers()

    def _stream_file(self, file_path):
        try:
            with open(file_path, "rb") as f:
                while True:
                    buf = f.read(CHUNK_SIZE)
                    if not buf:
                        break
                    self.wfile.write(buf)
        except (BrokenPipeError, ConnectionResetError, ConnectionAbortedError):
            pass

    def _serve(self, send_body):
        path = self.translate_path(self.path)
        if os.path.isdir(path):
            for idx in ("index.html", "index.htm"):
                cand = os.path.join(path, idx)
                if os.path.isfile(cand):
                    path = cand
                    break
            else:
                if send_body:
                    return super().do_GET()
                return super().do_HEAD()

        if not os.path.isfile(path):
            self.send_error(404, "File not found")
            return

        raw_st = os.stat(path)
        raw_size = raw_st.st_size
        accept_enc = (self.headers.get("Accept-Encoding") or "").lower()
        accepts_gzip = "gzip" in accept_enc
        ctype = self.guess_type(path)
        inm = (self.headers.get("If-None-Match") or "").strip()

        gz_path = path + ".gz"
        has_gz = os.path.isfile(gz_path) and os.stat(gz_path).st_mtime_ns >= raw_st.st_mtime_ns
        is_text = path.lower().endswith(TEXT_EXTS) and raw_size <= 8 * 1024 * 1024

        if accepts_gzip and has_gz:
            etag = f'"{raw_st.st_mtime_ns}-{raw_size}-gz"'
            if inm == etag:
                return self._send_304(etag)
            gz_size = os.path.getsize(gz_path)
            self.send_response(200)
            self.send_header("Content-Type", ctype)
            self.send_header("Content-Encoding", "gzip")
            self.send_header("Vary", "Accept-Encoding")
            self.send_header("Content-Length", str(gz_size))
            self.send_header("X-Raw-Length", str(raw_size))
            self.send_header("ETag", etag)
            self.send_header("Cache-Control", "public, no-cache")
            self.send_header("Last-Modified", self.date_time_string(raw_st.st_mtime))
            self.end_headers()
            if send_body:
                self._stream_file(gz_path)
            return

        if accepts_gzip and is_text:
            etag = f'"{raw_st.st_mtime_ns}-{raw_size}-gz"'
            if inm == etag:
                return self._send_304(etag)
            with open(path, "rb") as f:
                gz_data = gzip.compress(f.read(), compresslevel=6)
            self.send_response(200)
            self.send_header("Content-Type", ctype)
            self.send_header("Content-Encoding", "gzip")
            self.send_header("Vary", "Accept-Encoding")
            self.send_header("Content-Length", str(len(gz_data)))
            self.send_header("X-Raw-Length", str(raw_size))
            self.send_header("ETag", etag)
            self.send_header("Cache-Control", "public, no-cache")
            self.send_header("Last-Modified", self.date_time_string(raw_st.st_mtime))
            self.end_headers()
            if send_body:
                try:
                    self.wfile.write(gz_data)
                except (BrokenPipeError, ConnectionResetError, ConnectionAbortedError):
                    pass
            return

        etag = f'"{raw_st.st_mtime_ns}-{raw_size}"'
        if inm == etag:
            return self._send_304(etag)
        self.send_response(200)
        self.send_header("Content-Type", ctype)
        self.send_header("Vary", "Accept-Encoding")
        self.send_header("Content-Length", str(raw_size))
        self.send_header("X-Raw-Length", str(raw_size))
        self.send_header("ETag", etag)
        self.send_header("Cache-Control", "public, no-cache")
        self.send_header("Last-Modified", self.date_time_string(raw_st.st_mtime))
        self.end_headers()
        if send_body:
            self._stream_file(path)


class ReusableThreadingHTTPServer(ThreadingHTTPServer):
    daemon_threads = True
    allow_reuse_address = True

    def handle_error(self, request, client_address):
        import sys
        _, exc, _ = sys.exc_info()
        if isinstance(exc, (BrokenPipeError, ConnectionResetError, ConnectionAbortedError)):
            return
        super().handle_error(request, client_address)


def main():
    parser = argparse.ArgumentParser(description="Servidor HTTP/1.1 com pré-compressão gzip para o grafo.")
    parser.add_argument("--host", default="0.0.0.0", help="Endereço de escuta (padrão: 0.0.0.0)")
    parser.add_argument("--port", type=int, default=8000, help="Porta TCP (padrão: 8000)")
    parser.add_argument("--dir", default="frontend", help="Diretório estático (padrão: frontend)")
    parser.add_argument("--compress-only", action="store_true", help="Apenas gera/atualiza os .bin.gz e encerra")
    args = parser.parse_args()

    directory = os.path.abspath(args.dir)
    ensure_compressed(directory)
    if args.compress_only:
        return

    handler = partial(FastStaticHandler, directory=directory)
    server = ReusableThreadingHTTPServer((args.host, args.port), handler)
    lan_ips = get_lan_ips()
    print("\nServidor ativo:")
    print("  Local: http://localhost:%d/" % args.port)
    for idx, (iface, ip, is_vpn) in enumerate(lan_ips):
        tag = "Rede" if idx == 0 and not is_vpn else ("VPN" if is_vpn else "Outro")
        print("  %-6s http://%s:%d/  (%s)" % (tag + ":", ip, args.port, iface))
    print("Pressione Ctrl+C para encerrar.\n")
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("\nEncerrando servidor.")
        server.server_close()


if __name__ == "__main__":
    main()
