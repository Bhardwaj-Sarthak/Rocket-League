"""Loopback-only service for Movement v1.2."""

import argparse
from collections import OrderedDict
from functools import lru_cache
from hashlib import sha256
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
from pathlib import Path
from tempfile import TemporaryDirectory
import threading
from urllib.parse import parse_qs, urlsplit

import subtr_actor

from replay_adapter import decode_replay, replay_details


ROOT = Path(__file__).resolve().parent
WEB = ROOT / "web"
SAMPLE_DIRECTORY = ROOT / "data" / "samples"
HOST = "127.0.0.1"
PORT = 8765
MAX_UPLOAD_BYTES = 64 * 1024 * 1024
ASSETS = {
    "/": ("Movement_v1_2.html", "text/html; charset=utf-8"),
    "/Movement_v1_2.html": ("Movement_v1_2.html", "text/html; charset=utf-8"),
    "/movement.js": ("movement.js", "text/javascript; charset=utf-8"),
    "/heatmap.mjs": ("heatmap.mjs", "text/javascript; charset=utf-8"),
    "/match-events.mjs": ("match-events.mjs", "text/javascript; charset=utf-8"),
    "/event-console.mjs": ("event-console.mjs", "text/javascript; charset=utf-8"),
    "/movement.css": ("movement.css", "text/css; charset=utf-8"),
}


def pick_folder(current):
    from tkinter import Tk, filedialog

    demos = Path.home() / "Documents" / "My Games" / "Rocket League" / "TAGame" / "Demos"
    initial = current or (demos if demos.is_dir() else Path.home())
    root = Tk()
    try:
        root.withdraw()
        root.attributes("-topmost", True)
        return filedialog.askdirectory(parent=root, initialdir=str(initial),
                                       title="Choose a Rocket League replay folder", mustexist=True)
    finally:
        root.destroy()


def replay_path(folder, filename):
    leaf = Path(filename)
    if leaf.name != filename or leaf.suffix.lower() != ".replay" or ":" in filename:
        raise ValueError("Select a .replay file from the current folder.")
    path = folder / leaf
    if path.resolve(strict=True) != path or not path.is_file():
        raise ValueError("Select a regular .replay file directly in the current folder.")
    return path


def fingerprint(path):
    stat = path.stat()
    return path, stat.st_size, stat.st_mtime_ns


@lru_cache(maxsize=1024)
def read_listing_metadata(path, size, mtime_ns):
    try:
        return replay_details(subtr_actor.get_replay_meta(str(path))["replay_meta"])
    except Exception:
        # The binding raises the base Exception type for invalid replay data.
        return None


@lru_cache(maxsize=4)
def analyze(path, size, mtime_ns):
    replay = decode_replay(path)
    if fingerprint(path) != (path, size, mtime_ns):
        raise ValueError("The replay changed during analysis. Refresh the folder and try again.")
    return replay


def replay_files(folder, *, sample=False):
    if folder is None or (sample and not folder.is_dir()):
        return []
    files = []
    for entry in folder.iterdir():
        if entry.suffix.lower() != ".replay":
            continue
        try:
            path, size, mtime_ns = fingerprint(replay_path(folder, entry.name))
        except (OSError, ValueError):
            continue
        meta = read_listing_metadata(path, size, mtime_ns)
        if sample and meta is None:
            continue
        meta = meta or {}
        files.append({
            "name": path.name, "size": size, "modified": mtime_ns / 1e9,
            "title": meta.get("title"), "date": meta.get("date"),
        })
    files.sort(key=lambda entry: (-entry["modified"], entry["name"].casefold()))
    return files


def analyze_replay_file(folder, filename, library):
    path = replay_path(folder, filename)
    try:
        result = analyze(*fingerprint(path))
    except Exception as exc:
        raise ValueError(f"Could not analyze {filename}. {exc}") from exc
    return {**result, "replaySource": library, "includeInPersonalHistory": library == "personal"}


def encode_json(value):
    return json.dumps(value, ensure_ascii=True, allow_nan=False, separators=(",", ":")).encode()


class ReplayServer(ThreadingHTTPServer):
    def __init__(self, port=PORT, folder=None, *, sample_folder=None):
        super().__init__((HOST, port), Handler)
        self.authority = f"{HOST}:{self.server_port}"
        self.folder = folder
        self.sample_folder = sample_folder if sample_folder is not None else SAMPLE_DIRECTORY
        self.revision = 0
        self.folder_lock = threading.Lock()
        self.picker_lock = threading.Lock()
        self.analysis_lock = threading.Lock()
        self.uploads = OrderedDict()

    def selection(self):
        with self.folder_lock:
            return self.folder, str(self.revision)

    def library_selection(self, library):
        if library == "sample":
            return self.sample_folder, "sample"
        if library == "personal":
            return self.selection()
        raise ValueError("Unknown replay library.")

    def choose(self):
        with self.picker_lock:
            folder, _ = self.selection()
            try:
                chosen = pick_folder(folder)
            except Exception as exc:
                raise ValueError("The Windows folder picker could not open. Restart with --directory to select a folder.") from exc
            if chosen:
                folder = Path(chosen).resolve(strict=True)
                with self.folder_lock:
                    self.folder = folder
                    self.revision += 1
            return {"changed": bool(chosen)}

    def list_replays(self, library="personal"):
        folder, revision = self.library_selection(library)
        sample = library == "sample"
        files = [] if not sample and folder == self.sample_folder else replay_files(folder, sample=sample)
        return {
            "folder": str(folder) if folder is not None else None,
            "library": library, "revision": revision, "files": files,
        }

    def analyze_replay(self, filename, revision, library="personal"):
        with self.analysis_lock:
            folder, current = self.library_selection(library)
            if folder is None or revision != current:
                raise ValueError("The replay folder changed. Refresh it and select a replay.")
            if library == "personal" and folder == self.sample_folder:
                raise ValueError("Open this file from Sample Replays.")
            result = analyze_replay_file(folder, filename, library)
            if self.library_selection(library) != (folder, current):
                raise ValueError("The replay folder changed during analysis. Select a replay again.")
            return result

    def analyze_upload(self, contents):
        key = sha256(contents).digest()
        with self.analysis_lock:
            if key in self.uploads:
                self.uploads.move_to_end(key)
                return self.uploads[key]
            try:
                # Subtr-actor's frame and statistics bindings need a file path.
                with TemporaryDirectory(prefix="movement-upload-") as directory:
                    path = Path(directory) / "upload.replay"
                    path.write_bytes(contents)
                    result = {**decode_replay(path), "replaySource": "upload", "includeInPersonalHistory": True}
            except Exception as exc:
                raise ValueError(f"Could not analyze the uploaded replay. {exc}") from exc
            self.uploads[key] = result
            if len(self.uploads) > 4:
                self.uploads.popitem(last=False)
            return result


