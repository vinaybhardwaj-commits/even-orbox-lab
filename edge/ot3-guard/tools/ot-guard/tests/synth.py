"""Deterministic synthetic scenes (random rectangles / text / texture). No real OT frames anywhere."""
import numpy as np

W, H = 640, 360


def scene(seed=7):
    import cv2
    rng = np.random.RandomState(seed)
    img = np.tile(np.linspace(70, 150, W, dtype=np.float32), (H, 1))
    img = img.astype(np.uint8)
    for _ in range(90):
        x, y = rng.randint(0, W - 30), rng.randint(0, H - 30)
        w, h = rng.randint(14, 90), rng.randint(14, 70)
        cv2.rectangle(img, (x, y), (x + w, y + h), int(rng.randint(10, 245)), -1 if rng.rand() < .6 else 2)
    for _ in range(25):
        cv2.putText(img, "".join(rng.choice(list("ABCDEFGHKMNRSTX0123456789"), 4)),
                    (rng.randint(0, W - 90), rng.randint(20, H - 5)), cv2.FONT_HERSHEY_SIMPLEX,
                    rng.uniform(.5, 1.0), int(rng.randint(0, 255)), 2)
    for _ in range(60):
        cv2.circle(img, (rng.randint(0, W), rng.randint(0, H)), rng.randint(3, 14), int(rng.randint(0, 255)), -1)
    return cv2.GaussianBlur(img, (3, 3), 0.8)


def noisy(img, seed, sigma=1.5):
    rng = np.random.RandomState(seed)
    return np.clip(img.astype(np.float32) + rng.normal(0, sigma, img.shape), 0, 255).astype(np.uint8)


def shifted(img, dx, dy=0):
    import cv2
    return cv2.warpAffine(img, np.float32([[1, 0, dx], [0, 1, dy]]), (W, H), borderMode=cv2.BORDER_REFLECT)


def rotated(img, deg):
    import cv2
    return cv2.warpAffine(img, cv2.getRotationMatrix2D((W / 2, H / 2), deg, 1.0), (W, H),
                          borderMode=cv2.BORDER_REFLECT)
