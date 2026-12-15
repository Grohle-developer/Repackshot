//! L11: the profile and the gobo of a light, against closed forms and against sampling.
//!
//! The flux a shaped light sends out is found two ways: by sampling it, as every integrator does
//! (the radiance and pdf [`Lights::sample`] gives, from receivers all over a sphere around it:
//! the irradiance they get, added up over the sphere, is the light's flux), and by integrating
//! the profile over the panel and the hemisphere in coordinates of the test's own (the tangent
//! plane for the directions, where `cos θ dω = dtx dty / (1 + tx² + ty²)²`).

use super::*;
use crate::example::{l11_gobo_mask, l11_scene};
use crate::scene::{Environment, Gobo, Light, LightShape};

/// The sphere's radius (mm) the receivers sit at: far from the lights, which are small.
const SPHERE: f32 = 4000.0;

fn black_env() -> Environment {
    Environment {
        strength: 0.0,
        ..Environment::default()
    }
}

/// A square panel at the origin emitting along +z, `power` watts, a bare Lambertian one.
fn panel(power: f32) -> Light {
    Light {
        kind: LightKind::Rect,
        position: Vec3::ZERO,
        direction: Vec3::new(0.0, 0.0, 1.0),
        up: Vec3::new(0.0, 1.0, 0.0),
        size_x: 400.0,
        size_y: 400.0,
        power,
        spread_deg: 180.0,
        flags: crate::scene::LIGHT_FLAG_GLOSSY,
        ..Light::default()
    }
}

/// A point spot at the origin along +z, a wide cone.
fn spot(power: f32) -> Light {
    Light {
        kind: LightKind::Spot,
        position: Vec3::ZERO,
        direction: Vec3::new(0.0, 0.0, 1.0),
        up: Vec3::new(0.0, 1.0, 0.0),
        size_x: 0.0,
        size_y: 0.0,
        power,
        spread_deg: 120.0,
        angle_deg: 0.0,
        ..Light::default()
    }
}

fn scene_of(light: Light, shape: Option<LightShape>) -> Scene {
    Scene {
        lights: vec![light],
        environment: black_env(),
        light_shapes: shape.map(|s| vec![s]),
        images: vec![Arc::new(l11_gobo_mask()), Arc::new(white_mask())],
        ..Scene::default()
    }
}

/// An all-open 64 x 64 mask.
fn white_mask() -> crate::texture::TextureImage {
    crate::texture::TextureImage::new(
        64,
        64,
        1,
        crate::texture::image::COLOR_LINEAR,
        vec![255; 4096],
    )
    .expect("a valid mask")
}

/// The flux (W) the lights send into the cap of the sphere around the origin that is within
/// `cap_cos` (the cosine of its half angle, from +z) of the axis, found by sampling: `n`
/// receivers (a Fibonacci spiral) facing the origin, `m` samples of the light at each.
fn sampled_flux(lights: &Lights, cap_cos: f32, n: usize, m: usize) -> f64 {
    let golden = std::f64::consts::PI * (3.0 - 5.0f64.sqrt());
    let area_m2 = 2.0
        * std::f64::consts::PI
        * (1.0 - f64::from(cap_cos))
        * f64::from(SPHERE).powi(2)
        * 1.0e-6;
    let mut flux = 0.0f64;
    for i in 0..n {
        let z = 1.0 - (1.0 - f64::from(cap_cos)) * (i as f64 + 0.5) / n as f64;
        let r = (1.0 - z * z).max(0.0).sqrt();
        let phi = golden * i as f64;
        let x = Vec3::new(
            (f64::from(SPHERE) * r * phi.cos()) as f32,
            (f64::from(SPHERE) * r * phi.sin()) as f32,
            (f64::from(SPHERE) * z) as f32,
        );
        let inward = -x * (1.0 / SPHERE);
        let mut e = 0.0f64;
        for j in 0..m {
            // The R2 sequence: low-discrepancy, deterministic.
            let k = (i * m + j) as f64;
            let u = (
                (0.5 + k * 0.754_877_666_246_692_7).fract() as f32,
                (0.5 + k * 0.569_840_290_998_053_2).fract() as f32,
            );
            let us = ((0.5 + k * 0.618_033_988_749_894_9).fract()) as f32;
            if let Some(s) = lights.sample(x, us, u) {
                e += f64::from(s.radiance.g * s.wi.dot(inward).max(0.0) / s.pdf);
            }
        }
        flux += e / m as f64;
    }
    flux * area_m2 / n as f64
}

