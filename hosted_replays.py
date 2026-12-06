"""Read-only WSGI endpoints for the hosted sample library."""

from http import HTTPStatus
from threading import Lock
from urllib.parse import parse_qs

from server import SAMPLE_DIRECTORY, analyze_replay_file, encode_json, replay_files


MAX_RESPONSE_BYTES = 4_500_000
analysis_lock = Lock()


def list_samples(query):
    return {
        "folder": None,
        "library": "sample",
        "revision": "sample",
        "personalAvailable": False,
        "files": replay_files(SAMPLE_DIRECTORY, sample=True),
    }


def analyze_sample(query):
    filename = query.get("file", [""])[0]
    if not filename:
        raise ValueError("Select a sample replay first.")
    with analysis_lock:
        return analyze_replay_file(SAMPLE_DIRECTORY, filename, "sample")


def sample_endpoint(action):
    def application(environ, start_response):
        query = parse_qs(environ.get("QUERY_STRING", ""))
        status = HTTPStatus.OK
        headers = [
            ("Content-Type", "application/json; charset=utf-8"),
            ("Cache-Control", "no-store"),
            ("X-Content-Type-Options", "nosniff"),
        ]
        if environ.get("REQUEST_METHOD") != "GET":
            status = HTTPStatus.METHOD_NOT_ALLOWED
            headers.append(("Allow", "GET"))
            result = {"error": "Hosted samples are read-only."}
        elif query.get("library", ["sample"])[0] != "sample":
            status = HTTPStatus.NOT_FOUND
            result = {"error": "My Replays is available in the Windows-local app."}
        else:
            try:
                result = action(query)
            except FileNotFoundError:
                status = HTTPStatus.NOT_FOUND
                result = {"error": "Sample replay not found. Refresh the sample list."}
            except (OSError, ValueError):
                status = HTTPStatus.BAD_REQUEST
                result = {"error": "Could not read the sample replay. Check the selection and try again."}

        payload = encode_json(result)
        if len(payload) > MAX_RESPONSE_BYTES:
            status = HTTPStatus.REQUEST_ENTITY_TOO_LARGE
            payload = encode_json({"error": "This sample exceeds the hosted analysis size limit."})
        headers.append(("Content-Length", str(len(payload))))
        start_response(f"{status.value} {status.phrase}", headers)
        return [payload]

    return application
