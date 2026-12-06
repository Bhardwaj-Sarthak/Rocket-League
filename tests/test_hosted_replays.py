import json
import unittest
from unittest.mock import patch
from urllib.parse import urlencode
from wsgiref.util import setup_testing_defaults

from api.analyze import app as analyze_app
from api.list import app as list_app
from hosted_replays import MAX_RESPONSE_BYTES


def request(app, method="GET", **query):
    environ = {}
    setup_testing_defaults(environ)
    environ.update(REQUEST_METHOD=method, QUERY_STRING=urlencode(query))
    status, headers = None, {}

    def start_response(line, response_headers):
        nonlocal status, headers
        status = int(line.split()[0])
        headers = dict(response_headers)

    payload = b"".join(app(environ, start_response))
    return status, headers, payload


class HostedReplaysTest(unittest.TestCase):
    def test_bundled_sample_loads_on_demand_within_vercel_limit(self):
        with patch("hosted_replays.analyze_replay_file") as analyze:
            status, _, payload = request(list_app)
            analyze.assert_not_called()
        self.assertEqual(status, 200)
        listing = json.loads(payload)
        self.assertFalse(listing["personalAvailable"])
        self.assertIsNone(listing["folder"])
        self.assertTrue(listing["files"])
        for file in listing["files"]:
            status, headers, payload = request(analyze_app, library="sample", file=file["name"])
            self.assertEqual(status, 200, payload[:240])
            self.assertEqual(int(headers["Content-Length"]), len(payload))
            self.assertLessEqual(len(payload), MAX_RESPONSE_BYTES)
            replay = json.loads(payload)
            self.assertFalse(replay["includeInPersonalHistory"])
            self.assertEqual(replay["replaySource"], "sample")
            self.assertTrue(replay["times"])
            self.assertTrue(replay["players"])

    def test_hosted_endpoints_allow_sample_reads_only(self):
        for app in (list_app, analyze_app):
            self.assertEqual(request(app, library="personal")[0], 404)
            status, headers, _ = request(app, method="POST")
            self.assertEqual(status, 405)
            self.assertEqual(headers["Allow"], "GET")
        self.assertEqual(request(analyze_app)[0], 400)
        self.assertEqual(request(analyze_app, file="../other.replay")[0], 400)
        self.assertEqual(request(analyze_app, file="not-bundled.replay")[0], 404)

    def test_oversize_analysis_returns_readable_error(self):
        with patch("hosted_replays.MAX_RESPONSE_BYTES", 4), patch(
            "hosted_replays.analyze_replay_file", return_value={"frames": []}
        ):
            status, _, payload = request(analyze_app, file="sample.replay")
        self.assertEqual(status, 413)
        self.assertIn("size limit", json.loads(payload)["error"])
