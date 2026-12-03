//! The image adjustments of the application (E5b-2b): glow, sharpen, saturation, contrast and
//! vignette on the render's linear image, before the tone curve (`--finish`). The same arithmetic
//! as `src/core/image-finish.ts`, operation by operation (f64 sums stored as f32, as JavaScript
//! does with a `Float32Array`), so a render from the command line gets the bits the interface
//! gives it: both sides pin the same hash ([`tests`], `tests/e5b2a-image-finish.test.ts`).

use rt_core::fmath::powf;
use rt_core::image::Film;

/// The five adjustments: glow, sharpen and vignette 0 to 1; saturation and contrast −1 to 1.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct Finish {
    pub bloom: f64,
    pub sharpen: f64,
    pub saturation: f64,
    pub contrast: f64,
    pub vignette: f64,
}

const GLOW_THRESHOLD: f64 = 1.0;
const GLOW_KNEE: f64 = 0.25;
const GLOW_NARROW: f64 = 0.008;
const GLOW_WIDE: f64 = 0.04;
const GLOW_NARROW_MIX: f64 = 0.6;
const GLOW_GAIN: f64 = 0.9;
const SHARPEN_GAIN: f64 = 1.6;
const SHARPEN_TOP: f64 = 0.9999;
const MIDDLE_GREY: f64 = 0.18;
const VIGNETTE_GAIN: f64 = 0.85;
const CONTRAST_STEPS: usize = 4096;
/// Opaque coverage, give or take the rounding of the mean (`src/render/tiles.ts` `OPAQUE`).
const OPAQUE: f64 = 1.0 - 1e-6;

impl Finish {
    /// `glow,sharpen,saturation,contrast,vignette`, each within its range; none on is `None`.
    pub fn parse(text: &str) -> Result<Option<Finish>, String> {
        let wrong = || {
            format!("--finish expects glow,sharpen,saturation,contrast,vignette (got \"{text}\")")
        };
        let v: Vec<f64> = text
            .split(',')
            .map(|s| s.trim().parse::<f64>().ok().filter(|x| x.is_finite()))
            .collect::<Option<_>>()
            .ok_or_else(wrong)?;
        let [bloom, sharpen, saturation, contrast, vignette] = v[..] else {
            return Err(wrong());
        };
        let f = Finish {
            bloom: bloom.clamp(0.0, 1.0),
            sharpen: sharpen.clamp(0.0, 1.0),
            saturation: saturation.clamp(-1.0, 1.0),
            contrast: contrast.clamp(-1.0, 1.0),
            vignette: vignette.clamp(0.0, 1.0),
        };
        let none = [bloom, sharpen, saturation, contrast, vignette]
            .iter()
            .all(|&x| x == 0.0);
        Ok((!none && f != Finish::default()).then_some(f))
    }

    /// The film with the adjustments, one sample a pixel; `gain` is the exposure as a factor.
    pub fn apply(&self, film: &Film, gain: f32) -> Film {
        let (w, h) = (film.width as usize, film.height as usize);
        let rgb = film.resolve();
        let alpha = film.resolve_alpha();
        let mut straight = Vec::with_capacity(w * h * 4);
        for (px, &a) in rgb.chunks_exact(3).zip(&alpha) {
            for &c in px {
                straight.push(if f64::from(a) >= OPAQUE {
                    c
                } else if a > 0.0 {
                    c / a
                } else {
                    0.0
                });
            }
            straight.push(a);
        }
        let out = self.linear(&straight, w, h, f64::from(gain));
        let mut done = Film::new(film.width, film.height);
        for (i, px) in out.chunks_exact(4).enumerate() {
            let a = px[3];
            for (d, &v) in done.rgb[i * 3..i * 3 + 3].iter_mut().zip(px) {
                *d = if f64::from(a) >= OPAQUE { v } else { v * a };
            }
            done.alpha[i] = a;
            done.weight[i] = 1.0;
        }
        done
    }

