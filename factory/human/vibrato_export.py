"""Writes the network of vibrato_net.py into the plugin:  python3 vibrato_export.py cache/vibrato.json handnet.ts"""
import sys, json, numpy as np
W = json.load(open(sys.argv[1])); g = lambda k: np.array(W[k]); num = lambda a: ", ".join("%.4g" % v if "." in "%.4g" % v or "e" in "%.4g" % v else "%.4g.0" % v for v in np.ravel(a))
who = g("who.weight")[0]                      # nobody in particular: what the soloists share. Its part of the sums is constant and goes into the offsets
ih, h = g("gru.weight_ih_l0"), g("h.weight"); H = 24; NF = 15
P = [("NET_IH", ih[:, :NF]), ("NET_IB", g("gru.bias_ih_l0") + g("gru.bias_hh_l0") * 0 + ih[:, NF:] @ who), ("NET_HH", g("gru.weight_hh_l0")), ("NET_HB", g("gru.bias_hh_l0")), ("NET_C", np.concatenate([h[:, :H + NF], h[:, -3:]], 1)), ("NET_CB", g("h.bias") + h[:, H + NF:H + NF + 4] @ who), ("NET_O", g("o.weight")), ("NET_OB", g("o.bias"))]
open(sys.argv[2], "w").write("// written by factory/human/vibrato_export.py: when and how wide soloists vibrate, learnt from their recordings (factory/human/vibrato_net.py). Do not edit\n" + "".join(f"const {n}: StaticArray<f64> = [{num(v)}];\n" for n, v in P)); print(sum(np.size(v) for _, v in P), "numbers")
