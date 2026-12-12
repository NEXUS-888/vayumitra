"""Privacy-first camera (Hook 7).

- No video stream. A photo is taken only when Node-RED asks (an event starts, or a question).
- Faces are found and blurred HERE, on the device, before the image is saved anywhere.
- After blurring we look again; if any face is still detectable we blur harder.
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
PAD = 0.35                 # blur a generous box around each face (hair, ears, chin)

_CASCADES = [cv2.CascadeClassifier(cv2.data.haarcascades + name) for name in
             ("haarcascade_frontalface_default.xml", "haarcascade_frontalface_alt2.xml",
              "haarcascade_profileface.xml")]


def detect_faces(img, sensitive=False):
    """Return face boxes (x, y, w, h). Several detectors combined, so fewer faces are missed."""
    gray = cv2.cvtColor(img, cv2.COLOR_BGR2GRAY)
    # Sensitive mode (our self-check) also scans the plain image, not only the contrast-boosted one
    images = [cv2.equalizeHist(gray), gray] if sensitive else [cv2.equalizeHist(gray)]
    neighbors, scale = (3, 1.05) if sensitive else (5, 1.1)
    boxes = []
    for g in images:
        for casc in _CASCADES:
            found = casc.detectMultiScale(g, scaleFactor=scale, minNeighbors=neighbors, minSize=(16, 16))
            boxes.extend(tuple(int(v) for v in b) for b in found)
    return _merge(boxes)


def _merge(boxes):
    """Different detectors find the same face; keep one box per face."""
    kept = []
    for b in sorted(boxes, key=lambda b: -b[2] * b[3]):
        cx, cy = b[0] + b[2] / 2, b[1] + b[3] / 2
        if not any(k[0] <= cx <= k[0] + k[2] and k[1] <= cy <= k[1] + k[3] for k in kept):
            kept.append(b)
    return kept


def blur_faces(img, boxes, pad=PAD):
    """Heavy blur + pixelation over each (padded) face box."""
    out = img.copy()
    h_img, w_img = out.shape[:2]
    for (x, y, w, h) in boxes:
        px, py = int(w * pad), int(h * pad)
        x0, y0 = max(0, x - px), max(0, y - py)
        x1, y1 = min(w_img, x + w + px), min(h_img, y + h + py)
        region = out[y0:y1, x0:x1]
        if region.size == 0:
            continue
        small = cv2.resize(region, (max(1, (x1 - x0) // 24), max(1, (y1 - y0) // 24)), interpolation=cv2.INTER_AREA)
        pixelated = cv2.resize(small, (x1 - x0, y1 - y0), interpolation=cv2.INTER_NEAREST)
        k = max(51, max(x1 - x0, y1 - y0) | 1)
        out[y0:y1, x0:x1] = cv2.GaussianBlur(pixelated, (k, k), 0)
    return out


def take_snapshot(photo, out_dir=SNAP_DIR, scenario="room"):
    """Take (simulate) one photo, blur faces on-device, save only the blurred copy."""
    img = cv2.imread(str(ASSETS / photo))
    if img is None:
        raise FileNotFoundError(f"photo not found: {photo}")
    scale = MAX_SIDE_PX / max(img.shape[:2])
    if scale < 1:
        img = cv2.resize(img, (int(img.shape[1] * scale), int(img.shape[0] * scale)), interpolation=cv2.INTER_AREA)

    faces = detect_faces(img)
    safe = blur_faces(img, faces)
    # Check our own work: look again with a MORE sensitive detector, blur harder if needed
    for attempt in range(3):
        leftover = detect_faces(safe, sensitive=True)
        if not leftover:
            break
        safe = blur_faces(safe, leftover, pad=PAD + 0.25 * (attempt + 1))

    out_dir = Path(out_dir)
    out_dir.mkdir(parents=True, exist_ok=True)
    name = f"{scenario}_{time.strftime('%Y%m%d_%H%M%S')}_{int(time.time() * 1000) % 1000:03d}.jpg"
    cv2.imwrite(str(out_dir / name), safe, [cv2.IMWRITE_JPEG_QUALITY, 75])
    _cleanup(out_dir)
    return {"file": name, "faces_blurred": len(faces), "people_count": len(faces),
            "width": safe.shape[1], "height": safe.shape[0], "photo": photo,
            # Round 2: stock photo, so its head count does not follow the simulated story
            "source": "stock_photo"}


def count_faces_strict(img):
    """Independent, extra-sensitive face count (used by the privacy KPI and tests)."""
    gray = cv2.cvtColor(img, cv2.COLOR_BGR2GRAY)
    return sum(len(c.detectMultiScale(gray, scaleFactor=1.05, minNeighbors=3, minSize=(16, 16))) for c in _CASCADES)


def _cleanup(out_dir):
    files = sorted(out_dir.glob("*.jpg"), key=lambda p: p.stat().st_mtime)
    for old in files[:-KEEP_FILES]:
        try:
            old.unlink()
        except OSError:
            pass
