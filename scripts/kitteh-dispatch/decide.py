#!/usr/bin/env python3
"""STUB for the red run: always dispatches. Replaced in the next commit."""
import os
import sys

out = os.environ.get("GITHUB_OUTPUT")
if out:
    with open(out, "a") as f:
        f.write("dispatch=true\n")
print("DISPATCH (stub)")
sys.exit(0)
