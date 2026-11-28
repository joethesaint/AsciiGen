/**
 * Auto-calibration: picks ASCII settings that suit a particular picture.
 *
 * Why a CPU pass and not a shader: the numbers needed (luma percentiles, colourfulness,
 * edge density) come from one ~256 px copy of the image, about 65k pixels, which takes
 * 1-2 ms in JS and runs once per load. A GPU reduction could do it too, but it needs
 * extra render targets plus a readback that stalls the pipeline, which is slower here.
 *
 * Pure functions, so they run in Node tests as well as the browser.
 */
(function (root) {
    const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
    const lerp = (a, b, t) => a + (b - a) * t;
    // Same weights as the shader, on display (sRGB) values 0..1.
    const lumaOf = (r, g, b) => (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;

    /**
     * Statistics of RGBA pixels (a copy downscaled to about 256 px).
     *   p2, p50, p98  luma percentiles 0..1 (opaque pixels only)
     *   mean          mean luma 0..1
     *   colorfulness  Hasler-Süsstrunk metric: ~0 grey, ~30 muted, 60+ vivid
     *   edgeDensity   mean Sobel magnitude of luma, 0..~0.5 (busy images are higher)
     *   borderLuma    mean luma of the outer 8% ring: a dark or light background?
     */
    function imageStats(rgba, width, height) {
        const n = width * height;
        const L = new Float32Array(n);
        const hist = new Uint32Array(256);
        let opaque = 0, sumL = 0, sumRG = 0, sumYB = 0, sumRG2 = 0, sumYB2 = 0;
        for (let i = 0; i < n; i++) {
            const r = rgba[i * 4], g = rgba[i * 4 + 1], b = rgba[i * 4 + 2], a = rgba[i * 4 + 3] / 255;
            L[i] = lumaOf(r, g, b) * a; // transparent pixels read as black, as in the shader
            if (a < 0.5) continue;
            opaque++;
            sumL += L[i];
            hist[Math.min(255, Math.round(L[i] * 255))]++;
            const rg = r - g, yb = 0.5 * (r + g) - b;
            sumRG += rg; sumYB += yb; sumRG2 += rg * rg; sumYB2 += yb * yb;
        }
        const m = Math.max(1, opaque);
        const pct = (p) => {
            let acc = 0;
            for (let k = 0; k < 256; k++) { acc += hist[k]; if (acc >= p * m) return k / 255; }
            return 1;
        };
        const mRG = sumRG / m, mYB = sumYB / m;
        const sRG = Math.sqrt(Math.max(0, sumRG2 / m - mRG * mRG));
        const sYB = Math.sqrt(Math.max(0, sumYB2 / m - mYB * mYB));
        const colorfulness = Math.hypot(sRG, sYB) + 0.3 * Math.hypot(mRG, mYB);

        let edge = 0;
        for (let y = 1; y < height - 1; y++) {
            for (let x = 1; x < width - 1; x++) {
                const i = y * width + x;
                const gx = (L[i - width + 1] + 2 * L[i + 1] + L[i + width + 1]) - (L[i - width - 1] + 2 * L[i - 1] + L[i + width - 1]);
                const gy = (L[i + width - 1] + 2 * L[i + width] + L[i + width + 1]) - (L[i - width - 1] + 2 * L[i - width] + L[i - width + 1]);
                edge += Math.hypot(gx, gy);
            }
        }
        const edgeDensity = edge / Math.max(1, (width - 2) * (height - 2)) / 4;

        const bw = Math.max(1, Math.round(Math.min(width, height) * 0.08));
        let bSum = 0, bN = 0;
        for (let y = 0; y < height; y++) {
            for (let x = 0; x < width; x++) {
                if (x < bw || y < bw || x >= width - bw || y >= height - bw) { bSum += L[y * width + x]; bN++; }
            }
        }
        return {
            p2: pct(0.02), p50: pct(0.5), p98: pct(0.98), mean: sumL / m,
            colorfulness, edgeDensity, borderLuma: bSum / Math.max(1, bN),
            aspect: width / height,
        };
    }

    /**
     * Maps statistics to settings for this picture.
     * viewport: { width, height } in CSS px; minCell optionally floors the cell for slow devices.
     * Returns { cell, contrast (x100, like the slider), bias (x100), color, edges, invert, glyphs }.
     */
    function autoCalibrate(stats, viewport) {
        const vw = viewport.width, vh = viewport.height;

        // Contrast: stretch the picture's own tonal range (p2..p98) to about 90% of 0..1.
        // The shader pivots on 0.5, so a narrow range gets a big factor and a full range none.
        const spread = Math.max(0.08, stats.p98 - stats.p2);
        const contrast = clamp(0.9 / spread, 0.9, 2.4);
        // Brightness: centre that range on 0.5 (the shader's pivot) so dark paintings are not
        // crushed to blank cells. Only 70% of the shift, to keep dark pictures moody.
        const bias = clamp(-0.7 * contrast * ((stats.p2 + stats.p98) / 2 - 0.5), -0.3, 0.3);

        // Colour: vivid pictures keep their own hues; greys and sepia read better in mono.
        const color = stats.colorfulness > 22 ? 'source' : 'mono';

        // Cell size, biased fine (sharp): detailed pictures get the most columns across the shown
        // image, calm ones a few less, never coarse. The shown width is limited by the screen's shape.
        const detail = clamp((stats.edgeDensity - 0.02) / 0.10, 0, 1);
        const cols = lerp(110, 180, detail);
        const shownW = Math.min(vw * 0.9, vh * 0.76 * stats.aspect);
        let cell = clamp(Math.round(shownW / cols), 4, 12);
        if (viewport.minCell) cell = Math.max(cell, viewport.minCell);

        // Edge lines help on graphic, high-contrast pictures; they add noise to soft photos.
        const edges = stats.edgeDensity > 0.07 && stats.colorfulness <= 22 || stats.edgeDensity > 0.12;

        // Light background: the glyph ramp puts ink where it is bright, so invert to keep
        // the background quiet and the subject drawn.
        const invert = stats.borderLuma > 0.65;

        // Fine cells have room for the 32-level ramp; bold cells read better with 10.
        // Source colour: the hue carries the picture, and solid block glyphs show it best
        // (letters break a painting's faces into noise). Tried on the real images.
        const glyphs = color === 'source' ? 'blocks' : cell <= 6 ? 'detailed' : 'classic';

        return { cell, contrast: Math.round(contrast * 100), bias: Math.round(bias * 100), color, edges, invert, glyphs };
    }

    const api = { imageStats, autoCalibrate };
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
    else root.Calibrate = api;
})(this);
