"""Synthetic camera model: place a simulator screenshot into a 1280x720 camera frame."""
import cv2
import numpy as np


def camera_frame(shot, seed=0, level="degraded", out=(1280, 720)):
    """level: 'clean' = frontal placement only; 'degraded' = perspective + blur + glare + noise + JPEG q70."""
    rng = np.random.RandomState(seed)
    W, H = out
    h, w = shot.shape[:2]
    bg = np.full((H, W, 3), (34, 31, 29), np.uint8)
    bg = (bg.astype(np.int16) + rng.randint(-4, 5, (H, W, 1))).clip(0, 255).astype(np.uint8)
    if level == "clean":
        jit, sc, rot = 0.0, 0.78, 0.0
    else:
        jit, sc, rot = 0.035, 0.74 + rng.uniform(-0.04, 0.04), rng.uniform(-4, 4)
    dw, dh = w * sc, h * sc
    cx, cy = W / 2 + rng.uniform(-30, 30) * (level != "clean"), H / 2 + rng.uniform(-20, 20) * (level != "clean")
    src = np.float32([[0, 0], [w, 0], [w, h], [0, h]])
    base = np.float32([[-dw / 2, -dh / 2], [dw / 2, -dh / 2], [dw / 2, dh / 2], [-dw / 2, dh / 2]])
    a = np.deg2rad(rot)
    R = np.array([[np.cos(a), -np.sin(a)], [np.sin(a), np.cos(a)]], np.float32)
    dst = base @ R.T + np.float32([cx, cy])
    dst += rng.uniform(-jit, jit, (4, 2)).astype(np.float32) * np.float32([dw, dh])
    M = cv2.getPerspectiveTransform(src, dst.astype(np.float32))
    warped = cv2.warpPerspective(shot, M, (W, H), flags=cv2.INTER_LINEAR)
    mask = cv2.warpPerspective(np.full((h, w), 255, np.uint8), M, (W, H), flags=cv2.INTER_NEAREST)
    frame = np.where(mask[..., None] > 0, warped, bg)
    if level == "clean":
        return frame
    f = frame.astype(np.float32)
    f = cv2.GaussianBlur(f, (0, 0), 1.3)
    gx, gy = rng.uniform(0.3, 0.8) * W, rng.uniform(0.25, 0.8) * H  # glare blob over the screen
    yy, xx = np.mgrid[0:H, 0:W]
    glare = 80 * np.exp(-(((xx - gx) / (0.14 * W)) ** 2 + ((yy - gy) / (0.12 * H)) ** 2))
    f += glare[..., None] * np.array([1.0, 0.98, 0.95], np.float32)
    f *= rng.uniform(0.85, 1.05)
    f += rng.normal(0, 5, f.shape)
    f = f.clip(0, 255).astype(np.uint8)
    ok, buf = cv2.imencode(".jpg", f, [cv2.IMWRITE_JPEG_QUALITY, 70])
    return cv2.imdecode(buf, cv2.IMREAD_COLOR)
