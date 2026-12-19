# Face detector model

`face_detection_yunet_2023mar.onnx` (230 KB) is **YuNet**, a small neural face detector from the
OpenCV model zoo (https://github.com/opencv/opencv_zoo/tree/main/models/face_detection_yunet),
MIT licence (see `LICENSE`, copyright Shiqi Yu). OpenCV runs it with `cv2.FaceDetectorYN`.

`edge/camera.py` uses it, together with OpenCV's Haar detectors, to find faces and blur them on the
device before any photo is saved.