fn smooth(k: f64) -> f64 {
    k * k * (3.0 - 2.0 * k)
}

/// Mean over the panel (a square of half size 1) of the feather and the hot centre, by a midpoint
/// rule on a 600 x 600 grid.
fn position_fraction(edge: f64, hot: f64) -> f64 {
    let n = 600;
    let mut sum = 0.0;
    for i in 0..n {
        for j in 0..n {
            let x = (i as f64 + 0.5) / n as f64 * 2.0 - 1.0;
            let y = (j as f64 + 0.5) / n as f64 * 2.0 - 1.0;
            let m = x.abs().max(y.abs());
            let feather = if edge > 0.0 {
                smooth(((1.0 - m) / edge).clamp(0.0, 1.0))
            } else {
                1.0
            };
            sum += feather * (1.0 - hot * m * m);
        }
    }
    sum / (n * n) as f64
}

/// The share of a Lambertian panel's flux that the barn doors and the grid let out: the integral
/// over the tangent plane of the factor with the cosine-weighted measure, over `π`.
fn direction_fraction(barn_deg: f64, soft: f64, grid_deg: f64) -> f64 {
    let barn = barn_deg.to_radians().tan();
    let grid = grid_deg.to_radians().tan();
    let reach = [barn, grid]
        .into_iter()
        .filter(|&t| t > 0.0)
        .fold(f64::INFINITY, f64::min);
    if !reach.is_finite() {
        return 1.0;
    }
    let n = 1200;
    let door = |t: f64| {
        if barn <= 0.0 {
            1.0
        } else if soft > 0.0 {
            smooth(((barn - t) / (barn * soft)).clamp(0.0, 1.0))
        } else if t <= barn {
            1.0
        } else {
            0.0
        }
    };
    let cell = |t: f64| {
        if grid <= 0.0 {
            1.0
        } else {
            (1.0 - t / grid).max(0.0)
        }
    };
    let mut sum = 0.0;
    for i in 0..n {
        for j in 0..n {
            let x = ((i as f64 + 0.5) / n as f64 * 2.0 - 1.0) * reach;
            let y = ((j as f64 + 0.5) / n as f64 * 2.0 - 1.0) * reach;
            let g = door(x.abs()) * door(y.abs()) * cell(x.abs()) * cell(y.abs());
            sum += g / (1.0 + x * x + y * y).powi(2);
        }
    }
    sum * (2.0 * reach / n as f64).powi(2) / std::f64::consts::PI
}

#[test]
fn a_panels_flux_follows_its_profile() {
    // 10 W bare; with a feather, a hot centre, barn doors and a grid the flux is the bare flux
    // times the share of the panel's area and of the hemisphere they leave: found by sampling
    // from every direction, and by quadrature.
    let bare = sampled_flux(&Lights::new(&scene_of(panel(10.0), None)), 0.0, 4000, 8);
    assert!((bare / 10.0 - 1.0).abs() < 0.01, "bare panel: {bare}");
    let cases = [
        // (edge, hot, barn, barn soft, grid)
        (0.4, 0.0, 0.0, 0.0, 0.0),
        (0.0, 0.7, 0.0, 0.0, 0.0),
        (0.0, 0.0, 35.0, 0.0, 0.0),
        (0.0, 0.0, 50.0, 0.5, 0.0),
        (0.0, 0.0, 0.0, 0.0, 40.0),
        (0.3, 0.5, 45.0, 0.3, 60.0),
    ];
    for (edge, hot, barn, soft, grid) in cases {
        let shape = LightShape {
            edge: edge as f32,
            hot: hot as f32,
            barn_deg: barn as f32,
            barn_soft: soft as f32,
            grid_deg: grid as f32,
            gobo: None,
        };
        let lights = Lights::new(&scene_of(panel(10.0), Some(shape)));
        let sampled = sampled_flux(&lights, 0.0, 6000, 8);
        let analytic = 10.0 * position_fraction(edge, hot) * direction_fraction(barn, soft, grid);
        assert!(
            (sampled / analytic - 1.0).abs() < 0.015,
            "edge {edge} hot {hot} barn {barn}/{soft} grid {grid}: sampled {sampled} vs analytic {analytic}"
        );
        assert!(sampled < bare, "the profile only removes light");
    }
}

