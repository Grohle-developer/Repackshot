//! Tests of the woven material (M5a): the weave diagrams and their periods, the thread counts of
//! each direction, the fibres' pitch, the highlight across the thread on top (and how it turns
//! with the weft), wear, and the energy the shading keeps.

use super::woven::{Weave, Woven, TWIST_MAX_DEG, WEAVES};
use super::*;
use crate::bsdf::{Bsdf, Lobes};
use crate::color::Rgb;
use crate::rng::Pcg32;

const ALL: [Weave; WEAVES] = [
    Weave::Plain,
    Weave::Twill21,
    Weave::Twill31,
    Weave::Satin5,
    Weave::Basket,
    Weave::Herringbone,
    Weave::Knit,
    Weave::Gabardine,
];

/// A fabric of 0.8 mm between warp threads and 0.6 mm between weft threads, red against blue.
fn fabric(weave: Weave) -> Woven {
    Woven {
        warp: Rgb::new(0.7, 0.2, 0.1),
        weft: Rgb::new(0.1, 0.3, 0.7),
        pitch_warp_mm: 0.8,
        pitch_weft_mm: 0.6,
        relief: 0.5,
        twist: 1.0,
        width: 0.86,
        fibre_roughness: 0.4,
        anisotropy: 0.8,
        sheen: 0.5,
        wear: 0.0,
        weave,
        tilt: (0.0, 1.0),
    }
    .with_tilt()
}

/// The `PATN` of a fabric: warp pitch 0.8 mm, weft 0.6 mm.
fn pattern(weave: u32) -> Pattern {
    let mut params = [0.0; PARAMS];
    // Relief, twist, weft pitch, thread width, fibre roughness, highlight width, sheen, wear.
    params[..8].copy_from_slice(&[0.5, 1.0, 0.6, 0.86, 0.4, 0.2, 0.5, 0.0]);
    Pattern {
        material: 0,
        kind: PATTERN_WOVEN,
        color_a: Rgb::new(0.7, 0.2, 0.1),
        color_b: Rgb::new(0.1, 0.3, 0.7),
        scale_mm: 0.8,
        params,
        variant: weave,
        seed: 0,
    }
}

/// The fabric laid flat on the plane z = 0 of the mesh's space, seen from above: warp threads
/// along y, weft along x.
fn flat(w: &Woven, u: f32, v: f32) -> Sampled {
    let at = Placement::IDENTITY;
    sample_woven(w, &at, Vec3::new(u, v, 0.0), Vec3::new(0.0, 0.0, 1.0))
}

#[test]
fn the_recipe_reads_the_patn_numbers_and_unknown_weaves_are_plain() {
    let p = pattern(3);
    let Some(Recipe::Woven(w)) = p.recipe() else {
        panic!("woven")
    };
    assert_eq!((w.pitch_warp_mm, w.pitch_weft_mm), (0.8, 0.6));
    assert_eq!(w.weave, Weave::Satin5);
    assert!((w.anisotropy - 0.8).abs() < 1.0e-6, "1 - highlight width");
    assert_eq!((w.relief, w.twist, w.sheen, w.wear), (0.5, 1.0, 0.5, 0.0));
    // A weft pitch of 0 means the warp's; an unknown weave is plain; a thread width of 0 is the
    // default one.
    let mut q = pattern(99);
    q.params[2] = 0.0;
    q.params[3] = 0.0;
    let Some(Recipe::Woven(w)) = q.recipe() else {
        panic!("woven")
    };
    assert_eq!(
        (w.weave, w.pitch_weft_mm, w.width),
        (Weave::Plain, 0.8, 0.86)
    );
    // No scale, no fabric.
    q.scale_mm = 0.0;
    assert!(q.recipe().is_none());
    // Over-range values are held.
    let mut r = pattern(0);
    r.params[..8].copy_from_slice(&[5.0, 5.0, 0.6, 5.0, 5.0, 5.0, 5.0, 5.0]);
    let Some(Recipe::Woven(w)) = r.recipe() else {
        panic!("woven")
    };
    assert_eq!(
        (
            w.relief,
            w.twist,
            w.width,
            w.fibre_roughness,
            w.sheen,
            w.wear
        ),
        (1.0, 1.0, 0.98, 1.0, 1.0, 1.0)
    );
    assert_eq!(w.anisotropy, 0.0);
}