    /// `finishLinear` of image-finish.ts: straight linear RGBA in and out, alpha as it was.
    pub fn linear(&self, rgba: &[f32], w: usize, h: usize, gain: f64) -> Vec<f32> {
        let g = if gain > 0.0 && gain.is_finite() {
            gain
        } else {
            1.0
        };
        let mut e = vec![0.0f32; w * h * 3];
        for p in 0..w * h {
            for c in 0..3 {
                let v = f64::from(rgba[p * 4 + c]) * g;
                e[p * 3 + c] = if v > 0.0 && v.is_finite() {
                    v as f32
                } else {
                    0.0
                };
            }
        }
        if self.bloom > 0.0 {
            glow(&mut e, w, h, self.bloom);
        }
        if self.sharpen > 0.0 {
            sharpen(&mut e, w, h, self.sharpen);
        }
        if self.saturation != 0.0 || self.contrast != 0.0 {
            colour(&mut e, self.saturation, self.contrast);
        }
        let mut out = vec![0.0f32; w * h * 4];
        for y in 0..h {
            for x in 0..w {
                let p = y * w + x;
                let a = rgba[p * 4 + 3];
                out[p * 4 + 3] = a;
                if a > 0.0 {
                    let keep = if self.vignette > 0.0 {
                        vignette_at(x, y, w, h, self.vignette)
                    } else {
                        1.0
                    };
                    let k = keep / g;
                    for c in 0..3 {
                        out[p * 4 + c] = (f64::from(e[p * 3 + c]) * k) as f32;
                    }
                }
            }
        }
        out
    }
}

/// `Math.round`.
fn round(x: f64) -> f64 {
    (x + 0.5).floor()
}

fn box_radius(sigma: f64) -> usize {
    round(((4.0 * sigma * sigma + 1.0).sqrt() - 1.0) / 2.0).max(1.0) as usize
}

/// One box blur of radius `r` along lines of `n` values `step` apart, the line starting at `at`.
fn box_line(src: &[f32], dst: &mut [f32], at: usize, step: usize, n: usize, r: usize) {
    let mut sum = 0.0f64;
    let mut count = 0.0f64;
    for i in 0..=r.min(n - 1) {
        sum += f64::from(src[at + i * step]);
        count += 1.0;
    }
    for i in 0..n {
        dst[at + i * step] = (sum / count) as f32;
        if i + r + 1 < n {
            sum += f64::from(src[at + (i + r + 1) * step]);
            count += 1.0;
        }
        if i >= r {
            sum -= f64::from(src[at + (i - r) * step]);
            count -= 1.0;
        }
    }
}

fn gaussian(a: &mut [f32], b: &mut [f32], w: usize, h: usize, sigma: f64) {
    let r = box_radius(sigma);
    for _ in 0..3 {
        for y in 0..h {
            for c in 0..3 {
                box_line(a, b, y * w * 3 + c, 3, w, r);
            }
        }
        for x in 0..w {
            for c in 0..3 {
                box_line(b, a, x * 3 + c, w * 3, h, r);
            }
        }
    }
}

fn glow_share(m: f64) -> f64 {
    let (t, k) = (GLOW_THRESHOLD, GLOW_KNEE);
    if m <= t - k {
        return 0.0;
    }
    let soft = if m < t + k {
        ((m - t + k) * (m - t + k)) / (4.0 * k)
    } else {
        m - t
    };
    soft / m
}