#[test]
fn the_egg_crate_has_its_closed_form() {
    // A grid alone, with the angle where a cell closes at 45 degrees (`tan = 1`): the share of
    // the flux that gets through is `(1/π) ∫∫ (1 − |tx|)(1 − |ty|) / (1 + tx² + ty²)² dtx dty`
    // over the unit square, a number the quadrature gives and that the closed light must match.
    let by_quadrature = direction_fraction(0.0, 0.0, 45.0);
    assert!(
        by_quadrature > 0.02 && by_quadrature < 0.5,
        "{by_quadrature}"
    );
    let shape = LightShape {
        grid_deg: 45.0,
        ..LightShape::default()
    };
    let lights = Lights::new(&scene_of(panel(10.0), Some(shape)));
    let sampled = sampled_flux(&lights, 0.0, 8000, 4) / 10.0;
    assert!(
        (sampled / by_quadrature - 1.0).abs() < 0.015,
        "{sampled} vs {by_quadrature}"
    );
}

/// Mean of the mask's level 0 over its pixels.
fn mask_mean(image: &crate::texture::TextureImage) -> f64 {
    let p = image.pixels();
    p.iter().map(|&v| f64::from(v)).sum::<f64>() / (255.0 * p.len() as f64)
}

/// The mask averaged over the window of the gobo with the weight of the solid angle each of its
/// points covers (`dtx dty / (1 + tx² + ty²)^1.5`), for a window `tan` wide.
fn solid_angle_mean(image: &crate::texture::TextureImage, tan_half: f64) -> f64 {
    let n = 256;
    let (mut num, mut den) = (0.0, 0.0);
    for i in 0..n {
        for j in 0..n {
            let u = (i as f64 + 0.5) / n as f64 * 2.0 - 1.0;
            let v = (j as f64 + 0.5) / n as f64 * 2.0 - 1.0;
            let (tx, ty) = (u * tan_half, v * tan_half);
            let w = (1.0 + tx * tx + ty * ty).powf(-1.5);
            let m = image.sample(0.5 * u as f32 + 0.5, 0.5 * v as f32 + 0.5, 0.0, 1)[0];
            num += f64::from(m) * w;
            den += w;
        }
    }
    num / den
}

#[test]
fn a_gobo_passes_the_mean_of_its_mask() {
    // A spot with a gobo of round holes: the flux it sends is the mask's mean (weighted by the
    // solid angle) of what the same spot sends through an all-open mask of the same window.
    let gobo = |image| LightShape {
        gobo: Some(Gobo {
            image,
            fov_deg: 30.0,
            depth: 0.0,
            rotation_deg: 0.0,
            blur: 0.0,
        }),
        ..LightShape::default()
    };
    let cap = (25.0f32 * fmath::DEG_TO_RAD).cos();
    let holes = sampled_flux(
        &Lights::new(&scene_of(spot(40.0), Some(gobo(0)))),
        cap,
        60_000,
        1,
    );
    let open = sampled_flux(
        &Lights::new(&scene_of(spot(40.0), Some(gobo(1)))),
        cap,
        60_000,
        1,
    );
    assert!(open > 0.0);
    // The open window is a small part of the cone's flux (the cone is 120 degrees wide).
    let image = l11_gobo_mask();
    let tan_half = (15.0f64).to_radians().tan();
    let ratio = holes / open;
    let by_pixels = mask_mean(&image);
    let by_angle = solid_angle_mean(&image, tan_half);
    assert!(
        (ratio / by_pixels - 1.0).abs() < 0.03,
        "{ratio} vs the mask's mean {by_pixels}"
    );
    assert!(
        (ratio / by_angle - 1.0).abs() < 0.015,
        "{ratio} vs the weighted mean {by_angle}"
    );
    assert!(
        ratio > 0.3 && ratio < 0.45,
        "round holes in a grid: {ratio}"
    );
}