#[test]
fn every_weave_repeats_at_its_period_and_at_no_smaller_one() {
    for weave in ALL {
        if weave == Weave::Knit {
            continue;
        }
        let (pi, pj) = weave.period();
        let w = fabric(weave);
        // The diagram repeats.
        for i in -6..6 {
            for j in -6..6 {
                assert_eq!(
                    weave.warp_up(i, j),
                    weave.warp_up(i + pi, j),
                    "{weave:?} {i},{j}"
                );
                assert_eq!(weave.warp_up(i, j), weave.warp_up(i, j + pj));
            }
        }
        // And the surface does, at that many threads of each direction (the two pitches differ).
        for (u, v) in [(0.13f32, 0.41f32), (2.2, 0.9), (0.55, 3.1)] {
            let s = w.sample(u, v);
            let t = w.sample(u + pi as f32 * 0.8, v + pj as f32 * 0.6);
            assert_eq!(s.warp, t.warp, "{weave:?}");
            assert!((s.height - t.height).abs() < 1.0e-4, "{weave:?}");
            // Not at the other pitch: the threads of the two directions are not as far apart.
            let off = w.sample(u + pi as f32 * 0.6, v + pj as f32 * 0.8);
            assert!(
                weave == Weave::Basket
                    || (s.height - off.height).abs() > 1.0e-5
                    || s.warp != off.warp,
                "{weave:?}: the pitches differ"
            );
        }
        // No smaller period: some crossing differs when shifted by any proper divisor.
        for d in (1..pi).filter(|d| pi % d == 0) {
            let differs =
                (0..pi).any(|i| (0..pj).any(|j| weave.warp_up(i, j) != weave.warp_up(i + d, j)));
            assert!(differs, "{weave:?} along the warp's row repeats at {d}");
        }
        for d in (1..pj).filter(|d| pj % d == 0) {
            let differs =
                (0..pi).any(|i| (0..pj).any(|j| weave.warp_up(i, j) != weave.warp_up(i, j + d)));
            assert!(differs, "{weave:?} along the weft's column repeats at {d}");
        }
    }
    // A knit's stitches are as wide as the warp pitch and as high as the weft's.
    let k = fabric(Weave::Knit);
    for (u, v) in [(0.3f32, 0.2f32), (1.7, 1.1)] {
        let (a, b) = (k.height(u, v), k.height(u + 0.8, v + 0.6));
        assert!((a - b).abs() < 1.0e-4, "{a} {b}");
    }
}

