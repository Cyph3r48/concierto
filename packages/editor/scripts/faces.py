"""Faces in a video, offline (run with the same packages as transcribe.py, which bring onnxruntime and numpy). Usage: faces.py <media> <fps> ; prints
JSON to stdout: one list per sampled picture, each face as [x, w, talk]. x is its middle and w its width, as fractions of the picture's width;
talk is how much the mouth changed since the picture before, over what the rest of the face changed. Model: YuNet, ../models (MIT, LICENSE-yunet)."""
import json, os, subprocess, sys
import numpy as np
import onnxruntime as ort

N = 640            # the model's input is N x N; the picture sits in its top left corner
SCORE = 0.7
PATCH = 32         # a face is compared with itself as a PATCH x PATCH grey picture, so a head that moves or nears does not count as talking

src, fps = sys.argv[1], float(sys.argv[2])
opts = ort.SessionOptions()
opts.intra_op_num_threads = 4
model = ort.InferenceSession(os.path.join(os.path.dirname(os.path.abspath(__file__)), "../models/face_detection_yunet_2023mar.onnx"), opts, providers=["CPUExecutionProvider"])
names = [o.name for o in model.get_outputs()]
grids = {s: np.stack(np.meshgrid(np.arange(N // s), np.arange(N // s)), -1).reshape(-1, 2) for s in (8, 16, 32)}


def overlap(a, b):
    w = min(a[0] + a[2], b[0] + b[2]) - max(a[0], b[0])
    h = min(a[1] + a[3], b[1] + b[3]) - max(a[1], b[1])
    return max(0, w) * max(0, h) / min(a[2] * a[3], b[2] * b[3])


def detect(img):
    """Boxes [left, top, width, height] in input pixels, the surest first."""
    out = dict(zip(names, model.run(None, {"input": img.transpose(2, 0, 1)[None].astype(np.float32)})))
    found = []
    for s, grid in grids.items():
        score = np.sqrt(np.clip(out[f"cls_{s}"][0, :, 0], 0, 1) * np.clip(out[f"obj_{s}"][0, :, 0], 0, 1))
        keep = score > SCORE
        box = out[f"bbox_{s}"][0][keep]
        mid, size = (grid[keep] + box[:, :2]) * s, np.exp(box[:, 2:]) * s
        found += [(c, *b) for c, b in zip(score[keep], np.concatenate([mid - size / 2, size], 1))]
    boxes = []
    for _, *b in sorted(found, key=lambda f: -f[0]):
        if all(overlap(b, other) < 0.3 for other in boxes):
            boxes.append(b)
    return boxes


def patch(grey, box):
    x, y, w, h = box
    at = (np.arange(PATCH) + 0.5) / PATCH
    rows = np.clip((y + at * h).astype(int), 0, N - 1)
    cols = np.clip((x + at * w).astype(int), 0, N - 1)
    p = grey[np.ix_(rows, cols)]
    return p - p.mean()


def talk(now, before):
    change = np.abs(now - before)
    side = PATCH // 4
    return max(0.0, float(change[PATCH * 5 // 8:, side:-side].mean() - change[PATCH // 8:PATCH // 2, side:-side].mean()))


# PPM pictures carry their own size, so x can be a fraction of the real picture, and not of the padding.
ffmpeg = subprocess.Popen(["ffmpeg", "-v", "error", "-i", src, "-an", "-vf", f"fps={fps},scale={N}:{N}:force_original_aspect_ratio=decrease:flags=area",
                           "-f", "image2pipe", "-c:v", "ppm", "-"], stdout=subprocess.PIPE)
pictures, before = [], []
while ffmpeg.stdout.readline():                            # P6
    width, height = map(int, ffmpeg.stdout.readline().split())
    ffmpeg.stdout.readline()                               # 255
    rgb = np.frombuffer(ffmpeg.stdout.read(width * height * 3), np.uint8).reshape(height, width, 3)
    img = np.zeros((N, N, 3), np.uint8)
    img[:height, :width] = rgb[:, :, ::-1]                 # the model reads BGR
    grey = img.mean(2)
    faces = [(box, patch(grey, box)) for box in detect(img)]
    row = []
    for box, face in faces:
        mid = box[0] + box[2] / 2
        same = min(before, key=lambda b: abs(b[0][0] + b[0][2] / 2 - mid), default=None)
        seen = same is not None and abs(same[0][0] + same[0][2] / 2 - mid) < box[2] / 2
        row.append([round(float(mid) / width, 4), round(float(box[2]) / width, 4), round(talk(face, same[1]), 2) if seen else 0])
    pictures.append(row)
    before = faces
if ffmpeg.wait() != 0:
    sys.exit("ffmpeg could not read the video")
json.dump(pictures, sys.stdout)