#[test]
fn a_panels_gobo_passes_the_mean_of_its_mask_whatever_its_depth() {
    // The same on a panel, whose rays cross the pattern a distance in front of it: the panel
    // being small against that distance, the share is the mask's mean again.
    let tiny = |gobo: Option<Gobo>| {
        let mut light = panel(10.0);
        light.size_x = 20.0;
        light.size_y = 20.0;
        scene_of(
            light,
            Some(LightShape {
                gobo,
                ..LightShape::default()
            }),
        )
    };
    let gobo = |image, depth| {
        Some(Gobo {
            image,
            fov_deg: 30.0,
            depth,
            rotation_deg: 0.0,
            blur: 0.0,
        })
    };
    let cap = (25.0f32 * fmath::DEG_TO_RAD).cos();
    let image = l11_gobo_mask();
    let by_angle = solid_angle_mean(&image, (15.0f64).to_radians().tan());
    for depth in [0.0, 20.0, 60.0] {
        let holes = sampled_flux(&Lights::new(&tiny(gobo(0, depth))), cap, 30_000, 4);
        let open = sampled_flux(&Lights::new(&tiny(gobo(1, depth))), cap, 30_000, 4);
        assert!(
            ((holes / open) / by_angle - 1.0).abs() < 0.03,
            "depth {depth}: {} vs {by_angle}",
            holes / open
        );
    }
}

#[test]
fn a_gobo_reads_right_way_round_and_turns_anticlockwise() {
    // The picture's right half open, a spot at the origin looking along +z with +y up: the viewer
    // at the light has -x on his right (`x = y × z` is his left), and what he sees is the picture as
    // drawn, as a slide reads on the wall. A quarter turn anticlockwise takes the open half to the top.
    let data: Vec<u8> = (0..64 * 64)
        .map(|k| if k % 64 >= 32 { 255 } else { 0 })
        .collect();
    let half =
        crate::texture::TextureImage::new(64, 64, 1, crate::texture::image::COLOR_LINEAR, data)
            .expect("a valid mask");
    let gobo = |rotation_deg: f32| LightShape {
        gobo: Some(Gobo {
            image: 0,
            fov_deg: 60.0,
            depth: 0.0,
            rotation_deg,
            blur: 0.0,
        }),
        ..LightShape::default()
    };
    let lit = |rotation: f32, x: f32, y: f32| {
        let mut scene = scene_of(spot(40.0), Some(gobo(rotation)));
        scene.images = vec![Arc::new(half.clone())];
        let lights = Lights::new(&scene);
        lights
            .sample(Vec3::new(x, y, 1000.0), 0.5, (0.5, 0.5))
            .map_or(0.0, |s| s.radiance.g)
    };
    assert!(lit(0.0, -300.0, 0.0) > 0.0, "the viewer's right is lit");
    assert_eq!(lit(0.0, 300.0, 0.0), 0.0, "his left is not");
    // Turned a quarter anticlockwise (as he sees it) the right half goes to the top: +y is up.
    assert!(lit(90.0, 0.0, 300.0) > 0.0, "the top is lit");
    assert_eq!(lit(90.0, 0.0, -300.0), 0.0, "the bottom is not");
}

#[test]
fn a_hot_centre_dims_a_spots_rim_only() {
    let shape = LightShape {
        hot: 0.6,
        ..LightShape::default()
    };
    let plain = Lights::new(&scene_of(spot(40.0), None));
    let hot = Lights::new(&scene_of(spot(40.0), Some(shape)));
    let at = |lights: &Lights, deg: f32| {
        let a = deg * fmath::DEG_TO_RAD;
        let x = Vec3::new(1000.0 * fmath::sin(a), 0.0, 1000.0 * fmath::cos(a));
        lights
            .sample(x, 0.5, (0.5, 0.5))
            .expect("inside the cone")
            .radiance
            .g
    };
    assert_eq!(at(&hot, 0.0), at(&plain, 0.0), "the axis is untouched");
    // At the edge of the cone (60 degrees, s = 1) it keeps 1 - hot of it.
    let edge = at(&hot, 59.99) / at(&plain, 59.99);
    assert!((edge - 0.4).abs() < 0.01, "{edge}");
    // In between it follows 1 - hot s², s the share of the cone's `1 - cos`.
    let (c, outer) = (fmath::cos(30.0 * fmath::DEG_TO_RAD), 0.5f32);
    let s = (1.0 - c) / (1.0 - outer);
    let want = 1.0 - 0.6 * s * s;
    assert!((at(&hot, 30.0) / at(&plain, 30.0) - want).abs() < 1.0e-3);
}

