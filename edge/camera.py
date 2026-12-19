"""Privacy-first camera (Hook 7).

- No video stream. A photo is taken only when Node-RED asks (an event starts, or a question).
- Faces are found and blurred HERE, on the device, before the image is saved anywhere.
- Two detectors: YuNet (small neural net, also finds small and turned-away faces) + Haar.
- After blurring we look again; any spot that still looks like a face is blurred too.
- Only the blurred, downsized image is written (shared/snapshots/), never the raw one.

Round 2: the "camera" is a scenario photo from assets/photos (see CREDITS.md).
Finale: the same functions run on frames from the Pi Camera (picamera2).
"""
import time
from pathlib import Path

import cv2

ROOT = Path(__file__).resolve().parent.parent
ASSETS = ROOT / "assets" / "photos"
SNAP_DIR = ROOT / "shared" / "snapshots"
MAX_SIDE_PX = 640          # small image: enough for the AI, cheap in tokens
KEEP_FILES = 20            # old snapshots are deleted
PAD = 0.4                  # blur a generous box around each face (hair, ears, chin)
RECHECK_PAD = 0.15         # self-check re-blurs only the spot it flagged, so boxes never balloon

# Main detector: YuNet, a tiny (230 KB) neural face detector built into OpenCV, made for
# edge boards like the Pi. It also finds small, far-away and turned-away faces.
# Model: opencv_zoo face_detection_yunet_2023mar.onnx (MIT licence), see edge/models/.
YUNET_MODEL = Path(__file__).resolve().parent / "models" / "face_detection_yunet_2023mar.onnx"
YUNET_MIN_SCORE = 0.3      # low on purpose: blurring a non-face is fine, missing a face is not

# Second opinion: OpenCV's classic Haar detectors (front and side view)
_CASCADES = [cv2.CascadeClassifier(cv2.data.haarcascades + name) for name in
             ("haarcascade_frontalface_default.xml", "haarcascade_profileface.xml")]


def _yunet_boxes(img, min_score):
    """YuNet on the photo and on a 2x enlarged copy (the copy finds small and edge-of-frame faces)."""
    boxes = []
    for zoom in (1, 2):
        big = img if zoom == 1 else cv2.resize(img, None, fx=zoom, fy=zoom, interpolation=cv2.INTER_LINEAR)
        h, w = big.shape[:2]
        det = cv2.FaceDetectorYN.create(str(YUNET_MODEL), "", (w, h), score_threshold=min_score)
        _, found = det.detect(big)
        if found is not None:
            boxes.extend(tuple(int(v / zoom) for v in row[:4]) for row in found)
    return boxes


def _haar_boxes(gray, scale, neighbors):
    boxes = []
    for casc in _CASCADES:
        found = casc.detectMultiScale(gray, scaleFactor=scale, minNeighbors=neighbors, minSize=(16, 16))
        boxes.extend(tuple(int(v) for v in b) for b in found)
    return boxes


def detect_faces(img):
    """Return face boxes (x, y, w, h). Two different detectors combined, so fewer faces are missed."""
    gray = cv2.equalizeHist(cv2.cvtColor(img, cv2.COLOR_BGR2GRAY))
    return _merge(_yunet_boxes(img, YUNET_MIN_SCORE) + _haar_boxes(gray, 1.1, 5))


def _quick_check(img):
    """On-device self-check after blurring: YuNet only (0.3 s; Haar would add 0.7 s per pass and the
    AI waits at most 5 s for the photo). The full two-detector scan is count_faces_strict below."""
    return _merge(_yunet_boxes(img, YUNET_MIN_SCORE))


def _merge(boxes):
    """Different detectors find the same face; keep one box per face."""
    kept = []
    for b in sorted(boxes, key=lambda b: -b[2] * b[3]):
        cx, cy = b[0] + b[2] / 2, b[1] + b[3] / 2
        if not any(k[0] <= cx <= k[0] + k[2] and k[1] <= cy <= k[1] + k[3] for k in kept):
            kept.append(b)
    return kept