fn glow(e: &mut [f32], w: usize, h: usize, amount: f64) {
    let lines = h as f64;
    let d = round(lines / 360.0).max(1.0);
    let di = d as usize;
    let (sw, sh) = (w.div_ceil(di), h.div_ceil(di));
    let mut small = vec![0.0f32; sw * sh * 3];
    let mut counts = vec![0.0f32; sw * sh];
    let mut any = false;
    for y in 0..h {
        for x in 0..w {
            let p = (y * w + x) * 3;
            let q = (y / di) * sw + x / di;
            counts[q] += 1.0;
            let share = glow_share(f64::from(e[p].max(e[p + 1]).max(e[p + 2])));
            if share <= 0.0 {
                continue;
            }
            any = true;
            for c in 0..3 {
                small[q * 3 + c] =
                    (f64::from(small[q * 3 + c]) + f64::from(e[p + c]) * share) as f32;
            }
        }
    }
    if !any {
        return;
    }
    for (px, &n) in small.chunks_exact_mut(3).zip(&counts) {
        for v in px {
            *v = (f64::from(*v) / f64::from(n)) as f32;
        }
    }
    let mut scratch = vec![0.0f32; small.len()];
    gaussian(&mut small, &mut scratch, sw, sh, (GLOW_NARROW * lines) / d);
    let mut wide = small.clone();
    gaussian(&mut wide, &mut scratch, sw, sh, (GLOW_WIDE * lines) / d);
    let mix_n = GLOW_NARROW_MIX * GLOW_GAIN * amount;
    let mix_w = (1.0 - GLOW_NARROW_MIX) * GLOW_GAIN * amount;
    for (n, &wd) in small.iter_mut().zip(&wide) {
        *n = (f64::from(*n) * mix_n + f64::from(wd) * mix_w) as f32;
    }
    let between = |i: usize, n: usize| {
        let f = ((i as f64 + 0.5) / d - 0.5).min((n - 1) as f64).max(0.0);
        let i0 = f.floor() as usize;
        (i0, (i0 + 1).min(n - 1), f - f.floor())
    };
    for y in 0..h {
        let (y0, y1, ty) = between(y, sh);
        for x in 0..w {
            let (x0, x1, tx) = between(x, sw);
            let p = (y * w + x) * 3;
            for c in 0..3 {
                let at = |yy: usize, xx: usize| f64::from(small[(yy * sw + xx) * 3 + c]);
                let top = at(y0, x0) * (1.0 - tx) + at(y0, x1) * tx;
                let bottom = at(y1, x0) * (1.0 - tx) + at(y1, x1) * tx;
                e[p + c] = (f64::from(e[p + c]) + (top * (1.0 - ty) + bottom * ty)) as f32;
            }
        }
    }
}

fn sharpen(e: &mut [f32], w: usize, h: usize, amount: f64) {
    let k = SHARPEN_GAIN * amount;
    let v: Vec<f32> = e
        .iter()
        .map(|&x| {
            let x = f64::from(x);
            if x > 0.0 {
                (x / (1.0 + x)) as f32
            } else {
                0.0
            }
        })
        .collect();
    for y in 0..h {
        let (ya, yb) = (y.saturating_sub(1), (y + 1).min(h - 1));
        for x in 0..w {
            let (xa, xb) = (x.saturating_sub(1), (x + 1).min(w - 1));
            for c in 0..3 {
                let at = |yy: usize, xx: usize| f64::from(v[(yy * w + xx) * 3 + c]);
                let centre = at(y, x);
                let blur = (at(ya, xa)
                    + at(ya, xb)
                    + at(yb, xa)
                    + at(yb, xb)
                    + 2.0 * (at(ya, x) + at(yb, x) + at(y, xa) + at(y, xb))
                    + 4.0 * centre)
                    / 16.0;
                if centre >= SHARPEN_TOP {
                    continue;
                }
                let out =
                    (centre + (1.0 - centre) / 2.0).min((centre + k * (centre - blur)).max(0.0));
                e[(y * w + x) * 3 + c] = (out / (1.0 - out)) as f32;
            }
        }
    }
}

/// The exponent of the contrast: half the slope at −1, twice at 1.
fn contrast_power(contrast: f64) -> f64 {
    if contrast >= 0.0 {
        1.0 + contrast
    } else {
        1.0 + contrast / 2.0
    }
}

fn colour(e: &mut [f32], saturation: f64, contrast: f64) {
    let table: Option<Vec<f32>> = (contrast != 0.0).then(|| {
        let k = contrast_power(contrast) as f32;
        (0..=CONTRAST_STEPS)
            .map(|i| match i {
                0 => 0.0,
                CONTRAST_STEPS => 1.0,
                _ => {
                    let u = i as f64 / CONTRAST_STEPS as f64;
                    let a = f64::from(powf(u as f32, k));
                    let b = f64::from(powf((1.0 - u) as f32, k));
                    (a / (a + b)) as f32
                }
            })
            .collect()
    });
    let sat = 1.0 + saturation;
    for px in e.chunks_exact_mut(3) {
        let mut v = [f64::from(px[0]), f64::from(px[1]), f64::from(px[2])];
        if saturation != 0.0 {
            let y = 0.2126 * v[0] + 0.7152 * v[1] + 0.0722 * v[2];
            for x in &mut v {
                *x = (y + (*x - y) * sat).max(0.0);
            }
        }
        if let Some(table) = &table {
            for x in &mut v {
                if *x > 0.0 {
                    let u = (*x / (*x + MIDDLE_GREY)) * CONTRAST_STEPS as f64;
                    let i = (u.floor() as usize).min(CONTRAST_STEPS - 1);
                    let (a, b) = (f64::from(table[i]), f64::from(table[i + 1]));
                    let t = a + (b - a) * (u - i as f64);
                    if t < 0.999999 {
                        *x = (MIDDLE_GREY * t) / (1.0 - t);
                    }
                } else {
                    *x = 0.0;
                }
            }
        }
        for (p, &x) in px.iter_mut().zip(&v) {
            *p = x as f32;
        }
    }
}

