"""Privacy tests for the camera (Hook 7): faces are blurred on the device before anything leaves it."""
from pathlib import Path

import cv2
import pytest

from edge import camera

PHOTOS = sorted(p.name for p in camera.ASSETS.glob("*.jpg"))


def strict_detector_count(img):
    """A MORE sensitive detector than the one used for blurring: if it finds nothing, faces are gone."""
    gray = cv2.cvtColor(img, cv2.COLOR_BGR2GRAY)
    total = 0
    for name in ("haarcascade_frontalface_default.xml", "haarcascade_frontalface_alt2.xml",
                 "haarcascade_profileface.xml"):
        casc = cv2.CascadeClassifier(cv2.data.haarcascades + name)
        total += len(casc.detectMultiScale(gray, scaleFactor=1.05, minNeighbors=3, minSize=(16, 16)))
    return total


def test_we_have_scenario_photos():
    assert len(PHOTOS) >= 3


@pytest.mark.parametrize("photo", PHOTOS)
def test_raw_photo_has_faces(photo):
    img = cv2.imread(str(camera.ASSETS / photo))
    assert len(camera.detect_faces(img)) >= 1


@pytest.mark.parametrize("photo", PHOTOS)
def test_no_face_detectable_after_blur(photo, tmp_path):
    snap = camera.take_snapshot(photo, out_dir=tmp_path, scenario="test")
    out = cv2.imread(str(tmp_path / snap["file"]))
    assert out is not None
    assert strict_detector_count(out) == 0
    assert snap["faces_blurred"] >= 1
    assert snap["people_count"] == snap["faces_blurred"]


def test_only_the_blurred_file_is_written(tmp_path):
    snap = camera.take_snapshot(PHOTOS[0], out_dir=tmp_path, scenario="test")
    files = list(tmp_path.iterdir())
    assert [f.name for f in files] == [snap["file"]]
    assert max(cv2.imread(str(files[0])).shape[:2]) <= camera.MAX_SIDE_PX   # small: cheap to send


def test_old_snapshots_are_cleaned_up(tmp_path):
    for i in range(camera.KEEP_FILES + 5):
        (tmp_path / f"old_{i:03d}.jpg").write_bytes(b"x")
    camera.take_snapshot(PHOTOS[0], out_dir=tmp_path, scenario="test")
    assert len(list(tmp_path.glob("*.jpg"))) <= camera.KEEP_FILES
