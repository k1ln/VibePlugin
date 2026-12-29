"""Talks to fit/render.mjs (one node process per Python process)."""
import json, struct, subprocess
from pathlib import Path
import numpy as np

class Renderer:
    def __init__(self):
        self.p = subprocess.Popen(["node", str(Path(__file__).with_name("render.mjs"))],
                                  stdin=subprocess.PIPE, stdout=subprocess.PIPE)

    def render(self, **job):
        self.p.stdin.write((json.dumps(job) + "\n").encode())
        self.p.stdin.flush()
        n = struct.unpack("<I", self.p.stdout.read(4))[0]
        x = np.frombuffer(self.p.stdout.read(4 * n), np.float32).astype(np.float64)
        return x.reshape(2, -1).T if job.get("stereo") else x