class Handler(BaseHTTPRequestHandler):
    def send_bytes(self, payload, content_type, status=200):
        self.send_response(status)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(payload)))
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("Content-Security-Policy",
                         "default-src 'self'; style-src 'self' 'unsafe-inline'; "
                         "object-src 'none'; base-uri 'none'; frame-ancestors 'none'")
        self.end_headers()
        try:
            self.wfile.write(payload)
        except (BrokenPipeError, ConnectionResetError, ConnectionAbortedError):
            pass

    def send_json(self, value, status=200):
        self.send_bytes(encode_json(value), "application/json; charset=utf-8", status)

    def local_request(self, origin_required=False):
        host = self.headers.get("Host")
        origin = self.headers.get("Origin")
        allowed = {self.server.authority, f"localhost:{self.server.server_port}"}
        return (
            host in allowed
            and self.headers.get("Sec-Fetch-Site") not in ("cross-site", "same-site")
            and (origin == f"http://{host}" if origin_required else origin in (None, f"http://{host}"))
        )

    def do_GET(self):
        if not self.local_request():
            return self.send_json({"error": "Open Movement from its localhost address."}, 403)
        url = urlsplit(self.path)
        query = parse_qs(url.query)
        library = query.get("library", ["personal"])[0]
        try:
            if url.path in ASSETS:
                name, mime = ASSETS[url.path]
                return self.send_bytes((WEB / name).read_bytes(), mime)
            if url.path == "/api/list":
                return self.send_json(self.server.list_replays(library))
            if url.path == "/api/analyze":
                name = query.get("file", [""])[0]
                revision = query.get("revision", [""])[0]
                return self.send_json(self.server.analyze_replay(name, revision, library))
        except FileNotFoundError:
            return self.send_json({"error": "The folder or replay is gone. Choose a folder or refresh it."}, 404)
        except (OSError, ValueError) as exc:
            return self.send_json({"error": str(exc)}, 400)
        return self.send_json({"error": "Page not found."}, 404)

    def do_POST(self):
        if not self.local_request(origin_required=True):
            return self.send_json({"error": "Open Movement from its localhost address."}, 403)
        if self.path == "/api/folder":
            try:
                return self.send_json(self.server.choose())
            except (OSError, ValueError) as exc:
                return self.send_json({"error": str(exc)}, 400)
        if self.path == "/api/upload":
            return self.upload()
        return self.send_json({"error": "Page not found."}, 404)

    def upload(self):
        if self.headers.get_content_type() != "application/octet-stream":
            return self.send_json({"error": "Upload a Rocket League .replay file."}, 415)
        lengths = self.headers.get_all("Content-Length", [])
        if len(lengths) != 1 or self.headers.get("Transfer-Encoding"):
            return self.send_json({"error": "The upload needs a valid file size."}, 400)
        try:
            size = int(lengths[0])
        except ValueError:
            size = 0
        if size <= 0:
            return self.send_json({"error": "The uploaded replay is empty or has an invalid size."}, 400)
        if size > MAX_UPLOAD_BYTES:
            return self.send_json({"error": "The replay exceeds the 64 MiB upload limit."}, 413)
        self.connection.settimeout(15)
        try:
            contents = self.rfile.read(size)
            if len(contents) != size:
                return self.send_json({"error": "The replay upload was incomplete. Try again."}, 400)
            return self.send_json(self.server.analyze_upload(contents))
        except TimeoutError:
            return self.send_json({"error": "The replay upload timed out. Try again."}, 408)
        except (OSError, ValueError) as exc:
            return self.send_json({"error": str(exc)}, 400)

    def log_message(self, format, *args):
        # Replay names and paths stay out of request logs.
        pass


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--directory", type=Path, help="start with this replay folder selected")
    parser.add_argument("--port", type=int, default=PORT, help="localhost port (default 8765)")
    args = parser.parse_args()
    folder = None
    if args.directory is not None:
        folder = args.directory.expanduser().resolve()
        if not folder.is_dir():
            parser.error("--directory must be an existing folder.")
    with ReplayServer(args.port, folder) as server:
        print(f"Movement v1.2 is running at http://{server.authority}/", flush=True)
        try:
            server.serve_forever()
        except KeyboardInterrupt:
            pass


if __name__ == "__main__":
    main()
