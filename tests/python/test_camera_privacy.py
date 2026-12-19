"""Privacy tests for the camera (Hook 7): faces are blurred on the device before anything leaves it."""
import time
from pathlib import Path

import cv2
import pytest

from edge import camera

PHOTOS = sorted(p.name for p in camera.ASSETS.glob("*.jpg"))


def strict_detector_count(img):
    """Both detectors (YuNet + Haar), plain and contrast-boosted image: if they find nothing, faces are gone."""
    return camera.count_faces_strict(img)


def blurred_fraction(photo, out):
    """Share of the picture that the blur changed."""
    img = cv2.imread(str(camera.ASSETS / photo))
    img = cv2.resize(img, (out.shape[1], out.shape[0]), interpolation=cv2.INTER_AREA)
    changed = cv2.absdiff(img, out).max(axis=2) > 40
    return changed.mean()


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


@pytest.mark.parametrize("photo", PHOTOS)
def test_blur_covers_faces_not_the_whole_room(photo, tmp_path):
    """Regression: false detections on the blur itself used to grow into boxes over half the photo."""
    snap = camera.take_snapshot(photo, out_dir=tmp_path, scenario="test")
    out = cv2.imread(str(tmp_path / snap["file"]))
    assert blurred_fraction(photo, out) < 0.4


def test_face_at_the_edge_of_the_frame_is_blurred(tmp_path):
    """Regression: the turned-away woman cut off at the right edge of small_group.jpg was missed by Haar."""
    snap = camera.take_snapshot("small_group.jpg", out_dir=tmp_path, scenario="test")
    out = cv2.imread(str(tmp_path / snap["file"]))
    raw = cv2.imread(str(camera.ASSETS / "small_group.jpg"))
    raw = cv2.resize(raw, (out.shape[1], out.shape[0]), interpolation=cv2.INTER_AREA)
    face = (slice(150, 260), slice(490, 524))   # rows, columns of her eye, nose and mouth
    detail = lambda im: cv2.Laplacian(cv2.cvtColor(im[face], cv2.COLOR_BGR2GRAY), cv2.CV_64F).var()
    assert detail(out) < 0.2 * detail(raw)      # the blur removed at least 80% of the detail


@pytest.mark.parametrize("photo", PHOTOS)
def test_snapshot_is_ready_well_before_the_ai_stops_waiting(photo, tmp_path):
    """node-red/lib/ai.js waits at most 5 s for the photo; leave room for a slower board."""
    start = time.perf_counter()
    camera.take_snapshot(photo, out_dir=tmp_path, scenario="test")
    assert time.perf_counter() - start < 2.5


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


def test_whole_photo_is_blurred_if_a_face_will_not_go_away(tmp_path, monkeypatch):
    """Fail safe: if the self-check keeps finding a face, nothing sharp is saved."""
    monkeypatch.setattr(camera, "_quick_check", lambda img: [(10, 10, 40, 40)])
    snap = camera.take_snapshot("kitchen.jpg", out_dir=tmp_path, scenario="test")
    out = cv2.imread(str(tmp_path / snap["file"]))
    assert cv2.Laplacian(cv2.cvtColor(out, cv2.COLOR_BGR2GRAY), cv2.CV_64F).var() < 5
