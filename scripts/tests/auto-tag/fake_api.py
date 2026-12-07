#!/usr/bin/env python3
"""Fake GitHub REST API for the create-tag.sh tests (pane #713, PR 2).

Usage: fake_api.py PORT_FILE SCENARIO_FILE LOG_FILE

Listens on 127.0.0.1 on a free port and writes the port to PORT_FILE once it
is listening. Every request, of any method, is appended to LOG_FILE as one
JSON line: method, path, authorization header, and the body (parsed JSON, or
the raw text if it is not JSON). The scenario file is read again on every
request, so a test can change it between cases without a restart.

Scenario keys:
  repo     "owner/name"; only /repos/<repo>/git/tags and /git/refs are served
  token    the only Authorization accepted is "Bearer <token>" (else 401)
  tags     {"status": N, "body": {...}} or {"status": 201, "auto": true}
           auto answers like GitHub: {"sha": <tag_object>, "tag": <request
           tag>, "object": {"sha": <request object>, "type": "commit"}}
  refs     {"status": N, "body": {...}} or {"status": 201, "auto": true}
           auto echoes {"ref": <request ref>, "object": {"sha": <request sha>,
           "type": "tag"}}
  tag_object  the sha the auto tags answer returns
Any other method or path gets 404. A missing "tags" or "refs" key also gets
404, so an unexpected call is visible in the log and in the result.
"""
import json
import os
import sys
from http.server import BaseHTTPRequestHandler, HTTPServer

PORT_FILE, SCENARIO_FILE, LOG_FILE = sys.argv[1:4]


class Handler(BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def _handle(self):
        length = int(self.headers.get("Content-Length") or 0)
        raw = self.rfile.read(length).decode("utf-8", "replace") if length else ""
        try:
            body = json.loads(raw) if raw else None
        except ValueError:
            body = raw
        with open(LOG_FILE, "a") as f:
            f.write(json.dumps({
                "method": self.command,
                "path": self.path,
                "auth": self.headers.get("Authorization"),
                "body": body,
            }) + "\n")
        with open(SCENARIO_FILE) as f:
            sc = json.load(f)

        status, answer = 404, {"message": "Not Found"}
        prefix = f"/repos/{sc['repo']}/git/"
        if self.headers.get("Authorization") != f"Bearer {sc['token']}":
            status, answer = 401, {"message": "Bad credentials"}
        elif self.command == "POST" and self.path in (prefix + "tags", prefix + "refs"):
            kind = self.path[len(prefix):]
            spec = sc.get(kind)
            if spec is not None:
                status = spec["status"]
                if spec.get("auto"):
                    req = body if isinstance(body, dict) else {}
                    if kind == "tags":
                        answer = {"sha": sc["tag_object"], "tag": req.get("tag"),
                                  "object": {"sha": req.get("object"), "type": "commit"}}
                    else:
                        answer = {"ref": req.get("ref"), "object": {"sha": req.get("sha"), "type": "tag"}}
                else:
                    answer = spec.get("body", {})
        data = json.dumps(answer).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    do_GET = do_POST = do_PATCH = do_PUT = do_DELETE = _handle


server = HTTPServer(("127.0.0.1", 0), Handler)
tmp = PORT_FILE + ".tmp"
with open(tmp, "w") as f:
    f.write(str(server.server_address[1]))
os.replace(tmp, PORT_FILE)
server.serve_forever()
