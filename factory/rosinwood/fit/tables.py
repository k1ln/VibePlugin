"""Write dsp/tables.ts from fit/model.json (the fitted numbers), or from the starting values."""
import json
import numpy as np
from pathlib import Path
import space

HERE = Path(__file__).resolve().parent
NPEAK = 56
MODEL = HERE / "model.json"

def start_body():
    f = np.geomspace(190, 14000, NPEAK)
    b = [170.0, 0.8, 9000.0, 0.7]
    for fk in f:
        b += [float(fk), 0.0, 5.0]
    return b

def start_model():
    return dict(bodies=[start_body(), start_body()], room_mix=[0.12, 0.08], room_rt=[1.1, 0.8],
                gestures=[[[float(v) for v in space.start(s)] for s in space.STYLES] for _ in range(2)])

def body_of(model, violin, channels=None):
    """The body numbers of one violin: left then right. channels=None gives one set if both are alike."""
    left = model["bodies"][violin]
    right = model.get("bodies_r", {}).get(str(violin))
    if channels == 2:
        return left + (right or left)
    return left + right if right else left

def read():
    return json.loads(MODEL.read_text()) if MODEL.exists() else start_model()

def write(model):
    num = lambda a: ", ".join(f"{float(v):.6g}" if "." in f"{float(v):.6g}" or "e" in f"{float(v):.6g}" else f"{float(v):.6g}.0" for v in a)
    pdef = [0, .75, .5, .5, .5, 0, .5, .5, 1, 1, 0, 1, .72, 0, .75, .5, 0, 1, .35, .5, 1, .3, .4, .5, .5, .5, .5, .4, .5, 1, 8, .5, .5, .5, .5, .5]
    out = "// written by fit/tables.py from fit/model.json: do not edit\n"
    out += f"const NSTYLE: i32 = {len(space.STYLES)};\nconst NPEAK: i32 = {NPEAK};\n"
    out += f"const PDEF: StaticArray<f32> = [{num(pdef)}];\n"
    out += f"const BODIES: StaticArray<f64> = [{num(sum((body_of(model, v, 2) for v in (0, 1)), []))}];\n"
    # level correction per violin and semitone from G3 up (fit/evenness.py)
    out += f"const EVEN: StaticArray<f64> = [{num(sum(model.get('even', [[0] * 46] * 2), []))}];\n"
    import wood
    w = model.get("wood") or [wood.lot(i) for i in range(4)]
    out += f"const NWOOD: i32 = {wood.N};\n"
    out += f"const WOOD_U: StaticArray<f64> = [{num(sum((u for u, _ in w), []))}];\n"
    out += f"const WOOD_G: StaticArray<f64> = [{num(sum((g for _, g in w), []))}];\n"
    out += f"const ROOM_MIX: StaticArray<f64> = [{num(model['room_mix'])}];\n"
    out += f"const ROOM_RT: StaticArray<f64> = [{num(model['room_rt'])}];\n"
    out += f"const GESTURES: StaticArray<f64> = [{num(sum(sum(model['gestures'], []), []))}];\n"
    (HERE.parent / "dsp/tables.ts").write_text(out)

if __name__ == "__main__":
    write(read())
