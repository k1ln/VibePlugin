#!/bin/sh
# dataset from the folders that measure.py and align.py filled:  WORK=<folder with mn, dl, bach, aligned, cello> sh build.sh
W=${WORK:?set WORK to the folder with the downloads and matchings}
python3 -W ignore dataset.py "$W/mn" "$W/dl/musicnet_metadata.csv" "$W/dl/mids" "$W/dl/bach" "$W/bach" "$W/aligned" "$W/cello" cache/data.pkl