#[test]
fn the_weaves_have_their_floats_and_diagonals() {
    let over = |w: Weave| -> usize {
        let (pi, pj) = w.period();
        (0..pi)
            .flat_map(|i| (0..pj).map(move |j| (i, j)))
            .filter(|&(i, j)| w.warp_up(i, j))
            .count()
    };
    // The share of crossings with the warp on top.
    assert_eq!(over(Weave::Plain) * 2, 4);
    assert_eq!(over(Weave::Twill21) * 3, 2 * 9);
    assert_eq!(over(Weave::Twill31) * 4, 3 * 16);
    assert_eq!(over(Weave::Satin5) * 5, 4 * 25);
    assert_eq!(over(Weave::Basket) * 2, 16);
    assert_eq!(over(Weave::Herringbone) * 2, 12 * 4);
    assert_eq!(over(Weave::Gabardine) * 5, 3 * 25);
    // Twills run in diagonals: the same crossing one thread over and one down.
    for w in [Weave::Twill21, Weave::Twill31] {
        for i in 0..8 {
            for j in 0..8 {
                assert_eq!(w.warp_up(i, j), w.warp_up(i + 1, j - 1), "{w:?}");
            }
        }
    }
    // Herringbone: the diagonal runs one way for six warp threads, the other for the next six.
    let h = Weave::Herringbone;
    for j in 0..8 {
        for i in 0..5 {
            assert_eq!(h.warp_up(i, j), h.warp_up(i + 1, j - 1), "rising {i},{j}");
        }
        for i in 6..11 {
            assert_eq!(h.warp_up(i, j), h.warp_up(i + 1, j + 1), "falling {i},{j}");
        }
        // The turn is a mirror: thread 5 and thread 6 are the same, and so on outwards.
        for d in 0..6 {
            assert_eq!(h.warp_up(5 - d, j), h.warp_up(6 + d, j));
        }
    }
    // Gabardine is a steep twill: it moves two weft threads for each warp thread (63 degrees),
    // not one, and floats over three.
    let g = Weave::Gabardine;
    for i in 0..10 {
        for j in 0..10 {
            assert_eq!(g.warp_up(i, j), g.warp_up(i + 1, j - 2));
        }
    }
    assert!((0..5).any(|j| g.warp_up(0, j) != g.warp_up(0, j + 1)));
    assert!((0..5).any(|j| g.warp_up(1, j - 1) != g.warp_up(0, j)));
    // Satin never shows the weft at two neighbouring crossings, not even diagonally; the basket
    // moves its threads in pairs.
    let weft = |i, j| !Weave::Satin5.warp_up(i, j);
    for i in 0..10 {
        for j in 0..10 {
            assert!(!(weft(i, j) && (weft(i + 1, j) || weft(i, j + 1))));
            assert!(!(weft(i, j) && (weft(i + 1, j + 1) || weft(i + 1, j - 1))));
            let b = Weave::Basket;
            assert_eq!(b.warp_up(2 * i, j), b.warp_up(2 * i + 1, j));
            assert_eq!(b.warp_up(i, 2 * j), b.warp_up(i, 2 * j + 1));
            assert_ne!(b.warp_up(2 * i, j), b.warp_up(2 * i + 2, j));
        }
    }
}

/// Mean over a 24 x 24 mm patch (thirty threads each way): colour and warp share.
fn means(w: &Woven) -> (Rgb, f32) {
    let (mut col, mut warp, mut n) = (Rgb::BLACK, 0.0f32, 0);
    for a in 0..300 {
        for b in 0..300 {
            let s = w.sample(a as f32 * 0.0803 + 0.011, b as f32 * 0.0797 + 0.007);
            col += s.color;
            warp += s.warp;
            n += 1;
        }
    }
    let k = 1.0 / n as f32;
    (col * k, warp * k)
}

#[test]
fn weaves_cover_with_their_warp_share_and_average_to_the_preview_colour() {
    let mut bad = Vec::new();
    for weave in ALL {
        let w = Woven {
            pitch_weft_mm: 0.8,
            ..fabric(weave)
        };
        let (mean, warp) = means(&w);
        let want = w.mean_color();
        eprintln!("{weave:?}: warp {warp}, mean {mean:?} vs {want:?}");
        if (warp - weave.warp_share()).abs() >= 0.035 {
            bad.push(format!("{weave:?} warp {warp}"));
        }
        let tolerance = if weave == Weave::Knit { 0.03 } else { 0.02 };
        for (m, x) in [(mean.r, want.r), (mean.g, want.g), (mean.b, want.b)] {
            if (m / x - 1.0).abs() >= tolerance {
                bad.push(format!("{weave:?}: {m} vs {x}"));
            }
        }
    }
    assert!(bad.is_empty(), "{bad:#?}");
}

#[test]
fn threads_per_centimetre_of_each_direction_set_the_pitches() {
    // A plain weave 0.5 mm between warps and 2 mm between wefts: along u the colour changes
    // every 0.5 mm and along v every 2 mm.
    let w = Woven {
        pitch_warp_mm: 0.5,
        pitch_weft_mm: 2.0,
        ..fabric(Weave::Plain)
    };
    let along_u: Vec<f32> = (0..400)
        .map(|k| w.sample(k as f32 * 0.01, 1.0).warp)
        .collect();
    let along_v: Vec<f32> = (0..400)
        .map(|k| w.sample(0.25, k as f32 * 0.01).warp)
        .collect();
    let changes = |s: &[f32]| s.windows(2).filter(|p| p[0] != p[1]).count();
    // 4 mm: 8 warp threads and 2 weft threads (each change is a crossing).
    assert!(
        (6..=9).contains(&changes(&along_u)),
        "{}",
        changes(&along_u)
    );
    assert!(
        (1..=3).contains(&changes(&along_v)),
        "{}",
        changes(&along_v)
    );
}