#[test]
fn nothing_changes_when_nothing_is_used() {
    // A list of plain shapes builds the lights of a scene without one, bit for bit.
    let base = scene_of(panel(10.0), None);
    let plain = scene_of(panel(10.0), Some(LightShape::default()));
    let (a, b) = (Lights::new(&base), Lights::new(&plain));
    for k in 0..64 {
        let u = (0.1 + 0.013 * k as f32, 0.9 - 0.011 * k as f32);
        let x = Vec3::new(-300.0 + 9.0 * k as f32, 200.0, 700.0 + k as f32);
        let (sa, sb) = (a.sample(x, 0.3, u), b.sample(x, 0.3, u));
        assert_eq!(sa, sb);
    }
    // A feather of 0 with doors wide open is plain too.
    let open = LightShape {
        barn_deg: 90.0,
        ..LightShape::default()
    };
    assert!(open.is_plain());
    // And a plain list is not written.
    let mut with = base.clone();
    with.light_shapes = Some(vec![LightShape::default()]);
    assert_eq!(base.to_rsb(), with.to_rsb());
}

#[test]
fn a_shaped_light_sends_no_caustic_photons() {
    // Its caustics are the paths' (the photons are traced from the bare panel).
    let plain = Lights::new(&scene_of(panel(10.0), None));
    let shaped = Lights::new(&scene_of(
        panel(10.0),
        Some(LightShape {
            hot: 0.3,
            ..LightShape::default()
        }),
    ));
    let x = Vec3::new(10.0, 20.0, 800.0);
    assert!(plain.sample(x, 0.5, (0.5, 0.5)).expect("lit").photon);
    assert!(!shaped.sample(x, 0.5, (0.5, 0.5)).expect("lit").photon);
}

#[test]
fn a_shaped_light_is_what_a_ray_that_finds_it_sees() {
    // A ray that meets the panel reads the same factor next-event estimation does for the same
    // point and direction (reciprocal in the point and the direction it is read at).
    let shape = LightShape {
        edge: 0.3,
        hot: 0.5,
        barn_deg: 40.0,
        barn_soft: 0.4,
        grid_deg: 70.0,
        ..LightShape::default()
    };
    let lights = Lights::new(&scene_of(panel(10.0), Some(shape)));
    let area = &lights.areas[0];
    for k in 0..32 {
        let x = Vec3::new(
            -500.0 + 31.0 * k as f32,
            300.0 - 17.0 * k as f32,
            900.0 + 9.0 * k as f32,
        );
        let u = (0.07 + 0.029 * k as f32, 0.93 - 0.027 * k as f32);
        let Some(s) = lights.sample(x, 0.5, u) else {
            continue;
        };
        // The ray from x towards the point NEE sampled.
        let ray = Ray::new(x, s.wi);
        let (t, cos) = area
            .intersect(&ray, f32::INFINITY)
            .expect("it meets the panel");
        let found = area.emission(ray.at(t), -ray.dir, cos);
        assert!(
            (found.g - s.radiance.g).abs() <= 1.0e-4 * s.radiance.g.max(1.0e-3),
            "{} vs {}",
            found.g,
            s.radiance.g
        );
    }
}

#[test]
fn the_rsb_round_trip_keeps_the_shapes_and_refuses_what_is_out_of_range() {
    let scene = l11_scene();
    let back = Scene::from_rsb(&scene.to_rsb()).expect("a valid file");
    assert_eq!(back.light_shapes, scene.light_shapes);
    let bad = |mutate: &dyn Fn(&mut Vec<LightShape>)| {
        let mut s = scene.clone();
        if let Some(list) = &mut s.light_shapes {
            mutate(list);
        }
        Scene::from_rsb(&s.to_rsb()).is_err()
    };
    assert!(bad(&|l| l[0].edge = 1.5), "a feather past 1");
    assert!(bad(&|l| l[0].hot = -0.1), "a negative hot centre");
    assert!(bad(&|l| l[0].barn_deg = 120.0), "doors past 90");
    assert!(
        bad(&|l| l[1].gobo.as_mut().expect("a gobo").image = 9),
        "a gobo image that is not there"
    );
    assert!(
        bad(&|l| l[1].gobo.as_mut().expect("a gobo").fov_deg = 0.0),
        "a pattern of no angle"
    );
    assert!(
        bad(&|l| l.push(LightShape {
            hot: 0.1,
            ..LightShape::default()
        })),
        "more shapes than lights"
    );
}
