"""Analyse every recording once and cache the facts (factory/rosinwood/fit/.cache/survey.json)."""
import json
from multiprocessing import Pool
from data import index, analyse, CACHE

if __name__ == "__main__":
    CACHE.mkdir(parents=True, exist_ok=True)
    recs = index()
    with Pool(10) as p:
        out = p.map(analyse, recs, chunksize=4)
    (CACHE / "survey.json").write_text(json.dumps(out))
    print(len(out), "recordings analysed")