#[test]
fn a_thinner_thread_leaves_wider_gaps_and_a_flatter_fabric_a_smaller_relief() {
    let gaps = |width: f32| {
        let w = Woven {
            width,
            ..fabric(Weave::Plain)
        };
        let mut n = 0;
        for a in 0..100 {
            for b in 0..100 {
                if w.height(a as f32 * 0.0211 + 0.003, b as f32 * 0.0191 + 0.002) <= 0.0 {
                    n += 1;
                }
            }
        }
        f32::from(n as u16) / 10000.0
    };
    let (thin, mid, thick) = (gaps(0.5), gaps(0.8), gaps(0.98));
    assert!(thin > mid && mid > thick, "{thin} {mid} {thick}");
    assert!(thick < 0.05 && thin > 0.2, "{thick} {thin}");
    // The relief is the weave depth over half a pitch (the smaller one).
    let tallest = |relief: f32| {
        let w = Woven {
            relief,
            ..fabric(Weave::Plain)
        };
        (0..900)
            .map(|k| w.height((k % 30) as f32 * 0.04, (k / 30) as f32 * 0.03))
            .fold(0.0f32, f32::max)
    };
    assert!((tallest(1.0) - 0.5 * 0.6).abs() < 0.03, "{}", tallest(1.0));
    assert!((tallest(0.5) * 2.0 - tallest(1.0)).abs() < 1.0e-4);
    assert_eq!(tallest(0.0), 0.0);
}

#[test]
fn the_fibres_pitch_turns_the_highlight_band_the_mirror_way_for_warp_and_weft() {
    let a = Vec3::new(1.0, 0.0, 0.0);
    let b = Vec3::new(0.0, 1.0, 0.0);
    // Find a warp-on-top and a weft-on-top point of a plain weave.
    let w = fabric(Weave::Plain);
    let warp = w.sample(0.4, 0.3);
    let weft = w.sample(0.4 + 0.8, 0.3);
    assert!(warp.warp > 0.5 && weft.warp < 0.5, "plain alternates");
    let angle = TWIST_MAX_DEG.to_radians();
    let (s, c) = angle.sin_cos();
    let across_warp = w.across(&warp, a, b);
    let across_weft = w.across(&weft, a, b);
    // Across the warp (along u) turned towards v, across the weft (along v) turned towards u.
    assert!(
        (across_warp - Vec3::new(c, s, 0.0)).length() < 1.0e-4,
        "{across_warp:?}"
    );
    assert!(
        (across_weft - Vec3::new(s, c, 0.0)).length() < 1.0e-4,
        "{across_weft:?}"
    );
    assert!((across_warp.length() - 1.0).abs() < 1.0e-5);
    // Mirrored in the diagonal: swapping the two axes swaps the two.
    assert!((across_warp.x - across_weft.y).abs() < 1.0e-5);
    assert!((across_warp.y - across_weft.x).abs() < 1.0e-5);
    // Half the twist, half the angle; none, the axes themselves.
    let half = Woven { twist: 0.5, ..w }.with_tilt();
    let t = half.across(&half.sample(0.4, 0.3), a, b);
    assert!((t.y.atan2(t.x).to_degrees() - TWIST_MAX_DEG * 0.5).abs() < 0.01);
    let none = Woven { twist: 0.0, ..w }.with_tilt();
    assert_eq!(none.across(&none.sample(0.4, 0.3), a, b), a);
    assert_eq!(none.across(&none.sample(1.2, 0.3), a, b), b);
}