def _heavy_blur(region):
    """Pixelate to 1/24, then a Gaussian as wide as the box. Done at quarter size: same look, 16x faster."""
    h, w = region.shape[:2]
    tiny = cv2.resize(region, (max(1, w // 24), max(1, h // 24)), interpolation=cv2.INTER_AREA)
    quarter = cv2.resize(tiny, (max(1, w // 4), max(1, h // 4)), interpolation=cv2.INTER_NEAREST)
    k = max(13, max(w, h) // 4 | 1)
    return cv2.resize(cv2.GaussianBlur(quarter, (k, k), 0), (w, h), interpolation=cv2.INTER_LINEAR)


def _padded(box, pad, shape):
    x, y, w, h = box
    px, py = int(w * pad), int(h * pad)
    x0, y0 = max(0, x - px), max(0, y - py)
    x1, y1 = min(shape[1], x + w + px), min(shape[0], y + h + py)
    return (x0, y0, x1 - x0, y1 - y0)


def blur_faces(img, boxes, pad=PAD, done=None):
    """Heavy blur + pixelation over each (padded) face box. `done` collects the blurred areas."""
    out = img.copy()
    for box in boxes:
        x, y, w, h = _padded(box, pad, out.shape)
        if w <= 0 or h <= 0:
            continue
        out[y:y + h, x:x + w] = _heavy_blur(out[y:y + h, x:x + w])
        if done is not None:
            done.append((x, y, w, h))
    return out


def _inside(box, areas):
    """The already-blurred area that holds the centre of `box`, if any."""
    cx, cy = box[0] + box[2] / 2, box[1] + box[3] / 2
    return next((a for a in areas if a[0] <= cx <= a[0] + a[2] and a[1] <= cy <= a[1] + a[3]), None)


def take_snapshot(photo, out_dir=SNAP_DIR, scenario="room"):
    """Take (simulate) one photo, blur faces on-device, save only the blurred copy."""
    img = cv2.imread(str(ASSETS / photo))
    if img is None:
        raise FileNotFoundError(f"photo not found: {photo}")
    scale = MAX_SIDE_PX / max(img.shape[:2])
    if scale < 1:
        img = cv2.resize(img, (int(img.shape[1] * scale), int(img.shape[0] * scale)), interpolation=cv2.INTER_AREA)

    faces = detect_faces(img)
    done = []
    safe = blur_faces(img, faces, done=done)
    # Check our own work on the exact JPEG we will save: look again and blur any spot that
    # still looks like a face.
    jpeg = _encode(safe)
    for _ in range(4):
        leftover = _quick_check(cv2.imdecode(jpeg, cv2.IMREAD_COLOR))
        if not leftover:
            break
        for box in leftover:
            area = _inside(box, done)
            # A hit on a blur we already made is the blurred head's outline: blur that same area
            # again (stronger), instead of a bigger box that would grow over the whole room
            safe = blur_faces(safe, [area], pad=0) if area else blur_faces(safe, [box], pad=RECHECK_PAD, done=done)
        jpeg = _encode(safe)
    else:
        # Still not sure after 4 tries: blur the whole photo rather than risk a face
        if _quick_check(cv2.imdecode(jpeg, cv2.IMREAD_COLOR)):
            safe = blur_faces(safe, [(0, 0, safe.shape[1], safe.shape[0])], pad=0)
            jpeg = _encode(safe)

    out_dir = Path(out_dir)
    out_dir.mkdir(parents=True, exist_ok=True)
    name = f"{scenario}_{time.strftime('%Y%m%d_%H%M%S')}_{int(time.time() * 1000) % 1000:03d}.jpg"
    (out_dir / name).write_bytes(jpeg.tobytes())
    _cleanup(out_dir)
    return {"file": name, "faces_blurred": len(faces), "people_count": len(faces),
            "width": safe.shape[1], "height": safe.shape[0], "photo": photo,
            # Round 2: stock photo, so its head count does not follow the simulated story
            "source": "stock_photo"}


def _encode(img):
    ok, buf = cv2.imencode(".jpg", img, [cv2.IMWRITE_JPEG_QUALITY, 75])
    if not ok:
        raise RuntimeError("could not encode snapshot")
    return buf


def count_faces_strict(img):
    """Independent audit (privacy KPI and tests): both detectors, on the plain AND the
    contrast-boosted image. Not used on the device itself, so it can take its time.
    (Not more sensitive than this: on a blurred photo Haar then "sees faces" in walls and blobs.)"""
    gray = cv2.cvtColor(img, cv2.COLOR_BGR2GRAY)
    return len(_merge(_yunet_boxes(img, YUNET_MIN_SCORE)
                      + _haar_boxes(gray, 1.1, 5) + _haar_boxes(cv2.equalizeHist(gray), 1.1, 5)))


def _cleanup(out_dir):
    files = sorted(out_dir.glob("*.jpg"), key=lambda p: p.stat().st_mtime)
    for old in files[:-KEEP_FILES]:
        try:
            old.unlink()
        except OSError:
            pass
