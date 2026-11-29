// Generated face landmarks for Face Morph tests (not a real face).
/** 478 landmarks for a face with mouth opening/width and brow height given as ratios to the eye distance. */
export function fakeFace({ open = 0.1, width = 0.55, brow = 0.25, scale = 1, cx = 0.5, cy = 0.5, W = 640, H = 480 } = {}) {
  const L = Array.from({ length: 478 }, () => ({ x: cx, y: cy, z: 0 }));
  const eye = 0.16 * scale * W; // eye-corner distance in px
  const at = (i, dxPx, dyPx) => { L[i] = { x: cx + dxPx / W, y: cy + dyPx / H, z: 0 }; };
  at(33, -eye / 2, -0.1 * H * scale); at(263, eye / 2, -0.1 * H * scale);
  at(61, -width * eye / 2, 0.12 * H * scale); at(291, width * eye / 2, 0.12 * H * scale);
  at(13, 0, 0.12 * H * scale - open * eye / 2); at(14, 0, 0.12 * H * scale + open * eye / 2);
  at(159, -0.3 * eye, -0.1 * H * scale); at(105, -0.3 * eye, -0.1 * H * scale - brow * eye);
  at(386, 0.3 * eye, -0.1 * H * scale); at(334, 0.3 * eye, -0.1 * H * scale - brow * eye);
  return L;
}