/// The directional albedo of `bsdf` towards `wo` by sampling.
fn albedo(bsdf: &Bsdf, wo: Vec3, n: u32) -> Rgb {
    let mut rng = Pcg32::seeded(31, u64::from(n));
    let mut sum = Rgb::BLACK;
    for _ in 0..n {
        if let Some(s) = bsdf.sample(wo, (rng.next_f32(), rng.next_f32())) {
            sum += s.weight;
        }
    }
    sum / n as f32
}

fn dir(theta_deg: f32, phi_deg: f32) -> Vec3 {
    let (st, ct) = crate::fmath::sin_cos(theta_deg * crate::fmath::DEG_TO_RAD);
    let (sp, cp) = crate::fmath::sin_cos(phi_deg * crate::fmath::DEG_TO_RAD);
    Vec3::new(st * cp, st * sp, ct)
}

/// A satin fabric of untwisted yarn laid flat, as the shading sees it at `(u, v)`.
fn satin_tint(u: f32, v: f32) -> (Tint, Woven) {
    let w = Woven {
        twist: 0.0,
        ..fabric(Weave::Satin5)
    }
    .with_tilt();
    (flat(&w, u, v).tint, w)
}

#[test]
fn the_satins_highlight_is_stretched_across_the_thread_on_top_and_turns_with_the_weft() {
    // Satin is warp-faced: nearly every point has the warp (along y) on top and its highlight
    // is stretched across it, along x; at the one crossing in five where the weft (along x)
    // shows, it is stretched along y. The frame's tangent says so, and so does the shading.
    let x = Vec3::new(1.0, 0.0, 0.0);
    let y = Vec3::new(0.0, 1.0, 0.0);
    let up = Vec3::new(0.0, 0.0, 1.0);
    let (mut across_x, mut across_y) = (0, 0);
    let mut seen = [None, None];
    for i in 0..5 {
        for j in 0..5 {
            let (u, v) = ((i as f32 + 0.5) * 0.8, (j as f32 + 0.5) * 0.6);
            let (t, w) = satin_tint(u, v);
            let frame = t.frame(up).expect("a satin has threads");
            if w.sample(u, v).warp > 0.5 {
                across_x += 1;
                assert!(frame.x.dot(x).abs() > 0.999, "{:?}", frame.x);
                seen[0] = Some((t, frame));
            } else {
                across_y += 1;
                assert!(frame.x.dot(y).abs() > 0.999, "{:?}", frame.x);
                seen[1] = Some((t, frame));
            }
        }
    }
    // Four warp crossings in five.
    assert_eq!((across_x, across_y), (20, 5));
    // The shading: at each, the lobe is wider along the frame's tangent than across it.
    let base = Material {
        base_color: Rgb::WHITE,
        roughness: 0.4,
        ..Material::default()
    };
    for (t, frame) in seen.into_iter().flatten() {
        assert!(t.anisotropy > 0.15, "anisotropic: {}", t.anisotropy);
        let b = Bsdf::principled(&t.apply(&base));
        // In the frame: the mirror direction and a step off it along the tangent and across it.
        let wo = dir(30.0, 180.0);
        let mirror = dir(30.0, 0.0);
        let along = dir(45.0, 0.0);
        let across = Vec3::new(mirror.x, 0.26, mirror.z).normalize();
        let along_f = b.eval(wo, along, Lobes::All).g;
        let across_f = b.eval(wo, across, Lobes::All).g;
        // As against the same fibres without the stretch.
        let round = Bsdf::principled(
            &Tint {
                anisotropy: 0.0,
                tangent: None,
                ..t
            }
            .apply(&base),
        );
        let ratio = round.eval(wo, along, Lobes::All).g / round.eval(wo, across, Lobes::All).g;
        assert!(
            along_f > 1.5 * across_f && along_f / across_f > 1.5 * ratio,
            "the highlight is wider along {:?}: {along_f} vs {across_f} (round: {ratio})",
            frame.x
        );
    }
}