fn vignette_at(x: usize, y: usize, w: usize, h: usize, amount: f64) -> f64 {
    let (w, h) = (w as f64, h as f64);
    let dx = (x as f64 + 0.5 - w / 2.0) / (w / 2.0);
    let dy = (y as f64 + 0.5 - h / 2.0) / (h / 2.0);
    let r2 = (dx * dx + dy * dy) / 2.0;
    let keep = 1.0 - VIGNETTE_GAIN * amount * r2 * r2.sqrt();
    if keep > 0.0 {
        keep
    } else {
        0.0
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// FNV-1a over the bytes of `finishLinear` on [`picture`]: src/core/image-finish.ts gives the
    /// same (tests/e5b2a-image-finish.test.ts reads this constant).
    pub const PINNED_FINISH: u32 = 0xce3d_93d0;

    /// A 60 × 800 picture (its glow is made at half size) with a gradient, lights and coverage.
    fn picture() -> (Vec<f32>, usize, usize) {
        let (w, h) = (60usize, 800usize);
        let mut v = Vec::with_capacity(w * h * 4);
        for y in 0..h {
            for x in 0..w {
                let lit = if (x * 7 + y * 13) % 97 == 0 {
                    40.0
                } else {
                    0.0
                };
                v.push(((x * 3 + y) % 64) as f32 / 64.0 + lit);
                v.push(((x + y * 5) % 128) as f32 / 128.0 + lit / 2.0);
                v.push((y % 32) as f32 / 16.0);
                v.push(if x < 4 {
                    0.0
                } else {
                    0.25 * (1 + x % 4) as f32
                });
            }
        }
        (v, w, h)
    }

    #[test]
    fn gives_the_bits_of_the_interface() {
        let (v, w, h) = picture();
        let f = Finish::parse("0.7,0.4,-0.3,0.6,0.5").unwrap().unwrap();
        let out = f.linear(&v, w, h, 1.5);
        let hash = out
            .iter()
            .flat_map(|x| x.to_le_bytes())
            .fold(0x811c_9dc5u32, |a, b| {
                (a ^ u32::from(b)).wrapping_mul(0x0100_0193)
            });
        assert_eq!(hash, PINNED_FINISH, "{hash:#010x}");
    }

    #[test]
    fn reads_its_option() {
        assert_eq!(Finish::parse("0,0,0,0,0"), Ok(None));
        let f = Finish::parse("2, 0, -3, 0.5, 0").unwrap().unwrap();
        assert_eq!((f.bloom, f.saturation, f.contrast), (1.0, -1.0, 0.5));
        for bad in ["", "1,2", "a,0,0,0,0", "0,0,0,0,0,0", "nan,0,0,0,0"] {
            assert!(Finish::parse(bad).is_err(), "{bad}");
        }
    }

    #[test]
    fn leaves_the_coverage_and_darkens_the_corners_of_a_film() {
        use rt_core::color::Rgb;
        let mut film = Film::new(9, 9);
        for y in 0..9 {
            for x in 0..9 {
                film.splat(x, y, Rgb::new(0.5, 0.5, 0.5));
                film.splat(x, y, Rgb::new(0.5, 0.5, 0.5));
            }
        }
        let f = Finish::parse("0,0,0,0,1").unwrap().unwrap();
        let out = f.apply(&film, 2.0);
        let px = out.resolve();
        assert!((px[(4 * 9 + 4) * 3] - 0.5).abs() < 1e-6);
        assert!(px[0] < 0.35 && px[0] > 0.0);
        assert_eq!(out.resolve_alpha(), film.resolve_alpha());
    }
}