#[test]
fn the_fibres_roughness_the_highlight_width_and_the_sheen_reach_the_material() {
    let base = Material {
        base_color: Rgb::splat(0.5),
        roughness: 0.9,
        ..Material::default()
    };
    let tint = |mut p: Pattern, k: usize, v: f32| {
        p.params[k] = v;
        let Some(Recipe::Woven(w)) = p.recipe() else {
            panic!("woven")
        };
        flat(&w, 0.4, 0.3).tint
    };
    let p = pattern(0);
    // The fibres' roughness is the material's, whatever it said: the fabric's own.
    let rough = tint(p.clone(), 4, 0.7).apply(&base).roughness;
    let smooth = tint(p.clone(), 4, 0.2).apply(&base).roughness;
    assert!(rough > smooth + 0.4, "{rough} vs {smooth}");
    assert!((smooth - 0.2).abs() < 0.04, "{smooth}");
    // A wide highlight is round, a narrow one stretched.
    assert_eq!(tint(p.clone(), 5, 1.0).anisotropy, 0.0);
    assert!(tint(p.clone(), 5, 0.1).anisotropy > 0.85);
    // The sheen is the fibres': none without it.
    assert_eq!(tint(p.clone(), 6, 0.0).apply(&base).sheen, 0.0);
    assert!((tint(p, 6, 0.8).apply(&base).sheen - 0.8).abs() < 0.01);
    // A fabric without relief leaves the shading normal alone; with it, there is a slope.
    let mut q = pattern(0);
    q.params[0] = 0.0;
    let Some(Recipe::Woven(w)) = q.recipe() else {
        panic!("woven")
    };
    assert!(flat(&w, 0.4, 0.3).slope.is_none());
    assert!(flat(&fabric(Weave::Plain), 0.4, 0.3).slope.is_some());
}

#[test]
fn wear_frays_that_share_of_the_crossings_and_leaves_the_rest_alone() {
    let clean = fabric(Weave::Twill21);
    let (mut frayed, mut total) = (0, 0);
    let (mut grey0, mut grey1) = (0.0f32, 0.0f32);
    let worn = Woven { wear: 0.3, ..clean };
    for i in 0..60 {
        for j in 0..60 {
            // The middle of the crossing.
            let (u, v) = ((i as f32 + 0.5) * 0.8, (j as f32 + 0.5) * 0.6);
            let (a, b) = (clean.sample(u, v), worn.sample(u, v));
            total += 1;
            if b.roughness != a.roughness {
                frayed += 1;
                assert!(b.roughness > a.roughness && b.sheen > a.sheen);
                assert!(b.height < a.height);
                grey0 += a.color.luminance();
                grey1 += b.color.luminance();
            } else {
                assert_eq!(a, b, "a sound crossing stays as it was");
            }
        }
    }
    let share = frayed as f32 / total as f32;
    assert!((share - 0.3).abs() < 0.06, "{share}");
    // The frayed ones are paler than they were (the fabric is dark where they are).
    assert!(grey1 > grey0 * 1.1, "{grey0} -> {grey1}");
    // No wear, no change at all: the same bits as the fabric without the parameter.
    assert_eq!(
        fabric(Weave::Plain).sample(1.7, 2.9),
        Woven {
            wear: 0.0,
            ..fabric(Weave::Plain)
        }
        .sample(1.7, 2.9)
    );
}

#[test]
fn a_white_fabric_with_full_sheen_never_reflects_more_than_it_receives() {
    // Every weave, white threads, the fibres' sheen at full, at the grazing angles where it
    // glows: the albedo of the material the pattern makes at each of many points is below one.
    let base = Material {
        base_color: Rgb::WHITE,
        roughness: 0.5,
        ..Material::default()
    };
    let mut rng = Pcg32::seeded(8, 8);
    for weave in ALL {
        let w = Woven {
            warp: Rgb::WHITE,
            weft: Rgb::WHITE,
            sheen: 1.0,
            wear: 0.4,
            ..fabric(weave)
        };
        for _ in 0..6 {
            let (u, v) = (rng.next_f32() * 20.0, rng.next_f32() * 20.0);
            let tint = flat(&w, u, v).tint;
            let frame = tint.frame(Vec3::new(0.0, 0.0, 1.0));
            let m = tint.apply(&base);
            let b = Bsdf::principled(&m);
            for theta in [0.0, 50.0, 80.0, 88.0] {
                let a = albedo(&b, dir(theta, 40.0), 20_000);
                assert!(
                    a.r <= 1.012 && a.g <= 1.012 && a.b <= 1.012,
                    "{weave:?} at {theta} ({:?}): {a:?}",
                    frame.map(|f| f.x)
                );
            }
        }
    }
}

#[test]
fn the_woven_bsdf_is_reciprocal_where_the_threads_turn_it() {
    let base = Material {
        base_color: Rgb::new(0.7, 0.3, 0.2),
        ..Material::default()
    };
    let mut rng = Pcg32::seeded(12, 4);
    for weave in ALL {
        let w = fabric(weave);
        let tint = flat(&w, 1.23, 0.77).tint;
        let b = Bsdf::principled(&tint.apply(&base));
        for _ in 0..100 {
            let x = dir(rng.next_f32() * 89.0, rng.next_f32() * 360.0);
            let y = dir(rng.next_f32() * 89.0, rng.next_f32() * 360.0);
            let (xy, yx) = (b.eval(x, y, Lobes::All), b.eval(y, x, Lobes::All));
            assert!((xy.g - yx.g).abs() <= 1.0e-5 * xy.g.max(1.0), "{weave:?}");
        }
    }
}

/// A white woven sphere of radius 12 in a uniform world of radiance one: the mean over its
/// pixels, and the brightest one.
fn furnace(relief: f32, sheen: f32) -> (f32, f32) {
    use crate::image::Film;
    use crate::integrator::Prepared;
    use crate::render::{render_tile_prepared, TileRect};
    use crate::scene::{Camera, EnvKind, Environment, RenderSettings, BACKGROUND_ENVIRONMENT};
    let mut p = pattern(1);
    p.color_a = Rgb::WHITE;
    p.color_b = Rgb::WHITE;
    p.scale_mm = 0.7;
    p.params[..8].copy_from_slice(&[relief, 1.0, 0.7, 0.86, 0.5, 0.3, sheen, 0.2]);
    let mut scene = Scene {
        materials: vec![Material {
            base_color: Rgb::WHITE,
            roughness: 0.5,
            ..Material::default()
        }],
        geometry: Geometry::new(
            vec![crate::example::icosphere(Vec3::ZERO, 12.0, 3)],
            vec![crate::geometry::Instance::new(
                0,
                crate::geometry::Transform::IDENTITY,
                0,
            )],
        )
        .expect("geometry"),
        patterns: vec![p],
        ..Scene::default()
    };
    scene.camera = Camera {
        position: Vec3::new(0.0, -200.0, 0.0),
        target: Vec3::ZERO,
        up: Vec3::new(0.0, 0.0, 1.0),
        ortho: true,
        ortho_width: 20.0,
        ..Camera::default()
    };
    scene.environment = Environment {
        kind: EnvKind::Flat,
        horizon: 1.0,
        strength: 1.0,
        background_mode: BACKGROUND_ENVIRONMENT,
        ..Environment::default()
    };
    scene.render = RenderSettings {
        width: 32,
        height: 32,
        tonemap: 0,
        max_depth: 32,
        ..RenderSettings::default()
    };
    let prepared = Prepared::new(&scene);
    let mut film = Film::new(32, 32);
    let tile = TileRect {
        x: 0,
        y: 0,
        w: 32,
        h: 32,
    };
    for s in 0..64 {
        render_tile_prepared(
            &scene,
            &prepared,
            tile,
            s,
            &mut film,
            crate::simd::Isa::detect(),
        );
    }
    let pixels = film.resolve();
    let mean = pixels.iter().sum::<f32>() / pixels.len() as f32;
    let hi = pixels.iter().fold(0.0f32, |a, &b| a.max(b));
    (mean, hi)
}

#[test]
fn a_white_woven_sphere_in_a_white_furnace_is_never_brighter_than_the_furnace() {
    // Pixels that are the sphere's and the world's alike, so the mean is that of the picture:
    // white threads that are paler at the crowns than in the gaps, the fibres' sheen on top:
    // the picture never exceeds the furnace's radiance of one (the relief's shading normals
    // are the only thing allowed a few per cent, as the bevel's).
    let (flat_mean, flat_hi) = furnace(0.0, 1.0);
    let (bumpy_mean, bumpy_hi) = furnace(0.6, 1.0);
    eprintln!("furnace: flat {flat_mean} / {flat_hi}, relief {bumpy_mean} / {bumpy_hi}");
    assert!(flat_mean <= 1.0 && flat_hi <= 1.02, "{flat_mean} {flat_hi}");
    assert!(
        bumpy_mean <= 1.02 && bumpy_hi <= 1.08,
        "{bumpy_mean} {bumpy_hi}"
    );
    // And it is not nothing: the fabric is a visible fraction of white.
    assert!(flat_mean > 0.6, "{flat_mean}");
}

/// The surface of a fabric of one yarn (0.5 mm threads both ways) as a grid of "warp on top" over `n` x `n`
/// crossings, by the visible segment the pattern gives at each crossing's centre, through the `PATN` of a
/// part (the weave is `PATN.variant`, as the interface writes it).
fn surface_map(weave: u32, n: i32) -> Vec<Vec<bool>> {
    let mut p = pattern(weave);
    p.scale_mm = 0.5;
    p.params[2] = 0.5;
    let Some(Recipe::Woven(w)) = p.recipe() else {
        panic!("woven")
    };
    (0..n)
        .map(|j| {
            (0..n)
                .map(|i| {
                    flat(&w, (i as f32 + 0.5) * 0.5, (j as f32 + 0.5) * 0.5)
                        .tint
                        .base_color
                        .r
                        > 0.4
                })
                .collect()
        })
        .collect()
}

#[test]
fn one_yarn_in_four_weaves_gives_four_different_surfaces_and_the_twill_shows_its_diagonal() {
    // Red warp, blue weft (`pattern`): the colour at the middle of a crossing says which thread is on top.
    // 0 plain, 1 twill 2/1, 2 twill 3/1, 3 satin, as the sheet's top row asks them.
    let maps: Vec<_> = [0u32, 1, 2, 3]
        .iter()
        .map(|&v| surface_map(v, 24))
        .collect();
    for a in 0..4 {
        for b in a + 1..4 {
            assert_ne!(maps[a], maps[b], "weaves {a} and {b} drew the same surface");
        }
    }
    let share =
        |m: &Vec<Vec<bool>>| m.iter().flatten().filter(|&&x| x).count() as f32 / (24.0 * 24.0);
    // The warp on top at 1/2, 2/3, 3/4 and 4/5 of the crossings.
    for (m, want) in maps.iter().zip([0.5f32, 2.0 / 3.0, 0.75, 0.8]) {
        assert!((share(m) - want).abs() < 0.02, "{} vs {want}", share(m));
    }
    // Plain: a checkerboard. Twill: every crossing equals the one a column right and a row up (the diagonal
    // rib), at its period of 3 or 4, and is not a checkerboard. Satin: no two wefts side by side.
    let at = |m: &Vec<Vec<bool>>, i: usize, j: usize| m[j][i];
    for j in 0..20 {
        for i in 0..20 {
            assert_ne!(at(&maps[0], i, j), at(&maps[0], i + 1, j));
            for twill in [1usize, 2] {
                assert_eq!(
                    at(&maps[twill], i, j + 1),
                    at(&maps[twill], i + 1, j),
                    "twill {twill} at {i},{j}"
                );
            }
            assert_eq!(at(&maps[1], i, j), at(&maps[1], i + 3, j));
            assert_eq!(at(&maps[2], i, j), at(&maps[2], i + 4, j));
            assert!(at(&maps[3], i, j) || (at(&maps[3], i + 1, j) && at(&maps[3], i, j + 1)));
        }
    }
}
